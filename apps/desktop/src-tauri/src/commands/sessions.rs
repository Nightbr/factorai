use std::collections::HashMap;

use crate::runtime::{Emitter, State};
use rusqlite::params;

use crate::agents::{claude, codex};
use crate::commands::off_main;
use crate::error::{AppError, AppResult};
use crate::models::UnreadSession;
use crate::models::{SearchHit, SessionEvent, SessionPage, SessionSummary};
use crate::services::activity;
use crate::services::jsonl::EventIter;
use crate::services::reply_images::Places;
use crate::services::search;
use crate::services::sessions::resolve;
use crate::state::AppState;

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_unread_sessions(state: State<'_, AppState>) -> AppResult<Vec<UnreadSession>> {
	let db = state.db.clone();
	off_main(move || db.read(activity::list)).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn get_unread_reply(
	state: State<'_, AppState>,
	activity: UnreadSession,
) -> AppResult<Option<String>> {
	let db = state.db.clone();
	off_main(move || db.read(|conn| activity::reply(conn, &activity))).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn mark_session_viewed(
	state: State<'_, AppState>,
	activity: UnreadSession,
) -> AppResult<bool> {
	let db = state.db.clone();
	off_main(move || db.with(|conn| activity::mark_viewed(conn, &activity))).await
}

/// Sessions in one workspace project — every agent directory linked to its
/// folder, newest first.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn list_sessions(
	state: State<'_, AppState>,
	project_id: String,
) -> AppResult<Vec<SessionSummary>> {
	// `read`, not `with`: one poll every five seconds per expanded project, and
	// the writer connection made each of them wait on the indexer (PERF-02).
	state.db.read(|conn| list_sessions_in(conn, &project_id))
}

/// The body of [`list_sessions`], against a connection rather than the managed
/// state — the shape `projects::list_projects_in` already uses, and what lets a
/// test assert on real rows without a Tauri runtime.
pub fn list_sessions_in(
	conn: &rusqlite::Connection,
	project_id: &str,
) -> AppResult<Vec<SessionSummary>> {
	let mut stmt = conn.prepare(
		// Sub-agent rows sort directly under their parent: groups are
		// ordered by the *parent's* recency (a sub-agent is part of the
		// work its parent session was), the parent leads its group, and
		// siblings order among themselves by recency. An orphaned
		// sub-agent (parent transcript deleted) keeps its marking but
		// sorts as its own group — the LEFT JOIN leaves `p` NULL and
		// COALESCE falls back to its own updated_at.
		// `pin` is the row's own pin and `ppin` its parent's (F2, migration 0015).
		// **Two joins because the sort key is the group's pin, not the row's**: a
		// pinned parent has to take its sub-agents with it, or the list nests rows
		// that are no longer under the session they belong to. `groupSessions` in
		// the renderer nests and never sorts, deliberately, so ordering the group
		// is this query's job — the same reason the parent-recency key below is
		// here rather than there.
		&format!(
			"{SUMMARY_SELECT}
			 LEFT JOIN sessions p ON p.id = s.subagent_of
			 LEFT JOIN session_pins ppin ON ppin.session_id = s.subagent_of
			 WHERE d.project_id = ?1
			 ORDER BY (COALESCE(ppin.session_id, pin.session_id) IS NULL),
			          COALESCE(p.updated_at, s.updated_at) DESC,
			          (s.subagent_of IS NULL) DESC,
			          s.updated_at DESC"
		),
	)?;
	let mut rows = stmt
		.query_map(params![project_id], summary_from_row)?
		.collect::<rusqlite::Result<Vec<_>>>()?;
	resolve_paths(&mut rows);
	Ok(rows)
}

/// The columns and joins every [`SessionSummary`] list reads, ending on the
/// joins so a caller adds its own, then its `WHERE` and `ORDER BY`.
///
/// `s`, `d`, `pr`, `w`, `sr`, `r` and `pin` are bound here; a caller's own
/// joins must not reuse them. Shared so the project list and the routine runs
/// list (F22) cannot drift on what a row carries.
///
/// `w.path` is the checkout the agent last signalled (F21). Joined here rather
/// than fetched per session: the renderer needs it for every row it draws — the
/// sidebar's checkout mark — and on first paint, before any `session:worktree`
/// event has had a reason to fire.
///
/// `sr.routine_id` and the routine's name are the origin marker (F22). Joined
/// for the same reason `w.path` is. `LEFT JOIN routines` rather than a second
/// lookup, and the name can be NULL for a live row — deleting a routine nulls
/// the link instead of cascading, so a session it started keeps its icon and
/// loses only the name.
///
/// `pr` is which identity wrote this transcript (F25 slice 3). Joined rather
/// than looked up per row because the header draws it on first paint, and a
/// resume has to spawn under *this* profile rather than the project's current
/// assignment.
const SUMMARY_SELECT: &str = "SELECT s.id, d.project_id, COALESCE(s.title, ''), s.created_at,
	        s.updated_at, s.turn_count, s.cwd, s.subagent_of, w.path, s.last_cwd,
	        s.touched_paths, sr.routine_id, r.name, sr.created_at,
	        pin.session_id IS NOT NULL, pr.name, pr.agent
	 FROM sessions s
	 JOIN discovered_projects d ON d.id = s.discovered_id
	 JOIN profiles pr ON pr.id = d.profile_id
	 LEFT JOIN session_worktrees w ON w.session_id = s.id
	 LEFT JOIN session_routines sr ON sr.session_id = s.id
	 LEFT JOIN routines r ON r.id = sr.routine_id
	 LEFT JOIN session_pins pin ON pin.session_id = s.id";

/// Which routine runs to list (F22, the global Routines page).
///
/// Both filters optional; `deleted_routines` asks for the runs whose routine is
/// gone (`session_routines.routine_id` nulled by `ON DELETE SET NULL`) and
/// overrides `routine_id`.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineRunsFilter {
	pub project_id: Option<String>,
	pub routine_id: Option<String>,
	#[serde(default)]
	pub deleted_routines: bool,
	pub limit: u32,
	#[serde(default)]
	pub offset: u32,
}

/// The sessions routines started, across every project, newest start first
/// (F22, the Runs tab).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn list_routine_runs(
	state: State<'_, AppState>,
	filter: RoutineRunsFilter,
) -> AppResult<Vec<SessionSummary>> {
	state.db.read(|conn| list_routine_runs_in(conn, &filter))
}

/// The body of [`list_routine_runs`], against a connection.
///
/// **Indexed sessions only.** `session_routines` has no foreign key to
/// `sessions` (it is written at spawn, before any transcript), so the inner
/// join is what drops a run whose session was deleted (ADR-0027) — there is
/// nothing left to open. A live run the index has not seen yet is the
/// renderer's to add, from the store, as the project view already does.
///
/// **Linked projects only**: the join on `projects` drops the runs of a project
/// removed from factorai, whose discovered row loses its `project_id`.
pub fn list_routine_runs_in(
	conn: &rusqlite::Connection,
	filter: &RoutineRunsFilter,
) -> AppResult<Vec<SessionSummary>> {
	let mut stmt = conn.prepare(&format!(
		"{SUMMARY_SELECT}
		 JOIN projects proj ON proj.id = d.project_id
		 WHERE sr.session_id IS NOT NULL
		   AND (?1 IS NULL OR d.project_id = ?1)
		   AND (CASE WHEN ?3 THEN sr.routine_id IS NULL
		             ELSE (?2 IS NULL OR sr.routine_id = ?2) END)
		 ORDER BY sr.created_at DESC, s.id
		 LIMIT ?4 OFFSET ?5"
	))?;
	let mut rows = stmt
		.query_map(
			params![
				filter.project_id,
				filter.routine_id,
				filter.deleted_routines,
				filter.limit,
				filter.offset
			],
			summary_from_row,
		)?
		.collect::<rusqlite::Result<Vec<_>>>()?;
	resolve_paths(&mut rows);
	Ok(rows)
}

/// One row of [`SUMMARY_SELECT`] as a [`SessionSummary`], paths still raw —
/// the caller runs [`resolve_paths`] over the whole list.
fn summary_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionSummary> {
	Ok(SessionSummary {
		id: row.get(0)?,
		project_id: row.get(1)?,
		title: row.get(2)?,
		created_at: row.get(3)?,
		updated_at: row.get(4)?,
		turn_count: row.get(5)?,
		// **Resolved for the renderer, raw in the table** (F21). Every path
		// in `git_worktrees` has been through `fs::canonicalize`, and the
		// renderer decides which checkout a session is in by comparing these
		// against those — so a path that reaches the same file by a
		// different name resolves to no checkout at all and the panel sits
		// silently on the project. A tool's absolute path can carry `..`,
		// and a shell's own idea of its directory is the *logical* one, which
		// keeps whatever symlink you walked through.
		//
		// It cannot be done at write time: `resume_cwd` probes for a
		// transcript at `encode_path(cwd)`, and `claude` encoded the path it
		// was given, not its resolved twin. Canonicalising the stored value
		// would make that probe miss for exactly the moved sessions it
		// exists for.
		// **Raw here, resolved below.** Every one of these goes through
		// `fs::canonicalize`, and a project's sessions name the same handful
		// of directories over and over — so resolving inside the row mapper
		// meant up to ten `realpath()` per row and thousands per poll, each
		// one stat-ing every component of the path (PERF-05).
		cwd: row.get(6)?,
		subagent_of: row.get(7)?,
		worktree: row.get(8)?,
		last_cwd: row.get(9)?,
		touched_paths: touched(row.get(10)?),
		routine_id: row.get(11)?,
		routine_name: row.get(12)?,
		routine_started_at: row.get(13)?,
		pinned: row.get(14)?,
		profile_name: row.get(15)?,
		agent: row.get(16)?,
	})
}

/// Replace every stored path in the list with the one the filesystem really
/// uses, resolving each distinct path once.
///
/// **Why resolved at all** (F21). Every path in `git_worktrees` has been
/// through `fs::canonicalize`, and the renderer decides which checkout a
/// session is in by comparing these against those — so a path that reaches the
/// same file by a different name resolves to no checkout at all and the panel
/// sits silently on the project. A tool's absolute path can carry `..`, and a
/// shell's own idea of its directory is the *logical* one, which keeps whatever
/// symlink you walked through.
///
/// **Why not at write time.** `resume_cwd` probes for a transcript at
/// `encode_path(cwd)`, and `claude` encoded the path it was given, not its
/// resolved twin. Canonicalising the stored value would make that probe miss
/// for exactly the moved sessions it exists for.
///
/// **Why once per distinct path** (PERF-05). A `realpath()` stats every
/// component, and a project's sessions share a cwd — three hundred sessions
/// naming the same two directories used to be three thousand syscalls per poll,
/// every five seconds, per expanded project. The map is per call and is thrown
/// away with it: these paths are answers about a filesystem that moves, and a
/// cache that outlived the call would be a cache nobody invalidates.
fn resolve_paths(rows: &mut [SessionSummary]) {
	let mut memo: HashMap<String, String> = HashMap::new();
	for row in rows.iter_mut() {
		if let Some(cwd) = row.cwd.take() {
			row.cwd = Some(resolve(&mut memo, cwd));
		}
		if let Some(last) = row.last_cwd.take() {
			row.last_cwd = Some(resolve(&mut memo, last));
		}
		for path in row.touched_paths.iter_mut() {
			*path = resolve(&mut memo, std::mem::take(path));
		}
	}
}

/// The stored `touched_paths` JSON as a list (F21, migration 0010). Resolved
/// later, with the rest, by [`resolve_paths`].
///
/// **A column that will not parse yields no paths rather than an error.** It is
/// a derived cache of a guess at another program's schema, and the parse
/// version stamp rewrites it on the next scan — failing a whole project's
/// session list over it would trade a wrong panel root for no panel at all.
fn touched(stored: Option<String>) -> Vec<String> {
	stored.and_then(|json| serde_json::from_str::<Vec<String>>(&json).ok()).unwrap_or_default()
}

/// Read the **last** `limit` events from a session. Default 100. The
/// returned page's `offset` is the position of the first returned event
/// in the full sequence — handy for the frontend's "show earlier" paging.
///
/// Off the main thread (PERF-07): reaching the last hundred events means
/// walking everything before them, and a long transcript is megabytes.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn get_session_tail(
	state: State<'_, AppState>,
	session_id: String,
	limit: Option<usize>,
) -> AppResult<SessionPage> {
	let limit = limit.unwrap_or(100);

	let db = state.db.clone();
	off_main(move || {
		let transcript = db.read(|conn| indexed_transcript(conn, &session_id))?;
		transcript.tail(session_id, limit)
	})
	.await
}

/// F3 reads the same indexed file as the sub-agent viewer, off the UI thread.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn read_chat(
	state: State<'_, AppState>,
	session_id: String,
	before: Option<u64>,
) -> AppResult<crate::services::chat::ChatPage> {
	let db = state.db.clone();
	off_main(move || {
		let (transcript, places) = db.read(|conn| {
			Ok((indexed_transcript(conn, &session_id)?, image_places(conn, &session_id)?))
		})?;
		let mut page = crate::services::chat::read(&transcript.path, transcript.codex, before)?;
		page.find_images(&places);
		Ok(page)
	})
	.await
}

/// An image the human sent, a tool returned or a reply names, as Chat shows it
/// (F3).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn read_chat_image(
	state: State<'_, AppState>,
	session_id: String,
	key: String,
	index: usize,
) -> AppResult<String> {
	let db = state.db.clone();
	off_main(move || {
		let (transcript, places) = db.read(|conn| {
			Ok((indexed_transcript(conn, &session_id)?, image_places(conn, &session_id)?))
		})?;
		crate::services::chat::read_image(&transcript.path, transcript.codex, &key, index, &places)
	})
	.await
}

/// Keep a pasted image where the agent can read it, and answer with its path
/// (F3, ADR-0109).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn save_pasted_image(state: State<'_, AppState>, base64: String) -> AppResult<String> {
	let dir = state.data_dir.join(crate::services::chat::PASTED_IMAGES);
	off_main(move || crate::services::chat::save_pasted_image(&dir, &base64)).await
}

/// Check the index again even if the answer looked current in the UI.
/// The PTY and output checks run after this read, at the writer (ADR-0103).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn chat_question_input(
	state: State<'_, AppState>,
	session_id: String,
	observed: crate::services::terminal::TerminalOutputAck,
	call_id: Option<String>,
	input: crate::services::chat::QuestionInput,
) -> AppResult<()> {
	let db = state.db.clone();
	let terminals = state.terminals.clone();
	off_main(move || {
		let transcript = db.read(|conn| indexed_transcript(conn, &session_id))?;
		let page = crate::services::chat::read(&transcript.path, transcript.codex, None)?;
		if !page.takes_answer(call_id.as_deref(), transcript.codex) {
			return Err(AppError::InvalidInput("This question is no longer current.".into()));
		}
		terminals.question_input(&session_id, &observed, transcript.codex, &input)
	})
	.await
}

/// Where a session's transcript file is, as an absolute path.
///
/// For the sidebar row's `Copy transcript path` (F2): the file is what you feed
/// back to another agent, `jq`, or a bug report, and hunting it by hand means
/// knowing Claude's directory encoding. Addressed by the recorded store key,
/// like every other read here, so a sub-agent's nested path is right too.
///
/// **The path is returned whether or not the file is still there.** It is the
/// answer to "where does this session live", and a transcript that has been
/// moved or trashed since the last scan is exactly the case someone is copying
/// the path to investigate.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn session_transcript_path(
	state: State<'_, AppState>,
	session_id: String,
) -> AppResult<String> {
	state
		.db
		.read(|conn| Ok(indexed_transcript(conn, &session_id)?.path.to_string_lossy().into_owned()))
}

/// Full-text search across the workspace (spec F4). `project_id` optionally
/// restricts to one project. Returns up to `limit` (default 200, hard-capped at
/// 200) ranked hits.
///
/// Scoped to folders you have added, because indexing is: a project outside the
/// workspace was never parsed, so there is nothing of it to find. Reaching it
/// means adding the folder, which re-parses it with progress.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn search_sessions(
	state: State<'_, AppState>,
	query: String,
	project_id: Option<String>,
	limit: Option<usize>,
) -> AppResult<Vec<SearchHit>> {
	let limit = limit.unwrap_or(200);
	state.db.read(|conn| search::search(conn, &query, project_id.as_deref(), limit))
}

/// A Codex child has its own rollout. Only Claude children live in their
/// parent's directory. Resolve both commands against the same row (F2, F3).
struct IndexedTranscript {
	path: std::path::PathBuf,
	total: usize,
	codex: bool,
}

fn indexed_transcript(
	conn: &rusqlite::Connection,
	session_id: &str,
) -> AppResult<IndexedTranscript> {
	conn.query_row(
		"SELECT d.key, s.subagent_of, s.turn_count, s.transcript_path, p.config_dir
		 FROM sessions s
		 JOIN discovered_projects d ON d.id = s.discovered_id
		 JOIN profiles p ON p.id = d.profile_id
		 WHERE s.id = ?1",
		params![session_id],
		|row| {
			let recorded: Option<String> = row.get(3)?;
			let codex = recorded.is_some();
			let path = if let Some(path) = recorded {
				path.into()
			} else {
				let dir = row.get::<_, String>(4)?;
				let key = row.get::<_, String>(0)?;
				let parent: Option<String> = row.get(1)?;
				transcript_path(std::path::Path::new(&dir), &key, parent.as_deref(), session_id)
			};
			Ok(IndexedTranscript { path, total: row.get(2)?, codex })
		},
	)
	.map_err(|e| match e {
		rusqlite::Error::QueryReturnedNoRows => AppError::NotFound(format!("session {session_id}")),
		other => other.into(),
	})
}

/// Where an image this session's agent names may be shown from (F3, ADR-0125).
/// None of it comes from the renderer or from the reply.
pub fn image_places(conn: &rusqlite::Connection, session_id: &str) -> AppResult<Places> {
	Ok(conn.query_row(
		"SELECT s.cwd, w.path, p.config_dir
		 FROM sessions s
		 JOIN discovered_projects d ON d.id = s.discovered_id
		 JOIN profiles p ON p.id = d.profile_id
		 LEFT JOIN session_worktrees w ON w.session_id = s.id
		 WHERE s.id = ?1",
		params![session_id],
		|row| Ok(Places { cwd: row.get(0)?, checkout: row.get(1)?, store: row.get(2)? }),
	)?)
}

impl IndexedTranscript {
	fn tail(&self, id: String, limit: usize) -> AppResult<SessionPage> {
		let total = self.total;
		let offset = total.saturating_sub(limit);
		let events: Vec<SessionEvent> = if self.codex {
			// Only mapped events count towards the offset (F30).
			codex::RolloutIter::open_at(&self.path, 0)?.skip(offset).take(limit).collect()
		} else {
			EventIter::open(&self.path)?.skip_events(offset).take(limit).collect()
		};
		Ok(SessionPage { id, events, offset, limit, total })
	}
}

/// Forget which checkout a session was working in (F21).
///
/// **The human's revert**, and the only write to `session_worktrees` that does
/// not come from the bridge. The badge's control undoes a move the agent made by
/// itself, so it removes the record rather than merely ignoring it — otherwise
/// the next read resolves straight back. The next signal writes it again.
///
/// Idempotent: reverting a session that never signalled is a no-op, not an
/// error. The control is only drawn when there is something to revert, and a
/// double-click must not become a dialog.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn clear_session_worktree(state: State<'_, AppState>, session_id: String) -> AppResult<()> {
	crate::services::sessions::clear_worktree(&state.db, &session_id)
}

/// Root this session's panel on a checkout the **human** chose (F21).
///
/// The picker beside the header's branch badge. It writes the same row the
/// bridge's signal path writes, deliberately: a pick and a signal answer the
/// same question, and a second table would need a precedence rule between two
/// records of one fact. What keeps a pick from being undone by the next
/// `openFile` is a flag in the renderer's store, not a second row here — the
/// pick is in force for as long as you are looking at it, and a reload resolves
/// it from this row like any other.
///
/// **Validated against the project's own repository, not against the path
/// alone.** `worktree_paths` discovers from whatever it is handed, so checking
/// `path` against its own repository would accept any checkout of any repository
/// on the machine — a renderer bug, or a malformed call, could then root the
/// panel outside the project the route names. The renderer only ever offers this
/// project's checkouts; this is the half that does not trust it.
///
/// A path that is not a checkout of that repository — or is one whose directory
/// has since gone — is `InvalidInput`, which is the same line
/// `services/ide/protocol.rs` draws for `setWorktree`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn set_session_worktree(
	state: State<'_, AppState>,
	session_id: String,
	project_path: String,
	path: String,
) -> AppResult<()> {
	// libgit2 and a `realpath`, off the main thread (PERF-07).
	let wanted = {
		let path = path.clone();
		let project_path = project_path.clone();
		off_main(move || {
			let wanted =
				dunce::canonicalize(&path).unwrap_or_else(|_| std::path::PathBuf::from(&path));
			if !crate::services::git::worktree_paths(&project_path).contains(&wanted) {
				return Err(AppError::InvalidInput(format!(
					"{path} is not a checkout of the repository at {project_path}"
				)));
			}
			Ok(wanted)
		})
		.await?
	};
	crate::services::sessions::set_worktree(
		&state.db,
		&session_id,
		&wanted.to_string_lossy(),
		crate::epoch_ms(),
	)
}

/// Pin or unpin a session, then `sessions:changed` for its project (F2,
/// migration 0015).
///
/// A pin exempts a session from recency: it sits above the rest of its project's
/// list in the sidebar and on the project page, where it cannot be pushed below
/// the fold by whatever you touched most recently.
///
/// **Only an indexed session can be pinned.** A session spawned but never
/// messaged has no transcript and so no row (ADR-0008), and the renderer draws
/// those rows from its own store — they are already at the top of the list by the
/// live-first rule, so there is nothing a pin would buy. `NotFound` rather than a
/// silent no-op, because a pin that quietly did not happen is a mark you would
/// believe you had made.
///
/// The event rather than a return value, for the reason `delete_session` gives:
/// every list on screen is a `list_sessions` too, and the one you clicked in is
/// not the only one that just became wrong.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_session_pinned(
	app: crate::runtime::AppHandle,
	state: State<'_, AppState>,
	session_id: String,
	pinned: bool,
) -> AppResult<()> {
	let project_id =
		crate::services::sessions::set_pinned(&state.db, &session_id, pinned, crate::epoch_ms())?;
	if let Some(project_id) = project_id {
		let _ = app.emit(
			"sessions:changed",
			crate::models::SessionsChanged {
				project_id,
				session_ids: vec![session_id],
				issues: false,
				pull_requests: false,
			},
		);
	}
	Ok(())
}

/// Delete a session (F2, ADR-0027): its transcript to the OS trash, its rows out
/// of the index, then `sessions:changed` for the project it belonged to.
///
/// **Not a kill.** The renderer stops a running session first and this refuses
/// while one is running, which is the division `useRemoveProject` already draws:
/// a kill that fails has to leave the tab standing so you can see and stop the
/// process yourself, and a backend that killed silently would take that away
/// (ADR-0005). What the guard here protects is the other half — a transcript
/// moved out from under a `claude` that is still writing to it is the corruption
/// ADR-0004 exists to prevent.
///
/// **The guard is a plain check, and the caller waits.** `TerminalManager::kill`
/// signals and returns; the entry leaves the map on the *waiter* thread once
/// `child.wait()` comes back, so a `terminal_kill` → `delete_session` pair
/// arrives here microseconds apart with the session still live. `useDeleteSession`
/// waits for `terminal:exit` before calling, which is where a wait belongs:
/// every command in this crate is synchronous and therefore on the main thread,
/// and three seconds of sleep here would be three seconds of frozen window.
///
/// The event rather than a return value the caller re-broadcasts: every other
/// list on screen is a `list_sessions` too, and the one you clicked in is not
/// the only one that is now wrong.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_session(
	app: crate::runtime::AppHandle,
	state: State<'_, AppState>,
	session_id: String,
) -> AppResult<()> {
	let is_live = state.terminals.live_session_ids().contains(&session_id);
	// Off the main thread (PERF-07): moving a transcript to the OS trash is a
	// filesystem operation on a directory we do not own the speed of.
	let project_id = {
		let db = state.db.clone();
		let claude_dir = state.claude_dir.clone();
		let session_id = session_id.clone();
		off_main(move || crate::services::sessions::delete(&db, &claude_dir, &session_id, is_live))
			.await?
	};

	// Same shape the indexer emits, so `useSessionsSync` needs nothing new: the
	// project whose list changed, and the ids that changed in it. `None` means
	// the session's store directory belongs to no project in the workspace —
	// nothing is listing it, so there is nothing to tell.
	if let Some(project_id) = project_id {
		let _ = app.emit(
			"sessions:changed",
			crate::models::SessionsChanged {
				project_id,
				session_ids: vec![session_id],
				issues: false,
				pull_requests: false,
			},
		);
	}
	Ok(())
}

/// Where a session's transcript lives, addressed by the store directory we
/// recorded for it. A sub-agent's is nested under its parent's id:
/// `<store dir>/<parent>/subagents/agent-*.jsonl`.
fn transcript_path(
	claude_dir: &std::path::Path,
	key: &str,
	subagent_of: Option<&str>,
	session_id: &str,
) -> std::path::PathBuf {
	match subagent_of {
		Some(parent) => claude::subagent_transcript_path(claude_dir, key, parent, session_id),
		None => claude::transcript_path_by_key(claude_dir, key, session_id),
	}
}
