//! The command palette's one read (F32, ADR-0081).

use crate::runtime::State;
use rusqlite::Connection;

use crate::commands::off_main;
use crate::error::AppResult;
use crate::models::{PaletteItems, PaletteRoutine, PaletteSession};
use crate::state::AppState;

/// Every session and routine in the workspace, for the palette to match.
///
/// **One command rather than a `list_sessions` per project.** The palette
/// searches the whole workspace, and a fan-out of per-project polls would cost
/// one round trip per project each time it opens. Off the main thread: a
/// workspace can hold thousands of sessions.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_palette_items(state: State<'_, AppState>) -> AppResult<PaletteItems> {
	let db = state.db.clone();
	off_main(move || db.read(list_palette_items_in)).await
}

/// The body of [`list_palette_items`], against a connection, so a test can
/// assert on real rows without a Tauri runtime.
///
/// Sessions come newest first, which is the order the palette's empty state
/// wants. Both lists are scoped to the workspace by the inner joins: a folder
/// that was never added has no `project_id` and is not reachable from here,
/// as in search (F4, ADR-0011).
pub fn list_palette_items_in(conn: &Connection) -> AppResult<PaletteItems> {
	let mut stmt = conn.prepare(
		"SELECT s.id, d.project_id, COALESCE(s.title, ''), s.updated_at
		 FROM sessions s
		 JOIN discovered_projects d ON d.id = s.discovered_id
		 JOIN projects p ON p.id = d.project_id
		 WHERE s.subagent_of IS NULL
		 ORDER BY s.updated_at DESC",
	)?;
	let sessions = stmt
		.query_map([], |row| {
			Ok(PaletteSession {
				id: row.get(0)?,
				project_id: row.get(1)?,
				title: row.get(2)?,
				updated_at: row.get(3)?,
			})
		})?
		.collect::<rusqlite::Result<Vec<_>>>()?;

	let mut stmt = conn.prepare(
		"SELECT r.id, r.project_id, r.name, r.enabled
		 FROM routines r
		 JOIN projects p ON p.id = r.project_id
		 ORDER BY r.name COLLATE NOCASE",
	)?;
	let routines = stmt
		.query_map([], |row| {
			Ok(PaletteRoutine {
				id: row.get(0)?,
				project_id: row.get(1)?,
				name: row.get(2)?,
				enabled: row.get(3)?,
			})
		})?
		.collect::<rusqlite::Result<Vec<_>>>()?;

	Ok(PaletteItems { sessions, routines })
}
