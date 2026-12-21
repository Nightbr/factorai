//! Durable read positions for indexed assistant replies (F10, ADR-0083).
use rusqlite::{params, Connection, OptionalExtension, Transaction};

use crate::error::AppResult;
use crate::models::UnreadSession;

/// Called inside the index transaction. Equal versions reconnect a full
/// parse to its new message row without changing what the human has read.
pub fn record(
	tx: &Transaction<'_>,
	session_id: &str,
	at: i64,
	turn: i64,
	message_id: i64,
) -> AppResult<()> {
	tx.execute(
		"INSERT INTO session_activity(session_id, activity_at, activity_turn, message_id)
		 SELECT ?1, ?2, ?3, ?4 FROM _meta
		 WHERE key = 'unread_since' AND ?2 > CAST(value AS INTEGER)
		 ON CONFLICT(session_id) DO UPDATE SET
		   activity_at = excluded.activity_at, activity_turn = excluded.activity_turn,
		   message_id = excluded.message_id
		 WHERE message_id IS NULL OR
		       (activity_at, activity_turn) <= (excluded.activity_at, excluded.activity_turn)",
		params![session_id, at, turn, message_id],
	)?;
	Ok(())
}

const UNREAD: &str = "message_id IS NOT NULL AND
	(viewed_at IS NULL OR (viewed_at, viewed_turn) < (activity_at, activity_turn))";

pub fn list(conn: &Connection) -> AppResult<Vec<UnreadSession>> {
	let mut stmt = conn.prepare(&format!(
		"SELECT a.session_id, d.project_id, a.activity_at, a.activity_turn
		 FROM session_activity a
		 JOIN sessions s ON s.id = a.session_id
		 JOIN discovered_projects d ON d.id = s.discovered_id
		 WHERE d.project_id IS NOT NULL AND {UNREAD}"
	))?;
	let rows = stmt
		.query_map([], |row| {
			Ok(UnreadSession {
				session_id: row.get(0)?,
				project_id: row.get(1)?,
				activity_at: row.get(2)?,
				activity_turn: row.get(3)?,
			})
		})?
		.collect::<rusqlite::Result<Vec<_>>>()?;
	Ok(rows)
}

pub fn reply(conn: &Connection, activity: &UnreadSession) -> AppResult<Option<String>> {
	Ok(conn
		.query_row(
			&format!(
				"SELECT m.body FROM session_activity a JOIN messages m ON m.id = a.message_id
		          WHERE a.session_id = ?1 AND activity_at = ?2 AND activity_turn = ?3 AND {UNREAD}"
			),
			params![activity.session_id, activity.activity_at, activity.activity_turn],
			|row| row.get(0),
		)
		.optional()?)
}

pub fn mark_viewed(conn: &Connection, activity: &UnreadSession) -> AppResult<bool> {
	Ok(conn.execute(
		&format!(
			"UPDATE session_activity SET viewed_at = activity_at, viewed_turn = activity_turn
		          WHERE session_id = ?1 AND activity_at = ?2 AND activity_turn = ?3 AND {UNREAD}"
		),
		params![activity.session_id, activity.activity_at, activity.activity_turn],
	)? == 1)
}
