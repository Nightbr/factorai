//! Issue keys a session names without anybody linking them: in the branch it
//! works on, and in the Linear URLs of its human's prompts (F34).
//!
//! **Finding is offline and says nothing.** The indexer reads `BIL-142`, and
//! `UTF-8` as readily, out of a transcript, and [`remember`] keeps them. Linear
//! is asked which are issues when the tab is in front ([`super::linear::refresh`]),
//! and [`settle`] links those.

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{params, Connection, Transaction};

use crate::error::AppResult;
use crate::models::{Issue, IssueScope, IssueSource, SessionEvent};
use crate::services::jsonl::{flatten_message_text, title_display};
use crate::services::linear::{self, Identity, Reference};
use crate::services::{git, issues, sessions};

/// The most keys one refresh asks about. The rest wait for the next.
const MAX_ASKED: i64 = 100;

/// A key and where it was read. The workspace is a URL's; a branch has none.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Named {
	pub key: String,
	pub source: IssueSource,
	pub workspace_key: String,
}

/// The keys in a branch name: `feat/bil-142-retries` and `ada-bil-142` both name
/// BIL-142. A team, a dash and a number, each a whole part of the name.
fn in_branch(branch: &str) -> Vec<Named> {
	let named = |word: &str| {
		let parts: Vec<&str> = word.split('-').collect();
		let pairs = parts.windows(2).map(|pair| pair.join("-"));
		pairs.filter(|key| linear::is_key(key)).collect::<Vec<_>>()
	};
	branch
		.split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
		.flat_map(named)
		.map(|key| Named {
			key: key.to_ascii_uppercase(),
			source: IssueSource::Branch,
			workspace_key: String::new(),
		})
		.collect()
}

/// The issues whose Linear URL is in a prompt. A bare key does not count: people
/// mention issues they are not working on.
fn in_prompt(text: &str) -> Vec<Named> {
	text.match_indices("linear.app/")
		.filter_map(|(at, _)| {
			let url = &text[at..];
			let end = url.find(|c: char| !c.is_ascii_alphanumeric() && !"./-_".contains(c));
			let Reference { key, workspace } = linear::reference(&url[..end.unwrap_or(url.len())])?;
			Some(Named {
				key,
				source: IssueSource::Prompt,
				workspace_key: workspace?.to_ascii_lowercase(),
			})
		})
		.collect()
}

/// What one transcript event names. Every Claude event carries the branch of its
/// directory, and a Codex rollout's first line does.
pub fn named_by(event: &SessionEvent) -> Vec<Named> {
	let branch = event.extra.get("gitBranch").and_then(|v| v.as_str()).unwrap_or_default();
	let mut named = in_branch(branch);
	if let Some(prompt) = human_prompt(event) {
		named.extend(in_prompt(&prompt));
	}
	named
}

/// What the human typed, or `None` for a user turn they did not write.
///
/// **A user turn is often not the human's**: a tool's output, a skill's text, a
/// summary of the session so far, a note that a task finished. An issue named in
/// one of those was not named by them.
fn human_prompt(event: &SessionEvent) -> Option<String> {
	let message = event.message.as_ref().filter(|m| m.role == "user")?;
	let set = |flag: &str| event.extra.get(flag).and_then(|v| v.as_bool()).unwrap_or(false);
	if set("isMeta") || set("isCompactSummary") || set("isSidechain") {
		return None;
	}
	// Newer transcripts say who sent it.
	let sender = event.extra.get("origin").and_then(|o| o.get("kind")).and_then(|k| k.as_str());
	if sender.is_some_and(|kind| kind != "human") {
		return None;
	}
	let text = title_display(&flatten_message_text(&message.content))?;
	(!text.starts_with("<task-notification>")).then_some(text)
}

/// Keep what a session named, and say whether any of it is new.
pub fn remember(
	tx: &Transaction<'_>,
	session_id: &str,
	named: &HashMap<Named, i64>,
) -> AppResult<bool> {
	let mut stmt = tx.prepare_cached(
		"INSERT OR IGNORE INTO session_issue_keys (session_id, key, source, workspace_key, seen_at)
		 VALUES (?1, ?2, ?3, ?4, ?5)",
	)?;
	let mut new = 0;
	for (Named { key, source, workspace_key }, seen_at) in named {
		new += stmt.execute(params![session_id, key, source.as_str(), workspace_key, seen_at])?;
	}
	Ok(new > 0)
}

/// Remember the branch of the **linked worktree** a session works in.
///
/// An agent that drives a worktree by absolute path, or a Codex that moved there,
/// never has that branch in its transcript (F21). Only a linked one: the main
/// checkout's branch now says nothing about a session that ended last week.
pub fn remember_worktree(conn: &mut Connection, session_id: &str, now: i64) -> AppResult<()> {
	let Some((root, dirs)) = sessions::worktree_candidates(conn, session_id)? else {
		return Ok(());
	};
	let worktrees = git::worktrees(&root).unwrap_or_default();
	let linked = |dir: &String| {
		let inside = |path: &str| Path::new(dir).starts_with(path);
		let checkout = worktrees.iter().filter(|w| inside(&w.path)).max_by_key(|w| w.path.len())?;
		(!checkout.is_main).then(|| checkout.branch.clone()).flatten()
	};
	let Some(branch) = dirs.iter().find_map(linked) else { return Ok(()) };
	let named = in_branch(&branch).into_iter().map(|named| (named, now)).collect();
	let tx = conn.transaction()?;
	remember(&tx, session_id, &named)?;
	tx.commit()?;
	Ok(())
}

/// One key of one session, to ask about.
#[derive(Debug, Clone)]
pub struct Pending {
	pub session_id: String,
	pub named: Named,
	pub seen_at: i64,
}

/// The keys in scope that this workspace has not answered for, oldest first. With
/// `again`, also the ones it said are not issues: the refresh button may be
/// pressed because one now is.
pub fn pending(
	conn: &Connection,
	workspace: &Identity,
	scope: &IssueScope,
	again: bool,
) -> AppResult<Vec<Pending>> {
	let (in_scope, id) = match scope {
		IssueScope::Session(id) => ("k.session_id = ?1", id),
		IssueScope::Project(id) => (
			"k.session_id IN (SELECT s.id FROM sessions s
			   JOIN discovered_projects d ON d.id = s.discovered_id WHERE d.project_id = ?1)",
			id,
		),
	};
	let sql = format!(
		"SELECT k.session_id, k.key, k.source, k.workspace_key, k.seen_at FROM session_issue_keys k
		 WHERE {in_scope} AND k.workspace_key IN ('', ?2)
		   AND (k.asked_in IS NOT ?3 OR (?4 AND NOT EXISTS (
		     SELECT 1 FROM session_issues l JOIN issues i USING (tracker, workspace_id, issue_id)
		     WHERE l.session_id = k.session_id AND l.workspace_id = ?3 AND i.key = k.key)))
		 ORDER BY k.seen_at, k.source LIMIT {MAX_ASKED}"
	);
	let url_key = workspace.workspace_key.to_ascii_lowercase();
	let rows = conn
		.prepare(&sql)?
		.query_map(params![id, url_key, workspace.workspace_id, again], |row| {
			Ok(Pending {
				session_id: row.get(0)?,
				named: Named {
					key: row.get(1)?,
					source: IssueSource::parse(&row.get::<_, String>(2)?),
					workspace_key: row.get(3)?,
				},
				seen_at: row.get(4)?,
			})
		})?
		.collect::<rusqlite::Result<_>>()?;
	Ok(rows)
}

/// Link the keys that turned out to be issues, and note that all were asked.
pub fn settle(
	conn: &mut Connection,
	workspace_id: &str,
	asked: &[Pending],
	found: &[Issue],
) -> AppResult<()> {
	let tx = conn.transaction()?;
	for Pending { session_id, named, seen_at } in asked {
		if let Some(issue) = found.iter().find(|issue| issue.key == named.key) {
			issues::link_in(&tx, session_id, issue, named.source, *seen_at)?;
		}
		tx.execute(
			"UPDATE session_issue_keys SET asked_in = ?5
			 WHERE session_id = ?1 AND key = ?2 AND source = ?3 AND workspace_key = ?4",
			params![
				session_id,
				named.key,
				named.source.as_str(),
				named.workspace_key,
				workspace_id
			],
		)?;
	}
	tx.commit()?;
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;

	fn keys(named: Vec<Named>) -> Vec<String> {
		named.into_iter().map(|n| n.key).collect()
	}

	#[test]
	fn a_branch_names_a_key_whatever_surrounds_it() {
		assert_eq!(keys(in_branch("feat/bil-142-stripe-retries")), ["BIL-142"]);
		assert_eq!(keys(in_branch("ada/BIL-142")), ["BIL-142"]);
		assert_eq!(keys(in_branch("ada-bil-142")), ["BIL-142"]);
		assert_eq!(keys(in_branch("bil-142_pay-9")), ["BIL-142", "PAY-9"]);
		// The shape is all this checks. Linear says there is no team UTF.
		assert_eq!(keys(in_branch("fix/utf-8-names")), ["UTF-8"]);
		for none in ["main", "", "HEAD", "feat/93-linear", "bil-142b", "v2.0-3", "release/2026-12"]
		{
			assert_eq!(keys(in_branch(none)), [""; 0], "{none}");
		}
	}

	#[test]
	fn a_prompt_names_only_the_urls_in_it() {
		let text = "Fix https://linear.app/Acme/issue/bil-142/stripe-retries?x=1, see \
			(linear.app/acme/issue/BIL-7). Not BIL-9, linear.app/acme/project/BIL-3 or linear.app/.";
		let named = in_prompt(text);
		assert_eq!(named[0].workspace_key, "acme");
		assert_eq!(keys(named), ["BIL-142", "BIL-7"]);
	}

	#[test]
	fn a_user_turn_the_human_did_not_write_names_nothing() {
		let url = "https://linear.app/acme/issue/BIL-142";
		let turn = |extra: &str, content: String| {
			let content = serde_json::to_string(&content).expect("json");
			let line = format!(
				r#"{{"type":"user",{extra}"message":{{"role":"user","content":{content}}}}}"#
			);
			let event = serde_json::from_str(&line).expect("event");
			keys(named_by(&event))
		};
		assert_eq!(turn("", format!("Do {url}")), ["BIL-142"]);
		assert_eq!(turn(r#""origin":{"kind":"human"},"#, format!("Do {url}")), ["BIL-142"]);
		for flag in ["isMeta", "isCompactSummary", "isSidechain"] {
			assert_eq!(turn(&format!(r#""{flag}":true,"#), format!("Do {url}")), [""; 0], "{flag}");
		}
		let origin = r#""origin":{"kind":"task-notification"},"#;
		assert_eq!(turn(origin, format!("Do {url}")), [""; 0]);
		assert_eq!(turn("", format!("<task-notification>{url}</task-notification>")), [""; 0]);
		assert_eq!(turn("", format!("<system-reminder>{url}</system-reminder>ok")), [""; 0]);
	}
}
