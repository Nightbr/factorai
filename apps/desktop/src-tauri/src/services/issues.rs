//! The issues linked to a session: the rows, and which tracker a project uses
//! (F34). Asking Linear is [`super::linear`]'s.
//!
//! **A link is factorai's own fact and the issue is a copy.** So a link outlives
//! an offline network and an issue Linear no longer has, and one issue linked to
//! ten sessions is described once.
//!
//! Only the connected workspace's links are ever read. The others stay, and come
//! back with their workspace.

use rusqlite::{params, Connection, OptionalExtension as _, Row, Transaction};

use crate::error::AppResult;
use crate::models::{
	Issue, IssueLink, IssueScope, IssueSource, IssueStateKind, LinkedIssue, SettingKey,
	TrackerChoice,
};
use crate::services::{linear, settings};

const TRACKER: &str = "linear";

/// The most issues one refresh asks for: Linear's own limit for a page. Open
/// ones first, so what falls off is old and settled.
const MAX_REFRESHED: i64 = 250;

/// The tracker of a project that chose none: the setting, or Linear once it is
/// connected. Derived rather than written on connecting, so that disconnecting
/// undoes it and an explicit choice is never overwritten.
pub fn default_tracker(conn: &Connection) -> AppResult<TrackerChoice> {
	let chosen = settings::get(conn, SettingKey::IssuesDefaultTracker)?;
	if let Some(choice) = chosen.as_deref().and_then(TrackerChoice::parse) {
		return Ok(choice);
	}
	Ok(match linear::stored(conn)? {
		Some(_) => TrackerChoice::Linear,
		None => TrackerChoice::None,
	})
}

/// The tracker a project uses: its own choice, or the app's default.
pub fn tracker_of(conn: &Connection, project_id: &str) -> AppResult<TrackerChoice> {
	let sql = "SELECT tracker FROM project_trackers WHERE project_id = ?1";
	let own: Option<String> = conn.query_row(sql, [project_id], |row| row.get(0)).optional()?;
	match own.as_deref().and_then(TrackerChoice::parse) {
		Some(own) => Ok(own),
		None => default_tracker(conn),
	}
}

/// Whether the human unlinked this issue from this session.
pub fn is_dismissed(conn: &Connection, session_id: &str, issue: &Issue) -> AppResult<bool> {
	Ok(conn.query_row(
		"SELECT EXISTS (SELECT 1 FROM session_issues
		   WHERE session_id = ?1 AND tracker = ?2 AND workspace_id = ?3 AND issue_id = ?4
		     AND dismissed_at IS NOT NULL)",
		params![session_id, TRACKER, issue.workspace_id, issue.id],
		|row| row.get(0),
	)?)
}

/// A project's own choice, or `None` for the app's default.
pub fn set_project_tracker(
	conn: &Connection,
	project_id: &str,
	tracker: Option<TrackerChoice>,
) -> AppResult<()> {
	match tracker {
		Some(tracker) => conn.execute(
			"INSERT INTO project_trackers(project_id, tracker) VALUES (?1, ?2)
			 ON CONFLICT(project_id) DO UPDATE SET tracker = excluded.tracker",
			[project_id, tracker.as_str()],
		)?,
		None => conn.execute("DELETE FROM project_trackers WHERE project_id = ?1", [project_id])?,
	};
	Ok(())
}

/// Keep what a tracker last said about an issue.
pub fn store(conn: &Connection, issue: &Issue) -> AppResult<()> {
	conn.execute(
		"INSERT INTO issues (tracker, workspace_id, issue_id, key, title, url, state_name,
		   state_kind, priority, assignee, assigned_to_me, excerpt, fetched_at, missing)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
		 ON CONFLICT(tracker, workspace_id, issue_id) DO UPDATE SET
		   key = excluded.key, title = excluded.title, url = excluded.url,
		   state_name = excluded.state_name, state_kind = excluded.state_kind,
		   priority = excluded.priority, assignee = excluded.assignee,
		   assigned_to_me = excluded.assigned_to_me, excerpt = excluded.excerpt,
		   fetched_at = excluded.fetched_at, missing = excluded.missing
		 WHERE excluded.fetched_at >= issues.fetched_at",
		params![
			TRACKER,
			issue.workspace_id,
			issue.id,
			issue.key,
			issue.title,
			issue.url,
			issue.state_name,
			issue.state_kind.as_str(),
			issue.priority,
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
		params![session_id, TRACKER, issue.workspace_id, issue.id, source.as_str(), now],
	)?;
	Ok(changed > 0)
}

/// Unlink by hand. The row stays, dismissed.
pub fn unlink(
	conn: &Connection,
	session_id: &str,
	workspace_id: &str,
	issue_id: &str,
	now: i64,
) -> AppResult<()> {
	conn.execute(
		"UPDATE session_issues SET dismissed_at = ?5
		 WHERE session_id = ?1 AND tracker = ?2 AND workspace_id = ?3 AND issue_id = ?4
		   AND dismissed_at IS NULL",
		params![session_id, TRACKER, workspace_id, issue_id, now],
	)?;
	Ok(())
}

/// The links in scope that hold, in the connected workspace. `?1` is the
/// tracker, `?2` the workspace, `?3` the session or the project.
fn in_scope(scope: &IssueScope) -> (&'static str, &str) {
	match scope {
		IssueScope::Session(id) => (
			"FROM session_issues l
			 JOIN issues i USING (tracker, workspace_id, issue_id)
			 LEFT JOIN sessions s ON s.id = l.session_id
			 WHERE l.tracker = ?1 AND l.workspace_id = ?2 AND l.dismissed_at IS NULL
			   AND l.session_id = ?3",
			id,
		),
		IssueScope::Project(id) => (
			"FROM session_issues l
			 JOIN issues i USING (tracker, workspace_id, issue_id)
			 JOIN sessions s ON s.id = l.session_id
			 JOIN discovered_projects d ON d.id = s.discovered_id
			 WHERE l.tracker = ?1 AND l.workspace_id = ?2 AND l.dismissed_at IS NULL
			   AND d.project_id = ?3",
			id,
		),
	}
}

/// What is linked, latest link first, without asking anyone. Empty with no
/// connection.
pub fn linked(conn: &Connection, scope: &IssueScope) -> AppResult<Vec<LinkedIssue>> {
	let Some(connection) = linear::stored(conn)? else { return Ok(Vec::new()) };
	let (from, id) = in_scope(scope);
	let sql = format!(
		"SELECT i.workspace_id, i.issue_id, i.key, i.title, i.url, i.state_name, i.state_kind,
		   i.priority, i.assignee, i.assigned_to_me, i.excerpt, i.fetched_at, i.missing,
		   l.session_id, COALESCE(s.title, ''), l.source, l.linked_at
		 {from} ORDER BY l.linked_at DESC, i.key"
	);
	let mut stmt = conn.prepare(&sql)?;
	let rows = stmt.query_map(params![TRACKER, connection.identity.workspace_id, id], |row| {
		Ok((issue_from_row(row)?, link_from_row(row)?))
	})?;
	let mut found: Vec<LinkedIssue> = Vec::new();
	for row in rows {
		let (issue, link) = row?;
		match found.iter_mut().find(|l| l.issue.id == issue.id) {
			Some(linked) => linked.links.push(link),
			None => found.push(LinkedIssue { issue, links: vec![link] }),
		}
	}
	Ok(found)
}

fn issue_from_row(row: &Row<'_>) -> rusqlite::Result<Issue> {
	Ok(Issue {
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
	})
}

fn link_from_row(row: &Row<'_>) -> rusqlite::Result<IssueLink> {
	Ok(IssueLink {
		session_id: row.get(13)?,
		session_title: row.get(14)?,
		source: IssueSource::parse(&row.get::<_, String>(15)?),
		linked_at: row.get(16)?,
	})
}

/// The ids of what is linked, for the one request that refreshes them.
pub fn linked_ids(
	conn: &Connection,
	workspace_id: &str,
	scope: &IssueScope,
) -> AppResult<Vec<String>> {
	let (from, id) = in_scope(scope);
	let sql = format!(
		"SELECT i.issue_id {from} GROUP BY i.issue_id
		 ORDER BY MAX(i.state_kind IN ('completed', 'canceled', 'duplicate')), MAX(l.linked_at) DESC
		 LIMIT {MAX_REFRESHED}"
	);
	let ids = conn
		.prepare(&sql)?
		.query_map(params![TRACKER, workspace_id, id], |row| row.get(0))?
		.collect::<rusqlite::Result<_>>()?;
	Ok(ids)
}

/// Keep a refresh's answer: what Linear described, and which of the ids it was
/// asked for it no longer has.
pub fn store_refresh(
	conn: &mut Connection,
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
			params![TRACKER, workspace_id, id],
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
