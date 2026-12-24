//! The issues linked to a session: the rows (F34). Which tracker a project uses
//! is [`super::trackers`]', and asking one is [`super::linear`]'s or
//! [`super::forge_issues`]'.
//!
//! **A link is factorai's own fact and the issue is a copy.** So a link outlives
//! an offline network and an issue its tracker no longer has, and one issue
//! linked to ten sessions is described once.
//!
//! Only one tracker's links are read at a time, and of Linear's only the connected
//! workspace's. The others stay, and come back with their tracker or workspace.

use std::sync::Arc;

use rusqlite::{params, Connection, Row, Transaction};

use crate::error::AppResult;
use crate::models::{
	Issue, IssueLink, IssueScope, IssueSource, IssueStateKind, LinkedIssue, Tracker,
};
use crate::services::linear;

/// The id a session has when asked, or `None` once its terminal is gone.
pub type SessionNow = Arc<dyn Fn() -> Option<String> + Send + Sync>;

/// What became of an agent's `linkIssue` (F34), or of its `linkPullRequest` (F33).
#[derive(Debug, PartialEq, Eq)]
pub enum AgentLink<T = Issue> {
	Linked(T),
	Already(T),
	/// The human unlinked it, and that holds.
	Dismissed(T),
	/// No link, and why, for the agent to read.
	Refused(String),
}

impl<T> AgentLink<T> {
	pub fn map<U>(self, to: impl FnOnce(T) -> U) -> AgentLink<U> {
		match self {
			AgentLink::Linked(it) => AgentLink::Linked(to(it)),
			AgentLink::Already(it) => AgentLink::Already(to(it)),
			AgentLink::Dismissed(it) => AgentLink::Dismissed(to(it)),
			AgentLink::Refused(why) => AgentLink::Refused(why),
		}
	}
}

/// Whether the human unlinked this issue from this session.
fn is_dismissed(conn: &Connection, session_id: &str, issue: &Issue) -> AppResult<bool> {
	Ok(conn.query_row(
		"SELECT EXISTS (SELECT 1 FROM session_issues
		   WHERE session_id = ?1 AND tracker = ?2 AND workspace_id = ?3 AND issue_id = ?4
		     AND dismissed_at IS NOT NULL)",
		params![session_id, issue.tracker.as_str(), issue.workspace_id, issue.id],
		|row| row.get(0),
	)?)
}

/// How much of a description a card shows.
const EXCERPT_CHARS: usize = 280;

/// The start of a description that is one line of plain text already.
pub fn shorten(line: &str) -> String {
	match line.char_indices().nth(EXCERPT_CHARS) {
		Some((end, _)) => format!("{}…", line[..end].trim_end()),
		None => line.to_owned(),
	}
}

/// Keep what a tracker last said about an issue.
pub fn store(conn: &Connection, issue: &Issue) -> AppResult<()> {
	conn.execute(
		"INSERT INTO issues (tracker, workspace_id, issue_id, key, title, url, state_name,
		   state_kind, priority, labels, assignee, assigned_to_me, excerpt, fetched_at, missing)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
		 ON CONFLICT(tracker, workspace_id, issue_id) DO UPDATE SET
		   key = excluded.key, title = excluded.title, url = excluded.url,
		   state_name = excluded.state_name, state_kind = excluded.state_kind,
		   priority = excluded.priority, labels = excluded.labels, assignee = excluded.assignee,
		   assigned_to_me = excluded.assigned_to_me, excerpt = excluded.excerpt,
		   fetched_at = excluded.fetched_at, missing = excluded.missing
		 WHERE excluded.fetched_at >= issues.fetched_at",
		params![
			issue.tracker.as_str(),
			issue.workspace_id,
			issue.id,
			issue.key,
			issue.title,
			issue.url,
			issue.state_name,
			issue.state_kind.as_str(),
			issue.priority,
			serde_json::to_string(&issue.labels).unwrap_or_else(|_| "[]".into()),
			issue.assignee,
			issue.assigned_to_me,
			issue.excerpt,
			issue.fetched_at,
			issue.missing,
		],
	)?;
	Ok(())
}

/// Link an issue to a session. Returns whether that changed anything.
///
/// **By hand is the only way back from an unlink by hand.** The others leave a
/// row that is there alone, dismissed or not, so the first way it was linked is
/// the one the card names.
pub fn link(
	conn: &mut Connection,
	session_id: &str,
	issue: &Issue,
	source: IssueSource,
	now: i64,
) -> AppResult<bool> {
	let tx = conn.transaction()?;
	let changed = link_in(&tx, session_id, issue, source, now)?;
	tx.commit()?;
	Ok(changed)
}

/// [`link`], for a caller with a transaction of its own.
pub fn link_in(
	tx: &Transaction<'_>,
	session_id: &str,
	issue: &Issue,
	source: IssueSource,
	now: i64,
) -> AppResult<bool> {
	store(tx, issue)?;
	let on_conflict = match source {
		IssueSource::Hand => {
			"DO UPDATE SET source = excluded.source, linked_at = excluded.linked_at,
			   dismissed_at = NULL WHERE dismissed_at IS NOT NULL"
		}
		_ => "DO NOTHING",
	};
	let changed = tx.execute(
		&format!(
			"INSERT INTO session_issues
			   (session_id, tracker, workspace_id, issue_id, source, linked_at)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
			 ON CONFLICT(session_id, tracker, workspace_id, issue_id) {on_conflict}"
		),
		params![
			session_id,
			issue.tracker.as_str(),
			issue.workspace_id,
			issue.id,
			source.as_str(),
			now
		],
	)?;
	Ok(changed > 0)
}

/// Link the issue an agent named, and say what came of it. `session` is the id its
/// session has now, or `None` when it has ended.
pub fn link_named(
	conn: &mut Connection,
	session: Option<String>,
	issue: Issue,
	now: i64,
) -> AppResult<AgentLink> {
	let Some(id) = session else {
		return Ok(AgentLink::Refused("This session has ended.".into()));
	};
	if link(conn, &id, &issue, IssueSource::Agent, now)? {
		return Ok(AgentLink::Linked(issue));
	}
	Ok(if is_dismissed(conn, &id, &issue)? {
		AgentLink::Dismissed(issue)
	} else {
		AgentLink::Already(issue)
	})
}

/// Unlink by hand. The row stays, dismissed.
pub fn unlink(
	conn: &Connection,
	session_id: &str,
	tracker: Tracker,
	workspace_id: &str,
	issue_id: &str,
	now: i64,
) -> AppResult<()> {
	conn.execute(
		"UPDATE session_issues SET dismissed_at = ?5
		 WHERE session_id = ?1 AND tracker = ?2 AND workspace_id = ?3 AND issue_id = ?4
		   AND dismissed_at IS NULL",
		params![session_id, tracker.as_str(), workspace_id, issue_id, now],
	)?;
	Ok(())
}

/// The links in scope that hold. `?1` is the tracker, `?2` the workspace or NULL
/// for any, `?3` the session or the project.
fn in_scope(scope: &IssueScope) -> (&'static str, &str) {
	match scope {
		IssueScope::Session(id) => (
			"FROM session_issues l
			 JOIN issues i USING (tracker, workspace_id, issue_id)
			 LEFT JOIN sessions s ON s.id = l.session_id
			 WHERE l.tracker = ?1 AND (?2 IS NULL OR l.workspace_id = ?2) AND l.dismissed_at IS NULL
			   AND l.session_id = ?3",
			id,
		),
		IssueScope::Project(id) => (
			"FROM session_issues l
			 JOIN issues i USING (tracker, workspace_id, issue_id)
			 JOIN sessions s ON s.id = l.session_id
			 JOIN discovered_projects d ON d.id = s.discovered_id
			 WHERE l.tracker = ?1 AND (?2 IS NULL OR l.workspace_id = ?2) AND l.dismissed_at IS NULL
			   AND d.project_id = ?3",
			id,
		),
	}
}

/// What is linked in one tracker, latest link first, without asking anyone. Of
/// Linear's, only the connected workspace's.
pub fn linked(
	conn: &Connection,
	tracker: Tracker,
	scope: &IssueScope,
) -> AppResult<Vec<LinkedIssue>> {
	let workspace = match tracker {
		Tracker::Linear => match linear::stored(conn)? {
			Some(connection) => Some(connection.identity.workspace_id),
			None => return Ok(Vec::new()),
		},
		Tracker::GitHub | Tracker::GitLab => None,
	};
	let (from, id) = in_scope(scope);
	let sql = format!(
		"SELECT i.workspace_id, i.issue_id, i.key, i.title, i.url, i.state_name, i.state_kind,
		   i.priority, i.assignee, i.assigned_to_me, i.excerpt, i.fetched_at, i.missing, i.labels,
		   l.session_id, COALESCE(s.title, ''), l.source, l.linked_at
		 {from} ORDER BY l.linked_at DESC, i.key"
	);
	let mut stmt = conn.prepare(&sql)?;
	let rows = stmt.query_map(params![tracker.as_str(), workspace, id], |row| {
		Ok((issue_from_row(tracker, row)?, link_from_row(row)?))
	})?;
	let mut found: Vec<LinkedIssue> = Vec::new();
	for row in rows {
		let (issue, link) = row?;
		let same = |l: &&mut LinkedIssue| {
			l.issue.id == issue.id && l.issue.workspace_id == issue.workspace_id
		};
		match found.iter_mut().find(same) {
			Some(linked) => linked.links.push(link),
			None => found.push(LinkedIssue { issue, links: vec![link] }),
		}
	}
	Ok(found)
}

fn issue_from_row(tracker: Tracker, row: &Row<'_>) -> rusqlite::Result<Issue> {
	Ok(Issue {
		tracker,
		workspace_id: row.get(0)?,
		id: row.get(1)?,
		key: row.get(2)?,
		title: row.get(3)?,
		url: row.get(4)?,
		state_name: row.get(5)?,
		state_kind: IssueStateKind::parse(&row.get::<_, String>(6)?),
		priority: row.get(7)?,
		assignee: row.get(8)?,
		assigned_to_me: row.get(9)?,
		excerpt: row.get(10)?,
		fetched_at: row.get(11)?,
		missing: row.get(12)?,
		labels: serde_json::from_str(&row.get::<_, String>(13)?).unwrap_or_default(),
	})
}

fn link_from_row(row: &Row<'_>) -> rusqlite::Result<IssueLink> {
	Ok(IssueLink {
		session_id: row.get(14)?,
		session_title: row.get(15)?,
		source: IssueSource::parse(&row.get::<_, String>(16)?),
		linked_at: row.get(17)?,
	})
}

/// The ids of what is linked, for the one request that refreshes them. **Open ones
/// first**, so what `most` leaves out is old and settled.
pub fn linked_ids(
	conn: &Connection,
	tracker: Tracker,
	workspace_id: &str,
	scope: &IssueScope,
	most: usize,
) -> AppResult<Vec<String>> {
	let (from, id) = in_scope(scope);
	let sql = format!(
		"SELECT i.issue_id {from} GROUP BY i.issue_id
		 ORDER BY MAX(i.state_kind IN ('completed', 'canceled', 'duplicate')), MAX(l.linked_at) DESC
		 LIMIT {most}"
	);
	let ids = conn
		.prepare(&sql)?
		.query_map(params![tracker.as_str(), workspace_id, id], |row| row.get(0))?
		.collect::<rusqlite::Result<_>>()?;
	Ok(ids)
}

/// Keep a refresh's answer: what the tracker described, and which of the ids it
/// was asked for it no longer has.
pub fn store_refresh(
	conn: &mut Connection,
	tracker: Tracker,
	workspace_id: &str,
	asked: &[String],
	found: &[Issue],
) -> AppResult<()> {
	let tx = conn.transaction()?;
	for issue in found {
		store(&tx, issue)?;
	}
	for id in asked.iter().filter(|id| !found.iter().any(|issue| &issue.id == *id)) {
		tx.execute(
			"UPDATE issues SET missing = 1
			 WHERE tracker = ?1 AND workspace_id = ?2 AND issue_id = ?3",
			params![tracker.as_str(), workspace_id, id],
		)?;
	}
	tx.commit()?;
	Ok(())
}

/// A session took its agent's id (F30, ADR-0062), so its links follow it.
pub fn adopt(conn: &Connection, from: &str, to: &str) -> AppResult<()> {
	for table in ["session_issues", "session_issue_keys"] {
		conn.execute(
			&format!("UPDATE OR IGNORE {table} SET session_id = ?2 WHERE session_id = ?1"),
			[from, to],
		)?;
		conn.execute(&format!("DELETE FROM {table} WHERE session_id = ?1"), [from])?;
	}
	Ok(())
}

/// Forget a deleted session's links, dismissed ones included, and the issues
/// nothing links any more. Called wherever a session's rows are dropped.
pub fn forget_session(tx: &Transaction<'_>, session_id: &str) -> rusqlite::Result<()> {
	tx.execute("DELETE FROM session_issue_keys WHERE session_id = ?1", [session_id])?;
	let links = tx.execute("DELETE FROM session_issues WHERE session_id = ?1", [session_id])?;
	if links > 0 {
		tx.execute(
			"DELETE FROM issues WHERE NOT EXISTS (
			   SELECT 1 FROM session_issues l
			   WHERE l.tracker = issues.tracker AND l.workspace_id = issues.workspace_id
			     AND l.issue_id = issues.issue_id)",
			[],
		)?;
	}
	Ok(())
}

/// The start of a Markdown description as one line of plain text: enough to
/// recognise the issue by, not a rendering of it.
pub fn excerpt(markdown: &str) -> String {
	let mut words = Vec::new();
	for line in unlinked(&uncommented(markdown)).lines() {
		let mut line = line.trim_start();
		// A heading, a quote or a list item: its mark, then a space.
		if let Some((mark, rest)) = line.split_once(' ') {
			let numbered = mark.strip_suffix('.').is_some_and(|n| n.parse::<u32>().is_ok());
			if numbered
				|| matches!(mark, ">" | "-" | "*" | "+")
				|| mark.trim_matches('#').is_empty()
			{
				line = rest;
			}
		}
		let plain = line.replace("**", "").replace('`', "");
		words.extend(plain.split_whitespace().map(str::to_owned));
	}
	shorten(&words.join(" "))
}

/// Markdown without its HTML comments: a template's advice to whoever files the
/// issue. One that never closes hides the rest, as it does when rendered.
fn uncommented(markdown: &str) -> String {
	let mut out = String::with_capacity(markdown.len());
	let mut rest = markdown;
	while let Some((before, comment)) = rest.split_once("<!--") {
		out.push_str(before);
		rest = comment.split_once("-->").map_or("", |(_, after)| after);
	}
	out.push_str(rest);
	out
}

/// Markdown with each `[text](url)` as its text and each `![alt](url)` gone.
fn unlinked(markdown: &str) -> String {
	let mut out = String::with_capacity(markdown.len());
	let mut rest = markdown;
	while let Some(open) = rest.find('[') {
		let (before, from) = rest.split_at(open);
		let link = from.split_once("](").and_then(|(text, after)| {
			let (_url, after) = after.split_once(')')?;
			let text = &text[1..];
			(!text.contains(['[', '\n'])).then_some((text, after))
		});
		match (link, before.strip_suffix('!')) {
			(Some((_alt, after)), Some(before)) => {
				out.push_str(before);
				rest = after;
			}
			(Some((text, after)), None) => {
				out.push_str(before);
				out.push_str(text);
				rest = after;
			}
			(None, _) => {
				out.push_str(before);
				out.push('[');
				rest = &from[1..];
			}
		}
	}
	out.push_str(rest);
	out
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_long_description_is_cut_between_characters() {
		let long = shorten(&"é".repeat(500));
		assert_eq!(long.chars().count(), EXCERPT_CHARS + 1);
		assert!(long.ends_with('…'));
		assert_eq!(shorten("short"), "short");
	}

	#[test]
	fn an_excerpt_is_plain_text_on_one_line() {
		let markdown = "## Steps\n\n1. Open **Billing**\n- see [the `total`](https://x.test)\n\n\
			![shot](https://x.test/a.png) [ ] left [as is]\n> off by a cent";
		assert_eq!(
			excerpt(markdown),
			"Steps Open Billing see the total [ ] left [as is] off by a cent"
		);
		assert_eq!(excerpt(""), "");
		let template = "<!--- Please read\nthis --->\nIt <!-- a --> broke\n<!-- never closed";
		assert_eq!(excerpt(template), "It broke");
	}
}
