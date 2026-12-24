//! Issue keys a session names without anybody linking them: in the branch it
//! works on, and in the issue URLs of its human's prompts (F34).
//!
//! **Finding is offline and says nothing.** The indexer reads `BIL-142`, and
//! `UTF-8` as readily, out of a transcript, and [`remember`] keeps them. It does
//! not know the project's tracker either, so it keeps what any of them could
//! mean: `feat/93-retries` is `#93` to a forge and nothing to Linear. The tracker
//! is asked which are issues when the tab is in front, and [`settle`] links those.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{params, Connection, Transaction};
use serde_json::Value;

use crate::db::Db;
use crate::error::AppResult;
use crate::models::{GitWorktree, Issue, IssueScope, IssueSource, SessionEvent, Tracker};
use crate::services::forge_issues::{self, Repository};
use crate::services::jsonl::{flatten_message_text, title_display};
use crate::services::linear::{self, Identity, Reference};
use crate::services::sessions::WorktreeSignals;
use crate::services::{git, issues, sessions};

/// The most keys one refresh asks about. The rest wait for the next.
const MAX_ASKED: usize = 100;

/// A key and where it was read: Linear's `BIL-142`, a branch's `#93`, or
/// `octo/billing#93` from a forge's URL, in lower case. **Only a forge's has a
/// `#`.** The workspace is a URL's, a host for a forge; a branch has none.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Named {
	pub key: String,
	pub source: IssueSource,
	pub workspace_key: String,
}

fn in_branch(branch: &str) -> Vec<Named> {
	let keys = keys_in(branch).into_iter().map(|key| key.to_ascii_uppercase());
	let numbers = numbers_in(branch).into_iter().map(|number| format!("#{number}"));
	let named = |key| Named { key, source: IssueSource::Branch, workspace_key: String::new() };
	keys.chain(numbers).map(named).collect()
}

/// The Linear keys in a branch name: `feat/bil-142-retries` and `ada-bil-142` both
/// name BIL-142. A team, a dash and a number, each a whole part of the name.
fn keys_in(branch: &str) -> Vec<String> {
	let named = |word: &str| {
		let parts: Vec<&str> = word.split('-').collect();
		let pairs = parts.windows(2).map(|pair| pair.join("-"));
		pairs.filter(|key| linear::is_key(key)).collect::<Vec<_>>()
	};
	branch.split(|c: char| !c.is_ascii_alphanumeric() && c != '-').flat_map(named).collect()
}

/// The issue numbers in a branch name: one that **opens a part** of it, so
/// `feat/93-retries`, `93-retries` and `fix/93`, or that follows `issue-` or `gh-`
/// there (ADR-0096). A number is a weak signal, so what reads as a version or a
/// date is not one: anything under `release/`, `2.0`, `2026-12-22`, `2026/12/22`.
fn numbers_in(branch: &str) -> Vec<u32> {
	let branch = branch.to_ascii_lowercase();
	let parts: Vec<&str> = branch.split('/').collect();
	let release = parts.iter().position(|part| matches!(*part, "release" | "releases"));
	let numbered = |at: Option<usize>| {
		at.and_then(|at| parts.get(at)).is_some_and(|part| opening_number(part).is_some())
	};
	let number_of = |(at, part): (usize, &&str)| {
		if let Some(said) = part.strip_prefix("issue-").or_else(|| part.strip_prefix("gh-")) {
			return forge_issues::number(opening_number(said)?.0);
		}
		let (digits, rest) = opening_number(part)?;
		let next = rest.get(1..).and_then(|r| r.split(['-', '_', '.']).next()).unwrap_or_default();
		let dated = !next.is_empty() && next.chars().all(|c| c.is_ascii_digit());
		let released = release.is_some_and(|release| at > release);
		if dated || released || numbered(at.checked_sub(1)) || numbered(Some(at + 1)) {
			return None;
		}
		forge_issues::number(digits)
	};
	parts.iter().enumerate().filter_map(number_of).collect()
}

/// The digits that a part of a branch opens with as a word, and what follows.
fn opening_number(part: &str) -> Option<(&str, &str)> {
	let end = part.find(|c: char| !c.is_ascii_digit()).unwrap_or(part.len());
	let (digits, rest) = part.split_at(end);
	let is_word = !digits.is_empty() && (rest.is_empty() || rest.starts_with(['-', '_']));
	is_word.then_some((digits, rest))
}

/// The issues whose URL is in a prompt. A bare key or number does not count:
/// people mention issues they are not working on.
fn in_prompt(text: &str) -> Vec<Named> {
	let mut named = linear_urls(text);
	named.extend(forge_urls(text));
	named
}

/// The forge issue URLs in a prompt, **of any host and repository**: which are
/// the project's own is known when they are asked about.
fn forge_urls(text: &str) -> Vec<Named> {
	text.match_indices("://")
		.filter_map(|(at, _)| {
			let url = &text[at + "://".len()..];
			let end = url.find(|c: char| !c.is_ascii_alphanumeric() && !"./-_~:%".contains(c));
			let url = url[..end.unwrap_or(url.len())].trim_end_matches(['.', '_', '-', ':']);
			let (host, path, number) = forge_issues::from_url(url)?;
			Some(Named {
				key: format!("{}#{number}", path.to_ascii_lowercase()),
				source: IssueSource::Prompt,
				workspace_key: host,
			})
		})
		.collect()
}

fn linear_urls(text: &str) -> Vec<Named> {
	text.match_indices("linear.app/")
		.filter_map(|(at, _)| {
			let url = &text[at..];
			let end = url.find(|c: char| !c.is_ascii_alphanumeric() && !"./-_".contains(c));
			// What ends a sentence, or emphasis, does not end a URL.
			let url = url[..end.unwrap_or(url.len())].trim_end_matches(['.', '_', '-']);
			let Reference { key, workspace } = linear::reference(url)?;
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
	// Typed while Claude was working, and kept in a shape of its own.
	let queued = event.extra.get("attachment").filter(|a| a["type"] == "queued_command");
	let content = match (queued, &event.message) {
		(Some(queued), _) => &queued["prompt"],
		(None, Some(message)) if message.role == "user" => &message.content,
		_ => return None,
	};
	let field = |name: &str| queued.and_then(|q| q.get(name)).or_else(|| event.extra.get(name));
	let set = |name: &str| field(name).and_then(|v| v.as_bool()).unwrap_or(false);
	if set("isMeta") || set("isCompactSummary") || set("isSidechain") {
		return None;
	}
	// Newer transcripts say who sent it.
	let sender = field("origin").and_then(|o| o.get("kind")).and_then(|k| k.as_str());
	if sender.is_some_and(|kind| kind != "human") {
		return None;
	}
	// Block by block: what an agent injects shares a message with what was typed.
	let blocks = content.as_array().map_or(std::slice::from_ref(content), Vec::as_slice);
	let typed: Vec<String> = blocks
		.iter()
		.map(|block| match block {
			Value::String(_) => flatten_message_text(block),
			_ => flatten_message_text(&Value::Array(vec![block.clone()])),
		})
		.filter_map(|text| title_display(&text))
		.filter(|text| !is_injected(text))
		.collect();
	(!typed.is_empty()).then(|| typed.join("\n"))
}

/// Whether a block is the agent's own, once `title_display` has taken out what it
/// knows: it opens with a bare tag (`<bash-stdout>`, `<user_shell_command>`,
/// `<task-notification>`), or is the AGENTS.md Codex sends as a user turn. The tag
/// is any tag, because both agents add new ones.
fn is_injected(text: &str) -> bool {
	let tag = text.strip_prefix('<').and_then(|rest| rest.split_once('>')).map(|(tag, _)| tag);
	let is_name = |tag: &str| {
		!tag.is_empty() && tag.chars().all(|c| c.is_ascii_alphanumeric() || "_-".contains(c))
	};
	tag.is_some_and(is_name) || text.starts_with("# AGENTS.md instructions")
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
///
/// The filesystem and Git are asked with no hold on the database.
pub fn remember_worktree(db: &Db, session_id: &str, now: i64) -> AppResult<()> {
	let Some(at) = db.read(|conn| sessions::worktree_signals(conn, session_id))? else {
		return Ok(());
	};
	let at = at.resolved();
	let worktrees = git::worktrees(&at.project_path).unwrap_or_default();
	let Some(branch) = working_in(&worktrees, &at).and_then(|w| w.branch.as_deref()) else {
		return Ok(());
	};
	let named: HashMap<Named, i64> =
		in_branch(branch).into_iter().map(|named| (named, now)).collect();
	if named.is_empty() {
		return Ok(());
	}
	db.with_mut(|conn| {
		let tx = conn.transaction()?;
		remember(&tx, session_id, &named)?;
		tx.commit()?;
		Ok(())
	})
}

/// Match Git and agent spellings of paths that are already resolved, unless they
/// name nothing any more or are on a WSL share (F21, F34, ADR-0098). Native Windows
/// paths accept either separator, in any case. WSL runs on the Linux host.
fn comparison_path(path: &str) -> Cow<'_, Path> {
	#[cfg(windows)]
	{
		Cow::Owned(path.to_lowercase().into())
	}
	#[cfg(not(windows))]
	{
		Cow::Borrowed(Path::new(path))
	}
}

/// The linked worktree a session works in, by the panel's own order (F21). A
/// checkout somebody chose settles it, **the main one included**. Without one, the
/// latest path its tools named in a linked worktree, then its last directory.
fn working_in<'a>(worktrees: &'a [GitWorktree], at: &WorktreeSignals) -> Option<&'a GitWorktree> {
	let there = || worktrees.iter().filter(|w| w.exists);
	let chosen = at
		.chosen
		.as_deref()
		.map(comparison_path)
		.and_then(|path| there().find(|w| comparison_path(&w.path) == path));
	if let Some(chosen) = chosen {
		return Some(chosen).filter(|w| !w.is_main);
	}
	let linked = |dir: &String| {
		let path = comparison_path(dir);
		let holds = |w: &&GitWorktree| path.starts_with(comparison_path(&w.path));
		there().filter(holds).max_by_key(|w| w.path.len()).filter(|w| !w.is_main)
	};
	at.touched.iter().rev().chain(&at.last_cwd).find_map(linked)
}

/// One key of one session, to ask about.
#[derive(Debug, Clone)]
pub struct Pending {
	pub session_id: String,
	pub named: Named,
	pub seen_at: i64,
}

/// Who is asked about keys, and so which of them are its to answer for.
pub struct Asking {
	tracker: Tracker,
	workspace_id: String,
	/// What its URLs say, in lower case: `acme`, or a forge's host.
	workspace_key: String,
	/// `octo/billing`, in lower case. Empty for Linear.
	repository: String,
	/// What `asked_in` keeps. On a forge it is the repository, because `#93` is a
	/// different issue in another one.
	pub asker: String,
}

impl Asking {
	pub fn linear(workspace: &Identity) -> Self {
		Self {
			tracker: Tracker::Linear,
			workspace_id: workspace.workspace_id.clone(),
			workspace_key: workspace.workspace_key.to_ascii_lowercase(),
			repository: String::new(),
			asker: workspace.workspace_id.clone(),
		}
	}

	pub fn forge(repository: &Repository) -> Self {
		let path = repository.path.to_ascii_lowercase();
		Self {
			tracker: repository.tracker,
			workspace_id: repository.host.clone(),
			workspace_key: repository.host.clone(),
			asker: format!("{}/{path}", repository.host),
			repository: path,
		}
	}
}

/// The keys in scope that this tracker has not answered for, the latest first.
/// With `again`, also the ones it said are not issues, after those: the refresh
/// button may be pressed because one now is.
pub fn pending(
	conn: &Connection,
	scope: &IssueScope,
	asking: &Asking,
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
	// Which keys are its own, and the issue one of them names. A URL of another
	// repository is not: a prompt that points at an upstream bug is not about it.
	let (is_own, names_it) = match asking.tracker {
		Tracker::Linear => {
			("?5 = '' AND instr(k.key, '#') = 0 AND k.workspace_key IN ('', ?2)", "i.key = k.key")
		}
		Tracker::GitHub | Tracker::GitLab => (
			"((k.workspace_key = '' AND k.key LIKE '#%')
			  OR (k.workspace_key = ?2 AND substr(k.key, 1, instr(k.key, '#') - 1) = ?5))",
			"lower(i.key) = ?5 || substr(k.key, instr(k.key, '#'))",
		),
	};
	let sql = format!(
		"SELECT k.session_id, k.key, k.source, k.workspace_key, k.seen_at FROM session_issue_keys k
		 WHERE {in_scope} AND {is_own}
		   AND (k.asked_in IS NOT ?3 OR (?4 AND NOT EXISTS (
		     SELECT 1 FROM session_issues l JOIN issues i USING (tracker, workspace_id, issue_id)
		     WHERE l.session_id = k.session_id AND l.tracker = ?6 AND l.workspace_id = ?7
		       AND {names_it})))
		 ORDER BY k.asked_in IS ?3, k.seen_at DESC, k.source DESC"
	);
	let rows: Vec<Pending> = conn
		.prepare(&sql)?
		.query_map(
			params![
				id,
				asking.workspace_key,
				asking.asker,
				again,
				asking.repository,
				asking.tracker.as_str(),
				asking.workspace_id
			],
			|row| {
				Ok(Pending {
					session_id: row.get(0)?,
					named: Named {
						key: row.get(1)?,
						source: IssueSource::parse(&row.get::<_, String>(2)?),
						workspace_key: row.get(3)?,
					},
					seen_at: row.get(4)?,
				})
			},
		)?
		.collect::<rusqlite::Result<_>>()?;
	// By key and not by row: a hundred sessions on `node-20` are one question.
	let mut keys: HashSet<String> = HashSet::new();
	let asked = |p: &Pending| {
		keys.contains(&p.named.key) || (keys.len() < MAX_ASKED && keys.insert(p.named.key.clone()))
	};
	Ok(rows.into_iter().filter(asked).collect())
}

/// Link the keys that turned out to be issues, and note that `asker` answered for
/// all of them. `found` is by the key that was asked about.
pub fn settle(
	conn: &mut Connection,
	asker: &str,
	asked: &[Pending],
	found: &HashMap<String, Issue>,
) -> AppResult<()> {
	let tx = conn.transaction()?;
	// The oldest first: what named an issue first is what the card says linked it.
	for Pending { session_id, named, seen_at } in asked.iter().rev() {
		// No row is a session deleted, or given its agent's id, while the tracker answered.
		let still_here = tx.execute(
			"UPDATE session_issue_keys SET asked_in = ?5
			 WHERE session_id = ?1 AND key = ?2 AND source = ?3 AND workspace_key = ?4",
			params![session_id, named.key, named.source.as_str(), named.workspace_key, asker],
		)? > 0;
		if let Some(issue) = found.get(&named.key).filter(|_| still_here) {
			issues::link_in(&tx, session_id, issue, named.source, *seen_at)?;
		}
	}
	tx.commit()?;
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn worktree_signals_follow_the_hosts_path_rules() {
		let checkout = |path: &str, is_main| GitWorktree {
			path: path.to_owned(),
			name: None,
			branch: None,
			head: None,
			is_main,
			locked: false,
			prunable: false,
			exists: true,
		};
		let (main, linked, agent, chosen) = if cfg!(windows) {
			(r"C:\Work\Main", r"C:\Work\Feature", "c:/work/FEATURE", "c:/work/main/")
		} else {
			("/work/Main", "/work/Feature", "/work/Feature", "/work/Main")
		};
		let trees = [checkout(main, true), checkout(linked, false)];
		let mut at = WorktreeSignals {
			project_path: main.into(),
			chosen: None,
			touched: vec![format!("{agent}-old/src")],
			last_cwd: None,
		};
		if cfg!(unix) {
			at.touched.push("/work/feature/src".into());
		}
		assert!(working_in(&trees, &at).is_none());
		at.last_cwd = Some(format!("{agent}/src"));
		assert_eq!(working_in(&trees, &at).map(|w| w.path.as_str()), Some(linked));
		at.last_cwd = None;
		at.touched.push(format!("{agent}/file"));
		assert!(working_in(&trees, &at).is_some());
		at.chosen = Some(chosen.into());
		assert!(working_in(&trees, &at).is_none(), "an explicit main checkout wins");
		at.chosen = Some(agent.into());
		assert!(working_in(&trees, &at).is_some());
	}

	fn keys(named: Vec<Named>) -> Vec<String> {
		named.into_iter().map(|n| n.key).collect()
	}

	#[test]
	fn a_branch_names_a_key_whatever_surrounds_it() {
		let keys_of = |branch: &str| -> Vec<String> {
			keys(in_branch(branch)).into_iter().filter(|key| !key.contains('#')).collect()
		};
		assert_eq!(keys_of("feat/bil-142-stripe-retries"), ["BIL-142"]);
		assert_eq!(keys_of("ada/BIL-142"), ["BIL-142"]);
		assert_eq!(keys_of("ada-bil-142"), ["BIL-142"]);
		assert_eq!(keys_of("bil-142_pay-9"), ["BIL-142", "PAY-9"]);
		// The shape is all this checks. Linear says there is no team UTF.
		assert_eq!(keys_of("fix/utf-8-names"), ["UTF-8"]);
		for none in ["main", "", "HEAD", "feat/93-linear", "bil-142b", "v2.0-3", "release/2026-12"]
		{
			assert_eq!(keys_of(none), [""; 0], "{none}");
		}
	}

	#[test]
	fn a_number_counts_where_it_opens_a_part_of_the_branch() {
		for (branch, number) in [
			("feat/93-linear-issues", 93),
			("93-linear-issues", 93),
			("fix/93", 93),
			("ada/fix/93_retries", 93),
			("issue-93", 93),
			("release/issue-93", 93),
			("2fa/93-retries", 93),
			("GH-93-retries", 93),
			// What an agent that answers an issue calls its branch.
			("claude/issue-93-20261222-1405", 93),
		] {
			assert_eq!(numbers_in(branch), [number], "{branch}");
			assert_eq!(keys(in_branch(branch)).last(), Some(&format!("#{number}")), "{branch}");
		}
		for none in [
			"main",
			"",
			"release/2026-12",
			"release/93",
			"Release/93",
			"release/2026/12",
			"releases/v2/3-notes",
			"2026/12/22-notes",
			"notes/2026/12",
			"2026-12-22-notes",
			"v2.0-3",
			"2.0",
			"utf-8",
			"feat/3d-viewer",
			"feat/bil-142",
			"fix/0",
			"fix/093",
			"fix/12345678901",
			"é/ü",
		] {
			assert_eq!(numbers_in(none), [0; 0], "{none}");
		}
	}

	#[test]
	fn a_prompt_names_a_forges_issue_urls_wherever_they_point() {
		let text = "Fix https://github.com/Octo/Billing/issues/93#issuecomment-1, see \
			(https://GitLab.corp:8443/team/sub/svc/-/issues/7?x=1) and \
			**https://gitlab.com/octo/billing/-/work_items/8**. Not octo/billing#1, \
			https://github.com/octo/billing/pull/2, https://github.com/octo/billing/issues or \
			https://github.com/octo/billing/issues/new.";
		let named: Vec<(String, String)> =
			in_prompt(text).into_iter().map(|n| (n.workspace_key, n.key)).collect();
		let expected = [
			("github.com", "octo/billing#93"),
			("gitlab.corp", "team/sub/svc#7"),
			("gitlab.com", "octo/billing#8"),
		];
		assert_eq!(named, expected.map(|(host, key)| (host.to_owned(), key.to_owned())));
	}

	#[test]
	fn a_prompt_names_only_the_urls_in_it() {
		let text = "Fix https://linear.app/Acme/issue/bil-142/stripe-retries?x=1, see \
			(linear.app/acme/issue/BIL-7), _linear.app/acme/issue/BIL-8_ and \
			linear.app/acme/issue/BIL-9. Not BIL-1, linear.app/acme/project/BIL-3 or linear.app/.";
		let named = in_prompt(text);
		assert_eq!(named[0].workspace_key, "acme");
		assert_eq!(keys(named), ["BIL-142", "BIL-7", "BIL-8", "BIL-9"]);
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
		for injected in [
			"<task-notification>URL</task-notification>",
			"<bash-stdout>URL</bash-stdout><bash-stderr></bash-stderr>",
			"<system-reminder>URL</system-reminder>ok",
			"<user_shell_command>gh pr view URL</user_shell_command>",
			"<skill>URL</skill>",
			"# AGENTS.md instructions\n\n<INSTRUCTIONS>URL</INSTRUCTIONS>",
		] {
			assert_eq!(turn("", injected.replace("URL", url)), [""; 0], "{injected}");
		}
		assert_eq!(turn("", format!("<bash-input>open {url}</bash-input>")), ["BIL-142"]);
	}

	#[test]
	fn each_block_of_a_message_is_judged_by_itself() {
		let url = |key: &str| format!("https://linear.app/acme/issue/{key}");
		let block = |text: String| serde_json::json!({ "type": "text", "text": text });
		let event = serde_json::from_value(serde_json::json!({
			"type": "user",
			"message": { "role": "user", "content": [
				block("<environment_context>x</environment_context>".into()),
				block(format!("<skill>{}</skill>", url("BIL-1"))),
				block(format!("Do {}", url("BIL-2"))),
			]},
		}));
		assert_eq!(keys(named_by(&event.expect("event"))), ["BIL-2"]);
	}

	/// A prompt typed while Claude works is not a `user` line.
	#[test]
	fn a_queued_prompt_counts_when_a_human_queued_it() {
		let queued = |kind: &str| {
			let event = serde_json::from_value(serde_json::json!({
				"type": "attachment",
				"attachment": {
					"type": "queued_command", "commandMode": "prompt", "origin": { "kind": kind },
					"prompt": "Also https://linear.app/acme/issue/BIL-7",
				},
			}));
			keys(named_by(&event.expect("event")))
		};
		assert_eq!(queued("human"), ["BIL-7"]);
		assert_eq!(queued("task-notification"), [""; 0]);
		assert_eq!(queued("peer"), [""; 0]);
	}
}
