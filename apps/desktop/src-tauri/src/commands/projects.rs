//! The workspace: the folders you added, and the acts of adding and removing
//! them. See specs/05-features.md F1 and ADR-0011.
//!
//! Nothing here writes `discovered_projects.agent`/`key`/`real_path` — those
//! belong to the scan. What these commands own is membership: which folders are
//! in the workspace and the `project_id` link that follows from it. Where a
//! project *sits* is `commands/sidebar.rs`'s business now (ADR-0025).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::runtime::State;
use rusqlite::{params, Connection, OptionalExtension};

use crate::agents::{self, claude, codex};
use crate::commands::off_main;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::models::{ImportCandidate, Project, TrackerChoice};
use crate::services::git;
use crate::state::AppState;

/// Columns and aggregates for one workspace row, shared by every query that
/// returns a [`Project`] so the shape can't drift between them.
const PROJECT_SELECT: &str = "SELECT p.id, p.real_path, p.display_name, p.missing,
	-- Sub-agents don't count: the number answers how many sessions the project
	-- has, and an agent run on a session's behalf is part of that session
	-- rather than another one. Last activity is not filtered the same way --
	-- an agent working is the project being worked on.
	(SELECT COUNT(*) FROM sessions s
	   JOIN discovered_projects d ON d.id = s.discovered_id
	  WHERE d.project_id = p.id AND s.subagent_of IS NULL),
	(SELECT MAX(s.updated_at) FROM sessions s
	   JOIN discovered_projects d ON d.id = s.discovered_id
	  WHERE d.project_id = p.id),
	-- The assignment, and NULL meaning the default (F25 slice 3). A LEFT JOIN
	-- rather than a subquery pair, since both columns come from the one row.
	pr.id, pr.name, pt.tracker
	FROM projects p
	LEFT JOIN project_trackers pt ON pt.project_id = p.id
	LEFT JOIN project_profiles pp ON pp.project_id = p.id AND pp.agent = 'claude'
	LEFT JOIN profiles pr ON pr.id = pp.profile_id";

fn map_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
	Ok(Project {
		id: row.get(0)?,
		real_path: row.get(1)?,
		display_name: row.get(2)?,
		missing: row.get::<_, i64>(3)? != 0,
		session_count: row.get(4)?,
		last_session_at: row.get(5)?,
		profile_id: row.get(6)?,
		profile_name: row.get(7)?,
		tracker: row.get::<_, Option<String>>(8)?.as_deref().and_then(TrackerChoice::parse),
	})
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn list_projects(state: State<'_, AppState>) -> AppResult<Vec<Project>> {
	state.db.read(list_projects_in)
}

/// Every project in the workspace, flat and by name.
///
/// **Flat on purpose, and not the sidebar's query.** The sidebar reads
/// `list_sidebar`, which returns the tree; this one answers "which projects are
/// in the workspace" for the four surfaces that want exactly that — the tab
/// strip, the project route, the import dialog and the search route. Since
/// ADR-0025 the order lives on `sidebar_rows`, so there is nothing here for a
/// caller to sort by except the name, and a stable alphabetical order beats
/// whatever SQLite would otherwise hand back.
pub fn list_projects_in(conn: &Connection) -> AppResult<Vec<Project>> {
	let sql = format!("{PROJECT_SELECT} ORDER BY p.display_name COLLATE NOCASE");
	let mut stmt = conn.prepare(&sql)?;
	let rows = stmt.query_map([], map_project)?.collect::<rusqlite::Result<Vec<_>>>()?;
	Ok(rows)
}

/// Add a folder to the workspace, whether or not any agent has ever run in it.
///
/// Idempotent by canonical path: adding a folder that is already open returns
/// the row that is already there, so neither the picker nor the import dialog
/// can produce duplicates. That guarantee used to come from the shared path
/// encoding; it is now the `real_path` UNIQUE constraint doing the same job
/// without borrowing another program's naming scheme.
///
/// `display_name` is left alone on conflict, and the project keeps the sidebar
/// row it already has — re-adding a folder must not silently rename it or move
/// it back to the top.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn add_project(state: State<'_, AppState>, path: String) -> AppResult<Project> {
	let project = add_project_in(&state.db, &path)?;
	// Indexing is gated on the workspace, so a folder with history is unsearchable
	// until now. Scan it on a background thread: a store with thousands of turns
	// would otherwise block the command, and `indexer:progress` already exists to
	// say what's happening.
	let indexer = state.indexer.clone();
	let id = project.id.clone();
	std::thread::Builder::new()
		.name("index-added-project".into())
		.spawn(move || {
			if let Err(e) = indexer.scan_project(&id) {
				tracing::warn!(project = %id, error = %e, "indexing a newly added project failed");
			}
		})
		.expect("failed to spawn indexing thread");
	Ok(project)
}

/// The body of [`add_project`], taking the database directly so the workspace
/// rules can be tested without a Tauri app.
pub fn add_project_in(db: &Db, path: &str) -> AppResult<Project> {
	let raw = PathBuf::from(path);
	#[cfg(windows)]
	if crate::services::windows_files::is_wsl_share(&raw) {
		return Err(AppError::InvalidInput("Open this folder in its WSL workspace.".into()));
	}
	if !raw.is_absolute() {
		return Err(AppError::InvalidInput(format!("not an absolute path: {path}")));
	}
	// Canonicalize so `/home/me/../me/code`, a trailing slash and a symlink all
	// land on one row.
	//
	// A folder that is *gone* can't be canonicalized, and whether that's an
	// error depends on why you're asking. From the picker it is: you can only
	// have browsed to a folder that exists, so a path that doesn't is a typo or
	// a race, and F1 says so under the section header. From the import list it
	// is not: the folder was deleted but every transcript survives, the row is
	// dimmed rather than hidden, and opening it to read that history is the
	// whole point.
	//
	// One rule covers both without a flag the caller can get wrong: a missing
	// folder is admissible **only if an agent already has history for it**.
	// That is exactly the set the import list can offer, and it excludes a
	// mistyped path, which no store has ever heard of.
	let (dir, missing) = match dunce::canonicalize(&raw) {
		Ok(d) => {
			if !d.is_dir() {
				return Err(AppError::InvalidInput(format!("not a directory: {path}")));
			}
			(d, false)
		}
		Err(_) => {
			if !db.with(|conn| any_history_for(conn, path))? {
				return Err(AppError::NotFound(format!("no such directory: {path}")));
			}
			(raw, true)
		}
	};

	let real_path = dir.to_string_lossy().to_string();
	let display_name = agents::display_name_for_path(&real_path);
	let id = uuid::Uuid::new_v4().to_string();
	let now = chrono::Utc::now().timestamp_millis();

	// **The repository walks happen before the transaction opens** (PERF-08).
	// The project being added is not in the table yet, so its own checkouts are
	// claimed here — `add` leaves alone anything another project already owns, so
	// an idempotent re-add finds its existing entry rather than overwriting it.
	let mut owners = db.read(checkout_owners)?;
	owners.add(&id, &real_path);

	db.with_mut(|conn| {
		let tx = conn.transaction()?;
		tx.execute(
			"INSERT INTO projects(id, real_path, display_name, missing, opened_at)
			 VALUES(?1, ?2, ?3, ?4, ?5)
			 ON CONFLICT(real_path) DO UPDATE SET missing = excluded.missing",
			params![id, real_path, display_name, missing as i64, now],
		)?;
		// **A new project lands at the top of the sidebar**, which is where its
		// row comes from: since ADR-0025 a project has no position of its own,
		// only a row that has one. Idempotent, because `add_project` is — see
		// `ensure_project_row`.
		let row_project_id: String = tx.query_row(
			"SELECT id FROM projects WHERE real_path = ?1",
			params![real_path],
			|r| r.get(0),
		)?;
		crate::commands::sidebar::ensure_project_row(&tx, &row_project_id)?;
		reconcile(&tx, &owners)?;
		tx.commit()?;
		Ok(())
	})?;

	db.with(|conn| project_by_path(conn, &real_path))
}

/// Remove a folder from the workspace.
///
/// Nothing on disk is touched — ADR-0004 holds, the transcripts are still
/// Claude's. What goes is the membership row and, with it, this project's place
/// in the index: search is scoped to the workspace, so keeping the rows would
/// mean carrying an index no query can read. Adding the folder back re-parses
/// it, with progress, from the transcripts that never moved.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn remove_project(state: State<'_, AppState>, id: String) -> AppResult<()> {
	remove_project_in(&state.db, &id)
}

pub fn remove_project_in(db: &Db, id: &str) -> AppResult<()> {
	db.with_mut(|conn| {
		let tx = conn.transaction()?;
		// Order matters: `discovered_projects.project_id` is ON DELETE SET NULL,
		// so once the project row goes there is no way back to its sessions.
		tx.execute(
			"DELETE FROM messages WHERE session_id IN (
			   SELECT s.id FROM sessions s
			     JOIN discovered_projects d ON d.id = s.discovered_id
			    WHERE d.project_id = ?1)",
			params![id],
		)?;
		tx.execute(
			"DELETE FROM sessions WHERE discovered_id IN (
			   SELECT id FROM discovered_projects WHERE project_id = ?1)",
			params![id],
		)?;
		tx.execute("DELETE FROM projects WHERE id = ?1", params![id])?;
		tx.commit()?;
		Ok(())
	})
}

/// Folders an agent has worked in, for the import dialog (F1).
///
/// Read straight from the store rather than from the index, because the index
/// only covers the workspace — the whole point of the dialog is to show you
/// what *isn't* in it yet.
///
/// Off the main thread (PERF-07): this reads every directory in the agent's
/// store twice — once to discover each one's folder, which parses transcripts
/// until one yields a `cwd`, and again for the per-directory counts.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_import_candidates(
	state: State<'_, AppState>,
	agent: Option<String>,
) -> AppResult<Vec<ImportCandidate>> {
	// One agent's store per call (F1 § "Import"): the dialog opens for Claude
	// Code or for Codex, never both. Absent is Claude, the renderer that
	// predates the Codex door.
	let agent = agent.as_deref().unwrap_or(agents::CLAUDE);
	let (agent, dir) = match agent {
		agents::CLAUDE => (agents::CLAUDE, state.claude_dir.clone()),
		agents::CODEX => {
			let desc = agents::descriptor(agents::CODEX)
				.ok_or_else(|| AppError::InvalidInput("unknown agent: codex".into()))?;
			(agents::CODEX, agents::ambient_dir(desc))
		}
		other => return Err(AppError::InvalidInput(format!("unknown agent: {other}"))),
	};
	let open_paths: Vec<String> = state.db.read(|conn| {
		let mut stmt = conn.prepare("SELECT real_path FROM projects")?;
		let rows =
			stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
		Ok(rows)
	})?;

	off_main(move || import_candidates(agent, &dir, &open_paths)).await
}

fn local_project(path: &str) -> bool {
	#[cfg(windows)]
	{
		!crate::services::windows_files::is_wsl_share(Path::new(path))
	}
	#[cfg(unix)]
	{
		let _ = path;
		true
	}
}

/// The walk itself, so the command above is only the part that needs `State`.
fn import_candidates(
	agent: &str,
	store: &Path,
	open_paths: &[String],
) -> AppResult<Vec<ImportCandidate>> {
	let candidate =
		|key: String, real_path: String, (session_count, last_activity_at)| ImportCandidate {
			agent: agent.to_string(),
			key,
			display_name: agents::display_name_for_path(&real_path),
			missing: !Path::new(&real_path).is_dir(),
			already_open: open_paths.iter().any(|p| p == &real_path),
			real_path,
			session_count,
			last_activity_at,
		};
	let mut out: Vec<ImportCandidate> = if agent == agents::CODEX {
		// Codex keys by the folder itself, so every folder is known.
		codex::folder_stats(store)
			.into_iter()
			.filter(|(cwd, _)| local_project(cwd))
			.map(|(cwd, stats)| candidate(cwd.clone(), agents::workspace_path(cwd), stats))
			.collect()
	} else {
		claude::discover(store)
			.into_iter()
			.filter_map(|d| {
				// A directory whose folder we could not identify has nothing to
				// import: the workspace is keyed by folder, and we don't know
				// which one this is. Listing it would offer an action that
				// cannot work.
				let real_path = d.real_path.filter(|p| local_project(p))?;
				let stats = claude::dir_stats(&store.join("projects").join(&d.key));
				Some(candidate(d.key, real_path, stats))
			})
			.collect()
	};

	// Newest first, which is what "is this the one I mean" usually turns on.
	// Folders with no activity at all sort last rather than first.
	out.sort_by(|a, b| {
		b.last_activity_at
			.cmp(&a.last_activity_at)
			.then_with(|| a.display_name.cmp(&b.display_name))
	});
	Ok(out)
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn resolve_project_path(state: State<'_, AppState>, id: String) -> AppResult<Option<String>> {
	state.db.with(|conn| {
		Ok(conn
			.query_row("SELECT real_path FROM projects WHERE id = ?1", params![id], |row| {
				row.get::<_, String>(0)
			})
			.optional()?)
	})
}

/// Link every discovered directory to the workspace folder it describes.
///
/// **Two passes, and the order is the compatibility story.** Exact path first,
/// exactly as it always was; the repository roll-up only ever touches what the
/// first pass left unlinked.
pub fn reconcile(conn: &Connection, owners: &CheckoutOwners) -> AppResult<()> {
	// Pass 1 — exact canonical path, and nothing else: an agent's own naming
	// scheme is its business. A session recorded in `/repo/apps/web` belongs to
	// `/repo/apps/web`, not to `/repo`, even when only the latter is open.
	// Rolling up to the nearest open *ancestor* was considered and rejected
	// (ADR-0011): it turns every session lookup into a prefix scan and needs a
	// tie-break the moment both a folder and its parent are open.
	conn.execute(
		"UPDATE discovered_projects
		    SET project_id = (SELECT p.id FROM projects p WHERE p.real_path = discovered_projects.real_path)
		  WHERE real_path IS NOT NULL",
		[],
	)?;
	// A directory whose folder we never identified can't belong to anything.
	conn.execute("UPDATE discovered_projects SET project_id = NULL WHERE real_path IS NULL", [])?;
	link_worktrees(conn, owners)
}

/// Every checkout of every workspace project, mapped to the project that owns
/// it.
///
/// **Built before the caller opens its transaction** (PERF-08,
/// `specs/10-performance.md`). This is the libgit2 half of `reconcile`: one
/// repository discovery, one `.git/worktrees` listing and a `canonicalize` per
/// checkout, per project. It used to run *inside* the write transaction — on
/// every full scan, every scan of an unknown directory, and on the main thread
/// when a project was added — which put a C library's filesystem walk inside
/// the lock every reader was waiting on.
///
/// The map can be a moment stale by the time the transaction opens: a project
/// added in between is not in it. That is already the shape of this data —
/// `reconcile` runs on every scan and the next one corrects it — and the one
/// caller for which it would matter, `add_project_in`, adds its own project's
/// checkouts to the map before it starts.
///
/// First project wins if two of them somehow share a repository — which happens
/// when the main checkout *and* a worktree are both added, and in that case
/// pass 1 has already claimed the rows that matter, so the tie is between two
/// answers that are both defensible.
pub fn checkout_owners(conn: &Connection) -> AppResult<CheckoutOwners> {
	let mut stmt = conn.prepare("SELECT id, real_path FROM projects")?;
	let projects: Vec<(String, String)> =
		stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
	drop(stmt);

	let mut owners = CheckoutOwners::default();
	for (project_id, real_path) in &projects {
		owners.add(project_id, real_path);
	}
	Ok(owners)
}

/// The checkout → project map [`checkout_owners`] builds.
#[derive(Debug, Default)]
pub struct CheckoutOwners(HashMap<PathBuf, String>);

impl CheckoutOwners {
	/// Walk one project's repository and claim its checkouts, leaving any that
	/// another project already claimed.
	pub fn add(&mut self, project_id: &str, real_path: &str) {
		for checkout in git::worktree_paths(real_path) {
			self.0.entry(checkout).or_insert_with(|| project_id.to_string());
		}
	}

	fn get(&self, path: &Path) -> Option<&String> {
		self.0.get(path)
	}

	fn is_empty(&self) -> bool {
		self.0.is_empty()
	}
}

/// Pass 2 — a directory that is a **checkout of a project's repository** belongs
/// to that project (F21, ADR-0019 § 1).
///
/// This is what makes a session the agent ran in `git worktree add`'s directory
/// appear under the project you actually added, instead of becoming a project
/// you never asked for. It is **not** the prefix scan ADR-0011 turned down: a
/// checkout is neither an ancestor nor a descendant of the project, so this is
/// membership in a set git enumerates, behind an exact-match rule that still
/// wins. Someone who added `~/wt/feature-x` as its own project keeps its
/// sessions there.
///
/// **Exact checkout match, not containment**, which keeps it symmetric with pass
/// 1: a session recorded in a *subdirectory* of a checkout does not roll up, for
/// the same reason one in a subdirectory of the project does not.
///
/// **No git reads happen here** (PERF-08). They did, inside the caller's
/// transaction; they are now [`checkout_owners`]'s, run before it opens. What
/// is left inside the transaction is a `canonicalize` per unlinked directory,
/// which is one `realpath` against a path the scan has just been reading.
fn link_worktrees(conn: &Connection, owner: &CheckoutOwners) -> AppResult<()> {
	let mut stmt = conn.prepare(
		"SELECT id, real_path FROM discovered_projects
		  WHERE project_id IS NULL AND real_path IS NOT NULL",
	)?;
	let unlinked: Vec<(i64, String)> =
		stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
	drop(stmt);
	if unlinked.is_empty() {
		return Ok(());
	}

	if owner.is_empty() {
		return Ok(());
	}

	let mut stmt = conn.prepare("UPDATE discovered_projects SET project_id = ?2 WHERE id = ?1")?;
	for (id, real_path) in unlinked {
		if !local_project(&real_path) {
			continue;
		}
		let canonical =
			dunce::canonicalize(&real_path).unwrap_or_else(|_| PathBuf::from(&real_path));
		if let Some(project_id) = owner.get(&canonical) {
			stmt.execute(params![id, project_id])?;
		}
	}
	Ok(())
}

/// Does any agent's store hold transcripts for this exact folder? The test that
/// separates "the folder was deleted" from "that path never existed".
fn any_history_for(conn: &Connection, real_path: &str) -> AppResult<bool> {
	Ok(conn
		.query_row(
			"SELECT 1 FROM discovered_projects WHERE real_path = ?1",
			params![real_path],
			|_| Ok(true),
		)
		.optional()?
		.unwrap_or(false))
}

fn project_by_path(conn: &Connection, real_path: &str) -> AppResult<Project> {
	let sql = format!("{PROJECT_SELECT} WHERE p.real_path = ?1");
	conn.query_row(&sql, params![real_path], map_project)
		.map_err(|_| AppError::NotFound(format!("project at {real_path}")))
}

/// The folder a project points at, for the commands that need to touch disk.
pub fn project_path(conn: &Connection, id: &str) -> AppResult<PathBuf> {
	conn.query_row("SELECT real_path FROM projects WHERE id = ?1", params![id], |r| {
		r.get::<_, String>(0)
	})
	.map(PathBuf::from)
	.map_err(|_| AppError::NotFound(format!("project {id}")))
}

#[cfg(test)]
mod tests {
	use super::*;

	const CODEX_FIXTURE: &str =
		concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures/codex");

	#[test]
	#[cfg(windows)]
	fn windows_add_never_uses_a_wsl_share_as_a_native_checkout() {
		let dir = tempfile::tempdir().expect("scratch");
		let db = Db::open(&dir.path().join("data")).expect("database");
		for unc in [
			r"\\wsl.localhost\Ubuntu\home\user",
			r"\\WSL$\Debian\src",
			r"\\?\UNC\wsl.localhost\Ubuntu\src",
			"//wsl.localhost/Ubuntu/home",
		] {
			assert!(!local_project(unc), "{unc}");
			assert!(matches!(add_project_in(&db, unc), Err(AppError::InvalidInput(_))));
		}
		assert!(local_project(r"C:\work\repo"));
	}

	#[test]
	#[cfg(windows)]
	fn windows_index_finds_a_local_project_with_spaces() {
		use crate::services::{indexer::Indexer, profiles};
		use std::sync::Arc;
		let dir = tempfile::tempdir().expect("scratch");
		let db = Db::open(&dir.path().join("data")).expect("database");
		let store = dir.path().join(".claude");
		let root = dir.path().join("my project");
		std::fs::create_dir_all(&root).expect("create project");
		profiles::ensure_default(&db, &store).expect("profile");
		let project = add_project_in(&db, root.to_str().expect("path")).expect("add");
		assert_eq!(project.display_name, "my project");
		assert!(!project.real_path.starts_with(r"\\?\"));
		let sid = uuid::Uuid::new_v4().to_string();
		let file = claude::transcript_path(&store, &root, &sid);
		std::fs::create_dir_all(file.parent().expect("transcript dir")).expect("make store");
		let line = serde_json::json!({
			"type": "user", "uuid": uuid::Uuid::new_v4(), "sessionId": sid,
			"cwd": root.to_string_lossy().replace('\\', "/"),
			"message": { "role":"user", "content":"Hello" }
		});
		std::fs::write(file, format!("{line}\n")).expect("message");
		let open = [project.real_path.clone()];
		assert!(import_candidates(agents::CLAUDE, &store, &open).expect("import")[0].already_open);
		let codex_store = dir.path().join(".codex");
		let day = codex_store.join(r"sessions\2026\12\21");
		std::fs::create_dir_all(&day).expect("codex store");
		let rollout = day.join(format!("rollout-now-{sid}.jsonl"));
		let verbatim = format!(r"\\?\{}", project.real_path);
		let meta = serde_json::json!({"type":"session_meta","payload":{"id":sid,"cwd":verbatim}});
		std::fs::write(&rollout, format!("{meta}\n")).expect("codex rollout");
		let imports = import_candidates(agents::CODEX, &codex_store, &open).expect("import");
		assert!(imports[0].already_open);
		assert_eq!(imports[0].key, verbatim);
		assert_eq!(codex::discover(&codex_store)[0].real_path, Some(project.real_path));
		assert_eq!(codex::find_by_prefix(&codex_store, &sid[..8], &root), Some((sid, rollout)));
		let indexer = Indexer::with_callbacks(db.clone(), Arc::new(|_| {}), Arc::new(|_| {}));
		indexer.full_scan().expect("scan");
		let projects = db.with(list_projects_in).expect("projects");
		assert_eq!(projects[0].session_count, 1);
	}

	#[test]
	fn codex_candidates_are_keyed_by_folder_and_marked_when_open() {
		let store = Path::new(CODEX_FIXTURE);
		let rows = import_candidates(agents::CODEX, store, &[]).unwrap();
		assert_eq!(rows.len(), 1, "{rows:?}");
		assert_eq!(rows[0].agent, "codex");
		assert_eq!(rows[0].key, "/home/alice/code/pong");
		assert_eq!(rows[0].display_name, "pong");
		assert_eq!(rows[0].session_count, 1);
		assert!(!rows[0].already_open);

		let open = ["/home/alice/code/pong".to_string()];
		assert!(import_candidates(agents::CODEX, store, &open).unwrap()[0].already_open);
	}

	#[test]
	fn a_store_that_does_not_exist_has_nothing_to_import() {
		let gone = Path::new("/nonexistent/factorai-test-store");
		assert!(import_candidates(agents::CODEX, gone, &[]).unwrap().is_empty());
		assert!(import_candidates(agents::CLAUDE, gone, &[]).unwrap().is_empty());
	}
}
