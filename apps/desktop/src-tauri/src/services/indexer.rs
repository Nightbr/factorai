use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::runtime::{AppHandle, Emitter};
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use tracing::{debug, info, warn};

use crate::agents::{claude, codex};
use crate::commands::projects::reconcile;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::models::{IndexerPhase, IndexerProgress, PullRequestSource, SessionsChanged};
use crate::services::issue_keys;
use crate::services::jsonl::{
	derive_title, flatten_message_text, title_display, tool_use_paths, EventIter,
};
use crate::services::pull_request_links::{self, Finder, Found};

/// Which version of `index_session` wrote a `sessions` row.
///
/// **Bump this whenever the parse learns to extract something new**, and every
/// existing row is reparsed once on the next scan — see migration 0009 for why
/// a derived column cannot be backfilled any other way, and why the ad-hoc test
/// this replaced could not generalise.
///
/// 1 — `last_touched`, the last absolute path an agent's tools named (F21).
/// 2 — `touched_paths`, the same signal widened to shell commands and kept as a
///     list, because that harvest is loose enough that one value is mostly noise
///     (F21, migration 0010).
/// 3 — `title` reads transcript marker tags instead of showing them raw: a
///     `!`-command or slash command is unwrapped to how it was typed, and
///     injected context (the local-command caveat, `<system-reminder>`, the IDE
///     note) is skipped in favour of the first user message that carried intent
///     (specs/02-data-model.md § "Persistence implications").
/// 4 — Codex image attachment markers are omitted from thread names and
///     first-message titles (specs/05-features.md § F30).
/// 5 — The closing tag and adjacent image label are omitted too.
/// 6 — A row indexed before the first user message was written, and so titled
///     by its id, takes that message's title from a later tail.
/// 7 — The issue keys a session names, into `session_issue_keys` (F34).
/// 8 — The numbers and URLs of a forge's issues, into the same table.
/// 9 — `touched_paths` reads `~/`, `$HOME/` and `${HOME}/` in shell commands
///     (F21).
/// 10 — A path in a shell command keeps the spaces its quotes or escapes hold
///      (F21).
/// 11 — `touched_paths` reads a Codex session's tool calls (F21, F30).
/// 12 — The pull requests a session created or worked on, into
///      `session_pull_requests` (F33).
const PARSE_VERSION: i64 = 12;

/// How many recent paths a session keeps. See migration 0010 for why a list at
/// all, and why the number is not doing any selecting.
const TOUCHED_PATHS_KEPT: usize = 8;

/// Where a session's stored title came from, so a tail parse knows what it is
/// beating (PERF-03, migration 0021).
///
/// The full parse settles precedence by reading the whole file. The tail parse
/// sees only what was appended, so `custom` beating `ai` — a `/rename` is not
/// undone by Claude retitling the session afterwards — has to survive in the
/// row rather than in the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TitleKind {
	Custom,
	Ai,
	Derived,
}

impl TitleKind {
	fn as_str(self) -> &'static str {
		match self {
			Self::Custom => "custom",
			Self::Ai => "ai",
			Self::Derived => "derived",
		}
	}
}

/// What the `sessions` row already knows, read once per candidate file.
///
/// Two jobs: the `(mtime, size, parse_version)` triple decides whether there is
/// anything to do at all, and the rest is what an incremental re-index resumes
/// from.
struct CachedSession {
	discovered_id: i64,
	subagent_of: Option<String>,
	mtime: i64,
	size: i64,
	parse_version: i64,
	indexed_bytes: i64,
	title_kind: Option<String>,
	title: String,
	turn_count: i64,
	created_at: i64,
	cwd: Option<String>,
	last_cwd: Option<String>,
	touched_paths: Option<String>,
}

impl CachedSession {
	/// An unrecognised value is treated as `Derived`, the weakest of the three,
	/// so a row written by something that did not know the vocabulary cannot
	/// outrank a real title. `None` never reaches here: it is one of the
	/// conditions that refuses the tail path outright.
	fn kind(&self) -> TitleKind {
		match self.title_kind.as_deref() {
			Some("custom") => TitleKind::Custom,
			Some("ai") => TitleKind::Ai,
			_ => TitleKind::Derived,
		}
	}
}

pub type ProgressCb = Arc<dyn Fn(IndexerProgress) + Send + Sync>;
pub type ChangedCb = Arc<dyn Fn(SessionsChanged) + Send + Sync>;
/// The session ids that currently have a live PTY. Injected rather than read
/// from `TerminalManager` directly, for the same reason the emit callbacks are:
/// the indexer's tests build one without a Tauri runtime. Defaults to "nothing
/// is live", which is the right answer for a scan that has no terminals behind
/// it at all.
pub type LiveIdsCb = Arc<dyn Fn() -> HashSet<String> + Send + Sync>;
/// Called once per full scan: kill any footer shell whose own working directory
/// has gone (F23, ADR-0032). Injected for the same reason `LiveIdsCb` is — the
/// indexer's tests build one with no `TerminalManager` behind it — and a no-op
/// by default, which is the right answer for a scan with no terminals at all.
///
/// **The scan is the trigger because it is already the pass that stats the
/// filesystem**, and the reap asks a question of the same shape one directory
/// deeper. It deliberately does *not* read the `missing` flag that pass writes:
/// that flag is the project root's, it flips back when a folder returns, and a
/// kill does not.
pub type ReapShellsCb = Arc<dyn Fn() + Send + Sync>;

/// Owns the scan + watcher. Cheap to clone (Arc internals). Emit is wired
/// via callbacks so tests can construct an Indexer without a Tauri runtime.
///
/// **Parsing is gated on the workspace.** Discovery is cheap and global — we
/// list every directory in every agent's store — but only folders you added get
/// their transcripts read and tokenized. Search is scoped the same way, so
/// indexing anything else would be work no query can reach.
#[derive(Clone)]
pub struct Indexer {
	db: Db,
	on_progress: ProgressCb,
	on_changed: ChangedCb,
	live_ids: LiveIdsCb,
	reap_shells: ReapShellsCb,
	/// Held while one transcript is read and written. The watcher and a full scan are
	/// on two threads, and both would append the same new part of a file.
	indexing: Arc<Mutex<()>>,
}

/// One agent directory that belongs to a folder in the workspace: everything
/// needed to index it, resolved once per scan.
struct LinkedDir {
	discovered_id: i64,
	project_id: String,
	/// Which agent's store this is, read through the profile that owns the row
	/// (F25). Kept for the `path` assertion and for the one branch a second agent
	/// will add there.
	agent: String,
	/// The config directory the profile points at — **carried on the row rather
	/// than held by the indexer**, because there are now N of them and this is
	/// the one that this directory is inside (F25 slice 2).
	config_dir: String,
	key: String,
}

impl LinkedDir {
	/// Where this directory lives. The only place the scan needs to know whose
	/// store it is reading — and so the one place a second agent adds a branch.
	/// Until then every row is Claude's, which `discover` guarantees.
	fn path(&self) -> PathBuf {
		match self.agent.as_str() {
			// Codex keeps no per-folder directory (F30 § "Discovery"): every
			// rollout sits under one `sessions/` tree and `index_dir` picks the
			// ones whose first line names this folder.
			crate::agents::CODEX => Path::new(&self.config_dir).join(codex::SESSIONS_SUBDIR),
			_ => Path::new(&self.config_dir).join("projects").join(&self.key),
		}
	}

	fn is_codex(&self) -> bool {
		self.agent == crate::agents::CODEX
	}
}

/// A running Codex session's rollout, and how much of it the index has seen.
struct LiveRollout {
	path: PathBuf,
	indexed_size: i64,
	subagent_of: Option<String>,
	discovered_id: i64,
	project_id: String,
	config_dir: String,
}

/// Which agent wrote a transcript, and what its store says from the side
/// (F30): Codex's thread names live in `session_index.jsonl`, not in the file.
pub struct TranscriptSource<'a> {
	pub agent: &'a str,
	pub names: &'a HashMap<String, String>,
}

/// What indexing a transcript that changed says about it.
pub struct Indexed {
	pub session_id: String,
	/// It names an issue it did not name before (F34).
	pub new_keys: bool,
	/// It links a pull request it did not link before (F33).
	pub new_pull_requests: bool,
}

/// The two readers behind one loop: same events, same byte accounting.
enum Transcript {
	Claude(EventIter, Finder),
	Codex(codex::RolloutIter),
}

impl Transcript {
	fn complete_bytes(&self) -> u64 {
		match self {
			Self::Claude(it, _) => it.complete_bytes(),
			Self::Codex(it) => it.complete_bytes(),
		}
	}

	/// The pull requests found so far (F33).
	fn take_pull_requests(&mut self) -> Vec<Found> {
		match self {
			Self::Claude(_, finder) => finder.take(),
			Self::Codex(it) => it.take_pull_requests(),
		}
	}
}

impl Iterator for Transcript {
	type Item = crate::models::SessionEvent;
	fn next(&mut self) -> Option<Self::Item> {
		match self {
			Self::Claude(it, finder) => {
				let event = it.next()?;
				finder.read_claude(&event);
				Some(event)
			}
			Self::Codex(it) => it.next(),
		}
	}
}

/// The session id a transcript file names, per agent's filename scheme.
fn transcript_id(dir: &LinkedDir, path: &Path) -> Option<String> {
	if dir.is_codex() {
		codex::session_id_of(path)
	} else {
		path.file_stem().and_then(|s| s.to_str()).map(str::to_owned)
	}
}

impl Indexer {
	/// Build an indexer wired to a live Tauri AppHandle. Used in production.
	///
	/// **No config directory is held.** There are as many as there are profiles
	/// (F25), and the set changes while the app runs — so every pass reads
	/// `profiles` instead, which is what makes a profile created a second ago get
	/// scanned without a restart.
	pub fn for_app(db: Db, app: AppHandle) -> Self {
		let app_progress = app.clone();
		let app_changed = app;
		Self {
			db,
			on_progress: Arc::new(move |p| {
				let _ = app_progress.emit("indexer:progress", p);
			}),
			on_changed: Arc::new(move |s| {
				let _ = app_changed.emit("sessions:changed", s);
			}),
			live_ids: Arc::new(HashSet::new),
			reap_shells: Arc::new(|| {}),
			indexing: Arc::default(),
		}
	}

	/// Teach the indexer which sessions are live, so the reap pass can spare
	/// them and [`Self::scan_live_codex`] can read them. A builder rather than a constructor argument because `setup()`
	/// builds the `TerminalManager` alongside this, and neither should have to
	/// know which is constructed first.
	pub fn with_live_ids(mut self, live_ids: LiveIdsCb) -> Self {
		self.live_ids = live_ids;
		self
	}

	/// Teach the indexer to reap footer shells whose directory has gone
	/// (ADR-0032). A builder for the same reason as `with_live_ids`.
	pub fn with_shell_reap(mut self, reap_shells: ReapShellsCb) -> Self {
		self.reap_shells = reap_shells;
		self
	}

	/// Build an indexer with explicit emit callbacks. Useful for tests that
	/// want to capture or ignore events.
	pub fn with_callbacks(db: Db, on_progress: ProgressCb, on_changed: ChangedCb) -> Self {
		Self {
			db,
			on_progress,
			on_changed,
			live_ids: Arc::new(HashSet::new),
			reap_shells: Arc::new(|| {}),
			indexing: Arc::default(),
		}
	}

	pub fn db(&self) -> &Db {
		&self.db
	}

	/// Discover what the agents' stores hold, link it to the workspace, then
	/// index every folder in the workspace.
	pub fn full_scan(&self) -> AppResult<()> {
		self.discover()?;
		self.refresh_missing()?;
		// After the stat pass, not before: a folder that came back this scan
		// should not have its shells reaped on the strength of the last one.
		(self.reap_shells)();

		let dirs = self.db.with(|conn| linked_dirs(conn, None))?;
		info!(count = dirs.len(), "scanning workspace projects");
		self.emit_progress(0, dirs.len() as u32, IndexerPhase::Scanning);

		let mut processed = 0u32;
		for dir in &dirs {
			if let Err(e) = self.index_dir(dir) {
				warn!(key = %dir.key, error = %e, "project scan failed");
			}
			processed += 1;
			self.emit_progress(processed, dirs.len() as u32, IndexerPhase::Parsing);
		}

		self.emit_progress(processed, dirs.len() as u32, IndexerPhase::Idle);
		info!("scan complete");
		Ok(())
	}

	/// Index one workspace project — every agent directory linked to its folder.
	/// Called when a project is added, since nothing was parsed for it before.
	pub fn scan_project(&self, project_id: &str) -> AppResult<()> {
		self.discover()?;
		let dirs = self.db.with(|conn| linked_dirs(conn, Some(project_id)))?;
		self.emit_progress(0, dirs.len() as u32, IndexerPhase::Scanning);
		let mut processed = 0u32;
		for dir in &dirs {
			if let Err(e) = self.index_dir(dir) {
				warn!(key = %dir.key, error = %e, "project scan failed");
			}
			processed += 1;
			self.emit_progress(processed, dirs.len() as u32, IndexerPhase::Parsing);
		}
		self.emit_progress(processed, dirs.len() as u32, IndexerPhase::Idle);
		Ok(())
	}

	/// Record every directory each profile's store holds, and link it to the
	/// workspace folder it describes. No transcript is parsed in full here.
	///
	/// **One walk per profile** (F25 slice 2). The same repository under two
	/// config directories is two rows keyed `(profile_id, key)`, which is what
	/// the unique index in migration 0018 exists for: before it, the second one
	/// could not be recorded at all.
	///
	/// A profile whose directory is absent contributes nothing and **is not
	/// treated as an empty store**. Nothing here deletes, so discovery is safe
	/// either way; the rule that matters is `index_dir`'s, which refuses to reap
	/// a directory it cannot read.
	pub fn discover(&self) -> AppResult<()> {
		let profiles = self.db.with(crate::services::profiles::list)?;
		// Each profile's store is walked by its agent's discovery (ADR-0060,
		// F30 § "Discovery"); a profile whose agent has none is skipped.
		let found: Vec<(String, Vec<crate::agents::Discovered>)> = profiles
			.iter()
			.filter_map(|p| {
				let dir = Path::new(&p.config_dir);
				let discovered = match p.agent.as_str() {
					crate::agents::CLAUDE => claude::discover(dir),
					crate::agents::CODEX => codex::discover(dir),
					_ => return None,
				};
				Some((p.id.clone(), discovered))
			})
			.collect();
		// The repository walks `reconcile` used to do inside this transaction
		// (PERF-08). On a pooled reader, so they do not wait for the writer
		// either.
		let owners = self.db.read(crate::commands::projects::checkout_owners)?;
		self.db.with_mut(|conn| {
			let tx = conn.transaction()?;
			{
				let mut stmt = tx.prepare(
					"INSERT INTO discovered_projects(profile_id, key, real_path) VALUES(?1, ?2, ?3)
					 ON CONFLICT(profile_id, key) DO UPDATE SET
					   real_path = COALESCE(excluded.real_path, discovered_projects.real_path)",
				)?;
				for (profile_id, dirs) in &found {
					for d in dirs {
						stmt.execute(params![profile_id, d.key, d.real_path])?;
					}
				}
			}
			reconcile(&tx, &owners)?;
			tx.commit()?;
			Ok(())
		})
	}

	/// Restate which workspace folders are gone from disk.
	///
	/// Once per scan rather than per `list_projects` call: that query is polled
	/// every 2s, and this answer changes when someone deletes a directory (F1).
	fn refresh_missing(&self) -> AppResult<()> {
		let rows: Vec<(String, String)> = self.db.with(|conn| {
			let mut stmt = conn.prepare("SELECT id, real_path FROM projects")?;
			let rows = stmt
				.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
				.collect::<rusqlite::Result<Vec<_>>>()?;
			Ok(rows)
		})?;
		self.db.with_mut(|conn| {
			let tx = conn.transaction()?;
			{
				let mut stmt = tx.prepare("UPDATE projects SET missing = ?2 WHERE id = ?1")?;
				for (id, real_path) in &rows {
					let missing = !Path::new(real_path).is_dir();
					stmt.execute(params![id, missing as i64])?;
				}
			}
			tx.commit()?;
			Ok(())
		})
	}

	/// Re-index one agent directory, addressed by its path on disk. The
	/// watcher's entry point: it sees a changed `.jsonl` and knows only which
	/// directory it sat in.
	///
	/// A directory that isn't linked to a workspace folder is skipped, which is
	/// how "new Claude activity in a project you never added" stays silent.
	///
	/// **The profile is a parameter, not something derived from the path** (F25
	/// slice 2). `key` is the directory's name, and the same repository under two
	/// config directories produces the same one — so the caller, which knows
	/// which watched root the event arrived under, is the only thing that can
	/// say which store this is.
	pub fn scan_dir_path(&self, profile_id: &str, dir: &Path) -> AppResult<()> {
		let Some(key) = dir.file_name().and_then(|s| s.to_str()) else {
			return Err(AppError::InvalidInput("project dir name not utf-8".into()));
		};
		// A directory that appeared since the last scan has no row yet. Resolving
		// it here is what makes the *first* session in a freshly added folder show
		// up without waiting for a restart.
		if self.db.with(|conn| discovered_id_for(conn, profile_id, key))?.is_none() {
			self.discover()?;
		}
		let linked = self.db.with(|conn| {
			let sql = format!("{LINKED_SELECT} AND d.profile_id = ?1 AND d.key = ?2");
			Ok(conn.query_row(&sql, params![profile_id, key], map_linked).optional()?)
		})?;
		match linked {
			Some(dir) => self.index_dir(&dir),
			None => {
				debug!(?dir, "ignoring activity outside the workspace");
				Ok(())
			}
		}
	}

	/// A changed Codex rollout (F30): its first line says which folder it
	/// belongs to, and that folder is the key. The watcher hands the file here
	/// rather than a directory because Codex has no per-folder directory to
	/// hand.
	///
	/// `false` when that line is not written yet. The caller asks again: on macOS
	/// no event comes for it while Codex holds the file open.
	pub fn scan_codex_file(&self, profile_id: &str, path: &Path) -> AppResult<bool> {
		// Asked first, or a line finished between the two would be missed.
		let starting = codex::is_starting(path);
		let Some(meta) = codex::read_meta(path) else {
			debug!(?path, starting, "codex rollout has no session_meta");
			return Ok(!starting);
		};
		if self.db.with(|conn| discovered_id_for(conn, profile_id, &meta.cwd))?.is_none() {
			self.discover()?;
		}
		let linked = self.db.with(|conn| {
			let sql = format!("{LINKED_SELECT} AND d.profile_id = ?1 AND d.key = ?2");
			Ok(conn.query_row(&sql, params![profile_id, meta.cwd], map_linked).optional()?)
		})?;
		match linked {
			Some(dir) => self.index_dir(&dir)?,
			None => debug!(?path, "ignoring a codex rollout outside the workspace"),
		}
		Ok(true)
	}

	/// Names live beside the rollouts, so one title-index event can affect
	/// sessions in several workspace folders under this profile (F30).
	pub fn scan_codex_names(&self, profile_id: &str) -> AppResult<()> {
		let dirs = self.db.read(|conn| {
			let sql = format!("{LINKED_SELECT} AND d.profile_id = ?1 AND p.agent = 'codex'");
			let mut stmt = conn.prepare(&sql)?;
			let rows = stmt.query_map(params![profile_id], map_linked)?;
			Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
		})?;
		for dir in dirs {
			if let Err(e) = self.index_dir(&dir) {
				warn!(key = %dir.key, error = %e, "codex name refresh failed");
			}
		}
		Ok(())
	}

	/// Index the live Codex sessions whose rollout changed size since it was read
	/// (F30 § "Discovery"). Codex keeps a rollout open for as long as the session
	/// runs, and macOS reports a write to an open file only when it is closed, so
	/// no event says that a running session moved on.
	///
	/// Only sessions that have a row, which [`Self::scan_codex_file`] gives a new one.
	pub fn scan_live_codex(&self) -> AppResult<()> {
		let live = (self.live_ids)();
		if live.is_empty() {
			return Ok(());
		}
		let rows = self.db.read(|conn| {
			let mut stmt = conn.prepare(
				"SELECT s.transcript_path, s.file_size, s.subagent_of, d.id, d.project_id, p.config_dir
				   FROM sessions s
				   JOIN discovered_projects d ON d.id = s.discovered_id
				   JOIN profiles p ON p.id = d.profile_id
				  WHERE s.id = ?1 AND p.agent = 'codex' AND d.project_id IS NOT NULL
				    AND s.transcript_path IS NOT NULL",
			)?;
			let mut rows = Vec::new();
			for id in &live {
				let row = stmt.query_row([id], |r| {
					Ok(LiveRollout {
						path: r.get::<_, String>(0)?.into(),
						indexed_size: r.get(1)?,
						subagent_of: r.get(2)?,
						discovered_id: r.get(3)?,
						project_id: r.get(4)?,
						config_dir: r.get(5)?,
					})
				});
				rows.extend(row.optional()?);
			}
			Ok(rows)
		})?;
		for row in rows {
			// Gone or unreadable is the next full pass's business, not this one's.
			let Ok(meta) = std::fs::metadata(&row.path) else { continue };
			if meta.len() as i64 == row.indexed_size {
				continue;
			}
			let names = codex::thread_names(Path::new(&row.config_dir));
			let source = TranscriptSource { agent: crate::agents::CODEX, names: &names };
			let parent = row.subagent_of.as_deref();
			match self.index_session_if_changed(row.discovered_id, &row.path, parent, &source) {
				Ok(Some(indexed)) => (self.on_changed)(SessionsChanged {
					project_id: row.project_id,
					session_ids: vec![indexed.session_id],
					issues: indexed.new_keys,
					pull_requests: indexed.new_pull_requests,
				}),
				Ok(None) => {}
				Err(e) => warn!(path = ?row.path, error = %e, "live codex session index failed"),
			}
		}
		Ok(())
	}

	/// Parse every transcript in one linked directory that has changed since we
	/// last looked.
	fn index_dir(&self, dir: &LinkedDir) -> AppResult<()> {
		let session_files: Vec<(PathBuf, Option<String>)> = if dir.is_codex() {
			// Every rollout in the store whose first line names this folder.
			// The store may legitimately be empty or absent before the first turn
			// of the first session; either way there is nothing to reap from a
			// listing we could not take.
			if !dir.path().is_dir() {
				return Ok(());
			}
			codex::rollouts(Path::new(&dir.config_dir))
				.into_iter()
				.filter_map(|path| {
					let meta = codex::read_meta(&path)?;
					(meta.cwd == dir.key).then_some((path, meta.parent_thread_id))
				})
				.collect()
		} else {
			match std::fs::read_dir(dir.path()) {
				Ok(rd) => rd
					.filter_map(Result::ok)
					.map(|e| e.path())
					.filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
					.map(|path| (path, None))
					.collect(),
				// Nothing below runs, the reap included. An unreadable directory and
				// an empty one are different answers, and only one of them may delete
				// rows — a store that has vanished (Claude uninstalled, CLAUDE_HOME
				// moved) must leave the index alone rather than empty it.
				Err(_) => return Ok(()),
			}
		};
		// Codex's own name for each thread, read once per pass (F30 § "Transcripts").
		let names = if dir.is_codex() {
			codex::thread_names(Path::new(&dir.config_dir))
		} else {
			Default::default()
		};

		// Every id this directory holds a transcript for, built as we go and
		// handed to the reap below. Sub-agents are in it too: their rows carry
		// the parent's `discovered_id`, so a set of top-level ids alone would
		// read every agent transcript as deleted.
		let mut on_disk: HashSet<String> = HashSet::new();

		let mut changed_ids: Vec<String> = Vec::new();
		let mut new_keys = false;
		let mut new_pull_requests = false;
		for (session_path, parent) in &session_files {
			if let Some(id) = transcript_id(dir, session_path) {
				on_disk.insert(id);
			}
			let source = TranscriptSource { agent: &dir.agent, names: &names };
			match self.index_session_if_changed(
				dir.discovered_id,
				session_path,
				parent.as_deref(),
				&source,
			) {
				Ok(Some(indexed)) => {
					new_keys |= indexed.new_keys;
					new_pull_requests |= indexed.new_pull_requests;
					changed_ids.push(indexed.session_id);
				}
				Ok(None) => {}
				Err(e) => warn!(path = ?session_path, error = %e, "session index failed"),
			}
		}

		// Sub-agent transcripts: Claude Code writes each agent a session spawns
		// to <session-id>/subagents/agent-*.jsonl. Same JSONL shape, same
		// parsing — but marked `subagent_of` so the UI can nest them under
		// their parent and never try to resume one.
		//
		// They index against the *parent's* directory, `dir.discovered_id`: a
		// `subagents/` folder is part of a session, not a directory of the
		// store, which is the whole bug this replaced.
		//
		// Codex children were already indexed from their own rollouts above.
		for (session_path, _) in session_files.iter().filter(|_| !dir.is_codex()) {
			if let Some(session_id) = session_path.file_stem().and_then(|s| s.to_str()) {
				for agent_path in subagent_files(session_path) {
					if let Some(id) = agent_path.file_stem().and_then(|s| s.to_str()) {
						on_disk.insert(id.to_string());
					}
					match self.index_session_if_changed(
						dir.discovered_id,
						&agent_path,
						Some(session_id),
						&TranscriptSource { agent: &dir.agent, names: &names },
					) {
						Ok(Some(indexed)) => {
							new_pull_requests |= indexed.new_pull_requests;
							changed_ids.push(indexed.session_id);
						}
						Ok(None) => {}
						Err(e) => warn!(path = ?agent_path, error = %e, "sub-agent index failed"),
					}
				}
			}
		}

		if let Err(e) = self.reap_deleted(dir.discovered_id, &on_disk) {
			warn!(key = %dir.key, error = %e, "reap of deleted transcripts failed");
		}

		// No aggregate refresh here any more. `projects` carried `session_count`
		// and `last_session_at` columns when it was a mirror of the store; the
		// workspace table doesn't, and `PROJECT_SELECT` counts through
		// `discovered_projects` at query time instead — where the "sub-agents
		// don't count" rule now lives.

		if !changed_ids.is_empty() {
			(self.on_changed)(SessionsChanged {
				project_id: dir.project_id.clone(),
				session_ids: changed_ids,
				issues: new_keys,
				pull_requests: new_pull_requests,
			});
		}
		Ok(())
	}

	/// Drop the rows of one directory whose transcripts are no longer on disk,
	/// with their FTS entries, in one transaction.
	///
	/// `index_session_if_changed` only ever upserts, so nothing used to walk the
	/// other way and a deleted transcript stayed indexed forever — 147 rows
	/// against 80 files on the machine this was found on. The visible symptom is
	/// worse than a stale count: the row still has a title, so a search hit opens
	/// it, finds no transcript, and spawns `claude --session-id <id>` rather than
	/// `--resume`. That is exactly what ADR-0008 specifies, but the effect is
	/// that you click a 1721-turn conversation and land in an empty new session
	/// wearing its title.
	///
	/// Deliberately not a probe per read: the caller already holds the directory
	/// listing, so the answer is a set difference rather than a `stat` per row.
	///
	/// **A live session is exempt.** Rows only ever come from transcripts, so the
	/// ADR-0008 window — a session spawned but not yet messaged, which has no
	/// file — has no row to reap either. The case this guards is the other one:
	/// a transcript deleted out from under a session that is still running, where
	/// dropping the row would take the title off a tab the user is looking at.
	fn reap_deleted(
		&self,
		discovered_id: i64,
		on_disk: &HashSet<String>,
	) -> AppResult<Vec<String>> {
		let indexed: Vec<String> = self.db.with(|conn| {
			let mut stmt = conn.prepare("SELECT id FROM sessions WHERE discovered_id = ?1")?;
			let ids = stmt
				.query_map(params![discovered_id], |r| r.get::<_, String>(0))?
				.collect::<rusqlite::Result<Vec<_>>>()?;
			Ok(ids)
		})?;

		let live = (self.live_ids)();
		let gone: Vec<String> =
			indexed.into_iter().filter(|id| !on_disk.contains(id) && !live.contains(id)).collect();
		if gone.is_empty() {
			return Ok(gone);
		}

		self.db.with_mut(|conn| {
			let tx = conn.transaction()?;
			{
				let mut del_fts = tx.prepare("DELETE FROM messages WHERE session_id = ?1")?;
				// F21's checkout record. This is what `ON DELETE CASCADE` used to do,
				// moved here when migration 0007 dropped the foreign key: the record
				// is keyed by an id we minted and has to be writable before the scan
				// has seen a transcript, so its lifetime cannot hang off `sessions`.
				// **This is the right place for it** — the reap already exempts live
				// sessions, which is the same guard the checkout needs.
				let mut del_wt =
					tx.prepare("DELETE FROM session_worktrees WHERE session_id = ?1")?;
				// F22's origin record, here for exactly the same reason and with the
				// same shape: no foreign key, because the runner writes it at spawn
				// and the `sessions` row does not exist yet (migration 0013).
				let mut del_rt =
					tx.prepare("DELETE FROM session_routines WHERE session_id = ?1")?;
				let mut del_row = tx.prepare("DELETE FROM sessions WHERE id = ?1")?;
				for id in &gone {
					// F34's links, F33's and F3's queue, which have no foreign key for
					// the same reason.
					crate::services::issues::forget_session(&tx, id)?;
					pull_request_links::forget_session(&tx, id)?;
					crate::services::chat_queue::forget_session(&tx, id)?;
					del_fts.execute(params![id])?;
					del_wt.execute(params![id])?;
					del_rt.execute(params![id])?;
					del_row.execute(params![id])?;
				}
			}
			tx.commit()?;
			Ok(())
		})?;

		info!(count = gone.len(), discovered_id, "reaped sessions whose transcript is gone");
		Ok(gone)
	}

	/// Index one .jsonl. Returns the session if it was reindexed (or
	/// newly indexed), `None` if the cached `(mtime, size)` already matched.
	/// `subagent_of` marks the file as a sub-agent transcript belonging to
	/// that parent session.
	pub fn index_session_if_changed(
		&self,
		discovered_id: i64,
		session_path: &Path,
		subagent_of: Option<&str>,
		source: &TranscriptSource<'_>,
	) -> AppResult<Option<Indexed>> {
		let _indexing = self.indexing.lock();
		let session_id = match source.agent {
			crate::agents::CODEX => codex::session_id_of(session_path)
				.ok_or_else(|| AppError::InvalidInput("not a codex rollout filename".into()))?,
			_ => match session_path.file_stem().and_then(|s| s.to_str()) {
				Some(name) => name.to_string(),
				None => return Err(AppError::InvalidInput("session filename not utf-8".into())),
			},
		};
		// Where the file is, for an agent whose path is not derivable from the
		// id and the folder (migration 0022). NULL for Claude, whose path is.
		let transcript_path = (source.agent == crate::agents::CODEX)
			.then(|| session_path.to_string_lossy().into_owned());

		let meta = std::fs::metadata(session_path)?;
		let mtime_ms = meta
			.modified()?
			.duration_since(std::time::UNIX_EPOCH)
			.map(|d| d.as_millis() as i64)
			.unwrap_or(0);
		let size = meta.len() as i64;

		let cached: Option<CachedSession> = self.db.with(|conn| {
			Ok(conn
				.query_row(
					// `parse_version` is not a fact about the file: it is "which
					// version of this function wrote the row". The rest is what an
					// incremental re-index resumes from (PERF-03).
					"SELECT file_mtime, file_size, parse_version, indexed_bytes, title_kind, \
					        title, turn_count, created_at, cwd, last_cwd, touched_paths, \
					        discovered_id, subagent_of \
					   FROM sessions WHERE id = ?1",
					params![session_id],
					|row| {
						Ok(CachedSession {
							mtime: row.get(0)?,
							size: row.get(1)?,
							parse_version: row.get(2)?,
							indexed_bytes: row.get(3)?,
							title_kind: row.get(4)?,
							title: row.get(5)?,
							turn_count: row.get(6)?,
							created_at: row.get(7)?,
							cwd: row.get(8)?,
							last_cwd: row.get(9)?,
							touched_paths: row.get(10)?,
							discovered_id: row.get(11)?,
							subagent_of: row.get(12)?,
						})
					},
				)
				.ok())
		})?;
		// **A row written by an older parser is reparsed even when the file has not
		// changed** (F21, migration 0009). `ALTER TABLE ... ADD COLUMN` cannot fill
		// a column derived from the transcript, so without this a session keeps its
		// stale answer until it is next messaged — which for a finished session is
		// never, and finished sessions are most of them.
		//
		// It costs one reparse per pre-existing session per bump, and it cannot
		// loop: the row is written with `PARSE_VERSION` whatever the transcript
		// turned out to contain. That is what the version stamp buys over 0008's
		// `last_cwd IS NULL` test, which would never converge for a session that
		// legitimately has nothing to find.
		// Codex stores names outside the rollout. A rename can change that file
		// without touching the transcript, so the file stat alone cannot skip it
		// (specs/05-features.md § F30).
		let parent_changed =
			cached.as_ref().is_some_and(|c| c.subagent_of.as_deref() != subagent_of);
		let codex_name_changed = source.agent == crate::agents::CODEX
			&& cached.as_ref().is_some_and(|c| match source.names.get(&session_id) {
				Some(name) => c.kind() != TitleKind::Ai || c.title != name.as_str(),
				None => c.kind() == TitleKind::Ai,
			});
		if let Some(c) = &cached {
			// **A file that moved keeps its mtime and size**, so the stat alone
			// would skip it and leave the row naming the directory it left.
			// Claude Code does exactly this to a live session's transcript when
			// the agent enters one of its own worktrees.
			if (c.mtime, c.size) == (mtime_ms, size)
				&& c.discovered_id == discovered_id
				&& c.parse_version >= PARSE_VERSION
				&& !parent_changed
				&& !codex_name_changed
			{
				return Ok(None);
			}
		}

		// **Only the appended tail, when the file only grew** (PERF-03). Every
		// condition here is a way the prefix could have stopped being what we
		// already indexed: an older parser wrote the row, the row predates
		// `title_kind` and so cannot say what a tail title would be beating, the
		// file shrank, or nothing has been indexed yet.
		let mut resume = cached.as_ref().filter(|c| {
			!parent_changed
				&& !codex_name_changed
				&& c.parse_version >= PARSE_VERSION
				&& c.title_kind.is_some()
				&& c.indexed_bytes > 0
				&& size >= c.indexed_bytes
		});
		// The offset is only worth anything if the bytes before it are still the
		// bytes we read. A transcript that was rewritten to the same size or
		// larger passes every test above and would resume mid-line.
		if let Some(c) = resume {
			if !crate::services::jsonl::is_line_boundary(session_path, c.indexed_bytes as u64)? {
				debug!(%session_id, "resume offset is not a line boundary — parsing in full");
				resume = None;
			}
		}

		debug!(%session_id, tail = resume.is_some(), "indexing session");
		let mut title_source: Option<String> = None;
		let mut first_ts: Option<i64> = None;
		let mut last_ts: Option<i64> = None;
		let mut turn_count: i64 = 0;
		let mut cwd: Option<String> = None;
		// Where the session *ended up*, as opposed to where it started (F21). Both
		// are kept because neither answers the other's question: `cwd` is what the
		// transcript's directory is derived from, and this is what tells us the
		// agent moved. Migration 0008 has why the churn in between is harmless.
		let mut last_cwd: Option<String> = None;
		// The recent absolute paths the agent's tools named (F21, migration 0010).
		// The signal for an agent that drives another checkout by absolute path and
		// so never moves its own cwd — the shape that reached a user on 2026-08-24,
		// twice, the second time through `Bash` alone.
		let mut touched_paths: Vec<String> = Vec::new();
		// Where a command's `~/` and `$HOME/` lead. The host that indexes a
		// transcript is the one its commands ran on (ADR-0098).
		let home = dirs::home_dir();
		// Issue keys, each with when it was first named (F34).
		let mut named: HashMap<issue_keys::Named, i64> = HashMap::new();
		// F10, ADR-0083. Timestamp, absolute event ordinal and index into this batch.
		let mut latest_reply: Option<(i64, i64, usize)> = None;
		let mut fts_rows: Vec<(String, String)> = Vec::new(); // (role, body)
															  // Two independent title sources, kept apart so precedence is decided once
															  // at the end rather than by whichever line happens to come last in the
															  // file: `/rename` always beats Claude's own auto-title.
		let mut custom_title: Option<String> = None;
		let mut ai_title: Option<String> = None;

		// On the tail path the accumulators start from what the row already knows,
		// so a value the tail never mentions keeps its answer: the count adds up,
		// the first cwd and the first timestamp are already decided, and the
		// touched-path window slides rather than restarting.
		if let Some(c) = resume {
			turn_count = c.turn_count;
			cwd = c.cwd.clone();
			last_cwd = c.last_cwd.clone();
			first_ts = Some(c.created_at);
			if let Some(json) = &c.touched_paths {
				touched_paths = serde_json::from_str(json).unwrap_or_default();
			}
		}

		let offset = resume.map(|c| c.indexed_bytes as u64).unwrap_or(0);
		let finder = Finder::starting_at(session_path, offset);
		let mut events = match source.agent {
			crate::agents::CODEX => {
				let rollout = codex::RolloutIter::open_at(session_path, offset)?
					.starting_in(last_cwd.clone());
				Transcript::Codex(rollout.finding_pull_requests(finder))
			}
			_ => Transcript::Claude(EventIter::open_at(session_path, offset)?, finder),
		};
		// `by_ref` so the iterator survives the loop: its byte offset is the whole
		// point.
		for ev in events.by_ref() {
			turn_count += 1;
			let event_ts = ev.timestamp.as_deref().and_then(parse_iso);
			if let Some(ts) = event_ts {
				first_ts.get_or_insert(ts);
				last_ts = Some(ts);
			}
			// Not a sub-agent's: its prompt is the agent's, and its session is the
			// parent, which has the same branch.
			if subagent_of.is_none() {
				for key in issue_keys::named_by(&ev) {
					named.entry(key).or_insert(last_ts.unwrap_or(mtime_ms));
				}
			}
			if let Some(c) = &ev.cwd {
				if cwd.is_none() {
					cwd = Some(c.clone());
				}
				last_cwd = Some(c.clone());
			}
			// Title hints, in the order Claude Code writes them:
			//
			// - `custom-title` is what `/rename` emits — a name the user chose, so
			//   it wins outright. Repeated renames each append a line; the last one
			//   is the current name.
			// - `ai-title` is Claude's own generated name, rewritten as the session
			//   develops.
			// - older versions used a top-level `title` field.
			match ev.event_type.as_str() {
				"custom-title" => {
					if let Some(t) = ev.extra.get("customTitle").and_then(|v| v.as_str()) {
						custom_title = Some(t.to_string());
					}
				}
				"ai-title" => {
					if let Some(t) = ev.extra.get("aiTitle").and_then(|v| v.as_str()) {
						ai_title = Some(t.to_string());
					}
				}
				_ => {
					if let Some(t) = ev.extra.get("title").and_then(|v| v.as_str()) {
						ai_title = Some(t.to_string());
					}
				}
			}
			if let Some(msg) = &ev.message {
				for path in tool_use_paths(&msg.content, home.as_deref()) {
					remember_touched(&mut touched_paths, path);
				}
				let text = flatten_message_text(&msg.content);
				if !text.is_empty() {
					// The first user message that carries intent titles the session;
					// a message that is only injected context yields nothing and the
					// next one is tried. See jsonl::title_display.
					if title_source.is_none() && msg.role == "user" {
						title_source = title_display(&text);
					}
					if subagent_of.is_none() && msg.role == "assistant" && !text.trim().is_empty() {
						if let Some(ts) = event_ts {
							latest_reply = latest_reply.max(Some((ts, turn_count, fts_rows.len())));
						}
					}
					fts_rows.push((msg.role.clone(), text));
				}
			}
		}
		if let Transcript::Codex(rollout) = &mut events {
			let calls = rollout.take_tool_calls().into();
			for path in tool_use_paths(&calls, home.as_deref()) {
				remember_touched(&mut touched_paths, path);
			}
		}
		// Whole lines only — see `EventIter::complete_bytes`. A transcript being
		// written into right now ends in a partial line, and this is the offset
		// that re-reads it when it is finished rather than skipping it.
		let indexed_bytes = events.complete_bytes() as i64;
		// Codex's own name for the thread is its `ai` title (F30): it lives in
		// `session_index.jsonl`, not in the rollout, so it arrives from the side.
		if source.agent == crate::agents::CODEX {
			if let Some(name) = source.names.get(&session_id) {
				ai_title = Some(name.clone());
			}
		}

		// Stored as JSON rather than as a delimited string: a path can contain
		// anything except NUL, so any separator worth reading back is one a path
		// could carry.
		let touched_json = (!touched_paths.is_empty())
			.then(|| serde_json::to_string(&touched_paths))
			.transpose()?;

		let created_at = first_ts.unwrap_or(mtime_ms);
		let updated_at = last_ts.unwrap_or(mtime_ms);
		// A name you set yourself, else Claude's, else the first thing you said,
		// else the id. An empty `/rename` is treated as no name rather than as a
		// blank one.
		//
		// **On the tail path the same precedence has to hold against a title the
		// row already carries**, which is what `title_kind` is for: a `/rename`
		// found in the tail wins outright, but an `ai-title` in the tail must not
		// overwrite a `/rename` that happened earlier in the file, and neither
		// must lose to the derived fallback. Without the stored kind a tail parse
		// cannot tell which of those it is looking at.
		let tail_custom = custom_title.filter(|t| !t.trim().is_empty());
		let tail_ai = ai_title.filter(|t| !t.trim().is_empty());
		let (title, title_kind) = match (&resume, tail_custom, tail_ai) {
			(_, Some(t), _) => (t, TitleKind::Custom),
			(None, None, Some(t)) => (t, TitleKind::Ai),
			(None, None, None) => {
				(derive_title(title_source.as_deref(), &session_id), TitleKind::Derived)
			}
			(Some(c), None, tail_ai) => {
				let kind = c.kind();
				match (kind, tail_ai) {
					// A rename earlier in the file outranks anything the tail can
					// offer short of another rename.
					(TitleKind::Custom, _) => (c.title.clone(), TitleKind::Custom),
					(_, Some(t)) => (t, TitleKind::Ai),
					// A row first indexed before any user message was written — only
					// the transcript's header lines existed — holds the id fallback.
					// The first message is the tail's to supply, not the row's to keep.
					(TitleKind::Derived, None)
						if title_source.is_some() && c.title == derive_title(None, &session_id) =>
					{
						(derive_title(title_source.as_deref(), &session_id), TitleKind::Derived)
					}
					(k, None) => (c.title.clone(), k),
				}
			}
		};

		let pull_requests = events.take_pull_requests();

		let (new_keys, new_pull_requests) = self.db.with_mut(|conn| {
			let tx = conn.transaction()?;
			tx.execute(
				"INSERT INTO sessions(id, discovered_id, title, created_at, updated_at, turn_count, file_mtime, file_size, cwd, subagent_of, last_cwd, touched_paths, parse_version, indexed_bytes, title_kind, transcript_path)
				 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
				 ON CONFLICT(id) DO UPDATE SET
				   discovered_id = excluded.discovered_id,
				   transcript_path = COALESCE(excluded.transcript_path, sessions.transcript_path),
				   title = excluded.title,
				   updated_at = excluded.updated_at,
				   turn_count = excluded.turn_count,
				   file_mtime = excluded.file_mtime,
				   file_size = excluded.file_size,
				   cwd = COALESCE(excluded.cwd, sessions.cwd),
				   subagent_of = excluded.subagent_of,
				   last_cwd = COALESCE(excluded.last_cwd, sessions.last_cwd),
				   touched_paths = COALESCE(excluded.touched_paths, sessions.touched_paths),
				   parse_version = excluded.parse_version,
				   indexed_bytes = excluded.indexed_bytes,
				   title_kind = excluded.title_kind",
				params![
					session_id,
					discovered_id,
					title,
					created_at,
					updated_at,
					turn_count,
					mtime_ms,
					size,
					cwd,
					subagent_of,
					last_cwd,
					touched_json,
					PARSE_VERSION,
					indexed_bytes,
					title_kind.as_str(),
					transcript_path,
				],
			)?;
			let new_keys = issue_keys::remember(&tx, &session_id, &named)?;
			// A sub-agent's are its session's: the parent is the one a human opens.
			let session = subagent_of.unwrap_or(&session_id);
			let mut new_pull_requests = false;
			for Found { reference, at } in &pull_requests {
				let at = at.as_deref().and_then(parse_iso).unwrap_or(mtime_ms);
				let source = PullRequestSource::Transcript;
				new_pull_requests |=
					pull_request_links::link(&tx, session, reference, source, at)?;
			}
			if parent_changed && subagent_of.is_some() {
				// Previously misclassified children could have a top-level unread marker and pin.
				tx.execute("DELETE FROM session_activity WHERE session_id = ?1", [&session_id])?;
				tx.execute("DELETE FROM session_pins WHERE session_id = ?1", [&session_id])?;
			}
			// **Only when the whole file was parsed.** On the tail path the rows
			// already in the table are the prefix we deliberately did not re-read,
			// and deleting them would be how an incremental index quietly empties
			// the search results for every live session.
			//
			// `messages`, never `messages_fts`: the index is external content over
			// this table and its triggers keep it in step (ADR-0053). The delete is
			// an index lookup rather than a scan of every session's rows.
			if resume.is_none() {
				tx.execute("DELETE FROM messages WHERE session_id = ?1", params![session_id])?;
			}
			{
				let mut stmt = tx.prepare(
					"INSERT INTO messages(session_id, role, body) VALUES(?1, ?2, ?3)",
				)?;
				for (index, (role, body)) in fts_rows.iter().enumerate() {
					let message_id = stmt.insert(params![session_id, role, body])?;
					if let Some((at, turn, _)) = latest_reply.filter(|r| r.2 == index) {
						crate::services::activity::record(&tx, &session_id, at, turn, message_id)?;
					}
				}
			}
			tx.commit()?;
			Ok((new_keys, new_pull_requests))
		})?;

		Ok(Some(Indexed { session_id, new_keys, new_pull_requests }))
	}

	fn emit_progress(&self, processed: u32, total: u32, phase: IndexerPhase) {
		(self.on_progress)(IndexerProgress { processed, total, phase });
	}
}

/// Every agent directory whose folder is in the workspace.
///
/// The join to `profiles` is what replaced `discovered_projects.agent` in
/// migration 0018: the agent and the config directory are both facts about the
/// profile that owns the row, so they are read from there rather than copied.
const LINKED_SELECT: &str = "SELECT d.id, d.project_id, p.agent, p.config_dir, d.key
	FROM discovered_projects d
	JOIN profiles p ON p.id = d.profile_id
	WHERE d.project_id IS NOT NULL";

fn map_linked(row: &rusqlite::Row<'_>) -> rusqlite::Result<LinkedDir> {
	Ok(LinkedDir {
		discovered_id: row.get(0)?,
		project_id: row.get(1)?,
		agent: row.get(2)?,
		config_dir: row.get(3)?,
		key: row.get(4)?,
	})
}

fn linked_dirs(conn: &Connection, project_id: Option<&str>) -> AppResult<Vec<LinkedDir>> {
	let sql = match project_id {
		Some(_) => format!("{LINKED_SELECT} AND d.project_id = ?1"),
		None => LINKED_SELECT.to_string(),
	};
	let mut stmt = conn.prepare(&sql)?;
	let rows = match project_id {
		Some(id) => {
			stmt.query_map(params![id], map_linked)?.collect::<rusqlite::Result<Vec<_>>>()?
		}
		None => stmt.query_map([], map_linked)?.collect::<rusqlite::Result<Vec<_>>>()?,
	};
	Ok(rows)
}

fn discovered_id_for(conn: &Connection, profile_id: &str, key: &str) -> AppResult<Option<i64>> {
	Ok(conn
		.query_row(
			"SELECT id FROM discovered_projects WHERE profile_id = ?1 AND key = ?2",
			params![profile_id, key],
			|r| r.get::<_, i64>(0),
		)
		.optional()?)
}

/// The `agent-*.jsonl` transcripts under `<session>.jsonl`'s sibling
/// `subagents/` directory, if there is one. Claude Code creates it lazily —
/// most sessions never spawn an agent, so the directory usually doesn't
/// exist. Read errors are swallowed: a sub-agent row we miss this scan shows
/// up on the next one.
fn subagent_files(session_path: &Path) -> Vec<PathBuf> {
	let Some(dir) = session_path.parent() else { return Vec::new() };
	let sub_dir = dir.join(session_id_of(session_path)).join("subagents");
	match std::fs::read_dir(&sub_dir) {
		Ok(rd) => rd
			.filter_map(Result::ok)
			.map(|e| e.path())
			.filter(|p| {
				p.extension().is_some_and(|e| e == "jsonl")
					&& p.file_name()
						.and_then(|n| n.to_str())
						.is_some_and(|n| n.starts_with("agent-"))
			})
			.collect(),
		Err(_) => Vec::new(),
	}
}

fn session_id_of(session_path: &Path) -> &str {
	session_path.file_stem().and_then(|s| s.to_str()).unwrap_or_default()
}

/// The project directory a changed `.jsonl` belongs to, given the file's
/// path. Top-level transcripts map to their parent; a sub-agent transcript
/// at `<project>/<session>/subagents/agent-*.jsonl` maps to `<project>`.
/// `None` — watch and ignore — when the result isn't a direct child of
/// `projects_dir`, which is the only shape a project directory has. That
/// guard is what stops a stray `.jsonl` anywhere else in the tree from
/// manufacturing a project row named after its containing folder.
pub fn project_dir_for_event(path: &Path, projects_dir: &Path) -> Option<PathBuf> {
	let parent = path.parent()?;

	let project_dir = if parent.file_name().and_then(|n| n.to_str()) == Some("subagents") {
		// `subagents/` sits inside the session's own directory; the project
		// is two levels up from the file.
		parent.parent()?.parent()?
	} else {
		parent
	};

	if project_dir.parent() == Some(projects_dir) {
		Some(project_dir.to_path_buf())
	} else {
		None
	}
}

/// Record one path the agent's tools named, keeping the list most-recent-last
/// and bounded (F21, migration 0010).
///
/// **A repeat moves rather than duplicates.** A session in a worktree names the
/// same directory over and over, and eight copies of one path is a window one
/// entry wide — which would put us back to the single value the list replaced.
fn remember_touched(touched: &mut Vec<String>, path: String) {
	if let Some(pos) = touched.iter().position(|p| *p == path) {
		touched.remove(pos);
	}
	touched.push(path);
	if touched.len() > TOUCHED_PATHS_KEPT {
		touched.remove(0);
	}
}

fn parse_iso(s: &str) -> Option<i64> {
	chrono::DateTime::parse_from_rfc3339(s).ok().map(|dt| dt.timestamp_millis())
}

/// Spawn the indexer's initial full scan on a background thread.
pub fn spawn_initial_scan(indexer: Arc<Indexer>) {
	std::thread::Builder::new()
		.name("indexer-scan".into())
		.spawn(move || {
			if let Err(e) = indexer.full_scan() {
				warn!(error = %e, "indexer initial scan failed");
			}
		})
		.expect("failed to spawn indexer thread");
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn project_dir_for_event_maps_a_top_level_transcript() {
		let projects = Path::new("/home/a/.claude/projects");
		let p = Path::new("/home/a/.claude/projects/-code-foo/abc.jsonl");
		assert_eq!(
			project_dir_for_event(p, projects).as_deref(),
			Some(Path::new("/home/a/.claude/projects/-code-foo"))
		);
	}

	#[test]
	fn project_dir_for_event_walks_a_subagent_transcript_up_to_the_project() {
		let projects = Path::new("/home/a/.claude/projects");
		let p =
			Path::new("/home/a/.claude/projects/-code-foo/1111-2222/subagents/agent-3333.jsonl");
		assert_eq!(
			project_dir_for_event(p, projects).as_deref(),
			Some(Path::new("/home/a/.claude/projects/-code-foo"))
		);
	}

	#[test]
	fn project_dir_for_event_ignores_a_jsonl_outside_any_project_dir() {
		let projects = Path::new("/home/a/.claude/projects");
		// Deeper than any layout Claude writes: the session dir itself.
		let p = Path::new("/home/a/.claude/projects/-code-foo/1111-2222/stray.jsonl");
		assert_eq!(project_dir_for_event(p, projects), None);

		// And directly under projects_dir's parent would be `projects/`'s own
		// children only — a file one level too high has no project either.
		let too_high = Path::new("/home/a/.claude/projects/loose.jsonl");
		assert_eq!(project_dir_for_event(too_high, projects), None);
	}

	#[test]
	fn subagent_files_lists_agent_transcripts_for_a_session() {
		let tmp = tempfile::TempDir::new().unwrap();
		let project = tmp.path().join("-code-foo");
		std::fs::create_dir_all(&project).unwrap();
		let sid = "1111-2222";
		std::fs::write(project.join(format!("{sid}.jsonl")), "{}\n").unwrap();
		let subs = project.join(sid).join("subagents");
		std::fs::create_dir_all(&subs).unwrap();
		std::fs::write(subs.join("agent-aaa.jsonl"), "{}\n").unwrap();
		std::fs::write(subs.join("agent-bbb.jsonl"), "{}\n").unwrap();
		// Not agent-prefixed, and not .jsonl: neither is a sub-agent transcript.
		std::fs::write(subs.join("notes.txt"), "").unwrap();
		std::fs::write(subs.join("other.jsonl"), "{}\n").unwrap();

		let mut got: Vec<String> = subagent_files(&project.join(format!("{sid}.jsonl")))
			.iter()
			.filter_map(|p| p.file_name().and_then(|n| n.to_str()).map(String::from))
			.collect();
		got.sort();
		assert_eq!(got, vec!["agent-aaa.jsonl".to_string(), "agent-bbb.jsonl".to_string()]);
	}

	#[test]
	fn subagent_files_is_empty_when_the_dir_does_not_exist() {
		let tmp = tempfile::TempDir::new().unwrap();
		let project = tmp.path().join("-code-foo");
		std::fs::create_dir_all(&project).unwrap();
		let sid = "1111-2222";
		std::fs::write(project.join(format!("{sid}.jsonl")), "{}\n").unwrap();
		assert!(subagent_files(&project.join(format!("{sid}.jsonl"))).is_empty());
	}
}
