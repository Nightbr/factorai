//! Cross-platform PTY-backed terminal manager.
//!
//! One `TerminalHandle` per running process. The handle owns the PTY
//! master, the child handle, and a writer. A dedicated OS thread reads
//! bytes from the PTY and fans them out as `terminal:data` events
//! (base64-encoded — see ADR-0002 + specs/03-backend-rust.md).
//!
//! Kill-on-quit (ADR-0005) is wired through `kill_all()`, which is also
//! invoked from `Drop` as a last-ditch backstop.

use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use crate::runtime::{AppHandle, Emitter};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use dashmap::DashMap;
use futures_util::future::BoxFuture;
use parking_lot::Mutex;
use portable_pty::{CommandBuilder, PtySize};

#[cfg(unix)]
type PtyMaster = Box<dyn portable_pty::MasterPty + Send>;
#[cfg(unix)]
type PtyKiller = Box<dyn portable_pty::ChildKiller + Send + Sync>;
#[cfg(unix)]
type PtyChild = Box<dyn portable_pty::Child + Send + Sync>;
#[cfg(windows)]
use super::windows_pty::{Console as PtyMaster, Job as PtyKiller, Process as PtyChild};
use serde::{Deserialize, Serialize};
use tracing::{debug, info, warn};
use uuid::Uuid;

use crate::agents::{self, claude, codex, AgentDescriptor, IdSource};
use crate::error::{AppError, AppResult};
use crate::models::{Profile, Tracker};
use crate::services::agent_cli::find_agent_binary;
use crate::services::agent_tools::{self, AgentTools, AgentToolsServer};
use crate::services::agent_updates::Update;
use crate::services::chat::{ChatImageBatch, ChatMention};
use crate::services::chat_queue::{ChatQueues, QueuePause};
use crate::services::cli_question::Questions;
use crate::services::ide::protocol::{self, Mcp, Mention};
use crate::services::ide::scope;
use crate::services::ide::server::IdeServer;
use crate::services::ide::ui_state::UiState;
use crate::services::issues::{AgentLink, SessionNow};
use crate::services::osc_status::{
	Activity, Attention, ClaudeStatus, CodexStatus, Signal, Source, State,
};
use crate::services::proc_tree::{self, Background};
use crate::services::pull_request_links;
use crate::services::skills::{self, Skill};
use crate::services::term_modes::ModeTracker;
use crate::services::terminal_output::OutputWindow;
use crate::services::usage::{self, AgentUsage};

pub type TerminalId = String;

/// What a PTY *is*, which is not the same question as what it is doing.
///
/// Everything in factorai was a Claude session until F23, and several passes over
/// the handle map still mean "session" when they say "terminal": the new-session
/// reuse rule, the set of ids the indexer must not reap, the `OSC 0` status
/// parse, the bridge resync. A shell is none of them.
///
/// **The kind is what a PTY is; `session_id` is `None` for a shell**, which is
/// how those passes skip one by construction rather than by a filter somebody
/// has to remember (ADR-0032). The kind still exists because two things about a
/// shell are decided by what it *is* rather than by an absent field: what
/// `spawn_inner` skips, and which handles a project's kill sweeps up.
///
/// See `specs/05-features.md` § F23, ADR-0031 and ADR-0032.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TerminalKind {
	/// A `claude` process. The session id names a real transcript.
	Agent,
	/// The user's own shell, in the project's footer (F23). It has a project id
	/// and no session id: it outlives every session of that project, and dies
	/// with the project, the app, its own `exit`, a `×`, or its cwd going
	/// missing (ADR-0032).
	Shell,
	/// A vendor's installer for an agent that is not found (ADR-0127), or the
	/// updater of one that is (ADR-0129). It has neither a session nor a project:
	/// it belongs to the dialog that started it, and ends with its own exit,
	/// **Cancel** or the app.
	Installer,
}

/// Execution determines the work guards (F10, ADR-0077, ADR-0082).
/// A simultaneous request for a human is carried separately as attention.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TerminalStatus {
	/// Claude is doing something.
	Working,
	/// Claude has stopped; it is the human's turn.
	WaitingInput,
	/// A qualifying shell is still running, even if a request is pending.
	/// Counted by `working_count` because closing kills it (ADR-0082).
	AwaitingProcess,
	/// The process is gone.
	Stopped,
	/// The PTY is live and its agent has said nothing factorai can read (F30,
	/// ADR-0060): a Codex session before its first title or
	/// report, or any agent with no
	/// status source. A fourth status and **not a default** — `Working` stays
	/// the launch state for Claude because its title answers within 300ms; this
	/// is the honest answer when nothing will. Drawn hollow (DESIGN.md § Status
	/// Dot), never counted by `working_count`.
	Unknown,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnOpts {
	/// The renderer binds its route before launching (ADR-0085).
	pub terminal_id: TerminalId,
	/// The session this PTY runs. factorai always names the session — for an
	/// existing one that is Claude's id, for a new one an id we minted (see
	/// `next_session_id` and ADR-0008). Whether it becomes `--resume` or
	/// `--session-id` is decided by `session_flag`, not by the caller.
	pub session_id: String,
	/// The workspace project this session belongs to. Used for grouping — the
	/// status dots, `next_session_id`'s reuse rule — and nothing else. It says
	/// nothing about where the transcript lives; `cwd` does.
	pub project_id: String,
	/// Working directory: the project's folder. Defaults to user $HOME when not
	/// provided. Also what the transcript path is derived from, since that is
	/// exactly what Claude encodes to name its own directory.
	pub cwd: Option<String>,
	pub cols: u16,
	pub rows: u16,
	/// A first message for the agent, appended to argv (F22, ADR-0026 § 4).
	///
	/// `None` for every human-started session, which is every caller but a
	/// routine fire. It is argv rather than a write into the PTY because a write
	/// races the CLI's own startup and lands in a trust dialog when it loses,
	/// and bracketed paste makes it a quoting problem as well.
	#[serde(default)]
	pub initial_prompt: Option<String>,
	/// The launch override (F30 § "Which agent a project runs", rule 1): the
	/// `+` menu picked an agent other than the project's. `None` — every caller
	/// but that menu — resolves through `agent_of`: the session's own profile,
	/// then the project's, then `agent.default`, then Claude.
	#[serde(default)]
	pub agent: Option<String>,
}

/// What the footer needs to open a shell (F23).
///
/// Deliberately not `SpawnOpts` with a flag on it. Half that struct is about a
/// Claude session — the transcript probe that chooses `--resume`, the routine's
/// first prompt — and none of it means anything here; a shared struct would
/// make every one of those fields a question a shell has to answer.
///
/// `cwd` is required rather than optional, unlike an agent's: the caller knows
/// which checkout the footer is under (F21) and there is no transcript to fall
/// back to.
///
/// **No session id** (ADR-0032). A shell belongs to the project; the footer it
/// is drawn in is project chrome and the same chip is reachable from every
/// session of that project.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellSpawnOpts {
	/// The renderer binds its route before launching (ADR-0085).
	pub terminal_id: TerminalId,
	/// The renderer's own key for the pane this shell fills — a `shell:<uuid>`.
	/// Round-tripped and never read here: a renderer that reloads has thrown its
	/// state away while every PTY carried on, and this is what lets it re-find
	/// the pane a live shell belongs to instead of leaving it orphaned.
	pub client_key: String,
	pub project_id: String,
	pub cwd: String,
	pub cols: u16,
	pub rows: u16,
	/// Run under this profile instead of the project's, to sign in to it (F36).
	#[serde(default)]
	pub profile_id: Option<String>,
}

/// What the install dialog needs to start an installer (ADR-0127).
///
/// The agent and not a command: what runs is the one its descriptor holds, so
/// nothing a renderer sends can become a command line.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallOpts {
	/// The renderer binds its route before launching (ADR-0085).
	pub terminal_id: TerminalId,
	pub agent: String,
	pub cols: u16,
	pub rows: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStatusDto {
	pub id: TerminalId,
	/// `None` for a shell, which has no session (ADR-0032). The renderer keys
	/// its agent map by this, so a null is what keeps a shell out of it.
	pub session_id: Option<String>,
	pub project_id: String,
	pub status: TerminalStatus,
	pub attention: Option<Attention>,
	pub signal: Option<Signal>,
	/// Whether Chat may send a prompt now (F3, ADR-0110).
	pub prompt_ready: bool,
	pub last_activity: i64,
	/// Agent, shell (F23) or installer (ADR-0127).
	pub kind: TerminalKind,
	/// The renderer's pane key for a shell, so a reloaded renderer can re-bind
	/// this PTY to the chip it belongs to (ADR-0032), and `install:<agent>` for an
	/// installer. `None` for an agent, which is found by its session id instead.
	pub client_key: Option<String>,
	/// Where this terminal is running. A shell chip that outlives its process
	/// respawns here (F23).
	pub cwd: String,
	/// Which agent runs in it — `claude`, `codex` — and `None` for a shell
	/// (F30). What the session header's agent mark reads after a reload.
	pub agent: Option<String>,
	/// The input modes the program has on, such as mouse reports, in the order
	/// to set them. The xterm a reload builds never heard them (ADR-0120).
	pub modes: Vec<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalDataEvent {
	pub id: TerminalId,
	pub epoch: String,
	pub through: u64,
	pub bytes_b64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutputAck {
	pub id: TerminalId,
	pub epoch: String,
	pub through: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStatusEvent {
	pub id: TerminalId,
	pub status: TerminalStatus,
	pub attention: Option<Attention>,
	pub signal: Option<Signal>,
	/// Whether Chat may send a prompt now (F3, ADR-0110). Decided here, so
	/// the composer and the writer never disagree.
	pub prompt_ready: bool,
	pub last_activity: i64,
	/// Set when this change ended a turn that did not finish. For Rust alone,
	/// which pauses the session's queue before the event goes (ADR-0116).
	#[serde(skip)]
	pub cut: Option<QueuePause>,
}

/// The agent asked us to show a file (F20). `frontmost` is already decided
/// here, from whether this session is the one in front — the renderer obeys
/// rather than re-deciding, so one rule lives in one place.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdeOpenFileEvent {
	pub session_id: String,
	pub path: String,
	pub line: Option<u32>,
	/// True: open the viewer. False: mark the tab and leave the human alone.
	pub frontmost: bool,
}

/// The checkout a session is working in, after a bridge signal (F21).
///
/// Emitted **after** the row is written, never before: the renderer's job is to
/// render a fact, and an event that arrives ahead of its row is a fact the next
/// reload disagrees with.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionWorktreeEvent {
	pub session_id: String,
	pub path: String,
	/// The checkout's own branch, for the header badge. `None` on a detached
	/// HEAD, exactly as `GitStatus::branch` is.
	pub branch: Option<String>,
}

/// Where this session's bridge stands (F20).
///
/// **The header shows nothing while this is healthy.** A badge for a working
/// bridge is a label that is always on, which is a label you stop reading; the
/// only thing worth a pixel is the case where the agent *cannot* open a file.
/// So `error` is what the UI draws and `connected` is for the log.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdeStatusEvent {
	pub session_id: String,
	pub connected: bool,
	/// Why the bridge is unusable for this session, in words a human can act
	/// on. `None` means there is nothing wrong to report.
	pub error: Option<String>,
}

/// A session's bridge, or the reason it hasn't got one.
///
/// The failure is kept rather than logged and forgotten: a session whose bridge
/// never bound is one where every `openFile` will silently do nothing, and the
/// only honest thing is to say so in the header.
enum IdeSlot {
	Running(IdeServer),
	Failed(String),
	/// No bridge was ever attempted — a shell terminal (F23).
	///
	/// Distinct from `Failed` because the header reports a failure to the user:
	/// "the agent cannot open files" is news when a bridge did not bind, and a
	/// lie about a terminal that has no agent in it.
	None,
}

impl IdeSlot {
	fn server(&self) -> Option<&IdeServer> {
		match self {
			Self::Running(s) => Some(s),
			Self::Failed(_) | Self::None => None,
		}
	}

	fn error(&self) -> Option<String> {
		match self {
			Self::Running(_) | Self::None => None,
			Self::Failed(reason) => Some(reason.clone()),
		}
	}
}

/// `session:adopted` (F30, ADR-0062): a session that started under an id
/// factorai minted has been named by its agent. Emitted once per PTY, when
/// the rollout carrying the title's thread prefix appears on disk; the
/// renderer re-keys the route, the tab, the pool and the store in one go.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionAdoptedEvent {
	pub id: TerminalId,
	pub provisional: String,
	pub adopted: String,
	pub project_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalExitEvent {
	pub id: TerminalId,
	pub code: Option<i32>,
	/// True when **factorai** killed this process — the quit, a session close,
	/// a restart — rather than it ending on its own.
	///
	/// It exists because F23 answers the two cases differently: a shell you
	/// typed `exit` in loses its chip, and one the app killed on the way out
	/// comes back as a dead chip holding its cwd. The exit *code* cannot tell
	/// them apart (a SIGTERM'd bash and `exit 143` are indistinguishable), and
	/// the renderer cannot infer it either — on the quit path it may not live
	/// long enough to see the event at all, which is precisely the race this
	/// flag removes.
	pub killed: bool,
}

type DataCb = Arc<dyn Fn(TerminalDataEvent) + Send + Sync>;
type StatusCb = Arc<dyn Fn(TerminalStatusEvent) + Send + Sync>;
type ExitCb = Arc<dyn Fn(TerminalExitEvent) + Send + Sync>;
type IdeOpenCb = Arc<dyn Fn(IdeOpenFileEvent) + Send + Sync>;
type AdoptedCb = Arc<dyn Fn(SessionAdoptedEvent) + Send + Sync>;
type IdeStatusCb = Arc<dyn Fn(IdeStatusEvent) + Send + Sync>;
/// Asks for the user's configured binary path for one agent, once per spawn
/// (F11, F30). The argument is the agent id.
type BinaryOverrideCb = Arc<dyn Fn(&str) -> Option<PathBuf> + Send + Sync>;
/// Which agent a spawn runs, given its project and — for a resume — its session
/// (F30 § "Which agent a project runs"). Same shape and reason as
/// `ProfileDirCb`: a row this module should not hold. `None` means Claude.
type AgentCb = Arc<dyn Fn(&str, Option<&str>) -> Option<String> + Send + Sync>;
/// Answers "where does this session's transcript say it was running?" — see
/// `TerminalManager::session_cwd`.
/// The directories a session is recorded as having run in, **newest first**.
/// Usually one; two when the agent moved (F21).
type SessionCwdCb = Arc<dyn Fn(&str) -> Vec<PathBuf> + Send + Sync>;
/// Answers "what store **directory name** did the index record this session's
/// transcript under?" — `discovered_projects.key`, or `None` if the indexer has
/// not seen it. See `TerminalManager::resume_cwd`.
///
/// Same shape and reason as `SessionCwdCb`: a row this module should not hold.
/// It exists because a recorded cwd cannot be trusted to encode to the store
/// directory — an agent that `cd`s into a subdirectory of the folder Claude
/// keyed the store by leaves `last_cwd` pointing below it, so re-encoding misses
/// the transcript while the key still names it exactly.
type SessionKeyCb = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;
/// Which Claude config directory a spawn runs under, given its project and —
/// for a resume — its session (F25, ADR-0036).
///
/// Same shape and same reason as `BinaryOverrideCb`: the answer is a row in a
/// database this module should not hold, and reading it per spawn is what makes
/// "running sessions keep their profile, the next one uses the new one" true
/// with nothing to invalidate.
///
/// **The session id is not optional decoration.** A transcript lives under the
/// config directory it was written in, so a resume has to run under *that*
/// profile even when the project has since been reassigned — otherwise
/// `--resume` finds nothing and silently starts a fresh conversation. The
/// ordering lives in `services::profiles::for_spawn`.
type ProfileDirCb = Arc<dyn Fn(&str, &str, Option<&str>) -> Option<PathBuf> + Send + Sync>;
type WorktreeCb = Arc<dyn Fn(SessionWorktreeEvent) + Send + Sync>;

/// Reading and writing which checkout a session is working in (F21).
///
/// A pair of closures for the reason `session_cwd` is one: the manager needs the
/// `session_worktrees` table and should not hold a database. Absent in
/// `with_callbacks`, where a signal is still emitted but not remembered — which
/// is the shape every test runs in.
pub type WorktreeGet = Arc<dyn Fn(&str) -> Option<PathBuf> + Send + Sync>;
pub type WorktreeSet = Arc<dyn Fn(&str, &Path) + Send + Sync>;

#[derive(Clone)]
pub struct WorktreeStore {
	pub get: WorktreeGet,
	pub set: WorktreeSet,
}

/// Reading and writing a project's routines, for the bridge's tool group
/// (F22 slice 3, ADR-0028).
///
/// The same shape and the same reason as [`WorktreeStore`]: the manager needs
/// answers from a database it should not hold. Absent in `with_callbacks`,
/// where the tools are still advertised — they are advertised unconditionally —
/// and answer that routines are unavailable, which is the state every test runs
/// in.
///
/// **The author is a parameter, not a field.** Each closure takes the session
/// making the write, because that is what the row records and the one thing the
/// bridge knows that `lib.rs` does not.
pub type RoutineList = Arc<dyn Fn(&str) -> AppResult<Vec<crate::models::Routine>> + Send + Sync>;
pub type RoutineCreate = Arc<
	dyn Fn(&crate::models::RoutineInput, &str) -> AppResult<crate::models::Routine> + Send + Sync,
>;
pub type RoutineUpdate = Arc<
	dyn Fn(
			&str,
			&crate::services::routines::RoutinePatch,
			&str,
		) -> AppResult<crate::models::Routine>
		+ Send
		+ Sync,
>;

#[derive(Clone)]
pub struct RoutineStore {
	pub list: RoutineList,
	/// `&str` is the session id to record as the author.
	pub create: RoutineCreate,
	/// Routine id, the change, and the session id to record as the last hand.
	pub update: RoutineUpdate,
}

/// What a session's `linkIssue` tool needs (F34). Wired to the trackers and the
/// `session_issues` table in `lib.rs`.
#[derive(Clone)]
pub struct IssueLinker {
	/// The tracker a project uses. Asked per spawn, because with none the session
	/// is not offered the tool, and per call, because that can change.
	pub offered: IssueTracker,
	/// The project, what the agent named, and the session's id now.
	pub link: IssueLink,
}
pub type IssueTracker = Arc<dyn Fn(&str) -> Option<Tracker> + Send + Sync>;
pub type IssueLink = Arc<
	dyn Fn(String, String, SessionNow) -> BoxFuture<'static, AppResult<AgentLink>> + Send + Sync,
>;

/// The project, the URL the agent gave, and the session's id now: what a session's
/// `linkPullRequest` tool needs (F33). Wired to `session_pull_requests` in `lib.rs`.
pub type PullRequestLink = Arc<
	dyn Fn(String, String, SessionNow) -> BoxFuture<'static, AppResult<AgentLink<String>>>
		+ Send
		+ Sync,
>;

/// What `spawn_inner` needs, for every kind of PTY.
///
/// **Not `SpawnOpts` with a flag on it, and not `ShellSpawnOpts` either.** Both
/// of those are IPC types shaped for one caller: an agent's carries a session id
/// and a routine's first prompt, a shell's carries the renderer's pane key and
/// no session at all. This is the union the one spawn path actually reads, and
/// the `Option`s in it are the two questions `spawn_inner` asks — see
/// [`TerminalKind`] and ADR-0032.
struct PtyRequest {
	terminal_id: TerminalId,
	/// `None` for a shell. Everything an agent gets and a shell does not — the
	/// transcript probe, the tool server, the IDE bridge, the argv — hangs off
	/// this being `Some`.
	session_id: Option<String>,
	/// The renderer's pane key, for a shell. Round-tripped, never read.
	client_key: Option<String>,
	project_id: String,
	cwd: Option<String>,
	cols: u16,
	rows: u16,
	initial_prompt: Option<String>,
	kind: TerminalKind,
	/// Which agent this runs (F30); `None` for a shell, whose argv is `$SHELL`.
	agent: Option<&'static AgentDescriptor>,
	/// A shell's own profile, over the project's: its agent and store (F36). Also
	/// the store an agent's updater runs under (ADR-0129).
	identity: Option<(&'static AgentDescriptor, PathBuf)>,
}

impl TerminalHandle {
	/// The id this session answers to now: the agent's once adopted, else ours.
	fn effective_id(&self) -> Option<String> {
		self.adopted.lock().clone().or_else(|| self.session_id.clone())
	}

	/// Whether `id` names this session, before or after adoption.
	fn is_session(&self, id: &str) -> bool {
		self.session_id.as_deref() == Some(id) || self.adopted.lock().as_deref() == Some(id)
	}

	fn write_chat(
		&self,
		session_id: &str,
		data: &str,
		images: Option<(&TerminalOutputAck, &ChatImageBatch)>,
	) -> AppResult<()> {
		let mut writer = self.writer.lock();
		// Recheck after the filesystem walk and any earlier input. Do not
		// hold the status lock while a full PTY can block.
		if self.killed.load(Ordering::Relaxed) || self.effective_id().as_deref() != Some(session_id)
		{
			return Err(AppError::NotFound("The session changed. Check Terminal.".into()));
		}
		let staged = images.map_or(0, |(_, batch)| batch.staged);
		if writer.edited != (staged > 0) || writer.staged_images != staged {
			return Err(AppError::InvalidInput(
				"Finish or cancel the draft in Terminal first.".into(),
			));
		}
		if !self.status.lock().chat_ready() {
			return Err(AppError::InvalidInput("The agent is not ready. Check Terminal.".into()));
		}
		if let Some((observed, _)) = images {
			if writer.used_through >= observed.through || !self.output.is_current(observed) {
				return Err(AppError::InvalidInput("The prompt changed. Check Terminal.".into()));
			}
			writer.used_through = observed.through;
		}
		self.activity.lock().input(Instant::now());
		// A partial write leaves an unknown draft. Only Terminal can clear it.
		writer.edited = true;
		writer.staged_images = 0;
		writer
			.stream
			.write_all(data.as_bytes())
			.map_err(|e| AppError::Io(format!("Check Terminal before retrying: {e}")))?;
		if images.is_some_and(|(_, batch)| !batch.submitting()) {
			writer.staged_images = staged + 1;
		} else {
			writer.edited = false;
		}
		self.last_activity.store(now_ms(), Ordering::Relaxed);
		Ok(())
	}
}

// The guard belongs to the PTY, so a renderer reload cannot forget a
// half-written prompt. Only user input changes it, never a device reply.
// Keep the flag under the same lock as the bytes it describes (F3).
struct TerminalInput {
	stream: Box<dyn Write + Send>,
	edited: bool,
	staged_images: usize,
	/// Each guarded step consumes its position even on failure (ADR-0103, ADR-0104).
	used_through: u64,
}

impl TerminalInput {
	fn write_keys(&mut self, data: &[u8]) -> std::io::Result<()> {
		if !matches!(data, b"\x1b[I" | b"\x1b[O") {
			self.staged_images = 0;
		}
		// History recall, search, paste, completion and printable keys can
		// all leave a draft. A deletion alone cannot prove it is empty.
		if matches!(
			data,
			b"\x1b[A"
				| b"\x1b[B"
				| b"\x1bOA"
				| b"\x1bOB"
				| b"\x10"
				| b"\x0e"
				| b"\x12"
				| b"\x16"
				| b"\t"
		) || data.starts_with(b"\x1b[200~")
			|| matches!(data.first(), Some(0x20..=0x7e | 0x80..=0xff))
		{
			self.edited = true;
		}
		self.stream.write_all(data)?;
		if matches!(data, b"\r" | b"\x03") {
			self.edited = false;
		}
		Ok(())
	}
}

struct TerminalHandle {
	output: Arc<OutputWindow>,
	/// **`None` for a shell** (ADR-0032). Every pass that means "the session" is
	/// therefore asked what it means for a shell instead of being trusted to
	/// filter on [`TerminalKind`] — see that type.
	session_id: Option<String>,
	project_id: String,
	/// Agent, shell (F23) or installer (F30) — see [`TerminalKind`] for what it still decides now
	/// that a shell's missing session id decides the rest.
	kind: TerminalKind,
	/// The renderer's key for the pane a shell fills, held so `list` can hand it
	/// back after a renderer reload. Opaque here: never parsed, never validated,
	/// `None` for an agent (ADR-0032).
	client_key: Option<String>,
	/// Which agent runs here (F30). Decides which title dialect the reader
	/// parses and what `list` reports; `None` for a shell.
	agent: Option<&'static AgentDescriptor>,
	/// The id the agent gave this session, once adopted (ADR-0062). `None` for
	/// Claude — which runs under the id we minted — and for a Codex session
	/// before its first turn. Every lookup by session id answers to both.
	adopted: Mutex<Option<String>>,
	/// The thread-id prefix the title last carried, for the adoption probe.
	thread_prefix: Mutex<Option<String>>,
	/// The agent's store this session writes into: where the probe looks.
	store_dir: PathBuf,
	/// When the store was last probed; the spinner rewrites the title ten
	/// times a second and a directory walk per rewrite would be silly.
	last_probe: Mutex<Option<Instant>>,
	master: Mutex<Option<PtyMaster>>,
	writer: Mutex<TerminalInput>,
	/// What the last key typed in Terminal made of `TerminalInput::edited`,
	/// readable without the writer: a blocked write holds that lock, and the
	/// reader that would unblock it must not wait for it (ADR-0098).
	drafting: AtomicBool,
	/// A killer cloned from the child at spawn time. We deliberately do NOT
	/// store the `Child` itself here: the waiter thread owns it and blocks on
	/// `wait()` for the process's entire lifetime. If we held the `Child`
	/// behind a `Mutex` (as we once did), every `kill()` would block on that
	/// lock until the process exited on its own — deadlocking the caller.
	/// Since `terminal_kill` is a synchronous Tauri command it runs on the
	/// main thread, so that deadlock froze the whole GUI on terminal open
	/// (StrictMode's spawn-race kill) and on quit (`kill_all`). A `ChildKiller`
	/// signals the process without touching the waiter's `Child`.
	killer: Mutex<PtyKiller>,
	status: Mutex<LiveStatus>,
	/// Held across "compare, write, announce" by every writer of `status`, so
	/// one PTY's `terminal:status` events leave in the order its status was
	/// written — see [`transition_status`]. A lock of its own, because
	/// `working_count` and `list` read `status` and must not wait on an emit.
	status_order: Mutex<()>,
	/// The PTY child's pid — the agent itself — for the process-tree half of
	/// the status (ADR-0077). `None` if the platform did not report one, which
	/// leaves an idle session `WaitingInput`.
	pid: Option<u32>,
	/// Background shells found to be servers, so a confirmed one is not checked
	/// again on every sample (`proc_tree::classify_background`).
	servers: Mutex<proc_tree::Servers>,
	/// When a Claude PTY last drew and was typed into. Decides whether a turn
	/// is still running when the reports cannot (F10, ADR-0089).
	activity: Mutex<Activity>,
	/// Set by [`TerminalManager::kill`] before it signals, and read by the
	/// waiter when it reports the exit. See `TerminalExitEvent::killed`.
	killed: AtomicBool,
	/// What `ModeTracker` last read, for `list` (ADR-0120).
	modes: Mutex<Vec<u16>>,
	last_activity: AtomicI64,
	/// The directory this session runs in, and the root every IDE-bridge path is
	/// checked against. Kept on the handle because the bridge's scope has to
	/// outlive the spawn call that computed it.
	cwd: PathBuf,
	/// This session's IDE bridge (F20), held so its lifetime is the PTY's:
	/// dropping the handle drops the server, which removes the lockfile and
	/// stops the listener — so the reaping ADR-0017 promises rides on the
	/// teardown ADR-0005 already guarantees, rather than on a second one that
	/// could be forgotten. Carries the reason instead when it failed to start.
	ide: IdeSlot,
	/// This session's agent tool server (F22 slice 3, ADR-0029), held for the
	/// same reason and with the same lifetime: dropping the handle stops the
	/// listener. `None` when it could not bind — the session then runs without
	/// factorai's own tools rather than not at all.
	///
	/// Never read after the spawn that created it. Its port and token left in
	/// the child's argv, and its `Drop` is the teardown.
	#[allow(dead_code)]
	agent_tools: Option<AgentToolsServer>,
}

/// What is linked to a session follows it to the id its agent gave it (ADR-0062).
fn move_links(db: &crate::db::Db, provisional: &str, adopted: &str) -> AppResult<()> {
	db.with(|conn| {
		crate::services::issues::adopt(conn, provisional, adopted)?;
		pull_request_links::adopt(conn, provisional, adopted)
	})
}

/// The queue moves before the event, which is what makes the renderer read it
/// under the new id.
fn moving_queue(queues: Arc<ChatQueues>, then: AdoptedCb) -> AdoptedCb {
	Arc::new(move |e: SessionAdoptedEvent| {
		if let Err(error) = queues.adopt(&e.provisional, &e.adopted) {
			warn!(%error, "could not move a session's queue to its new id");
		}
		then(e);
	})
}

/// The queue stops before the event, which can show a ready prompt (ADR-0116).
fn pausing_queue(queues: Arc<ChatQueues>, then: StatusCb) -> StatusCb {
	Arc::new(move |e: TerminalStatusEvent| {
		if let Some(reason) = e.cut {
			if let Err(error) = queues.pause(&e.id, reason) {
				warn!(id = %e.id, %error, "could not pause the queue");
			}
		}
		then(e);
	})
}

#[derive(Clone)]
pub struct TerminalManager {
	pub output: Arc<OutputWindow>,
	terminals: Arc<DashMap<TerminalId, Arc<TerminalHandle>>>,
	/// What `usage` asks, so that `kill_all` ends it as well (ADR-0112).
	questions: Arc<Questions>,
	on_data: DataCb,
	on_status: StatusCb,
	on_exit: ExitCb,
	/// Claude's config dir, for locating session transcripts. Spawn decisions
	/// read the filesystem rather than the index, so they can't go stale.
	claude_dir: PathBuf,
	/// Codex's ambient config directory (F30): `CODEX_HOME` or `~/.codex`. What
	/// a Codex session runs under until Codex profiles land (roadmap 38 slice
	/// 4), and what "no variable at all" compares against for that agent.
	codex_dir: PathBuf,
	/// Override for tests. None → resolve the binary at spawn time.
	///
	/// A test seam, deliberately *not* overloaded to carry the user's F11
	/// setting: that one arrives through `user_binary` below, so a test that
	/// pins a fake `claude` and a user who pinned a real one stay two separate
	/// facts.
	binary_override: Option<PathBuf>,
	/// The user's configured binary path, read at **spawn time** (F11).
	///
	/// A callback rather than a value because it is a setting that can change
	/// while the app runs, and resolving it per spawn is what makes "running
	/// sessions are unaffected, the next one uses the new path" true without
	/// anything having to invalidate a cache. Same shape as the indexer's
	/// `live_ids`, and for the same reason: the manager needs an answer from a
	/// database it should not hold.
	user_binary: Option<BinaryOverrideCb>,
	/// Which agent a project's next session runs, read at **spawn time** (F30).
	/// `None` — every test that does not wire it — means Claude.
	agent_of: Option<AgentCb>,
	/// The cwd the index recorded for a session, read at **spawn time**.
	///
	/// Same shape and same reason as `user_binary`: the manager needs an answer
	/// from a database it should not hold. What it buys is `resume_cwd` below —
	/// a session whose transcript lives somewhere other than the folder the
	/// caller named has to be spawned where the transcript is, or `session_flag`
	/// claims an id Claude already knows and the conversation is lost.
	session_cwd: Option<SessionCwdCb>,
	/// The store directory name the index recorded a session's transcript under,
	/// read at **spawn time** and by `next_session_id`. `None` — every test that
	/// does not wire it — falls back to the recorded-cwd probe, which is the
	/// behaviour that predates this.
	session_key: Option<SessionKeyCb>,
	/// The profile a spawn runs under (F25), read per spawn. `None` — every test
	/// — falls back to `claude_dir`, which is what a single-profile install
	/// resolves to anyway.
	profile_dir: Option<ProfileDirCb>,
	/// Which checkout each session is working in (F21). `None` means a signal is
	/// still emitted but not remembered.
	worktree_store: Option<WorktreeStore>,
	/// A project's routines, for the bridge's tool group (F22 slice 3).
	/// `None` leaves the tools advertised but answering that they are
	/// unavailable — see [`RoutineStore`].
	routine_store: Option<RoutineStore>,
	/// `linkIssue`'s way to Linear; `None` offers no such tool.
	issue_linker: Option<IssueLinker>,
	pull_request_link: Option<PullRequestLink>,
	on_worktree: WorktreeCb,
	/// What the renderer has on screen, for the bridge's answers (F20).
	ui: Arc<UiState>,
	on_ide_open: IdeOpenCb,
	on_ide_status: IdeStatusCb,
	on_adopted: AdoptedCb,
}

impl TerminalManager {
	pub fn for_app(
		app: AppHandle,
		claude_dir: PathBuf,
		ui: Arc<UiState>,
		db: crate::db::Db,
		queues: Arc<ChatQueues>,
	) -> Self {
		let output = Arc::new(OutputWindow::default());
		let delivery = output.clone();
		let app_data = app.clone();
		let app_status = app.clone();
		let app_exit = app.clone();
		let app_ide = app.clone();
		let app_ide_status = app.clone();
		let app_adopted = app.clone();
		let app_worktree = app;
		Self {
			output,
			terminals: Arc::new(DashMap::new()),
			questions: Arc::default(),
			claude_dir,
			codex_dir: agents::ambient_dir(codex_desc()),
			ui,
			on_ide_open: Arc::new(move |e| {
				let _ = app_ide.emit("ide:open-file", e);
			}),
			on_ide_status: Arc::new(move |e| {
				let _ = app_ide_status.emit("ide:status", e);
			}),
			on_adopted: moving_queue(
				queues.clone(),
				Arc::new(move |e| {
					// Before the event, which is what makes the renderer read them
					// under the new id.
					if let Err(error) = move_links(&db, &e.provisional, &e.adopted) {
						warn!(%error, "could not move what is linked to a session to its new id");
					}
					let _ = app_adopted.emit("session:adopted", e);
				}),
			),
			on_data: Arc::new(move |e| {
				if let Err(error) = app_data.emit("terminal:data", &e) {
					warn!(id = %e.id, %error, "retrying terminal output");
					delivery.retry(&e.id, &e.epoch, e.through);
				}
			}),
			on_status: pausing_queue(
				queues,
				Arc::new(move |e| {
					let _ = app_status.emit("terminal:status", e);
				}),
			),
			on_exit: Arc::new(move |e| {
				let _ = app_exit.emit("terminal:exit", e);
			}),
			binary_override: None,
			user_binary: None,
			agent_of: None,
			session_cwd: None,
			session_key: None,
			profile_dir: None,
			worktree_store: None,
			routine_store: None,
			issue_linker: None,
			pull_request_link: None,
			on_worktree: Arc::new(move |e| {
				let _ = app_worktree.emit("session:worktree", e);
			}),
		}
	}

	pub fn with_callbacks(
		claude_dir: PathBuf,
		on_data: DataCb,
		on_status: StatusCb,
		on_exit: ExitCb,
	) -> Self {
		let output = Arc::new(OutputWindow::default());
		let delivery = output.clone();
		Self {
			output,
			terminals: Arc::new(DashMap::new()),
			questions: Arc::default(),
			// A synchronous consumer has consumed the bytes when it returns.
			on_data: Arc::new(move |e| {
				let ack = TerminalOutputAck {
					id: e.id.clone(),
					epoch: e.epoch.clone(),
					through: e.through,
				};
				on_data(e);
				delivery.acknowledge(&[ack]);
			}),
			on_status,
			on_exit,
			claude_dir,
			codex_dir: agents::ambient_dir(codex_desc()),
			binary_override: None,
			user_binary: None,
			agent_of: None,
			session_cwd: None,
			session_key: None,
			profile_dir: None,
			worktree_store: None,
			routine_store: None,
			issue_linker: None,
			pull_request_link: None,
			on_worktree: Arc::new(|_| {}),
			ui: Arc::new(UiState::default()),
			on_ide_open: Arc::new(|_| {}),
			on_ide_status: Arc::new(|_| {}),
			on_adopted: Arc::new(|_| {}),
		}
	}

	/// Watch adoptions. For tests only — production wires this to a Tauri
	/// event in `for_app`.
	#[cfg(test)]
	pub fn set_adopted_cb(&mut self, cb: AdoptedCb) {
		self.on_adopted = cb;
	}

	/// Where to read a session's recorded cwd from, per spawn. Wired to the
	/// `sessions` table in `lib.rs`; `resume_cwd` is what it is for.
	pub fn with_session_cwd(mut self, cb: SessionCwdCb) -> Self {
		self.session_cwd = Some(cb);
		self
	}

	/// Where to read a session's recorded store-directory key from. Wired to the
	/// `sessions`/`discovered_projects` join in `lib.rs`; `resume_cwd` probes it
	/// before falling back to the recorded cwd.
	pub fn with_session_key(mut self, cb: SessionKeyCb) -> Self {
		self.session_key = Some(cb);
		self
	}

	/// Where to read the profile a spawn runs under, per spawn (F25). Wired to
	/// the `profiles` table in `lib.rs`.
	pub fn with_profile_dir(mut self, cb: ProfileDirCb) -> Self {
		self.profile_dir = Some(cb);
		self
	}

	/// The Claude config directory a spawn works against.
	///
	/// **Everything a spawn does with a config directory goes through this**, not
	/// just the environment variable: the transcript probe that chooses
	/// `--resume` over `--session-id`, the IDE lockfile we advertise at, and the
	/// id `next_session_id` hands out. A session spawned under one directory and
	/// probed under another is the silent version of this feature breaking — the
	/// probe misses, we claim an id Claude already knows, and the conversation is
	/// replaced by an empty one.
	fn config_dir_for(
		&self,
		agent: &AgentDescriptor,
		project_id: &str,
		session_id: Option<&str>,
	) -> PathBuf {
		// Per agent (F30): a Codex profile is a `CODEX_HOME`, and a Codex session
		// with no profile of its own — an install where no `codex` was found when
		// the seed ran — falls back to that agent's ambient directory.
		self.profile_dir
			.as_ref()
			.and_then(|cb| cb(agent.id, project_id, session_id))
			.unwrap_or_else(|| self.ambient_dir_for(agent).to_path_buf())
	}

	/// Where to read and write a session's checkout (F21). Wired to
	/// `session_worktrees` in `lib.rs`.
	pub fn with_worktree_store(mut self, store: WorktreeStore) -> Self {
		self.worktree_store = Some(store);
		self
	}

	/// Where the bridge's routine tools read and write (F22 slice 3, ADR-0028).
	/// Wired to the `routines` table in `lib.rs`.
	pub fn with_routine_store(mut self, store: RoutineStore) -> Self {
		self.routine_store = Some(store);
		self
	}

	/// How the `linkIssue` tool reaches Linear (F34).
	pub fn with_issue_linker(mut self, linker: IssueLinker) -> Self {
		self.issue_linker = Some(linker);
		self
	}

	/// How the `linkPullRequest` tool links (F33).
	pub fn with_pull_request_link(mut self, link: PullRequestLink) -> Self {
		self.pull_request_link = Some(link);
		self
	}

	/// Where to read the user's configured binary path from, per spawn (F11).
	/// Wired to the `settings` table in `lib.rs`.
	pub fn with_user_binary(mut self, cb: BinaryOverrideCb) -> Self {
		self.user_binary = Some(cb);
		self
	}

	/// Which agent a project's next session runs (F30). Wired to
	/// `services::profiles::agent_for_spawn` in `lib.rs`.
	pub fn with_agent_of(mut self, cb: AgentCb) -> Self {
		self.agent_of = Some(cb);
		self
	}

	/// Resolve the descriptor a spawn runs under: the caller's override first,
	/// then the wired resolver, then Claude. An id no release ever wrote is an
	/// error rather than Claude — the caller believed something false.
	fn resolve_agent(
		&self,
		requested: Option<&str>,
		project_id: &str,
		session_id: Option<&str>,
	) -> AppResult<&'static AgentDescriptor> {
		let id = match requested {
			Some(id) => id.to_string(),
			None => self
				.agent_of
				.as_ref()
				.and_then(|cb| cb(project_id, session_id))
				.unwrap_or_else(|| agents::default_id().to_string()),
		};
		agents::descriptor(&id).ok_or_else(|| AppError::InvalidInput(format!("unknown agent {id}")))
	}

	/// The directory an agent reads when no profile names another: what "no
	/// variable at all" compares against in `spawn_inner` (F25, F30).
	fn ambient_dir_for(&self, agent: &AgentDescriptor) -> &Path {
		match agent.id {
			agents::CODEX => &self.codex_dir,
			_ => &self.claude_dir,
		}
	}

	/// Override the binary the manager will spawn. For tests only.
	#[cfg(test)]
	pub fn set_binary(&mut self, path: PathBuf) {
		self.binary_override = Some(path);
	}

	/// Watch the bridge's attach/detach edges. For tests only — production wires
	/// this to a Tauri event in `for_app`.
	#[cfg(test)]
	pub fn set_ide_status_cb(&mut self, cb: IdeStatusCb) {
		self.on_ide_status = cb;
	}

	pub fn live_count(&self) -> usize {
		self.terminals.len()
	}

	/// How many live PTYs have Claude *working* in them right now — or waiting
	/// on a background script of its own, which quitting would kill just the
	/// same (ADR-0077).
	///
	/// This is the count the quit guard asks about, and it is deliberately
	/// narrower than `live_count` (ADR-0020): a session parked at its prompt has
	/// nothing in flight to lose, so quitting it is not a question. `live_count`
	/// stays the count of what quitting *kills*, which is still all of them.
	pub fn working_count(&self) -> usize {
		self.terminals
			.iter()
			.filter(|e| e.value().kind == TerminalKind::Agent)
			.filter(|e| {
				matches!(
					e.value().status.lock().status,
					TerminalStatus::Working | TerminalStatus::AwaitingProcess
				)
			})
			.count()
	}

	/// The session ids with a PTY behind them right now. The indexer's reap
	/// pass takes this so it never drops the row of a session you are watching,
	/// whatever happened to its transcript on disk.
	pub fn live_session_ids(&self) -> HashSet<String> {
		// `filter_map` rather than a `kind` filter: a shell has no session id to
		// contribute, so there is nothing to remember to exclude (ADR-0032).
		// Pinning a phantom row against the reap is what this used to do wrong.
		//
		// Both ids of an adopted session (ADR-0062): the row the indexer writes
		// carries the agent's, the tab may still carry ours.
		self.terminals
			.iter()
			.flat_map(|e| {
				let h = e.value();
				[h.session_id.clone(), h.adopted.lock().clone()]
			})
			.flatten()
			.collect()
	}

	/// Hand files to one session's agent as `at_mentioned` notifications (F20).
	///
	/// Scope-checked per path against that session's own project, the same way
	/// `openFile` is on the way in. The direction of travel does not change the
	/// boundary — a renderer bug that offered a path outside the project would
	/// otherwise leak its name to the agent.
	///
	/// Loud on failure, unlike the rest of the bridge: this is a gesture the
	/// human just made and is watching for, so "nothing happened" has to be
	/// something they can see rather than a line in a log.
	pub fn mention(&self, session_id: &str, mentions: &[Mention]) -> AppResult<()> {
		let entry =
			self.terminals.iter().find(|e| e.value().is_session(session_id)).ok_or_else(|| {
				AppError::NotFound(format!("session {session_id} is not running"))
			})?;
		let handle = entry.value();

		// **Codex has no editor bridge; it has a queue** (F30 § "Add to agent
		// context"). The mention becomes one user turn, delivered by `codex queue`
		// into the running thread — which needs the thread's own id, so a session
		// Codex has not named yet (no first turn, ADR-0062) cannot take one.
		if handle.agent.map(|a| a.id) == Some(agents::CODEX) {
			let Some(thread) = handle.adopted.lock().clone() else {
				return Err(AppError::InvalidInput(
					"Codex has not named this session yet — send it a first message, then add context".into(),
				));
			};
			let mut roots = vec![handle.cwd.clone()];
			roots.extend(crate::services::git::worktree_paths(&handle.cwd.to_string_lossy()));
			let resolved: Vec<(PathBuf, Option<(u32, u32)>)> = mentions
				.iter()
				.map(|m| {
					let path = scope::resolve_within_any(&roots, &m.path)?;
					let range = match (m.line_start, m.line_end) {
						(Some(a), Some(b)) => Some((a, b)),
						_ => None,
					};
					Ok((path, range))
				})
				.collect::<AppResult<_>>()?;
			let message = codex::mention_message(&handle.cwd, &resolved);
			return self.codex_queue(handle, &thread, &message);
		}

		let Some(server) = handle.ide.server() else {
			return Err(AppError::InvalidInput(
				"this session has no editor bridge, so there is nothing to send to".into(),
			));
		};
		if !server.is_attached() {
			return Err(AppError::InvalidInput(
				"Claude is not connected to this session yet".into(),
			));
		}

		// **The same scope the bridge's own answers use** (F21), not the cwd alone.
		// The human can browse a worktree in the panel and send a file from it, and
		// a boundary that refuses the files the tree is showing turns the gesture
		// into an error in exactly the case the feature exists for.
		let mut roots = vec![handle.cwd.clone()];
		roots.extend(crate::services::git::worktree_paths(&handle.cwd.to_string_lossy()));
		for mention in mentions {
			let path = scope::resolve_within_any(&roots, &mention.path)?;
			server.notify(protocol::at_mentioned(&path, mention));
		}
		Ok(())
	}

	/// Run `codex queue` against a live thread, under the session's own store
	/// (F30 § "Add to agent context"). Synchronous and short: the CLI hands the
	/// message to the running TUI and exits; a failure is the CLI's own words.
	fn codex_queue(&self, handle: &TerminalHandle, thread: &str, message: &str) -> AppResult<()> {
		let mut cmd = self.one_shot(codex_desc(), &handle.store_dir)?;
		cmd.args(codex::queue_argv(thread, message)).current_dir(&handle.cwd);
		let out = super::child_output::output(&mut cmd)
			.map_err(|e| AppError::Process(format!("codex queue: {e}")))?;
		if !out.status.success() {
			let err = String::from_utf8_lossy(&out.stderr);
			let line = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
			return Err(AppError::Process(format!("codex queue failed: {line}")));
		}
		Ok(())
	}

	/// An agent's own CLI, to run once without a terminal: the binary a spawn
	/// would resolve, and a session's or a profile's store, spelled the same
	/// way. The ambient directory is "no variable", a profile's is the variable.
	fn one_shot(&self, agent: &AgentDescriptor, store: &Path) -> AppResult<std::process::Command> {
		let mut cmd = std::process::Command::new(self.binary_for(agent)?);
		super::child_env::changes_for_current_env().apply_to_command(&mut cmd);
		if store == self.ambient_dir_for(agent) {
			cmd.env_remove(agent.config_dir_env);
		} else {
			cmd.env(agent.config_dir_env, store);
		}
		cmd.env_remove("CLAUDE_CODE_SSE_PORT");
		Ok(cmd)
	}

	/// How much of its plan `profile` has used, from its own CLI run in `cwd`,
	/// an empty folder (F36, ADR-0112).
	///
	/// **A store that is not there is signed out, and is not asked.** Claude
	/// would create it and Codex would refuse to start.
	pub fn usage(&self, profile: &Profile, cwd: &Path) -> AppResult<AgentUsage> {
		let agent = agents::descriptor(&profile.agent)
			.ok_or_else(|| AppError::InvalidInput("Unknown agent.".into()))?;
		if profile.missing {
			return Ok(AgentUsage::SignedOut);
		}
		let question = self
			.questions
			.begin()
			.ok_or_else(|| AppError::Process("factorai is closing.".into()))?;
		let cmd = self.one_shot(agent, Path::new(&profile.config_dir))?;
		usage::read(agent, cmd, cwd, || question.gone())
	}

	fn binary_for(&self, agent: &AgentDescriptor) -> AppResult<PathBuf> {
		match &self.binary_override {
			Some(p) => Ok(p.clone()),
			None => {
				let configured = self.user_binary.as_ref().and_then(|cb| cb(agent.id));
				find_agent_binary(agent, configured.as_deref())
			}
		}
	}

	/// The skills this session can run, from its own CLI (F3, ADR-0107).
	///
	/// **Only for an agent past its startup dialogs.** The process that answers
	/// loads the folder's settings without asking whether to trust it, and those
	/// can name a command to run.
	pub fn list_skills(&self, session_id: &str) -> AppResult<Vec<Skill>> {
		let (id, handle) = self
			.terminals
			.iter()
			.find(|h| h.agent.is_some() && h.is_session(session_id))
			.map(|h| (h.key().clone(), Arc::clone(h.value())))
			.ok_or_else(|| AppError::NotFound("The session is not running.".into()))?;
		let agent = handle
			.agent
			.filter(|_| handle.status.lock().past_startup())
			.ok_or_else(|| AppError::InvalidInput("The agent is not ready.".into()))?;
		let cmd = self.one_shot(agent, &handle.store_dir)?;
		skills::list(agent, cmd, &handle.cwd, || {
			handle.killed.load(Ordering::Relaxed) || !self.terminals.contains_key(&id)
		})
	}

	/// Re-announce every bridge's current state (F20).
	///
	/// For a renderer that just reloaded: it threw its state away, every bridge
	/// carried on, and without this the header would say Claude had gone from a
	/// session it is still driving. The same hole `terminal_list` fills for
	/// PTYs.
	///
	/// **Re-emitted rather than returned**, and that is what makes it correct
	/// rather than merely convenient. A returned list has to be merged with the
	/// events that arrive while the call is in flight, and there is no way to
	/// tell a stale entry from a fresh one — `adoptLive` carries that problem
	/// deliberately because a PTY really can be born mid-request. Here the state
	/// only ever changes by an event, so replaying it down the same channel puts
	/// every update in one ordered queue and there is nothing to reconcile.
	pub fn resync_ide_status(&self) {
		for entry in self.terminals.iter() {
			let handle = entry.value();
			// **Shells are skipped, and it took `Option` to notice.** This pass
			// iterates every handle, so a footer shell used to announce
			// `connected: false` under the session id it had borrowed — clearing
			// that session's real bridge error, or not, depending on the order
			// `DashMap` happened to hand the entries over. A shell has no session
			// and now cannot claim one (ADR-0032).
			let Some(session_id) = handle.session_id.clone() else { continue };
			(self.on_ide_status)(IdeStatusEvent {
				session_id,
				connected: handle.ide.server().is_some_and(IdeServer::is_attached),
				error: handle.ide.error(),
			});
		}
	}

	/// Which agent a terminal runs (F30); `None` for a shell or an unknown id.
	pub fn agent_of_terminal(&self, id: &str) -> Option<String> {
		self.terminals.get(id).and_then(|h| h.agent.map(|a| a.id.to_string()))
	}

	pub fn list(&self) -> Vec<TerminalStatusDto> {
		self.terminals
			.iter()
			.map(|entry| {
				let h = entry.value();
				let (status, attention, signal, prompt_ready) = {
					let live = h.status.lock();
					(live.status, live.source.attention(), live.source.signal(), live.chat_ready())
				};
				TerminalStatusDto {
					id: entry.key().clone(),
					session_id: h.effective_id(),
					project_id: h.project_id.clone(),
					status,
					attention,
					signal,
					prompt_ready,
					last_activity: h.last_activity.load(Ordering::Relaxed),
					kind: h.kind,
					client_key: h.client_key.clone(),
					cwd: h.cwd.to_string_lossy().into_owned(),
					agent: h.agent.map(|a| a.id.to_string()),
					modes: h.modes.lock().clone(),
				}
			})
			.collect()
	}

	/// The session id a "new session" click in `project_id` should land on.
	///
	/// A live session with no transcript on disk has never been messaged, so
	/// it is indistinguishable from the one the user is asking for — hand it
	/// back instead of piling a second `claude` onto the same project. Only
	/// when there is no such session is a fresh id minted.
	///
	/// Deciding here rather than in the frontend is what lets both entry
	/// points behave identically: the sidebar's per-project button fires on
	/// projects whose session list was never fetched, so TypeScript cannot
	/// answer "has this been messaged" without a round trip anyway. This also
	/// can't race the indexer's 1s debounce, because it reads the transcript
	/// directly rather than the index.
	///
	/// **"Messaged" asks the store, not the index.** A session's transcript does
	/// not stay where it started: one driven in a worktree (F21) keys it by the
	/// checkout, and Claude Code's own worktrees *move* a live session's file
	/// there mid-run, after the index recorded the old directory. Each
	/// recorded location — the cwd, the store key, the project folder — has
	/// been the stale one in turn, and a miss reads a live messaged session as
	/// "never messaged" and hands its id back on every "new session" click.
	///
	/// **Probed under the handle's own store**, the one it was spawned under,
	/// not the project's current profile: reassigning the project must not make
	/// its running sessions look unmessaged (F25).
	///
	/// **Per agent** (F30): a live, unmessaged Codex session is not the one a
	/// "new Claude session" click asks for, so only handles running the same
	/// agent are candidates. For an agent that names its own sessions
	/// (ADR-0062) the returned id is *provisional* until adoption; an
	/// unadopted live session is by definition unmessaged and is reused.
	pub fn next_session_id(
		&self,
		project_id: &str,
		folder: &Path,
		agent: Option<&str>,
	) -> AppResult<String> {
		let agent = self.resolve_agent(agent, project_id, None)?;
		for entry in self.terminals.iter() {
			let h = entry.value();
			// A shell contributes no id here because it has none: it would
			// otherwise be handed to a "new session" click, and `claude --resume`
			// pointed at an id no transcript will ever exist for (ADR-0031).
			let Some(session_id) = h.session_id.as_deref() else { continue };
			if h.project_id != project_id || h.agent.map(|a| a.id) != Some(agent.id) {
				continue;
			}
			// An adopted session has a transcript by definition (ADR-0062).
			if h.adopted.lock().is_some() {
				continue;
			}
			if !is_messaged(agent, session_id, folder, &h.store_dir) {
				return Ok(session_id.to_string());
			}
		}
		Ok(Uuid::new_v4().to_string())
	}

	/// Stand up this session's **agent tool server** (F22 slice 3, ADR-0029).
	///
	/// The sibling of `start_bridge`, and separate from it for a reason that is
	/// not ours: the CLI registers the bridge under the hardcoded key `ide` and
	/// caps that server's model-visible tools at two names, so a tool we want an
	/// agent to call cannot live there. This is a plain MCP server under a plain
	/// name, handed to the session through `--mcp-config` at spawn.
	///
	/// **The project and the author are bound here**, because this is the only
	/// layer that knows which session and which project the server belongs to.
	/// Binding them in a closure is what makes it impossible for a tool argument
	/// to name another project or another author; the store itself takes both as
	/// parameters and has no opinion.
	fn agent_tools(&self, session_id: &str, project_id: &str, cwd: &Path) -> AgentTools {
		let store = self.routine_store.clone();
		let author = session_id.to_string();
		let unavailable =
			|| AppError::InvalidInput("routines are not available for this session".to_string());
		let list_store = store.clone();
		let create_store = store.clone();
		let update_author = author.clone();
		let routines = agent_tools::Routines {
			project_id: project_id.to_string(),
			// The folder rather than the project's display name: it is what the
			// session can check against its own `pwd`, and it cannot go stale
			// against a name the human renamed in the sidebar.
			project_path: cwd.to_string_lossy().into_owned(),
			list: Arc::new(move |project_id| {
				let s = list_store.as_ref().ok_or_else(unavailable)?;
				(s.list)(project_id)
			}),
			create: Arc::new(move |input| {
				let s = create_store.as_ref().ok_or_else(unavailable)?;
				(s.create)(input, &author)
			}),
			update: Arc::new(move |id, patch| {
				let s = store.as_ref().ok_or_else(unavailable)?;
				(s.update)(id, patch, &update_author)
			}),
		};
		let mut tools = AgentTools::new(routines);
		if let Some(link) = self.pull_request_link.clone() {
			let (project, session) = (project_id.to_string(), self.session_now(session_id));
			tools = tools.with_link_pull_request(Arc::new(move |url| {
				link(project.clone(), url, session.clone())
			}));
		}
		let offered = self.issue_linker.as_ref().and_then(|l| Some((l, (l.offered)(project_id)?)));
		if let Some((linker, tracker)) = offered {
			let (linker, project) = (linker.clone(), project_id.to_string());
			let session = self.session_now(session_id);
			let link = move |named| {
				if (linker.offered)(&project).is_some() {
					return (linker.link)(project.clone(), named, session.clone());
				}
				let why = "This project no longer has an issue tracker in factorai.".to_string();
				let refused: BoxFuture<'static, _> =
					Box::pin(async { Ok(AgentLink::Refused(why)) });
				refused
			};
			tools = tools.with_link_issue(tracker, Arc::new(link));
		}
		tools
	}

	/// The id a session answers to now, for one that is known by `id`: another one
	/// when it runs and its agent has named it since (ADR-0062).
	pub fn id_now(&self, id: &str) -> String {
		self.session_now(id)().unwrap_or_else(|| id.to_owned())
	}

	/// The id a session answers to **when asked**: the one it was spawned with,
	/// until its agent gives it another (ADR-0062), and none once its terminal is
	/// gone. Weak, because what asks is held by the session's own handle.
	fn session_now(&self, spawned_as: &str) -> SessionNow {
		let terminals = Arc::downgrade(&self.terminals);
		let spawned_as = spawned_as.to_string();
		Arc::new(move || {
			let terminals = terminals.upgrade()?;
			let handle = terminals.iter().find(|t| t.is_session(&spawned_as))?;
			handle.effective_id()
		})
	}

	/// Stand up this session's IDE bridge (F20).
	///
	/// The two answers that depend on the UI are resolved here rather than in
	/// the protocol, because this is the only layer that knows which session it
	/// is: `openFile` on a session that is not in front marks its tab instead of
	/// taking the window, and `getOpenEditors` reports what the viewer is
	/// actually showing rather than a stub.
	fn start_bridge(
		&self,
		session_id: &str,
		cwd: &Path,
		claude_dir: &Path,
	) -> AppResult<IdeServer> {
		let ui_for_open = self.ui.clone();
		let ui_for_editors = self.ui.clone();
		let on_open = self.on_ide_open.clone();
		let session = session_id.to_string();

		// **The path scope, and it is derived from git rather than from anything the
		// client sends** (ADR-0019 § 2). Recomputed on every resolve, so a worktree
		// the agent created a second ago is inside it — which a set captured here
		// at connect time would refuse.
		let scope_cwd = cwd.to_path_buf();
		let checkouts: Arc<dyn Fn() -> Vec<PathBuf> + Send + Sync> =
			Arc::new(move || crate::services::git::worktree_paths(&scope_cwd.to_string_lossy()));

		// The signal path: persist first, then emit. A renderer told about a
		// checkout that was never written would disagree with itself on reload.
		let signal_session = session_id.to_string();
		let signal_store = self.worktree_store.as_ref().map(|s| s.set.clone());
		let on_worktree = self.on_worktree.clone();
		let signal: Arc<dyn Fn(&Path) + Send + Sync> = Arc::new(move |checkout: &Path| {
			if let Some(set) = &signal_store {
				set(&signal_session, checkout);
			}
			(on_worktree)(SessionWorktreeEvent {
				session_id: signal_session.clone(),
				path: checkout.to_string_lossy().into_owned(),
				branch: crate::services::git::worktrees(&checkout.to_string_lossy()).ok().and_then(
					|wts| {
						let target = dunce::canonicalize(checkout)
							.unwrap_or_else(|_| checkout.to_path_buf());
						wts.into_iter()
							.find(|w| Path::new(&w.path) == target)
							.and_then(|w| w.branch)
					},
				),
			});
		});

		let current_session = session_id.to_string();
		let current_store = self.worktree_store.as_ref().map(|s| s.get.clone());
		let current_cwd = cwd.to_path_buf();
		// `None` when the panel is simply showing this session's own cwd, so
		// `getWorkspaceFolders` reports a `viewing` line only when there is
		// something to report.
		let current: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync> = Arc::new(move || {
			let recorded = current_store.as_ref().and_then(|get| get(&current_session))?;
			(recorded != current_cwd).then_some(recorded)
		});

		let mcp = Mcp::new(
			cwd.to_path_buf(),
			protocol::Worktrees { checkouts, signal, current },
			Arc::new(move |req| {
				// The agent may ask not to be intrusive, and the human may be
				// looking at something else. Either is enough to mark rather than
				// open, and the renderer is told the outcome rather than asked to
				// work it out again.
				let frontmost = req.make_frontmost && ui_for_open.is_active(&session);
				(on_open)(IdeOpenFileEvent {
					session_id: session.clone(),
					path: req.path.to_string_lossy().into_owned(),
					line: req.line,
					frontmost,
				});
				frontmost
			}),
			Arc::new(move || ui_for_editors.open_files()),
		);

		let on_status = self.on_ide_status.clone();
		let status_session = session_id.to_string();

		IdeServer::start(
			claude_dir,
			&cwd.to_string_lossy(),
			Arc::new(move |text| mcp.handle(text)),
			Arc::new(move |connected| {
				(on_status)(IdeStatusEvent {
					session_id: status_session.clone(),
					connected,
					error: None,
				});
			}),
		)
	}

	/// Where this session has to be spawned for `--resume` to mean anything.
	///
	/// **Claude keys its store by cwd**, so a session's transcript lives under
	/// `encode_path(the folder it ran in)`. `session_flag` probes for it there;
	/// spawn a session somewhere else and the probe misses, we claim
	/// `--session-id` for an id Claude already knows, and the conversation is
	/// either refused or silently replaced by an empty one. The caller cannot
	/// avoid this on its own: the renderer learns a session's recorded cwd from a
	/// query that resolves *after* the terminal mounts, so by the time it knows,
	/// the spawn has happened.
	///
	/// `None` unless a candidate directory **actually holds this transcript**,
	/// which is a deliberately narrower test than "the index knows this session".
	/// The recorded location is worth preferring over the caller's precisely
	/// because the transcript is there; if it isn't — the folder moved, the store
	/// was cleaned, the row is stale — then it buys nothing and would only move the
	/// session somewhere the caller did not ask for. Falling through to `opts.cwd`
	/// is the behaviour that predates this method.
	///
	/// **Every returned path is a real, recorded directory** — never a key decoded
	/// back into a path. Decoding is lossy (a literal `-` in the path is
	/// indistinguishable from the `/` separator it encodes to), and a spawn run in
	/// a mangled directory fails outright. The store key is used only to *locate*
	/// the right recorded cwd, not as a path itself.
	fn resume_cwd(&self, session_id: &str, claude_dir: &Path) -> Option<PathBuf> {
		let recorded = self.session_cwd.as_ref().map(|cb| cb(session_id)).unwrap_or_default();

		// First: a recorded cwd whose own directory holds the transcript. The
		// ordinary case, newest first — the agent worked in the folder Claude keyed
		// the store by.
		if let Some(dir) =
			recorded.iter().find(|d| claude::transcript_path(claude_dir, d, session_id).exists())
		{
			return Some(dir.clone());
		}

		// Otherwise the store key: the directory the indexer recorded the transcript
		// under, verbatim. When it holds the transcript but no recorded cwd encodes
		// to it, the agent `cd`'d into a *subdirectory* of the folder Claude keyed
		// the store by (F21) — so the real directory is the ancestor of a recorded
		// cwd whose `encode_path` is the key. That ancestor is a real path on disk;
		// the decoded key would not be. Without a recorded cwd to climb, there is no
		// real path to hand back, so fall through to `opts.cwd`.
		if let Some(key) = self.session_key.as_ref().and_then(|cb| cb(session_id)) {
			if claude::transcript_path_by_key(claude_dir, &key, session_id).exists() {
				for start in &recorded {
					for ancestor in start.ancestors() {
						if claude::encode_path(ancestor) == key {
							return Some(ancestor.to_path_buf());
						}
					}
				}
			}
		}
		None
	}

	/// Spawn `claude` for a session in a PTY. Returns the new terminal id.
	pub fn spawn(&self, opts: SpawnOpts) -> AppResult<TerminalId> {
		self.spawn_with_argv(opts, None)
	}

	/// Spawn the user's own shell in the footer under a session (F23).
	///
	/// **Bare `$SHELL`, no flags.** A PTY with no arguments is already an
	/// interactive shell, so `~/.zshrc` is sourced the way it is in any terminal
	/// emulator; `-l` would re-source the profile and hand this shell a
	/// different environment from the agent above it, which is the one thing a
	/// shell sitting beside an agent must not have. `child_env` supplies the
	/// login-shell `PATH` for both.
	///
	/// The session id is carried for one purpose — which footer this belongs to,
	/// so closing that session kills its shells — and [`TerminalKind::Shell`]
	/// keeps it out of every pass that would read it as a session (ADR-0031).
	/// `profile` is the one `opts.profile_id` names, looked up by the caller.
	pub fn spawn_shell(
		&self,
		opts: ShellSpawnOpts,
		profile: Option<&Profile>,
	) -> AppResult<TerminalId> {
		let identity = profile
			.and_then(|p| Some((agents::descriptor(&p.agent)?, PathBuf::from(&p.config_dir))));
		let shell = crate::services::shell_path::user_shell();
		let id = self.spawn_inner(
			PtyRequest {
				terminal_id: opts.terminal_id,
				session_id: None,
				client_key: Some(opts.client_key),
				project_id: opts.project_id,
				cwd: Some(opts.cwd),
				cols: opts.cols,
				rows: opts.rows,
				initial_prompt: None,
				kind: TerminalKind::Shell,
				agent: None,
				identity,
			},
			Some(vec![shell.to_string_lossy().into_owned()]),
		)?;
		// Nothing names the chip from here. It is labelled with this shell's
		// basename, which the renderer asked `shell_name` for before it called
		// (F23 as amended by F24), and the shell's own `OSC 0` titles are read
		// by nobody.
		Ok(id)
	}

	/// Run the vendor's installer for an agent (F30 § "Installing an agent").
	pub fn spawn_installer(&self, opts: InstallOpts) -> AppResult<TerminalId> {
		let agent = agents::descriptor(&opts.agent)
			.ok_or_else(|| AppError::InvalidInput(format!("unknown agent {}", opts.agent)))?;
		self.run_installer(opts, agent.installer.command())
	}

	/// Split from [`Self::spawn_installer`] so that a test runs a command of its
	/// own and never a vendor's.
	fn run_installer(&self, opts: InstallOpts, command: &str) -> AppResult<TerminalId> {
		self.run_vendors("install", opts, installer_argv(command), None)
	}

	/// Run an agent's own updater (F30 § "Updating an agent", ADR-0129).
	///
	/// Under a store, which an install has none of: Claude Code reads its release
	/// channel there, and Codex finds its own install there.
	pub fn spawn_updater(&self, opts: InstallOpts, update: Update) -> AppResult<TerminalId> {
		let Update { agent, argv, config_dir, .. } = update;
		self.run_vendors("update", opts, argv, Some((agent, config_dir)))
	}

	/// A vendor's program that changes an install, as a PTY of no session.
	fn run_vendors(
		&self,
		what: &str,
		opts: InstallOpts,
		argv: Vec<String>,
		store: Option<(&'static AgentDescriptor, PathBuf)>,
	) -> AppResult<TerminalId> {
		self.spawn_inner(
			PtyRequest {
				terminal_id: opts.terminal_id,
				session_id: None,
				client_key: Some(format!("{what}:{}", opts.agent)),
				project_id: String::new(),
				cwd: None,
				cols: opts.cols,
				rows: opts.rows,
				initial_prompt: None,
				kind: TerminalKind::Installer,
				agent: None,
				identity: store,
			},
			Some(argv),
		)
	}

	/// The command line for a session: the binary, the flag the transcript probe
	/// chose, the id, and — for a routine fire — the prompt.
	///
	/// Split out from `spawn_with_argv` so the argv is assertable without a PTY,
	/// which is the only part of a spawn a test can check cheaply and the part
	/// that decides whether a session resumes or starts over.
	///
	/// **Takes the session id rather than the whole `SpawnOpts`**, because since
	/// ADR-0032 there is a spawn with no `SpawnOpts` behind it: a shell's argv is
	/// its `$SHELL`, and this function is unreachable for one.
	fn argv_for(
		&self,
		agent: &AgentDescriptor,
		session_id: &str,
		initial_prompt: Option<&str>,
		cwd_path: &Path,
		claude_dir: &Path,
		tools: Option<&AgentToolsServer>,
	) -> AppResult<Vec<String>> {
		let bin = self.binary_for(agent)?;
		let mut v = vec![bin.to_string_lossy().to_string()];
		// **Codex takes no id for a new thread** (ADR-0062): it mints one, and
		// the id is adopted from the title. An id with a rollout is a resume.
		// factorai's tools ride in as `-c mcp_servers.factorai.*` (F30 § "Spawn").
		if agent.id == agents::CODEX {
			// A rollout under the store means Codex knows this id: resume it.
			let rollout = codex::transcript_path(claude_dir, session_id);
			// A restored tab can predate the F30 index repair.
			if rollout
				.as_deref()
				.and_then(codex::read_meta)
				.is_some_and(|meta| meta.parent_thread_id.is_some())
			{
				return Err(AppError::InvalidInput("A Codex sub-agent is read-only".into()));
			}
			let resume = rollout.map(|_| session_id);
			let tools = tools.map(|t| codex::ToolsRegistration {
				url: format!("http://127.0.0.1:{}/mcp", t.port()),
			});
			v.extend(codex::argv(resume, tools.as_ref(), initial_prompt));
			return Ok(v);
		}
		// **factorai's own tools, registered by name** (ADR-0029). Inline JSON
		// rather than a file, because the config dies with the session and a file
		// would have to survive a `SIGKILL` to be cleaned up.
		//
		// **Never `--strict-mcp-config`**: that would make ours the only MCP
		// servers this session has, silently dropping every one the user
		// configured. Merging is the entire point.
		if let Some(tools) = tools {
			v.push("--mcp-config".into());
			v.push(tools.mcp_config_arg());
		}
		v.push(session_flag(claude_dir, cwd_path, session_id).into());
		v.push(session_id.to_string());
		// One positional argument, whichever flag the probe chose: the CLI takes a
		// prompt the same way in both cases, so a routine firing into a session it
		// has run before resumes *and* says something.
		if let Some(prompt) = initial_prompt.filter(|p| !p.is_empty()) {
			v.push(prompt.to_string());
		}
		Ok(v)
	}

	/// Internal: same as `spawn` but allows overriding argv for tests
	/// (e.g. invoking `/bin/sh -c "..."` instead of `claude`).
	fn spawn_with_argv(
		&self,
		opts: SpawnOpts,
		argv_override: Option<Vec<String>>,
	) -> AppResult<TerminalId> {
		let agent =
			self.resolve_agent(opts.agent.as_deref(), &opts.project_id, Some(&opts.session_id))?;
		self.spawn_inner(
			PtyRequest {
				terminal_id: opts.terminal_id,
				session_id: Some(opts.session_id),
				client_key: None,
				project_id: opts.project_id,
				cwd: opts.cwd,
				cols: opts.cols,
				rows: opts.rows,
				initial_prompt: opts.initial_prompt,
				kind: TerminalKind::Agent,
				agent: Some(agent),
				identity: None,
			},
			argv_override,
		)
	}

	/// The one place a PTY comes into existence, for every kind.
	///
	/// A shell takes the same cwd resolution, the same `child_env` diff and the
	/// same reader/waiter threads as an agent, and differs in three places: no
	/// transcript probe, no IDE bridge, no agent tool server. Each of those is
	/// now behind `req.session_id`, which a shell does not have (ADR-0032) —
	/// so the thing that skips them is the absence of the id they need rather
	/// than a `kind` check beside the code that would misuse it.
	fn spawn_inner(
		&self,
		req: PtyRequest,
		argv_override: Option<Vec<String>>,
	) -> AppResult<TerminalId> {
		let id = req.terminal_id;
		if !Uuid::parse_str(&id).is_ok_and(|uuid| uuid.to_string() == id) {
			return Err(AppError::InvalidInput("invalid terminal UUID".into()));
		}
		let kind = req.kind;
		// A shell has no agent of its own; its footer follows the project's
		// Claude identity (F25), which is what the config directory below is for.
		let env_agent = req.agent.unwrap_or_else(claude_desc);
		// **Which identity this runs as** (F25, ADR-0036), resolved once and used
		// for all four things a config directory decides: the transcript probe
		// below, the IDE lockfile, the id in argv, and the environment variable
		// the CLI itself reads. Resolved from the project, so it is the same answer
		// for the agent and for the shell in its footer.
		let claude_dir = self.config_dir_for(env_agent, &req.project_id, req.session_id.as_deref());
		// An installer is no agent's identity. It runs in the environment factorai
		// has, as the same command typed in a terminal would (ADR-0127). An updater
		// brings its own (ADR-0129).
		let installing = kind == TerminalKind::Installer;
		// **Codex refuses to start when `CODEX_HOME` does not exist** (F30 §
		// "Spawn"), where Claude creates its directory on demand. An empty
		// directory is what Codex expects on a first run; the login prompt it
		// then shows is the correct outcome.
		let mut stores = if installing { vec![] } else { vec![(env_agent, claude_dir.clone())] };
		stores.extend(req.identity);
		for (agent, dir) in &stores {
			if agent.config_dir_must_exist {
				std::fs::create_dir_all(dir).map_err(|e| {
					AppError::Process(format!("could not create {}: {e}", dir.display()))
				})?;
			}
		}
		// Resolved before argv, because the transcript probe that decides
		// `--resume` vs `--session-id` is keyed by the folder Claude will run in.
		//
		// **A shell never consults the transcript**, and cannot: `resume_cwd`
		// answers "where did Claude write this session's transcript", and a shell
		// has no session to ask about (ADR-0032). It takes the directory the
		// caller named — the route's checkout (F21) — and holds it for life.
		let cwd_path = req
			.session_id
			.as_deref()
			.and_then(|sid| match env_agent.id {
				// A Codex rollout records where it ran in its first line; the
				// Claude probe below would look for a directory Codex never writes.
				agents::CODEX => codex::transcript_path(&claude_dir, sid)
					.and_then(|p| codex::read_meta(&p))
					.map(|m| PathBuf::from(agents::workspace_path(m.cwd))),
				_ => self.resume_cwd(sid, &claude_dir),
			})
			.or_else(|| req.cwd.as_deref().map(PathBuf::from))
			.or_else(dirs::home_dir)
			.unwrap_or_else(|| PathBuf::from("/"));

		#[cfg(windows)]
		if super::windows_files::is_wsl_share(&cwd_path) {
			return Err(AppError::InvalidInput("Open this folder in its WSL workspace.".into()));
		}

		// **Started before argv, because its port goes into argv.** A failure is
		// logged and dropped, the same rule the bridge follows: a session without
		// factorai's own tools is every session before this landed, whereas
		// refusing to spawn `claude` because a socket would not bind trades the
		// whole feature for one of its conveniences.
		// Shells get neither this nor the IDE bridge below: both exist to let an
		// *agent* reach back into factorai, and a shell has no model in it to
		// hand a tool to. Standing them up anyway would put two more listeners
		// and two more lockfiles behind every `ls`.
		let agent_tools = match req.session_id.as_deref() {
			None => None,
			Some(session_id) => {
				match AgentToolsServer::start(
					self.agent_tools(session_id, &req.project_id, &cwd_path).into_handler(),
				) {
					Ok(server) => Some(server),
					Err(e) => {
						warn!(error = %e, "agent tool server did not start; the session runs without it");
						None
					}
				}
			}
		};

		let argv = match (argv_override, req.session_id.as_deref()) {
			(Some(v), _) => v,
			(None, Some(session_id)) => self.argv_for(
				env_agent,
				session_id,
				req.initial_prompt.as_deref(),
				&cwd_path,
				&claude_dir,
				agent_tools.as_ref(),
			)?,
			// A shell's argv is its `$SHELL` and is always passed in; an agent
			// without a session id cannot exist, since factorai mints one before
			// any process (ADR-0008).
			(None, None) => {
				return Err(AppError::InvalidInput(
					"a PTY needs either a session to run or an argv to run".into(),
				));
			}
		};

		let mut cmd = CommandBuilder::new(&argv[0]);
		for a in argv.iter().skip(1) {
			cmd.arg(a);
		}
		// `CommandBuilder::cwd` does NOT fail on a directory that isn't there —
		// the child simply starts somewhere else, which for us was $HOME. That is
		// silent misfiling: "new session" on a project whose folder has since been
		// deleted would create the session under the $HOME project instead, and
		// the click and the result would disagree. Refuse instead; the renderer
		// prints the error in the terminal pane.
		if !cwd_path.is_dir() {
			return Err(AppError::NotFound(format!(
				"working directory {} does not exist",
				cwd_path.display()
			)));
		}
		cmd.cwd(&cwd_path);
		// `CommandBuilder::new` already seeded the child with our environment, so
		// HOME / SSH_AUTH_SOCK / LANG and the rest are present, and this is a
		// diff over that rather than a hand-built environment. Two things about
		// ours are wrong for a session: `PATH` is a GUI process's, with no
		// Homebrew and no version-manager shims in it, and under an AppImage the
		// runtime's private directories are in front of everything. Both are
		// fixed here, in the one place a child is spawned — see
		// `services::child_env`.
		crate::services::child_env::changes_for_current_env().apply_to(&mut cmd);
		// xterm.js renders best as xterm-256color.
		cmd.env("TERM", "xterm-256color");

		// **Which Claude identity this session is** (F25, ADR-0036).
		// `CLAUDE_CONFIG_DIR` is the CLI's own isolation boundary: credentials,
		// `settings.json`, `projects/`, `ide/`, hooks and MCP config all come from
		// under it. So switching profile is this one variable on one child, and no
		// token ever passes through factorai.
		//
		// **Setting it to the ambient directory is not the same as leaving it
		// unset**, which is why this is a branch and not one line. With the
		// variable absent the CLI reads its config from `$HOME/.claude.json` — a
		// file *beside* `~/.claude`, not inside it. Set the variable, even to
		// `~/.claude` itself, and the CLI reads `<dir>/.claude.json` instead,
		// finds nothing, and asks the user to log in again. Found on a real
		// machine: every session under the default profile demanded a fresh login
		// while the account was sitting in `$HOME/.claude.json` untouched.
		//
		// So the default profile is spelled **no variable at all**, and
		// `env_remove` rather than "don't call `env`": what we inherited is not
		// necessarily empty, and a `CLAUDE_CONFIG_DIR` leaking in from whatever
		// launched factorai would silently hand this session a foreign identity.
		//
		// **The shell in the footer follows the same rule**, which is a deliberate
		// departure from the `CLAUDE_CODE_SSE_PORT` treatment directly below. That
		// one is withheld so a `claude` started by hand is not silently bound to a
		// bridge; this one is given so a `claude` started by hand in a project's
		// own shell is the same account as the project's sessions.
		//
		// **The variable is the agent's** (F30): `CLAUDE_CONFIG_DIR` for Claude
		// and the shell, `CODEX_HOME` for Codex, compared against that agent's
		// own ambient directory.
		//
		// A shell opened to sign in to a profile has that profile's store as
		// well, last, so it wins over the project's for the same agent (F36).
		//
		// An updater has to find the store that was named for it, also when that is the
		// one factorai was started with. Only the agent's own default is left out
		// (ADR-0129).
		for (agent, dir) in &stores {
			let unnamed = if installing {
				agents::home_store(agent)
			} else {
				self.ambient_dir_for(agent).to_owned()
			};
			if *dir == unnamed {
				cmd.env_remove(agent.config_dir_env);
			} else {
				cmd.env(agent.config_dir_env, dir);
			}
		}

		// Nobody can answer what a vendor's program asks: its output takes no typing.
		// Codex before 0.135.0 does not tell its installer so when it updates itself
		// (ADR-0129).
		if installing {
			cmd.env("CODEX_NON_INTERACTIVE", "1");
		}

		// **The IDE bridge (F20), and it must never be able to break a session.**
		// A failure here is logged and dropped: a session with no editor attached
		// is exactly what every session was until this landed, whereas refusing to
		// spawn `claude` because a socket would not bind would trade the whole
		// feature for one of its conveniences.
		//
		// The port goes into the child's environment, which is also what makes the
		// CLI *look*: `CLAUDE_CODE_SSE_PORT` being set is by itself enough to turn
		// its auto-connect on, and it pins which lockfile is chosen when a VS Code
		// is open on the same machine — the CLI otherwise connects only when
		// exactly one candidate matches.
		let ide = match req.session_id.as_deref() {
			// See the note on `agent_tools` above: no model, no bridge — and a
			// bridge is a *session's*, so there is not even an id to advertise one
			// under. It also keeps `CLAUDE_CODE_SSE_PORT` out of the shell's
			// environment, so a `claude` the user starts *by hand* in that shell
			// is not silently bound to the project it was typed in.
			None => IdeSlot::None,
			// Claude's protocol, not an industry one (ADR-0017, ADR-0060): a Codex
			// session gets no lockfile and no `CLAUDE_CODE_SSE_PORT`.
			Some(_) if req.agent.map(|a| a.id) != Some(agents::CLAUDE) => IdeSlot::None,
			Some(session_id) => match self.start_bridge(session_id, &cwd_path, &claude_dir) {
				Ok(server) => {
					cmd.env("CLAUDE_CODE_SSE_PORT", server.port().to_string());
					IdeSlot::Running(server)
				}
				Err(e) => {
					warn!(error = %e, "ide bridge did not start; the session runs without one");
					IdeSlot::Failed(e.to_string())
				}
			},
		};
		// **The tool server's token, by environment for Codex** (F30 § "Spawn"):
		// Codex reads `bearer_token_env_var` by name, so the token never sits in
		// argv where `ps` would show it. Claude takes it inside `--mcp-config`.
		match (&agent_tools, env_agent.id) {
			(Some(tools), agents::CODEX) => {
				cmd.env(codex::TOOLS_TOKEN_ENV, tools.token());
			}
			_ => {
				cmd.env_remove(codex::TOOLS_TOKEN_ENV);
			}
		}

		// **Withheld means absent, not inherited.** factorai itself may be
		// running inside a Claude session — a developer's, a routine's — whose
		// `CLAUDE_CODE_SSE_PORT` is in our environment; a shell or a Codex
		// child must not pick that bridge up by accident any more than by design.
		if !matches!(ide, IdeSlot::Running(_)) {
			cmd.env_remove("CLAUDE_CODE_SSE_PORT");
		}

		// Reserve the ID atomically before a child exists. Publish its handle
		// before starting any callbacks or the waiter (ADR-0085).
		let dashmap::mapref::entry::Entry::Vacant(slot) = self.terminals.entry(id.clone()) else {
			return Err(AppError::InvalidInput("terminal ID already live".into()));
		};
		let size = PtySize {
			cols: req.cols.max(20),
			rows: req.rows.max(5),
			pixel_width: 0,
			pixel_height: 0,
		};
		#[cfg(unix)]
		let (master, child, killer, pid, writer, reader) = {
			let pair = portable_pty::native_pty_system()
				.openpty(size)
				.map_err(|e| AppError::Process(format!("openpty: {e}")))?;
			let writer = pair
				.master
				.take_writer()
				.map_err(|e| AppError::Process(format!("take_writer: {e}")))?;
			let reader = pair
				.master
				.try_clone_reader()
				.map_err(|e| AppError::Process(format!("clone_reader: {e}")))?;
			let child = pair
				.slave
				.spawn_command(cmd)
				.map_err(|e| AppError::Process(format!("spawn: {e}")))?;
			let killer = child.clone_killer();
			let pid = child.process_id();
			(pair.master, child, killer, pid, writer, reader)
		};
		#[cfg(windows)]
		let (master, child, killer, pid, writer, reader) = {
			let pty = super::windows_pty::spawn(&cmd, size)
				.map_err(|e| AppError::Process(format!("ConPTY: {e}")))?;
			let pid = Some(pty.child.pid);
			(pty.master, pty.child, pty.killer, pid, Box::new(pty.writer), Box::new(pty.reader))
		};
		info!(%id, program = ?argv[0], cwd = ?cwd_path, "spawned terminal");

		let handle = Arc::new(TerminalHandle {
			output: self.output.clone(),
			session_id: req.session_id.clone(),
			project_id: req.project_id.clone(),
			kind,
			client_key: req.client_key.clone(),
			agent: req.agent,
			adopted: Mutex::new(None),
			thread_prefix: Mutex::new(None),
			store_dir: claude_dir.clone(),
			last_probe: Mutex::new(None),
			master: Mutex::new(Some(master)),
			writer: Mutex::new(TerminalInput {
				stream: writer,
				edited: false,
				staged_images: 0,
				used_through: 0,
			}),
			drafting: AtomicBool::new(false),
			killer: Mutex::new(killer),
			// `Working` until the first title says otherwise, which takes about
			// 300ms. A spawning session genuinely is doing something — resolving
			// MCP servers, replaying a transcript — and this is also what the
			// dot did before F10, so a launch looks no different than it used to.
			//
			// A shell is never anything else: it has no status, and
			// `working_count` skips it by kind rather than by value, so this
			// records only that the process exists.
			//
			status: Mutex::new(LiveStatus::new(match req.agent {
				Some(a) if a.status != Some(agents::Status::Claude) => TerminalStatus::Unknown,
				_ => TerminalStatus::Working,
			})),
			status_order: Mutex::new(()),
			pid,
			servers: Mutex::new(proc_tree::Servers::default()),
			activity: Mutex::new(Activity::default()),
			killed: AtomicBool::new(false),
			modes: Mutex::new(Vec::new()),
			last_activity: AtomicI64::new(now_ms()),
			cwd: cwd_path.clone(),
			ide,
			agent_tools,
		});

		self.output.open(&id);
		slot.insert(handle.clone());

		// A bridge that never bound is announced immediately: every `openFile`
		// for this session will silently do nothing, and the header is the only
		// place that can say so. A healthy one announces nothing — there is no
		// news in "it worked".
		//
		// A shell has no bridge and no session to report one for, so there is
		// nothing here to announce — `handle.ide.error()` is `None` for one
		// (ADR-0032).
		if let (Some(session_id), Some(reason)) = (req.session_id.clone(), handle.ide.error()) {
			(self.on_ide_status)(IdeStatusEvent {
				session_id,
				connected: false,
				error: Some(reason),
			});
		}

		// Reader thread: pump PTY bytes → on_data event, and derive status from
		// the live stream before buffering it for display (F10).
		let flusher = spawn_reader(
			id.clone(),
			reader,
			handle.clone(),
			self.on_data.clone(),
			self.on_status.clone(),
			self.on_adopted.clone(),
			self.ui.clone(),
		);
		// Only Claude has the Bash-tool shell the watcher recognises (F10).
		if kind == TerminalKind::Agent
			&& req.agent.and_then(|a| a.status) == Some(agents::Status::Claude)
		{
			spawn_idle_watch(id.clone(), Arc::downgrade(&handle), self.on_status.clone());
		}
		// Wait thread: owns the child and blocks on `wait()`; emits on_exit
		// when it terminates. Owning (not sharing) the child is what keeps
		// `kill()` from blocking — see `TerminalHandle::killer`.
		spawn_waiter(
			id.clone(),
			child,
			flusher,
			handle.clone(),
			self.on_status.clone(),
			self.on_exit.clone(),
			Arc::downgrade(&self.terminals),
		);

		Ok(id)
	}

	/// Only a positive prompt report permits a Chat turn (F3, ADR-0102).
	/// A title alone cannot distinguish an idle agent from a trust dialog.
	fn chat_handle(&self, id: &str, session_id: &str) -> AppResult<Arc<TerminalHandle>> {
		self.terminals
			.get(id)
			.map(|h| Arc::clone(&h))
			.filter(|h| h.effective_id().as_deref() == Some(session_id) && h.agent.is_some())
			.ok_or_else(|| AppError::NotFound("The session changed. Check Terminal.".into()))
	}

	/// The session a live agent's PTY belongs to now, for its queue (ADR-0116).
	pub fn agent_session(&self, id: &str) -> AppResult<String> {
		self.terminals
			.get(id)
			.filter(|h| h.agent.is_some() && !h.killed.load(Ordering::Relaxed))
			.and_then(|h| h.effective_id())
			.ok_or_else(|| AppError::NotFound("Session stopped".into()))
	}

	/// Whether this message could be sent here at a ready prompt (ADR-0116).
	pub fn check_chat(&self, id: &str, text: &str, items: &[ChatMention]) -> AppResult<()> {
		let session = self.agent_session(id)?;
		super::chat::check(&self.chat_handle(id, &session)?.cwd, text, items)
	}

	pub fn send_chat(
		&self,
		id: &str,
		session_id: &str,
		text: &str,
		mentions: &[ChatMention],
	) -> AppResult<()> {
		let handle = self.chat_handle(id, session_id)?;
		let data = super::chat::prompt(&handle.cwd, text, mentions)?;
		handle.write_chat(session_id, &data, None)
	}

	pub fn image_input(
		&self,
		session_id: &str,
		observed: &TerminalOutputAck,
		batch: &ChatImageBatch,
	) -> AppResult<()> {
		let handle = self.chat_handle(&observed.id, session_id)?;
		let data = batch.step(&handle.cwd)?;
		handle.write_chat(session_id, &data, Some((observed, batch)))
	}

	pub fn question_input(
		&self,
		session_id: &str,
		observed: &TerminalOutputAck,
		rollout: bool,
		input: &super::chat::QuestionInput,
	) -> AppResult<()> {
		let changed = || AppError::InvalidInput("The question changed. Check Terminal.".into());
		let data = input.bytes(rollout)?;
		let agent = if rollout { agents::CODEX } else { agents::CLAUDE };
		let handle =
			self.terminals.get(&observed.id).map(|h| Arc::clone(&h)).ok_or_else(changed)?;
		let mut writer = handle.writer.lock();
		if handle.killed.load(Ordering::Relaxed)
			|| handle.agent.map(|a| a.id) != Some(agent)
			|| handle.effective_id().as_deref() != Some(session_id)
			|| writer.edited
			|| writer.used_through >= observed.through
			|| !handle.status.lock().question_ready()
			|| !handle.output.is_current(observed)
		{
			return Err(changed());
		}
		writer.used_through = observed.through;
		handle.activity.lock().input(Instant::now());
		writer.stream.write_all(&data).map_err(|e| AppError::Io(format!("Check Terminal: {e}")))?;
		handle.last_activity.store(now_ms(), Ordering::Relaxed);
		Ok(())
	}

	pub fn write(&self, id: &str, data: &[u8]) -> AppResult<()> {
		// A blocked PTY must not hold a shard lock while quit or the
		// waiter removes it (ADR-0005, ADR-0098).
		let handle = self
			.terminals
			.get(id)
			.map(|h| Arc::clone(&h))
			.ok_or_else(|| AppError::NotFound(format!("terminal {id}")))?;
		// Before the write, so an echo read straight back is known as one.
		handle.activity.lock().input(Instant::now());
		let mut w = handle.writer.lock();
		// In a question or an approval both supported CLIs take a number
		// immediately, without an Enter to clear the draft guard (F3).
		let result = if matches!(data, [b'1'..=b'9']) && handle.status.lock().takes_number() {
			w.stream.write_all(data)
		} else {
			w.write_keys(data)
		};
		// Between two images the prompt holds Chat's own text, and a focus report
		// from xterm must not read as a human's (ADR-0104).
		handle.drafting.store(w.edited && w.staged_images == 0, Ordering::Relaxed);
		drop(w);
		result.map_err(|e| AppError::Io(format!("terminal write: {e}")))?;
		handle.last_activity.store(now_ms(), Ordering::Relaxed);
		observe_draft(&id.to_owned(), &handle, &self.on_status);
		Ok(())
	}

	pub fn resize(&self, id: &str, cols: u16, rows: u16) -> AppResult<()> {
		// A ConPTY resize can wait for output. Keep the map available for Stop.
		let handle = self
			.terminals
			.get(id)
			.map(|h| Arc::clone(&h))
			.ok_or_else(|| AppError::NotFound(format!("terminal {id}")))?;
		// Claude redraws on every resize. A window drag is not a turn (ADR-0089).
		handle.activity.lock().input(Instant::now());
		handle
			.master
			.lock()
			.as_ref()
			.ok_or_else(|| AppError::NotFound(format!("terminal {id}")))?
			.resize(PtySize {
				cols: cols.max(20),
				rows: rows.max(5),
				pixel_width: 0,
				pixel_height: 0,
			})
			.map_err(|e| AppError::Process(format!("resize: {e}")))?;
		Ok(())
	}

	pub fn kill(&self, id: &str) -> AppResult<()> {
		let handle =
			self.terminals.get(id).ok_or_else(|| AppError::NotFound(format!("terminal {id}")))?;
		// Signal via the killer, not the child — the waiter thread owns the
		// child and is parked in `wait()`. Best effort: it may already be gone.
		// Recorded before the signal, so the waiter cannot report the exit before
		// this is true. The other order is a race with a fast-dying child.
		handle.killed.store(true, Ordering::Relaxed);
		if handle.status.lock().status != TerminalStatus::Stopped {
			let _ = handle.killer.lock().kill();
		}
		self.output.cancel(id);
		Ok(())
	}

	/// Kill every shell in one project's footer (F23, ADR-0032).
	///
	/// **Called by `Remove project` and by nothing about a session.** A shell's
	/// lifetime is the project's: it survives closing, deleting and switching
	/// away from every session of that project, because none of those is a
	/// statement about the `cargo test` running underneath them.
	///
	/// Agents are left alone. Closing a session kills its agent through
	/// `terminal_kill` on the id the renderer already holds, and doing it twice
	/// from here would race that path for no gain — which is why this filters on
	/// `kind` and not on the project id alone.
	pub fn kill_shells_for_project(&self, project_id: &str) {
		let ids: Vec<TerminalId> = self
			.terminals
			.iter()
			.filter(|e| {
				let h = e.value();
				h.kind == TerminalKind::Shell && h.project_id == project_id
			})
			.map(|e| e.key().clone())
			.collect();
		debug!(count = ids.len(), project_id, "kill shells for project");
		for id in &ids {
			let _ = self.kill(id);
		}
	}

	/// Kill every shell whose own working directory has gone (F23, ADR-0032).
	///
	/// **The question is asked of the pane's cwd, never of the project's
	/// `missing` flag.** That flag is one `is_dir()` per indexer scan and it
	/// flips back when the folder returns — far too cheap a signal to hang an
	/// irreversible kill on, since an unmounted volume or a sleeping external
	/// drive would take a running build with it. A pane whose *own* directory is
	/// gone has nowhere left to work, and a pane in a linked checkout that is
	/// still on disk keeps running even when the project root beside it vanished.
	///
	/// Agents are not reaped here. A session's PTY dying takes its transcript's
	/// row with it, which is the indexer's business and not this pass's.
	pub fn reap_shells_with_missing_cwd(&self) {
		let ids: Vec<TerminalId> = self
			.terminals
			.iter()
			.filter(|e| {
				let h = e.value();
				h.kind == TerminalKind::Shell && !h.cwd.is_dir()
			})
			.map(|e| e.key().clone())
			.collect();
		if !ids.is_empty() {
			debug!(count = ids.len(), "reap shells whose cwd is gone");
		}
		for id in &ids {
			let _ = self.kill(id);
		}
	}

	/// Kill every live terminal. SIGTERM via `child.kill()`, then a 500ms
	/// grace period, then anything still alive gets force-killed by Drop.
	///
	/// The app is quitting, so this also ends the questions that belong to no
	/// terminal (ADR-0112). With neither, it returns at once.
	pub fn kill_all(&self) {
		let ids: Vec<TerminalId> = self.terminals.iter().map(|e| e.key().clone()).collect();
		debug!(count = ids.len(), "kill_all");
		for id in &ids {
			let _ = self.kill(id);
		}
		let grace = Instant::now() + Duration::from_millis(500);
		self.questions.end(grace);
		if !ids.is_empty() {
			std::thread::sleep(grace.saturating_duration_since(Instant::now()));
		}
		for id in &ids {
			if let Some(entry) = self.terminals.remove(id) {
				let (_, handle) = entry;
				let _ = handle.killer.lock().kill();
			}
		}
	}
}

impl Drop for TerminalManager {
	fn drop(&mut self) {
		// Final backstop — only fires if this is the last Arc reference to
		// the inner DashMap. In production the manager lives in tauri::State
		// for the app lifetime, so this only meaningfully runs at process
		// teardown.
		if Arc::strong_count(&self.terminals) == 1 && !self.terminals.is_empty() {
			warn!("TerminalManager dropped with live PTYs — force-killing");
			let ids: Vec<TerminalId> = self.terminals.iter().map(|e| e.key().clone()).collect();
			for id in &ids {
				// Wake readers waiting for capacity and release the flusher's
				// receipt wait even if the child has already exited (ADR-0086).
				let _ = self.kill(id);
			}
		}
	}
}

/// Flush window for batched PTY output. 16ms ≈ one display frame; the
/// renderer can't usefully consume bytes faster than that anyway, and
/// coalescing 100s of small reads into one event has a major effect on
/// IPC overhead when `claude --resume` is replaying a long history.
const FLUSH_WINDOW: Duration = Duration::from_millis(16);

/// Flush window for a session the human is **not** looking at (PERF-14,
/// `specs/10-performance.md`).
///
/// Ten events a second instead of sixty. The bytes are the same bytes and they
/// arrive just as soon; what changes is how many pieces they cross the bridge
/// in, and each piece costs a JSON payload, a script evaluation on the main
/// thread and a dispatch to the owning terminal. With ten sessions streaming
/// at once that was six hundred wake-ups a second for nine terminals nobody
/// could see.
///
/// **Status is unaffected**, which is the property that makes this safe: the
/// title scanner runs in the reader thread, so a background session's dot still
/// changes the moment its title does.
const BACKGROUND_FLUSH_WINDOW: Duration = Duration::from_millis(100);

/// How long this PTY's flusher should wait before its next drain.
///
/// A shell has no session, and a session the renderer has not named is not in
/// front — but neither is a reason to slow a terminal the human may well be
/// looking at, so only a session that is *definitely* someone else's gets the
/// longer window.
fn flush_window(ui: &UiState, session_id: Option<&str>) -> Duration {
	match session_id {
		Some(id) if ui.is_backgrounded(id) => BACKGROUND_FLUSH_WINDOW,
		_ => FLUSH_WINDOW,
	}
}

fn spawn_reader(
	id: TerminalId,
	mut reader: Box<dyn Read + Send>,
	handle: Arc<TerminalHandle>,
	on_data: DataCb,
	on_status: StatusCb,
	on_adopted: AdoptedCb,
	ui: Arc<UiState>,
) -> std::thread::JoinHandle<()> {
	let output = handle.output.clone();
	let owner = Arc::downgrade(&handle);
	// The flusher asks this which session it is serving, per tick.
	let handle_f = handle.clone();
	let id_r = id.clone();
	std::thread::Builder::new()
		.name(format!("term-reader-{id}"))
		.spawn(move || {
			let mut tmp = [0u8; 8192];
			// Scanning here rather than in the flusher because this is where
			// bytes first exist, and because the scanner has to be stateful
			// anyway: a read boundary can fall inside an escape sequence.
			let mut claude = ClaudeStatus::default();
			let mut codex_status = CodexStatus::default();
			let mut modes = ModeTracker::default();
			let started = Instant::now();
			let capability = handle.agent.and_then(|a| a.status);
			drop(handle);
			loop {
				match reader.read(&mut tmp) {
					Ok(0) => break,
					Ok(n) => {
						#[cfg(feature = "terminal-bench")]
						crate::terminal_bench::replay::read(&id_r, &tmp[..n]);
						let Some(handle_r) = owner.upgrade() else { break };
						handle_r.last_activity.store(now_ms(), Ordering::Relaxed);
						// Before the bytes are buffered, so a snapshot is never
						// behind what a renderer has confirmed (ADR-0120).
						if let Some(on) = modes.push(&tmp[..n]) {
							*handle_r.modes.lock() = on.to_vec();
						}
						match capability {
							Some(agents::Status::Codex) => {
								let read = codex_status.push(&tmp[..n]);
								if let Some(next) = read.source {
									transition_status(
										&id_r,
										&handle_r,
										&on_status,
										next,
										Evidence::NONE,
										None,
									);
								}
								if let Some(payload) = read.title {
									try_adopt(&id_r, &handle_r, &payload, &on_adopted);
								}
							}
							Some(agents::Status::Claude) => {
								let woke = handle_r.activity.lock().output(Instant::now());
								// Reply before buffering this read. xterm can answer DA1
								// in the very same chunk (F10, ADR-0082).
								let observed = claude.push(&tmp[..n], |reply| {
									let mut writer = handle_r.writer.lock();
									started.elapsed() < Duration::from_secs(10)
										&& !handle_r.killed.load(Ordering::Relaxed)
										&& handle_r.status.lock().status != TerminalStatus::Stopped
										&& writer.stream.write_all(reply).is_ok()
								});
								if let Some(source) = observed {
									observe_claude(&id_r, &handle_r, source, &on_status);
								}
								if woke {
									// A quiet PTY drawing again turns green now, not at
									// the next idle sample, even when this read also
									// repeated a report (ADR-0089).
									let now = handle_r.status.lock().clone();
									if now.source.turn_ambiguous() {
										transition_status(
											&id_r,
											&handle_r,
											&on_status,
											now.source,
											Evidence { tree: Background::None, busy: true },
											Some(now.revision),
										);
									}
								}
							}
							None => {}
						}
						if !output.push(&id_r, &tmp[..n]) {
							// A macOS slave can wait for its output to drain even
							// during hangup. After a confirmed stop there may be
							// no xterm left to send receipts (ADR-0086).
							if handle_r.killed.load(Ordering::Relaxed) {
								drop(handle_r);
								let _ = std::io::copy(&mut reader, &mut std::io::sink());
							}
							break;
						}
					}
					Err(e) => {
						warn!(id = %id_r, error = %e, "terminal read error");
						break;
					}
				}
			}
			output.eof(&id_r);
		})
		.expect("spawn term-reader thread");

	// Flusher thread: ticks every FLUSH_WINDOW, emits coalesced chunks.
	std::thread::Builder::new()
		.name(format!("term-flush-{id}"))
		.spawn(move || {
			loop {
				// Re-read per tick rather than per spawn: which session is in front
				// changes while the PTY runs, and a terminal that was in the
				// background when it started is the common case for the one you
				// switch to (PERF-14).
				std::thread::sleep(flush_window(&ui, handle_f.session_id.as_deref()));
				#[cfg(feature = "terminal-bench")]
				crate::terminal_bench::wakeup();
				let output = &handle_f.output;
				let mut remaining = output.unsent(&id);
				while remaining > 0 {
					let Some(piece) = output.next(&id, remaining) else { break };
					remaining -= piece.bytes.len();
					#[cfg(feature = "terminal-bench")]
					let _timer = crate::terminal_bench::sending(&id, &piece.bytes);
					#[cfg(feature = "terminal-bench")]
					if crate::terminal_bench::send_raw(&id, &piece, output) {
						continue;
					}
					(on_data)(TerminalDataEvent {
						id: id.clone(),
						epoch: piece.epoch,
						through: piece.through,
						bytes_b64: B64.encode(piece.bytes),
					});
				}
				if output.finished(&id) {
					break;
				}
			}
		})
		.expect("spawn term-flush thread")
}

/// Record a status the title implied, and emit only on a real change.
///
/// Only on a change because the title reasserts itself constantly — the spinner
/// alone is a frame every 960ms — and an event per frame would be a stream of
/// IPC saying nothing, plus a React render each time.
///
/// **`Stopped` is terminal.** The waiter sets it when the process exits, and a
/// final chunk of buffered output can still be read after that; without this
/// guard a trailing title would resurrect a dead session to `WaitingInput` and
/// leave a dot on a terminal that no longer exists.
/// How often the store is walked for a Codex session that has a thread prefix
/// but no rollout yet: the file appears at the first turn, and the spinner
/// rewrites the title ten times a second meanwhile.
const ADOPT_PROBE_EVERY: Duration = Duration::from_millis(500);

/// Whether a session has a transcript on disk — i.e. has been messaged.
///
/// The folder the click came from first, because it is one `stat` and it is
/// where an ordinary session's transcript is; then every directory of the
/// store, which is what finds a transcript that moved. No recorded
/// location in between: each is a guess at where the file is, and the store
/// answers the question itself.
fn is_messaged(agent: &AgentDescriptor, session_id: &str, folder: &Path, store_dir: &Path) -> bool {
	// A session Codex named has a rollout under its store (ADR-0062); one it
	// has not named yet has nothing on disk and is by definition unmessaged.
	if agent.id_source == IdSource::Agent {
		return codex::transcript_path(store_dir, session_id).is_some();
	}
	claude::transcript_path(store_dir, folder, session_id).exists()
		|| claude::transcript_exists_anywhere(store_dir, session_id)
}

/// Adopt the agent's id for a session that started under ours (ADR-0062).
///
/// The Codex title carries a **prefix** of the thread id (the TUI truncates the
/// item); the rollout named by that prefix, in this session's folder, holds the
/// whole id in its filename. Until the first turn there is no file, so this is
/// a probe on every title change, throttled, and a no-op once it has hit.
fn try_adopt(id: &TerminalId, handle: &Arc<TerminalHandle>, payload: &str, on_adopted: &AdoptedCb) {
	if handle.adopted.lock().is_some() {
		return;
	}
	let Some(provisional) = handle.session_id.as_deref() else { return };
	if let Some(prefix) = codex::thread_prefix_from_title(payload) {
		*handle.thread_prefix.lock() = Some(prefix);
	}
	let Some(prefix) = handle.thread_prefix.lock().clone() else { return };
	// A resume already runs under the agent's id: the title's prefix is a
	// check, not an adoption.
	if provisional.to_ascii_lowercase().starts_with(&prefix) {
		return;
	}
	{
		let mut last = handle.last_probe.lock();
		if last.is_some_and(|t| t.elapsed() < ADOPT_PROBE_EVERY) {
			return;
		}
		*last = Some(Instant::now());
	}
	let Some((adopted, path)) = codex::find_by_prefix(&handle.store_dir, &prefix, &handle.cwd)
	else {
		return;
	};
	*handle.adopted.lock() = Some(adopted.clone());
	info!(%id, %provisional, %adopted, ?path, "session adopted its agent's id");
	on_adopted(SessionAdoptedEvent {
		id: id.clone(),
		provisional: provisional.to_string(),
		adopted,
		project_id: handle.project_id.clone(),
	});
}

/// A single ordered observation for both terminal_list and terminal:status.
/// A revision distinguishes even two visits to the same source (ADR-0082).
#[derive(Clone)]
struct LiveStatus {
	source: Source,
	status: TerminalStatus,
	revision: u64,
	/// The root once reported something only an agent past its startup dialogs
	/// can, so its folder is trusted (ADR-0107).
	started: bool,
	/// Terminal holds input nobody submitted, so Chat must wait (F3).
	drafting: bool,
	/// The root reported `working` and nothing has ended that turn yet.
	in_turn: bool,
}

impl LiveStatus {
	fn question_ready(&self) -> bool {
		matches!(self.status, TerminalStatus::WaitingInput | TerminalStatus::AwaitingProcess)
			&& matches!(
				self.source,
				Source::Reports { root: Some(State::Blocked(Attention::Question)), .. }
			)
	}

	fn takes_number(&self) -> bool {
		self.question_ready()
			|| (self.status == TerminalStatus::WaitingInput
				&& self.source.attention() == Some(Attention::Permission))
	}

	/// The CLI is at its prompt and asks nothing. Claude keeps its root
	/// `working` over a background child after the turn, so that report
	/// counts too once execution has ruled the turn over (F3, ADR-0110). A
	/// turn that failed leaves the prompt as one that finished (ADR-0116).
	fn chat_ready(&self) -> bool {
		!self.drafting
			&& matches!(self.status, TerminalStatus::WaitingInput | TerminalStatus::AwaitingProcess)
			&& (matches!(self.source.signal(), Some(Signal::Idle | Signal::Done | Signal::Error))
				|| self.source.turn_ambiguous())
	}

	/// How the turn ended, when it did not finish. Both CLIs report `done` for
	/// one that finished, `error` for one that failed and go back to `idle` from
	/// one a human stopped, a dismissed request included (ADR-0116).
	fn turn_cut(&mut self, source: &Source) -> Option<QueuePause> {
		let root = match source {
			Source::Reports { root: Some(root), .. } => *root,
			Source::CodexAsked => State::Working,
			_ => return None,
		};
		let was = self.in_turn;
		self.in_turn = match root {
			State::Working => true,
			State::Blocked(_) => was,
			State::Idle | State::Done | State::Error => false,
		};
		match root {
			State::Idle if was => Some(QueuePause::Interrupted),
			State::Error if self.source.signal() != Some(Signal::Error) => Some(QueuePause::Failed),
			_ => None,
		}
	}

	fn past_startup(&self) -> bool {
		self.started && self.status != TerminalStatus::Stopped
	}

	fn new(status: TerminalStatus) -> Self {
		Self {
			source: Source::Title(status),
			status,
			revision: 0,
			started: false,
			drafting: false,
			in_turn: false,
		}
	}

	fn update(&mut self, source: Source, evidence: Evidence, sample: Option<u64>) -> bool {
		if self.status == TerminalStatus::Stopped || sample.is_some_and(|r| r != self.revision) {
			return false;
		}
		let status = source.execution(evidence.tree, evidence.busy);
		let before =
			(self.status, self.source.attention(), self.source.signal(), self.chat_ready());
		// A request for permission can be the trust dialog itself (ADR-0082),
		// and a title alone cannot tell them apart.
		self.started |= match &source {
			Source::Reports { root: Some(State::Blocked(reason)), .. } => {
				*reason == Attention::Question
			}
			Source::Reports { root, .. } => root.is_some(),
			Source::CodexAsked => true,
			_ => false,
		};
		self.source = source;
		self.status = status;
		self.revision += 1;
		before != (status, self.source.attention(), self.source.signal(), self.chat_ready())
	}
}

fn set_status(
	id: &TerminalId,
	handle: &TerminalHandle,
	next: TerminalStatus,
	on_status: &StatusCb,
) {
	transition_status(id, handle, on_status, Source::Title(next), Evidence::NONE, None);
}

fn observe_claude(id: &TerminalId, handle: &TerminalHandle, source: Source, on_status: &StatusCb) {
	// Repeated titles and progress updates need no process walk. The watch
	// samples again while this observation remains current.
	let turn_started = {
		let current = handle.status.lock();
		if current.source == source {
			return;
		}
		let working = |s: &Source| matches!(s, Source::Reports { root: Some(State::Working), .. });
		working(&source) && !working(&current.source)
	};
	if turn_started {
		handle.activity.lock().turn_started(Instant::now());
	}
	let evidence = evidence(handle, &source);
	transition_status(id, handle, on_status, source, evidence, None);
}

/// Every writer holds the ordering lock until the emit finishes. Release the
/// snapshot lock first, so listing and quit checks never wait for an emit.
/// Process samples carry the revision they started from (F10, ADR-0082).
fn transition_status(
	id: &TerminalId,
	handle: &TerminalHandle,
	on_status: &StatusCb,
	source: Source,
	evidence: Evidence,
	sample: Option<u64>,
) {
	let _order = handle.status_order.lock();
	let event = {
		let mut current = handle.status.lock();
		let stale = sample.is_some_and(|r| r != current.revision);
		let cut = if stale { None } else { current.turn_cut(&source) };
		if !current.update(source, evidence, sample) {
			return;
		}
		status_event(id, handle, &current, cut)
	};
	(on_status)(event);
}

fn status_event(
	id: &TerminalId,
	handle: &TerminalHandle,
	current: &LiveStatus,
	cut: Option<QueuePause>,
) -> TerminalStatusEvent {
	TerminalStatusEvent {
		id: id.clone(),
		status: current.status,
		attention: current.source.attention(),
		signal: current.source.signal(),
		prompt_ready: current.chat_ready(),
		last_activity: handle.last_activity.load(Ordering::Relaxed),
		cut,
	}
}

/// What a human leaves unsubmitted in Terminal shuts Chat, and clearing it
/// opens Chat again. The renderer has no other way to know (F3, ADR-0116).
fn observe_draft(id: &TerminalId, handle: &TerminalHandle, on_status: &StatusCb) {
	if handle.status.lock().drafting == handle.drafting.load(Ordering::Relaxed) {
		return;
	}
	let _order = handle.status_order.lock();
	// Read again here, so that two writes that race leave the later answer.
	let edited = handle.drafting.load(Ordering::Relaxed);
	let event = {
		let mut current = handle.status.lock();
		if current.drafting == edited {
			return;
		}
		let before = current.chat_ready();
		current.drafting = edited;
		if before == current.chat_ready() {
			return;
		}
		status_event(id, handle, &current, None)
	};
	(on_status)(event);
}

const IDLE_RECHECK: Duration = Duration::from_millis(1500);

/// What a status decision reads besides the source: the process tree and
/// whether the PTY is drawing a turn (F10, ADR-0077, ADR-0089). One read of
/// each, so the two always describe the same instant.
#[derive(Clone, Copy, Debug)]
struct Evidence {
	tree: Background,
	busy: bool,
}

impl Evidence {
	/// For a title or Codex source, which read neither.
	const NONE: Self = Self { tree: Background::None, busy: false };
}

/// The process tree is read only when it can change the status: never for a
/// working root alone, nor mid-turn while the PTY is busy.
fn evidence(handle: &TerminalHandle, source: &Source) -> Evidence {
	let busy = handle.activity.lock().busy(Instant::now());
	let tree = if !source.checks_shell() || (source.turn_ambiguous() && busy) {
		Background::None
	} else {
		handle.pid.map_or(Background::None, |pid| {
			proc_tree::classify_background_now(
				pid,
				&mut handle.servers.lock(),
				source.reported_shells(),
			)
		})
	};
	Evidence { tree, busy }
}

/// Hold a weak reference so teardown never waits on the next tick.
fn spawn_idle_watch(id: TerminalId, handle: Weak<TerminalHandle>, on_status: StatusCb) {
	std::thread::Builder::new()
		.name(format!("term-idle-{id}"))
		.spawn(move || loop {
			std::thread::sleep(IDLE_RECHECK);
			let Some(handle) = handle.upgrade() else { break };
			let now = handle.status.lock().clone();
			if now.status == TerminalStatus::Stopped {
				break;
			}
			if now.source.checks_shell() {
				let evidence = evidence(&handle, &now.source);
				transition_status(
					&id,
					&handle,
					&on_status,
					now.source,
					evidence,
					Some(now.revision),
				);
			}
		})
		.expect("spawn term-idle thread");
}

fn spawn_waiter(
	id: TerminalId,
	mut child: PtyChild,
	flusher: std::thread::JoinHandle<()>,
	handle: Arc<TerminalHandle>,
	on_status: StatusCb,
	on_exit: ExitCb,
	terminals: Weak<DashMap<TerminalId, Arc<TerminalHandle>>>,
) {
	std::thread::Builder::new()
		.name(format!("term-wait-{id}"))
		.spawn(move || {
			#[cfg(unix)]
			if let (TerminalKind::Installer, Some(pid)) = (handle.kind, handle.pid) {
				end_installer(pid, &handle.killed);
			}
			// This thread exclusively owns `child`; nothing else can touch it,
			// so blocking here for the process's whole life holds no shared lock.
			let exit_code = child.wait().ok().and_then(|s| s.exit_code().try_into().ok());
			set_status(&id, &handle, TerminalStatus::Stopped, &on_status);
			// ConPTY needs its master closed for EOF. Closing can itself wait
			// for a reader blocked on output credit, so announce Stopped first
			// and release both locks before closing (ADR-0086, ADR-0098).
			#[cfg(windows)]
			{
				let _ = handle.killer.lock().kill();
				let console = handle.master.lock().take();
				drop(console);
			}
			// A process exit is not EOF. Let the reader finish and order the
			// last data emit before exit, without holding the manager's lock.
			let killed = handle.killed.load(Ordering::Relaxed);
			handle.output.exited(&id);
			if killed {
				handle.output.cancel(&id);
			}
			if flusher.join().is_err() {
				warn!(%id, "terminal flusher panicked");
			}
			handle.output.remove(&id);
			if let Some(terminals) = terminals.upgrade() {
				terminals.remove(&id);
			}
			(on_exit)(TerminalExitEvent { id, code: exit_code, killed });
		})
		.expect("spawn term-wait thread");
}

/// How a platform runs an installer's command line (ADR-0127).
///
/// The command is a pipe from a download into a shell, and a pipe reports its
/// last program. A download that fails gives that shell nothing to run, which
/// succeeds: without `pipefail` an install with no network would end as a success
/// that installed nothing. `Stop` is the same for PowerShell.
#[cfg(unix)]
fn installer_argv(command: &str) -> Vec<String> {
	["bash", "-o", "pipefail", "-c", command].map(String::from).into()
}

#[cfg(windows)]
fn installer_argv(command: &str) -> Vec<String> {
	vec![
		crate::services::shell_path::user_shell().to_string_lossy().into_owned(),
		"-NoLogo".into(),
		"-NoProfile".into(),
		"-ExecutionPolicy".into(),
		"Bypass".into(),
		"-Command".into(),
		format!("$ErrorActionPreference='Stop'; {command}"),
	]
}

/// How long what an installer started has to clean up after **Cancel**. Shorter
/// than the grace `kill_all` gives the whole app, which quits after it.
#[cfg(unix)]
const INSTALLER_GRACE: Duration = Duration::from_millis(300);

/// How often a run is asked whether it ended or was cancelled. With the grace, within
/// what `kill_all` gives.
#[cfg(unix)]
const INSTALLER_POLL: Duration = Duration::from_millis(50);

/// Wait for an installer to end, and after a kill end everything it started.
///
/// `kill` sends a hangup to the first process, and the terminal passes it on to the
/// others. Any of them may ignore it, an updater that is itself the first one
/// included (ADR-0129), and half an installer that goes on after **Cancel** is the
/// one thing Cancel must not leave (ADR-0127).
///
/// The first process is not reaped here, so its id, which names the group, cannot be
/// given to another process while this signals it. Windows has a job for all of this.
#[cfg(unix)]
fn end_installer(pid: u32, killed: &AtomicBool) {
	let Ok(pid) = libc::pid_t::try_from(pid) else { return };
	let options = libc::WEXITED | libc::WNOWAIT | libc::WNOHANG;
	// SAFETY: plain calls on an id this process owns. `info` is zeroed before each
	// call, and a call that finds the process still running leaves its pid at zero.
	unsafe {
		while !killed.load(Ordering::Relaxed) {
			let mut info: libc::siginfo_t = std::mem::zeroed();
			if libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, options) != 0 {
				if std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted {
					return;
				}
			} else if info.si_pid() != 0 {
				break;
			}
			std::thread::sleep(INSTALLER_POLL);
		}
		if killed.load(Ordering::Relaxed) {
			libc::killpg(pid, libc::SIGTERM);
			std::thread::sleep(INSTALLER_GRACE);
			libc::killpg(pid, libc::SIGKILL);
		}
	}
}

/// The flag that carries a session id into `claude`.
///
/// The two are mutually exclusive and both fail loudly when given the wrong
/// kind of id: `--resume` on an unknown id finds no conversation, and
/// `--session-id` on a known one exits with "Session ID … is already in use"
/// (both verified against the installed CLI). The transcript on disk is the
/// only authority on which kind an id is.
///
/// Probing per spawn — rather than remembering how a session started — is
/// what makes restart correct in every case. A session created new and then
/// messaged has a transcript, so it resumes; one abandoned before its first
/// message has none, so it claims its id again.
///
/// Addressed by the **folder**, not by a project id. A project id is a uuid now
/// and says nothing about where Claude writes; the folder is exactly what
/// Claude encodes to name its directory, and it is the one thing we have for a
/// project Claude has never run in — which is precisely the case that needs
/// `--session-id`.
fn session_flag(claude_dir: &Path, folder: &Path, session_id: &str) -> &'static str {
	if claude::transcript_path(claude_dir, folder, session_id).exists() {
		"--resume"
	} else {
		"--session-id"
	}
}

/// The registry's Claude entry. Infallible: the registry is a constant.
fn claude_desc() -> &'static AgentDescriptor {
	agents::descriptor(agents::CLAUDE).expect("claude is in the registry")
}

/// The registry's Codex entry.
fn codex_desc() -> &'static AgentDescriptor {
	agents::descriptor(agents::CODEX).expect("codex is in the registry")
}

fn now_ms() -> i64 {
	std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.map(|d| d.as_millis() as i64)
		.unwrap_or(0)
}

#[cfg(test)]
mod tests {

	#[test]
	fn a_background_session_is_flushed_less_often_than_the_one_in_front() {
		let ui = UiState::default();
		ui.set(crate::services::ide::ui_state::UiSnapshot {
			active_session: Some("front".into()),
			open_file: None,
		});

		assert_eq!(flush_window(&ui, Some("front")), FLUSH_WINDOW);
		assert_eq!(flush_window(&ui, Some("behind")), BACKGROUND_FLUSH_WINDOW);
		// A shell has no session, and nothing named means the renderer has not
		// said yet — neither is a reason to slow a terminal someone may be
		// watching. `is_backgrounded` is why this is not `!is_active`.
		assert_eq!(flush_window(&ui, None), FLUSH_WINDOW);
		assert_eq!(flush_window(&UiState::default(), None), FLUSH_WINDOW);
		assert_eq!(flush_window(&UiState::default(), Some("anything")), FLUSH_WINDOW);
	}
	use super::*;
	use crate::services::osc_status::Children;
	use std::sync::{Arc, Mutex as StdMutex};

	type DataLog = Arc<StdMutex<Vec<TerminalDataEvent>>>;
	type ExitLog = Arc<StdMutex<Vec<TerminalExitEvent>>>;

	/// The config directory a manager with no store has. Named because the argv
	/// tests now have to hand `argv_for` the same directory the manager holds —
	/// a probe against a *different* directory would answer `--session-id` for
	/// the wrong reason and the assertion would still pass (F25).
	const NO_STORE: &str = "/nonexistent-claude-dir";

	/// Variables a test needs in *our* environment for a child to inherit, put
	/// back as they were on drop.
	///
	/// The environment is process-wide and the tests run on sibling threads, so
	/// the lock is held for as long as the values are, and a caller drops this as
	/// soon as its child is spawned. Restoring rather than removing matters too:
	/// a suite run from inside a session has a real `CLAUDE_CONFIG_DIR`.
	#[cfg(unix)]
	struct EnvGuard {
		saved: Vec<(&'static str, Option<std::ffi::OsString>)>,
		_lock: std::sync::MutexGuard<'static, ()>,
	}

	#[cfg(unix)]
	impl EnvGuard {
		fn set(vars: &[(&'static str, Option<&str>)]) -> Self {
			static ENV: StdMutex<()> = StdMutex::new(());
			let lock = ENV.lock().unwrap_or_else(|e| e.into_inner());
			let saved = vars.iter().map(|(key, _)| (*key, std::env::var_os(key))).collect();
			for (key, value) in vars {
				match value {
					Some(value) => std::env::set_var(key, value),
					None => std::env::remove_var(key),
				}
			}
			Self { saved, _lock: lock }
		}
	}

	#[cfg(unix)]
	impl Drop for EnvGuard {
		fn drop(&mut self) {
			for (key, value) in self.saved.drain(..) {
				match value {
					Some(value) => std::env::set_var(key, value),
					None => std::env::remove_var(key),
				}
			}
		}
	}

	fn make_manager() -> (TerminalManager, DataLog, ExitLog) {
		make_manager_in(PathBuf::from(NO_STORE))
	}

	fn make_manager_in(claude_dir: PathBuf) -> (TerminalManager, DataLog, ExitLog) {
		let data: DataLog = Arc::new(StdMutex::new(Vec::new()));
		let exit: ExitLog = Arc::new(StdMutex::new(Vec::new()));
		let dc = data.clone();
		let ec = exit.clone();
		let mgr = TerminalManager::with_callbacks(
			claude_dir,
			Arc::new(move |e| dc.lock().unwrap().push(e)),
			Arc::new(|_| {}),
			Arc::new(move |e| ec.lock().unwrap().push(e)),
		);
		(mgr, data, exit)
	}

	/// SpawnOpts for a test that overrides argv — the ids are carried into the
	/// handle but never reach a command line.
	fn opts(cols: u16, rows: u16) -> SpawnOpts {
		SpawnOpts {
			terminal_id: Uuid::new_v4().to_string(),
			session_id: "11111111-2222-3333-4444-555555555555".into(),
			project_id: "11111111-aaaa-4bbb-8ccc-dddddddddddd".into(),
			cwd: None,
			cols,
			rows,
			initial_prompt: None,
			agent: None,
		}
	}

	/// Create the transcript `session_flag` probes for, in the store directory
	/// Claude would use for `folder`.
	fn write_transcript(claude_dir: &Path, folder: &str, session_id: &str) {
		let path = claude::transcript_path(claude_dir, Path::new(folder), session_id);
		std::fs::create_dir_all(path.parent().unwrap()).unwrap();
		std::fs::write(&path, "{}\n").unwrap();
	}

	#[cfg(windows)]
	fn powershell(script: &str) -> Vec<String> {
		vec![
			crate::services::shell_path::user_shell().to_string_lossy().into_owned(),
			"-NoLogo".into(),
			"-NoProfile".into(),
			"-Command".into(),
			script.into(),
		]
	}

	#[test]
	#[cfg(unix)]
	fn permission_and_input_work_while_background_credit_is_exhausted() -> anyhow::Result<()> {
		let (mgr, data, _) = make_manager();
		// Three hidden PTYs at the shared high-water mark. No renderer
		// callback is needed for negotiation or for the permission dot.
		for id in ["one", "two", "three"] {
			mgr.output.open(id);
			for _ in 0..64 {
				assert!(mgr.output.push(id, &[0; 8192]));
			}
		}
		let script = r#"
			stty raw -echo
			printf '\033]7501;?\007\033]7501;state=blocked:app=claude-code:kind=permission\007'
			want=$(printf '\033]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\033\\Y')
			got=$(dd bs=1 count=${#want} 2>/dev/null)
			[ "$got" = "$want" ] && printf 'answered'
		"#;
		let id = mgr.spawn_with_argv(
			opts(80, 24),
			Some(vec!["/bin/sh".into(), "-c".into(), script.into()]),
		)?;
		let end = Instant::now() + Duration::from_secs(5);
		while !mgr.list().iter().any(|t| t.id == id && t.attention == Some(Attention::Permission)) {
			assert!(Instant::now() < end, "permission status was blocked by output");
			std::thread::sleep(Duration::from_millis(5));
		}
		assert!(data.lock().expect("data").is_empty());
		mgr.write(&id, b"Y")?;
		mgr.output.focus(id.clone());
		while mgr.live_count() != 0 {
			assert!(Instant::now() < end, "focused output did not drain");
			std::thread::sleep(Duration::from_millis(5));
		}
		let bytes: Vec<_> = data
			.lock()
			.expect("data")
			.iter()
			.flat_map(|e| B64.decode(&e.bytes_b64).expect("data"))
			.collect();
		assert!(bytes.ends_with(b"answered"));
		Ok(())
	}

	#[test]
	#[cfg(unix)]
	fn reload_or_stop_can_release_a_real_full_pty() -> anyhow::Result<()> {
		for action in ["reload", "kill", "quit"] {
			let (mut mgr, _, exit) = make_manager();
			// A stalled webview. No synchronous receipt from with_callbacks.
			let (tx, rx) = std::sync::mpsc::channel();
			mgr.on_data = Arc::new(move |e| {
				let _ = tx.send(e);
			});
			let id = mgr.spawn_with_argv(
				opts(80, 24),
				Some(vec![
					"/bin/sh".into(),
					"-c".into(),
					"stty raw -echo; exec dd if=/dev/zero bs=16384 count=48 2>/dev/null".into(),
				]),
			)?;
			// The reader stops at the first read that would pass the cap, so the
			// PTY is full somewhere in the last 8192 bytes under it. A chunk in
			// that range is not yet the stall: a shorter read can still follow
			// it, and on a busy machine one does. Quiet is what says full.
			let mut through = 0;
			loop {
				let near = through > 512 * 1024 - 8192;
				let wait = if near { Duration::from_millis(60) } else { Duration::from_secs(5) };
				match rx.recv_timeout(wait) {
					Ok(chunk) => {
						assert_eq!(chunk.epoch, id);
						through = chunk.through;
					}
					Err(_) if near => break,
					Err(e) => return Err(e.into()),
				}
			}
			assert!(through <= 512 * 1024);
			assert!(exit.lock().expect("exit").is_empty());
			match action {
				"kill" => mgr.kill(&id)?,
				"quit" => mgr.kill_all(),
				_ => {
					mgr.output.resume(std::slice::from_ref(&id), "fresh");
					let mut received = 0;
					while received < 768 * 1024 {
						let chunk = rx.recv_timeout(Duration::from_secs(5))?;
						let bytes = B64.decode(&chunk.bytes_b64)?;
						assert!(bytes.iter().all(|b| *b == 0));
						received += bytes.len();
						assert_eq!(chunk.through, received as u64);
						assert_eq!(chunk.epoch, "fresh");
						mgr.output.acknowledge(&[TerminalOutputAck {
							id: id.clone(),
							epoch: chunk.epoch,
							through: chunk.through,
						}]);
					}
					assert_eq!(received, 768 * 1024);
				}
			}
			let end = Instant::now() + Duration::from_secs(5);
			while exit.lock().expect("exit").is_empty() {
				assert!(Instant::now() < end, "{action} stranded a producer");
				std::thread::sleep(Duration::from_millis(10));
			}
			assert_eq!(exit.lock().expect("exit")[0].killed, action != "reload");
			assert_eq!(mgr.live_count(), 0);
		}
		Ok(())
	}

	#[test]
	#[cfg(unix)]
	fn dropping_the_last_manager_releases_a_stalled_pty() {
		let argv = vec!["/bin/sh".into(), "-c".into(), "printf ready; exec sleep 30".into()];
		drop_stalled_manager(argv);
	}

	#[test]
	#[cfg(windows)]
	fn windows_conpty_drop_releases_a_stalled_pty() {
		drop_stalled_manager(powershell("Write-Host ready; Start-Sleep -Seconds 30"));
	}

	fn drop_stalled_manager(argv: Vec<String>) {
		let dir = tempfile::tempdir().expect("project");
		let (mut mgr, _, exit) = make_manager_in(dir.path().join(".claude"));
		let (tx, rx) = std::sync::mpsc::channel();
		// The renderer has gone away with at least one receipt outstanding.
		mgr.on_data = Arc::new(move |_| {
			let _ = tx.send(());
		});
		let mut req = shell_req("test");
		req.cwd = Some(dir.path().to_string_lossy().into_owned());
		let id = mgr.spawn_inner(req, Some(argv)).expect("spawn");
		rx.recv_timeout(Duration::from_secs(20)).expect("first output");
		drop(mgr);
		let deadline = Instant::now() + Duration::from_secs(5);
		while exit.lock().expect("exit").is_empty() {
			assert!(Instant::now() < deadline, "waiter stranded on a missing receipt");
			std::thread::sleep(Duration::from_millis(10));
		}
		let events = exit.lock().expect("exit");
		assert_eq!(events[0].id, id);
		assert!(events[0].killed);
	}

	#[test]
	#[cfg(windows)]
	fn windows_conpty_streams_resizes_and_kills_the_entire_job() {
		use crate::services::ide::lockfile::pid_is_alive;
		let dir = tempfile::tempdir().expect("project");
		let (mgr, data, exit) = make_manager_in(dir.path().join(".claude"));
		let mut req = shell_req("test");
		req.cwd = Some(dir.path().to_string_lossy().into_owned());
		let script = r#"
 $p = Start-Process -NoNewWindow -PassThru ping.exe -ArgumentList '-n 60 127.0.0.1'
 Set-Content -Encoding Ascii child.pid $p.Id
 Write-Host CONPTY_READY
 $line = Read-Host
 Write-Host "INPUT_$line"
 Wait-Process -Id $p.Id
 "#;
		let id = mgr.spawn_inner(req, Some(powershell(script))).expect("spawn PowerShell");
		let pid = mgr.terminals.get(&id).and_then(|h| h.pid).expect("root pid");
		let read_until = |marker: &str| {
			let deadline = Instant::now() + Duration::from_secs(20);
			loop {
				let bytes: Vec<_> = data
					.lock()
					.expect("events")
					.iter()
					.flat_map(|e| B64.decode(&e.bytes_b64).expect("base64"))
					.collect();
				let text = String::from_utf8_lossy(&bytes);
				if text.contains(marker) {
					break;
				}
				assert!(Instant::now() < deadline, "missing {marker} in {text}");
				std::thread::sleep(Duration::from_millis(50));
			}
		};
		read_until("CONPTY_READY");
		let descendant: u32 = std::fs::read_to_string(dir.path().join("child.pid"))
			.expect("child")
			.trim()
			.parse()
			.expect("pid");
		assert!(pid_is_alive(pid) && pid_is_alive(descendant));
		mgr.resize(&id, 120, 35).expect("resize");
		mgr.write(&id, b"accepted\r").expect("send input");
		read_until("INPUT_accepted");
		mgr.kill_all();
		let deadline = Instant::now() + Duration::from_secs(10);
		while pid_is_alive(pid)
			|| pid_is_alive(descendant)
			|| exit.lock().expect("events").is_empty()
		{
			assert!(Instant::now() < deadline, "ConPTY process tree or waiter still alive");
			std::thread::sleep(Duration::from_millis(50));
		}
		assert!(exit.lock().expect("events")[0].killed);
	}

	#[test]
	#[cfg(unix)]
	fn a_live_terminal_id_cannot_be_replaced() {
		let (mgr, _data, _exit) = make_manager();
		let mut request = opts(80, 24);
		let id = request.terminal_id.clone();
		let child = || Some(vec!["/bin/cat".into()]);
		let first = mgr.spawn_with_argv(request.clone(), child()).expect("first spawn");
		assert_eq!(first, id);
		assert!(matches!(
			mgr.spawn_with_argv(request.clone(), child()),
			Err(AppError::InvalidInput(_))
		));
		request.terminal_id = "bad-id".into();
		assert!(matches!(mgr.spawn_with_argv(request, child()), Err(AppError::InvalidInput(_))));
		assert_eq!(mgr.live_count(), 1);
		mgr.kill(&first).expect("original PTY remains addressable");
	}

	#[test]
	#[cfg(unix)]
	fn short_shell_flushes_every_byte_before_the_only_exit() {
		let argv = vec!["/bin/sh".into(), "-c".into(), "printf 'first\nlast'".into()];
		assert_eq!(output_before_exit(argv, Duration::from_secs(3)), b"first\r\nlast");
	}

	#[test]
	#[cfg(windows)]
	fn windows_conpty_flushes_the_last_write_before_the_only_exit() {
		let argv = powershell("Write-Host -NoNewline FIRST_AND_LAST");
		let bytes = output_before_exit(argv, Duration::from_secs(20));
		// ConPTY adds screen control sequences around the program's output.
		let output = String::from_utf8_lossy(&bytes);
		assert!(output.contains("FIRST_AND_LAST"), "missing final output in {output:?}");
	}

	fn output_before_exit(argv: Vec<String>, timeout: Duration) -> Vec<u8> {
		let dir = tempfile::tempdir().expect("project");
		let (tx, rx) = std::sync::mpsc::channel();
		let data = tx.clone();
		let (mut mgr, _, _) = make_manager_in(dir.path().join(".claude"));
		// Bypass the synchronous receipt in with_callbacks. Hold all output
		// until the short child has stopped, as a stalled renderer would.
		mgr.on_data = Arc::new(move |e| data.send(Ok(e)).expect("data"));
		mgr.on_exit = Arc::new(move |e| tx.send(Err(e)).expect("exit"));
		let mut req = opts(80, 24);
		req.cwd = Some(dir.path().to_string_lossy().into_owned());
		let id = req.terminal_id.clone();
		assert_eq!(mgr.spawn_with_argv(req, Some(argv)).expect("spawn"), id);
		let deadline = Instant::now() + timeout;
		while !mgr.list().iter().any(|t| t.id == id && t.status == TerminalStatus::Stopped) {
			assert!(Instant::now() < deadline, "child did not stop");
			assert_eq!(mgr.live_count(), 1, "exit before the final receipt");
			std::thread::sleep(Duration::from_millis(5));
		}
		let mut output = Vec::new();
		loop {
			let chunk = match rx.recv_timeout(timeout).expect("event") {
				Ok(data) => data,
				Err(exit) => {
					assert_eq!(exit.id, id);
					assert!(!exit.killed);
					assert_eq!(exit.code, Some(0));
					break;
				}
			};
			assert_eq!(chunk.id, id);
			assert_eq!(chunk.epoch, id);
			output.extend(B64.decode(chunk.bytes_b64).expect("base64"));
			assert_eq!(chunk.through, output.len() as u64);
			assert!(!mgr.output.finished(&id), "exit before the final receipt");
			mgr.output.acknowledge(&[TerminalOutputAck {
				id: chunk.id,
				epoch: chunk.epoch,
				through: chunk.through,
			}]);
		}
		assert_eq!(mgr.live_count(), 0);
		drop(mgr);
		// All producers must disconnect without posting another event.
		assert!(matches!(
			rx.recv_timeout(Duration::from_secs(1)),
			Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
		));
		output
	}

	/// The end of the chain `services::shell_path` starts: a session's `PATH` is
	/// the login shell's, and it survives all the way into a real PTY child.
	///
	/// Asserting on the child rather than on `EnvChanges` is the point, for the
	/// same reason `child_env`'s own regression test drives a `CommandBuilder`:
	/// the bug being guarded against is not a wrong rule, it is a right rule
	/// that never reaches the process. Drop the `changes_for_current_env` call
	/// above and this is the test that notices — a hook's bare `bash` and an MCP
	/// server's `npx` become unresolvable, and nothing else here fails.
	///
	/// **The expectation is the login shell's `PATH` with AppImage entries
	/// filtered out**, and the filter is written here rather than borrowed from
	/// `child_env` so this stays a check and not a tautology. It is not
	/// hypothetical on the machine this is developed on: the login shell is
	/// started from inside the release app, so its answer arrives carrying ten
	/// `.mount_*` entries from two different mounts, and this test failed on
	/// exactly those when the strip was widened to catch them.
	#[test]
	#[cfg(unix)]
	fn a_child_runs_with_the_login_shell_path() {
		let (mgr, data, exit) = make_manager();
		let id = mgr
			.spawn_with_argv(
				opts(80, 24),
				// A marker, because the PTY stream also carries whatever the
				// shell itself decides to say.
				Some(vec!["/bin/sh".into(), "-c".into(), "printf 'PATH_IS[%s]' \"$PATH\"".into()]),
			)
			.expect("spawn");
		for _ in 0..50 {
			std::thread::sleep(Duration::from_millis(50));
			if exit.lock().unwrap().iter().any(|e| e.id == id) {
				break;
			}
		}
		let merged: String = data
			.lock()
			.unwrap()
			.iter()
			.filter(|e| e.id == id)
			.map(|e| {
				String::from_utf8_lossy(&B64.decode(&e.bytes_b64).unwrap_or_default()).into_owned()
			})
			.collect();

		let login = crate::services::shell_path::child_path();
		let login = login.to_string_lossy();
		let is_appimage = |e: &&str| e.contains("/.mount_");
		// Mirrors `child_env`: a value with nothing to strip is passed through
		// byte for byte, and only a rebuilt one also loses its empty entries.
		let wanted = if login.split(':').any(|e| is_appimage(&e)) {
			login
				.split(':')
				.filter(|e| !e.is_empty() && !is_appimage(e))
				.collect::<Vec<_>>()
				.join(":")
		} else {
			login.to_string()
		};
		let expected = format!("PATH_IS[{wanted}]");
		assert!(merged.contains(&expected), "expected {expected} in stream, got: {merged}");
		// The half the exact match cannot state on a machine that has no mounts
		// to strip: whatever arrives, none of it points into a squashfs.
		assert!(!merged.contains("/.mount_"), "an AppImage mount reached the child: {merged}");
	}

	/// **The profile has to reach the child, and both kinds of child** (F25,
	/// ADR-0036). Asserting on the process rather than on `config_dir_for` for
	/// the same reason the `PATH` test above does: the failure being guarded
	/// against is not a wrong rule, it is a right rule that never arrives — and a
	/// session spawned without `CLAUDE_CONFIG_DIR` silently runs as the wrong
	/// account, which nothing on screen would contradict.
	///
	/// The shell is in here deliberately. It is the one place this variable is
	/// handled differently from `CLAUDE_CODE_SSE_PORT`, which a shell must *not*
	/// get, so the two rules sit one line apart and a copy-paste that unifies
	/// them fails here.
	#[test]
	#[cfg(unix)]
	fn a_child_runs_under_its_projects_profile_directory() {
		let profile = tempfile::TempDir::new().unwrap();
		let cfg = profile.path().to_path_buf();
		// The exit log is unused: this test polls for the marker rather than for
		// the child's exit — see `read_back`.
		let (mgr, data, _exit) = make_manager();
		let mgr =
			mgr.with_profile_dir(Arc::new(move |_agent, _project, _session| Some(cfg.clone())));
		let expected = format!("CFG[{}]", profile.path().to_string_lossy());

		// Polls for the marker rather than for the exit event: a shell echoes the
		// line it was given before it runs it, so "the child has exited" and "its
		// output has arrived" are not the same moment — waiting on the wrong one
		// makes this pass or fail on timing.
		let read_back = |id: &str| -> String {
			let mut seen = String::new();
			for _ in 0..100 {
				seen = data
					.lock()
					.unwrap()
					.iter()
					.filter(|e| e.id == id)
					.map(|e| {
						String::from_utf8_lossy(&B64.decode(&e.bytes_b64).unwrap_or_default())
							.into_owned()
					})
					.collect();
				if seen.contains(&expected) {
					break;
				}
				std::thread::sleep(Duration::from_millis(50));
			}
			seen
		};

		let agent = mgr
			.spawn_with_argv(
				opts(80, 24),
				Some(vec![
					"/bin/sh".into(),
					"-c".into(),
					"printf 'CFG[%s]' \"$CLAUDE_CONFIG_DIR\"".into(),
				]),
			)
			.expect("spawn the agent");
		let seen = read_back(&agent);
		assert!(seen.contains(&expected), "expected {expected} in stream, got: {seen}");

		let cwd = tempfile::TempDir::new().unwrap();
		let in_a_shell = |profile: Option<&Profile>| {
			let opts = ShellSpawnOpts {
				terminal_id: Uuid::new_v4().to_string(),
				client_key: "shell:1".into(),
				project_id: "11111111-aaaa-4bbb-8ccc-dddddddddddd".into(),
				cwd: cwd.path().to_string_lossy().into_owned(),
				cols: 80,
				rows: 24,
				profile_id: profile.map(|p| p.id.clone()),
			};
			let shell = mgr.spawn_shell(opts, profile).expect("spawn the shell");
			// The shell has to reach its prompt before it can be typed at — the same
			// wait `write_input_reaches_child_process` takes.
			std::thread::sleep(Duration::from_millis(200));
			let print = b"printf 'CFG[%s]CDX[%s]' \"$CLAUDE_CONFIG_DIR\" \"$CODEX_HOME\"; exit\n";
			mgr.write(&shell, print).expect("write");
			read_back(&shell)
		};
		let seen = in_a_shell(None);
		assert!(seen.contains(&expected), "expected {expected} in the shell, got: {seen}");

		// A shell opened to sign in to a profile runs under that one (F36), and
		// the project's own stays for the other agent.
		let work = cwd.path().join("work");
		let mut profile = Profile {
			id: "p1".into(),
			agent: agents::CLAUDE.into(),
			name: "Work".into(),
			config_dir: work.to_string_lossy().into_owned(),
			is_default: false,
			is_app_default: false,
			missing: true,
			created_at: 0,
		};
		let seen = in_a_shell(Some(&profile));
		assert!(seen.contains(&format!("CFG[{}]", work.display())), "got: {seen}");
		profile.agent = agents::CODEX.into();
		let seen = in_a_shell(Some(&profile));
		let both = format!("{expected}CDX[{}]", work.display());
		assert!(seen.contains(&both), "expected {both}, got: {seen}");
		assert!(work.is_dir(), "Codex refuses to start without its folder");
	}

	/// **The default profile means no variable at all** (F25, ADR-0036), and
	/// this is the test that would have caught the bug it was written for: with
	/// `CLAUDE_CONFIG_DIR` set — even to the very directory the CLI would have
	/// used on its own — the CLI reads `<dir>/.claude.json` instead of
	/// `$HOME/.claude.json` and asks the user to log in again.
	///
	/// A leaked value is removed rather than left, so the answer does not depend
	/// on what launched factorai. That is asserted by seeding the parent's own
	/// environment with a value the child must not see.
	#[test]
	#[cfg(unix)]
	fn the_ambient_profile_leaves_the_config_variable_unset() {
		let env = EnvGuard::set(&[("CLAUDE_CONFIG_DIR", Some("/leaked-from-our-parent"))]);

		let ambient = tempfile::TempDir::new().unwrap();
		let (mgr, data, exit) = make_manager_in(ambient.path().to_path_buf());
		let cfg = ambient.path().to_path_buf();
		// The resolver answers with the ambient directory, which is what the
		// default profile resolves to on every machine that has not been
		// configured otherwise.
		let mgr =
			mgr.with_profile_dir(Arc::new(move |_agent, _project, _session| Some(cfg.clone())));

		let id = mgr
			.spawn_with_argv(
				opts(80, 24),
				Some(vec![
					"/bin/sh".into(),
					"-c".into(),
					"printf 'CFG[%s]' \"$CLAUDE_CONFIG_DIR\"".into(),
				]),
			)
			.expect("spawn");
		// Put back the moment the child has been forked, which is the whole window
		// the value needs to exist for. The other tests in this file run in
		// sibling threads, so a variable left set for the length of a poll loop is
		// a variable they could inherit.
		drop(env);

		for _ in 0..100 {
			std::thread::sleep(Duration::from_millis(50));
			if exit.lock().unwrap().iter().any(|e| e.id == id) {
				break;
			}
		}
		let seen: String = data
			.lock()
			.unwrap()
			.iter()
			.filter(|e| e.id == id)
			.map(|e| {
				String::from_utf8_lossy(&B64.decode(&e.bytes_b64).unwrap_or_default()).into_owned()
			})
			.collect();

		assert!(seen.contains("CFG[]"), "expected an empty CLAUDE_CONFIG_DIR, got: {seen}");
		assert!(
			!seen.contains("/leaked-from-our-parent"),
			"a leaked value reached the child: {seen}"
		);
	}

	#[test]
	#[cfg(unix)]
	fn write_input_reaches_child_process() {
		// Spawn a tiny shell script that reads one line and echoes it with a
		// recognisable prefix. Avoids `cat`'s line-buffer quirks.
		let (mgr, data, exit) = make_manager();
		let id = mgr
			.spawn_with_argv(
				opts(80, 24),
				Some(vec!["/bin/sh".into(), "-c".into(), "read line; echo \"GOT:$line\"".into()]),
			)
			.expect("spawn");
		// Give the shell a moment to start its `read` loop.
		std::thread::sleep(Duration::from_millis(200));
		mgr.write(&id, b"hello\n").expect("write");

		for _ in 0..80 {
			std::thread::sleep(Duration::from_millis(50));
			if exit.lock().unwrap().iter().any(|e| e.id == id) {
				break;
			}
		}
		let merged = data
			.lock()
			.unwrap()
			.iter()
			.filter(|e| e.id == id)
			.map(|e| {
				String::from_utf8_lossy(&B64.decode(&e.bytes_b64).unwrap_or_default()).into_owned()
			})
			.collect::<Vec<_>>()
			.join("");
		assert!(merged.contains("GOT:hello"), "expected GOT:hello in stream, got: {merged:?}");
	}

	#[test]
	#[cfg(unix)]
	fn kill_terminates_long_running_process() {
		let (mgr, _data, exit) = make_manager();
		let id = mgr
			.spawn_with_argv(
				opts(80, 24),
				Some(vec!["/bin/sh".into(), "-c".into(), "sleep 60".into()]),
			)
			.expect("spawn sleep");
		assert_eq!(mgr.live_count(), 1);
		mgr.kill(&id).expect("kill");
		// Waiter thread should emit the exit event within a couple of seconds.
		for _ in 0..40 {
			std::thread::sleep(Duration::from_millis(100));
			if exit.lock().unwrap().iter().any(|e| e.id == id) {
				return;
			}
		}
		panic!("kill did not produce an exit event in time");
	}

	#[test]
	#[cfg(unix)]
	fn list_reflects_live_terminals() {
		let (mgr, _data, _exit) = make_manager();
		let id = mgr
			.spawn_with_argv(
				opts(80, 24),
				Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]),
			)
			.unwrap();
		let listing = mgr.list();
		assert_eq!(listing.len(), 1);
		assert_eq!(listing[0].id, id);
		// `Working` from spawn until a title says otherwise — and `/bin/sh` never
		// writes one, so it stays there. See `TerminalHandle`'s initial status.
		assert_eq!(listing[0].status, TerminalStatus::Working);
		// A freshly spawned session counts as working, so quitting on top of one
		// still asks.
		assert_eq!(mgr.working_count(), 1);
		let _ = mgr.kill(&id);
	}

	/// `term_modes` covers the parse. This covers the wiring, a shell included:
	/// a program in the footer loses its mouse on a reload too (ADR-0120).
	#[test]
	#[cfg(unix)]
	fn list_reports_the_input_modes_a_real_child_turned_on() {
		let (mgr, _data, _exit) = make_manager();
		let id = mgr
			.spawn_with_argv(
				opts(80, 24),
				Some(vec![
					"/bin/sh".into(),
					"-c".into(),
					"printf '\\033[?2004h\\033[?1003h\\033[?1006h'; sleep 30".into(),
				]),
			)
			.unwrap();
		let mut modes = Vec::new();
		for _ in 0..100 {
			modes = mgr.list()[0].modes.clone();
			if modes.len() == 3 {
				break;
			}
			std::thread::sleep(Duration::from_millis(20));
		}
		assert_eq!(modes, [2004, 1003, 1006]);
		let _ = mgr.kill(&id);
	}

	/// The status a title implies has to reach the event, through a real PTY.
	///
	/// `osc_title`'s own tests cover the parse exhaustively over fixtures. This
	/// one covers the wiring — reader thread → scanner → `set_status` → callback
	/// — because every one of those fixture tests still passes with the scanner
	/// never called from the reader at all. That is the same failure this module
	/// has shipped once already: a right rule that never reaches the process
	/// (see `a_child_runs_with_the_login_shell_path`).
	#[test]
	#[cfg(unix)]
	fn a_title_written_by_a_real_child_moves_the_status() {
		let statuses: Arc<StdMutex<Vec<TerminalStatusEvent>>> = Arc::new(StdMutex::new(Vec::new()));
		let sc = statuses.clone();
		let mgr = TerminalManager::with_callbacks(
			PathBuf::from("/nonexistent-claude-dir"),
			Arc::new(|_| {}),
			Arc::new(move |e| sc.lock().unwrap().push(e)),
			Arc::new(|_| {}),
		);

		// The idle title, exactly as the CLI writes it: OSC 0, U+2733, BEL.
		let id = mgr
			.spawn_with_argv(
				opts(80, 24),
				Some(vec![
					"/bin/sh".into(),
					"-c".into(),
					"printf '\\033]0;\\342\\234\\263 Claude Code\\007'; sleep 30".into(),
				]),
			)
			.unwrap();

		// Poll rather than sleep a fixed time: the read is fast but scheduling
		// is not, and a fixed sleep is how this becomes the flaky test.
		let deadline = std::time::Instant::now() + Duration::from_secs(5);
		let got = loop {
			if let Some(e) =
				statuses.lock().unwrap().iter().find(|e| e.status == TerminalStatus::WaitingInput)
			{
				break Some(e.id.clone());
			}
			if std::time::Instant::now() > deadline {
				break None;
			}
			std::thread::sleep(Duration::from_millis(25));
		};

		// The quit guard's whole question, asked here because this is the only
		// test with a real title moving a real handle's status (ADR-0020): the PTY
		// is still live, and nothing is working in it.
		assert_eq!(mgr.live_count(), 1, "the PTY is still there");
		assert_eq!(mgr.working_count(), 0, "a session at its prompt is not working");

		let _ = mgr.kill(&id);
		assert_eq!(got.as_deref(), Some(id.as_str()), "no waiting_input event for the title");
	}

	/// An idle title over a live Bash-tool shell reads `awaiting_process`, and
	/// turns `waiting_input` when the shell exits (F10, ADR-0077) — the
	/// acceptance case "a session that runs `sleep` in the background and ends
	/// its turn", through a real PTY, a real child and the idle watch.
	///
	/// The fake `claude` starts the shell before it writes the idle title, which
	/// is the order the CLI does it in: the tool call returns, then the turn
	/// ends. `; true` keeps `sh` from exec'ing `sleep` over the marker.
	#[test]
	#[cfg(unix)]
	fn an_idle_title_over_a_background_shell_waits_on_it_then_turns_amber() {
		let statuses: Arc<StdMutex<Vec<TerminalStatusEvent>>> = Arc::new(StdMutex::new(Vec::new()));
		let sc = statuses.clone();
		let mgr = TerminalManager::with_callbacks(
			PathBuf::from("/nonexistent-claude-dir"),
			Arc::new(|_| {}),
			Arc::new(move |e| sc.lock().unwrap().push(e)),
			Arc::new(|_| {}),
		);
		let id = mgr
			.spawn_with_argv(
				opts(80, 24),
				Some(vec![
					"/bin/sh".into(),
					"-c".into(),
					"/bin/sh -c 'sleep 2; true # /u/.claude/shell-snapshots/snapshot-sh-t.sh' & \
					 sleep 0.2; printf '\\033]0;\\342\\234\\263 Claude Code\\007'; sleep 30"
						.into(),
				]),
			)
			.unwrap();

		let wait_for = |status: TerminalStatus, secs: u64| {
			let deadline = std::time::Instant::now() + Duration::from_secs(secs);
			loop {
				if statuses.lock().unwrap().iter().any(|e| e.status == status) {
					return true;
				}
				if std::time::Instant::now() > deadline {
					return false;
				}
				std::thread::sleep(Duration::from_millis(25));
			}
		};

		let awaiting = wait_for(TerminalStatus::AwaitingProcess, 5);
		// Busy for the quit guard while the script runs: quitting would kill it.
		let counted = mgr.working_count();
		let amber = wait_for(TerminalStatus::WaitingInput, 8);
		let _ = mgr.kill(&id);

		assert!(awaiting, "no awaiting_process event: {:?}", statuses.lock().unwrap());
		assert_eq!(counted, 1, "a session waiting on its own script counts as working");
		assert!(amber, "never turned waiting_input after the shell exited");
		let order: Vec<_> = statuses.lock().unwrap().iter().map(|e| e.status).collect();
		let first_amber = order.iter().position(|s| *s == TerminalStatus::WaitingInput);
		let first_await = order.iter().position(|s| *s == TerminalStatus::AwaitingProcess);
		assert!(first_await < first_amber, "amber came before the background mark: {order:?}");
	}

	#[test]
	#[cfg(unix)]
	fn only_claude_answers_once_before_the_device_attributes_reply() -> anyhow::Result<()> {
		// The renderer sees the query and DA1 together. Simulate its reply with
		// one byte. Any duplicate, missing or misordered input fails the child.
		for agent in [Some(agents::CLAUDE), Some(agents::CODEX), None] {
			let (mgr, data, _) = make_manager();
			let expected = if agent == Some(agents::CLAUDE) {
				r"\033]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\033\\X"
			} else {
				"X"
			};
			let script = format!(
				r#"
				stty raw -echo
				printf '\033]7501;?\007\033]7501;?\033\\\033[c'
				want=$(printf '{expected}')
				got=$(dd bs=1 count=${{#want}} 2>/dev/null)
				[ "$got" = "$want" ] || exit 1
				printf '\033]7501;state=blocked:app=claude-code:kind=question\007OK'
				sleep 15
			"#
			);
			let argv = Some(vec!["/bin/sh".into(), "-c".into(), script]);
			let id = if let Some(name) = agent {
				let mut request = opts(80, 24);
				request.agent = Some(name.to_string());
				mgr.spawn_with_argv(request, argv)?
			} else {
				mgr.spawn_inner(shell_req("11111111-aaaa-4bbb-8ccc-dddddddddddd"), argv)?
			};
			let wait_for = |suffix: &[u8]| {
				let deadline = Instant::now() + Duration::from_secs(5);
				while Instant::now() < deadline {
					let bytes: Vec<_> = data
						.lock()
						.expect("data")
						.iter()
						.flat_map(|event| B64.decode(&event.bytes_b64).expect("PTY bytes"))
						.collect();
					if bytes.ends_with(suffix) {
						return true;
					}
					std::thread::sleep(Duration::from_millis(10));
				}
				false
			};
			assert!(wait_for(b"\x1b[c"));
			mgr.write(&id, b"X")?;
			assert!(wait_for(b"OK"), "unexpected input for {agent:?}");
			let live = mgr.list().pop().expect("live");
			assert_eq!(
				live.attention,
				(agent == Some(agents::CLAUDE)).then_some(Attention::Question)
			);
			mgr.kill(&id)?;
		}
		Ok(())
	}

	#[test]
	#[cfg(unix)]
	fn a_codex_session_blocked_before_its_first_title_says_so() -> anyhow::Result<()> {
		// ADR-0099. Folder trust opens before Codex sets any title.
		let (mgr, _, _) = make_manager();
		let script = r"printf '\033]7501;state=blocked:app=codex:kind=permission:id=startup/trust\033\\'; sleep 15";
		let mut request = opts(80, 24);
		request.agent = Some(agents::CODEX.to_string());
		let id =
			mgr.spawn_with_argv(request, Some(vec!["/bin/sh".into(), "-c".into(), script.into()]))?;
		let deadline = Instant::now() + Duration::from_secs(5);
		let mut live = mgr.list().pop().expect("live");
		while live.attention.is_none() && Instant::now() < deadline {
			std::thread::sleep(Duration::from_millis(10));
			live = mgr.list().pop().expect("live");
		}
		mgr.kill(&id)?;
		assert_eq!(live.attention, Some(Attention::Permission));
		assert_eq!(live.status, TerminalStatus::WaitingInput);
		Ok(())
	}

	#[test]
	fn navigation_evidence_changes_even_when_the_dot_does_not() {
		let mut live = LiveStatus::new(TerminalStatus::WaitingInput);
		for state in [State::Idle, State::Error, State::Done] {
			let report = Source::Reports { root: Some(state), children: Default::default() };
			assert!(live.update(report.clone(), Evidence::NONE, None));
			assert!(!live.update(report, Evidence::NONE, None));
			assert_eq!(live.status, TerminalStatus::WaitingInput);
			assert_eq!(live.source.attention(), None);
		}
		assert!(live.update(Source::CodexActionRequired, Evidence::NONE, None));
		assert_eq!(live.source.signal(), Some(Signal::ActionRequired));
		assert!(live.update(Source::Title(TerminalStatus::WaitingInput), Evidence::NONE, None));
		assert_eq!(live.source.signal(), None);
	}

	fn shell() -> Children {
		Children {
			shells: vec![proc_tree::ShellTask::parse("bgow31dec").expect("task")],
			..Default::default()
		}
	}

	/// F10's table for a working root with a working child (ADR-0089): the
	/// PTY decides, and the tree only once it is quiet.
	#[test]
	fn a_working_root_with_a_child_follows_the_pty_before_the_tree() {
		let background = Source::Reports { root: Some(State::Working), children: shell() };
		let mut live = LiveStatus::new(TerminalStatus::Working);
		// Mid-turn a foreground Bash call appears and exits beside a background
		// shell, and the samples disagree. The spinner is drawing: no flicker.
		for tree in [Background::Work, Background::None, Background::Work, Background::Server] {
			live.update(background.clone(), Evidence { tree, busy: true }, None);
			assert_eq!(live.status, TerminalStatus::Working, "{tree:?}");
		}
		// The turn is over.
		live.update(background.clone(), Evidence { tree: Background::Work, busy: false }, None);
		assert_eq!(live.status, TerminalStatus::AwaitingProcess);
		live.update(
			background.clone(),
			Evidence { tree: Background::Server, busy: false },
			Some(live.revision),
		);
		assert_eq!(live.status, TerminalStatus::WaitingInput);
		// A new turn draws again.
		live.update(
			background.clone(),
			Evidence { tree: Background::None, busy: true },
			Some(live.revision),
		);
		assert_eq!(live.status, TerminalStatus::Working);
	}

	#[test]
	fn a_process_sample_belongs_to_one_observation_even_after_a_round_trip() {
		let request =
			|reason| Source::Reports { root: Some(State::Blocked(reason)), children: shell() };
		let permission = request(Attention::Permission);
		let question = request(Attention::Question);
		let mut live = LiveStatus::new(TerminalStatus::Working);
		assert!(live.update(
			permission.clone(),
			Evidence { tree: Background::Work, busy: false },
			None
		));
		let old = live.revision;
		assert!(live.update(
			question.clone(),
			Evidence { tree: Background::Work, busy: false },
			None
		));
		assert!(!live.update(permission.clone(), Evidence::NONE, Some(old)));
		assert_eq!(live.source.attention(), Some(Attention::Question));
		assert!(live.update(
			permission.clone(),
			Evidence { tree: Background::Work, busy: false },
			None
		));
		assert!(!live.update(permission.clone(), Evidence::NONE, Some(old)));
		assert_eq!(live.status, TerminalStatus::AwaitingProcess);

		// A current sample can remove the guard while the prompt remains.
		assert!(live.update(permission.clone(), Evidence::NONE, Some(live.revision)));
		assert_eq!(live.status, TerminalStatus::WaitingInput);
		assert_eq!(live.source.attention(), Some(Attention::Permission));
		assert!(!live.update(permission.clone(), Evidence::NONE, None));
		let pending = live.revision;
		assert!(live.update(Source::Title(TerminalStatus::Stopped), Evidence::NONE, None));
		assert!(!live.update(
			permission,
			Evidence { tree: Background::Work, busy: false },
			Some(pending)
		));
		assert!(!live.update(
			question.clone(),
			Evidence { tree: Background::Work, busy: false },
			None
		));
		assert_eq!(live.status, TerminalStatus::Stopped);
		assert_eq!(live.source.attention(), None);
	}

	/// `linkIssue` is bound to a session when it starts, and a Codex takes its own
	/// id after that (ADR-0062): the link goes to the row it has by then, and
	/// nowhere once the session is over.
	#[test]
	fn what_a_session_is_called_is_read_when_asked() {
		let (mgr, _d, _e) = make_manager();
		let spawned_as = "11111111-2222-3333-4444-555555555555";
		let asked = mgr.session_now(spawned_as);
		#[cfg(unix)]
		let argv = vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()];
		#[cfg(windows)]
		let argv = powershell("Start-Sleep -Seconds 30");
		let id = mgr
			.spawn_inner(agent_req(spawned_as, "11111111-aaaa-4bbb-8ccc-dddddddddddd"), Some(argv))
			.expect("spawn");
		assert_eq!(asked().as_deref(), Some(spawned_as));
		let handle = mgr.terminals.get(&id).map(|h| h.value().clone()).expect("a live handle");
		*handle.adopted.lock() = Some("its-own".into());
		assert_eq!(asked().as_deref(), Some("its-own"));
		mgr.kill_all();
		assert_eq!(asked(), None);
		drop(mgr);
		assert_eq!(asked(), None, "it does not keep the terminals alive");
	}

	#[test]
	fn an_agent_is_offered_linkissue_where_its_project_has_a_tracker() {
		let offered = Arc::new(AtomicBool::new(false));
		let seen = Arc::new(StdMutex::new(Vec::new()));
		let (o, s) = (offered.clone(), seen.clone());
		let (mgr, _d, _e) = make_manager();
		let mgr = mgr.with_issue_linker(IssueLinker {
			offered: Arc::new(move |project| {
				(project == "p1" && o.load(Ordering::SeqCst)).then_some(Tracker::GitHub)
			}),
			link: Arc::new(move |project, named, _session| {
				s.lock().unwrap().push((project, named));
				Box::pin(async { Ok(AgentLink::Refused("asked".into())) })
			}),
		});
		let ask = |tools: &agent_tools::Handler, method: &str, params: serde_json::Value| {
			let body = serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
			tokio::runtime::Builder::new_current_thread()
				.build()
				.expect("test runtime")
				.block_on(tools(body.to_string()))
				.expect("a reply")
		};
		let list = |project: &str| {
			let tools = mgr.agent_tools("s1", project, Path::new("/")).into_handler();
			ask(&tools, "tools/list", serde_json::json!({})).contains("linkIssue")
		};
		assert!(!list("p1"));
		offered.store(true, Ordering::SeqCst);
		assert!(list("p1") && !list("p2"));

		let tools = mgr.agent_tools("s1", "p1", Path::new("/")).into_handler();
		let call = || {
			let args =
				serde_json::json!({ "name": "linkIssue", "arguments": { "issue": "BIL-1" } });
			ask(&tools, "tools/call", args)
		};
		assert!(call().contains("asked"));
		// The human turned it off since: nobody is asked.
		offered.store(false, Ordering::SeqCst);
		assert!(call().contains("no longer has an issue tracker"));
		assert_eq!(*seen.lock().unwrap(), [("p1".to_string(), "BIL-1".to_string())]);
	}

	#[test]
	fn an_agent_is_offered_linkpullrequest_for_its_own_session() {
		let seen = Arc::new(StdMutex::new(Vec::new()));
		let s = seen.clone();
		let (mgr, _d, _e) = make_manager();
		let mgr = mgr.with_pull_request_link(Arc::new(move |project, url, _session| {
			s.lock().unwrap().push((project, url));
			Box::pin(async { Ok(AgentLink::Refused("asked".into())) })
		}));
		let tools = mgr.agent_tools("s1", "p1", Path::new("/")).into_handler();
		let body = serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params":
			{ "name": "linkPullRequest", "arguments": { "url": "https://github.com/o/r/pull/4" } } });
		let runtime = tokio::runtime::Builder::new_current_thread().build().expect("test runtime");
		let reply = runtime.block_on(tools(body.to_string())).expect("a reply");
		assert!(reply.contains("asked"), "{reply}");
		let asked = ("p1".to_string(), "https://github.com/o/r/pull/4".to_string());
		assert_eq!(*seen.lock().unwrap(), [asked]);
	}

	#[test]
	fn what_is_linked_follows_a_session_to_its_agents_id() {
		let tmp = tempfile::TempDir::new().expect("tempdir");
		let db = crate::db::Db::open(tmp.path()).expect("db");
		db.with(|conn| {
			let url = "https://github.com/octo/billing/pull/42";
			let pr = pull_request_links::Reference::parse(url).expect("a pull request");
			let source = crate::models::PullRequestSource::Hand;
			pull_request_links::link(conn, "provisional", &pr, source, 1)
		})
		.expect("link");
		move_links(&db, "provisional", "own").expect("move");
		let of: String = db
			.with(|conn| {
				let sql = "SELECT session_id FROM session_pull_requests";
				Ok(conn.query_row(sql, [], |row| row.get(0))?)
			})
			.expect("one row");
		assert_eq!(of, "own");
	}

	/// One PTY's status events leave in the order its status was written, and
	/// none follows `Stopped` (ADR-0077) — with a writer shaped like each of the
	/// real three running at once: the reader's titles, the idle watch, and the
	/// waiter.
	///
	/// Asserted as the invariant the ordering lock gives, not by racing for the
	/// bad interleaving: while an event is leaving, the handle still holds that
	/// event's status, so no later write has been announced ahead of it. That
	/// holds on every schedule, so this cannot flake, and the writers stop on a
	/// condition rather than on a clock.
	#[test]
	#[cfg(unix)]
	fn status_events_leave_in_the_order_the_status_was_written() {
		let (mgr, _d, _e) = make_manager();
		// A shell: no idle watch and nobody reading its titles, so until it is
		// killed the only writers of this handle are the three below.
		let id = mgr
			.spawn_inner(
				shell_req("11111111-aaaa-4bbb-8ccc-dddddddddddd"),
				Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]),
			)
			.expect("spawn");
		let handle = mgr.terminals.get(&id).map(|h| h.value().clone()).expect("a live handle");

		// What each event said, beside what the handle held as it left.
		type Seen = Arc<StdMutex<Vec<(TerminalStatus, TerminalStatus)>>>;
		let seen: Seen = Arc::new(StdMutex::new(Vec::new()));
		let (sc, hc) = (seen.clone(), handle.clone());
		let on_status: StatusCb = Arc::new(move |e| {
			// The gap a second writer would need, held open for it.
			std::thread::yield_now();
			let held = hc.status.lock().status;
			sc.lock().unwrap().push((e.status, held));
		});
		let stopped = |h: &TerminalHandle| h.status.lock().status == TerminalStatus::Stopped;

		std::thread::scope(|s| {
			s.spawn(|| {
				let mut next = TerminalStatus::Working;
				while !stopped(&handle) {
					set_status(&id, &handle, next, &on_status);
					next = match next {
						TerminalStatus::Working => TerminalStatus::WaitingInput,
						_ => TerminalStatus::Working,
					};
				}
			});
			s.spawn(|| {
				let mut next = TerminalStatus::AwaitingProcess;
				while !stopped(&handle) {
					let sample = handle.status.lock().clone();
					if sample.source.checks_shell() {
						transition_status(
							&id,
							&handle,
							&on_status,
							sample.source,
							Evidence {
								tree: if next == TerminalStatus::AwaitingProcess {
									Background::Work
								} else {
									Background::None
								},
								busy: false,
							},
							Some(sample.revision),
						);
					}
					next = match next {
						TerminalStatus::AwaitingProcess => TerminalStatus::WaitingInput,
						_ => TerminalStatus::AwaitingProcess,
					};
				}
			});
			s.spawn(|| {
				while seen.lock().unwrap().len() < 500 {
					std::thread::yield_now();
				}
				set_status(&id, &handle, TerminalStatus::Stopped, &on_status);
			});
		});
		// Every shape of writer, once more, now that it is stopped.
		set_status(&id, &handle, TerminalStatus::Working, &on_status);
		transition_status(
			&id,
			&handle,
			&on_status,
			Source::Title(TerminalStatus::WaitingInput),
			Evidence { tree: Background::Work, busy: false },
			None,
		);
		let held = handle.status.lock().status;
		let _ = mgr.kill(&id);

		let seen = seen.lock().unwrap();
		let overtaken: Vec<_> = seen.iter().filter(|(said, held)| said != held).collect();
		assert!(overtaken.is_empty(), "an event left after a later write: {overtaken:?}");
		assert_eq!(held, TerminalStatus::Stopped);
		assert_eq!(
			seen.iter().position(|(said, _)| *said == TerminalStatus::Stopped),
			Some(seen.len() - 1),
			"`Stopped` is announced once, and nothing is announced after it"
		);
	}

	/// A shell's spawn request: a project, a pane key, and **no session id at
	/// all** (ADR-0032).
	fn shell_req(project_id: &str) -> PtyRequest {
		PtyRequest {
			terminal_id: Uuid::new_v4().to_string(),
			session_id: None,
			client_key: Some("shell:2f0d3c1e-0000-4000-8000-000000000001".into()),
			project_id: project_id.into(),
			cwd: None,
			cols: 80,
			rows: 24,
			initial_prompt: None,
			kind: TerminalKind::Shell,
			agent: None,
			identity: None,
		}
	}

	/// An agent's, for the tests that need one beside a shell.
	fn agent_req(session_id: &str, project_id: &str) -> PtyRequest {
		PtyRequest {
			terminal_id: Uuid::new_v4().to_string(),
			session_id: Some(session_id.into()),
			client_key: None,
			project_id: project_id.into(),
			cwd: None,
			cols: 80,
			rows: 24,
			initial_prompt: None,
			kind: TerminalKind::Agent,
			agent: Some(claude_desc()),
			identity: None,
		}
	}

	/// The four passes that mean "session" when they say "terminal" (F23,
	/// ADR-0031, ADR-0032). Every one of them would read a shell as a session:
	/// the sidebar would show a live row for one, the indexer would refuse to
	/// reap a transcript that no longer exists, "new session" would hand the
	/// user a shell's id to run `claude --resume` against, and the bridge resync
	/// would announce a disconnected editor for a session that has one.
	///
	/// **Since ADR-0032 a shell has no session id to be mistaken for**, and this
	/// test is what says the `Option` is doing that work rather than a filter
	/// somebody may forget on the fifth pass.
	#[test]
	#[cfg(unix)]
	fn a_shell_is_never_mistaken_for_a_session() {
		let (mut mgr, _d, _e) = make_manager();
		let ide: Arc<StdMutex<Vec<IdeStatusEvent>>> = Arc::new(StdMutex::new(Vec::new()));
		let ic = ide.clone();
		mgr.set_ide_status_cb(Arc::new(move |e| ic.lock().unwrap().push(e)));
		let project = "11111111-aaaa-4bbb-8ccc-dddddddddddd";
		let id = mgr
			.spawn_inner(
				shell_req(project),
				Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]),
			)
			.expect("spawn");

		assert_eq!(mgr.live_count(), 1, "the PTY exists and quitting will kill it");
		assert_eq!(mgr.working_count(), 0, "a shell is never work in progress (ADR-0020)");
		assert!(mgr.live_session_ids().is_empty(), "a shell pins no session against the reaper");
		assert_eq!(
			mgr.list().first().and_then(|t| t.session_id.clone()),
			None,
			"a shell reports no session to the renderer's agent map"
		);

		// `next_session_id` mints a fresh uuid when it finds nothing to reuse, so
		// what is asserted is that the shell is not what it reused — and a shell
		// has no id it *could* hand back.
		let offered = mgr.next_session_id(project, Path::new("/tmp"), None).unwrap();
		assert!(
			mgr.list().iter().all(|t| t.session_id.as_deref() != Some(offered.as_str())),
			"new session must never be handed a live terminal that is not an agent"
		);

		// The pass that `Option` caught. It iterates every handle, so a shell
		// used to emit `connected: false` under the session id it had borrowed —
		// clearing that session's real bridge error depending on iteration order.
		mgr.resync_ide_status();
		assert!(
			ide.lock().unwrap().is_empty(),
			"a shell has no bridge and no session to report one for"
		);

		let _ = mgr.kill(&id);
	}

	/// The same bytes, and only one reading (F10; F23 as amended by F24). A
	/// shell writes `OSC 0` titles too — most prompts do, on every command —
	/// and one that titles itself with Claude's own idle marker — the worst
	/// case, and one `starship` or a stray `printf` can produce — must leave
	/// the session's status alone. Nothing reads a shell's title any more, so
	/// the test waits for the title's bytes on the data stream instead: the
	/// assertion means nothing until the reader has seen them.
	#[test]
	#[cfg(unix)]
	fn a_shells_title_never_moves_a_status() {
		let statuses: Arc<StdMutex<Vec<TerminalStatusEvent>>> = Arc::new(StdMutex::new(Vec::new()));
		let seen: Arc<StdMutex<Vec<u8>>> = Arc::new(StdMutex::new(Vec::new()));
		let sc = statuses.clone();
		let dc = seen.clone();
		let mgr = TerminalManager::with_callbacks(
			PathBuf::from("/nonexistent-claude-dir"),
			Arc::new(move |e: TerminalDataEvent| {
				if let Ok(bytes) = B64.decode(e.bytes_b64) {
					dc.lock().unwrap().extend_from_slice(&bytes);
				}
			}),
			Arc::new(move |e| sc.lock().unwrap().push(e)),
			Arc::new(|_| {}),
		);

		let id = mgr
			.spawn_inner(
				shell_req("11111111-aaaa-4bbb-8ccc-dddddddddddd"),
				Some(vec![
					"/bin/sh".into(),
					"-c".into(),
					"printf '\\033]0;\\342\\234\\263 ~/dev/factorai\\007'; sleep 30".into(),
				]),
			)
			.unwrap();

		// Poll, for the reason `a_title_written_by_a_real_child_moves_the_status`
		// polls: the read is fast, the scheduler is not.
		let marker = b"~/dev/factorai";
		let deadline = std::time::Instant::now() + Duration::from_secs(5);
		let arrived = loop {
			if seen.lock().unwrap().windows(marker.len()).any(|w| w == marker) {
				break true;
			}
			if std::time::Instant::now() > deadline {
				break false;
			}
			std::thread::sleep(Duration::from_millis(25));
		};

		let status_events = statuses.lock().unwrap().len();
		let _ = mgr.kill(&id);

		assert!(arrived, "the shell's title never reached the reader");
		assert_eq!(status_events, 0, "a shell's title must not be classified as Claude's state");
	}

	/// The two ways a shell can die, which F23 answers differently: a chip whose
	/// shell you ended yourself goes away, and one the app killed comes back
	/// dead. The exit code cannot tell them apart — a SIGTERM'd bash and
	/// `exit 143` look the same — so the flag has to come from the side that
	/// knows.
	#[test]
	#[cfg(unix)]
	fn an_exit_says_whether_we_killed_it() {
		let (mgr, _d, exit) = make_manager();
		let project = "11111111-aaaa-4bbb-8ccc-dddddddddddd";
		let ended = mgr
			.spawn_inner(
				shell_req(project),
				Some(vec!["/bin/sh".into(), "-c".into(), "exit 0".into()]),
			)
			.unwrap();
		let killed = mgr
			.spawn_inner(
				shell_req(project),
				Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]),
			)
			.unwrap();
		let _ = mgr.kill(&killed);

		let deadline = std::time::Instant::now() + Duration::from_secs(5);
		let events = loop {
			let events = exit.lock().unwrap().clone();
			if events.len() >= 2 || std::time::Instant::now() > deadline {
				break events;
			}
			std::thread::sleep(Duration::from_millis(25));
		};

		let flag = |id: &str| events.iter().find(|e| e.id == id).map(|e| e.killed);
		assert_eq!(flag(&ended), Some(false), "a shell that ended on its own");
		assert_eq!(flag(&killed), Some(true), "a shell we killed");
	}

	/// A shell's whole lifetime is the **project** it was opened in (F23,
	/// ADR-0032). `Remove project` sweeps its shells up; the agent in the same
	/// project is killed by its own `terminal_kill` and must not be killed twice
	/// from here; another project's shells are not this project's business.
	#[test]
	#[cfg(unix)]
	fn removing_a_project_kills_its_shells_and_nothing_else() {
		let (mgr, _d, _e) = make_manager();
		let mine = "11111111-aaaa-4bbb-8ccc-dddddddddddd";
		let other = "22222222-bbbb-4ccc-8ddd-eeeeeeeeeeee";
		let sleep = || Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]);

		let agent = mgr
			.spawn_inner(agent_req("99999999-8888-7777-6666-555555555555", mine), sleep())
			.unwrap();
		let ours = mgr.spawn_inner(shell_req(mine), sleep()).unwrap();
		let theirs = mgr.spawn_inner(shell_req(other), sleep()).unwrap();
		assert_eq!(mgr.live_count(), 3);

		mgr.kill_shells_for_project(mine);

		// `kill` signals; the waiter thread removes the entry when the process
		// actually goes. Poll for that rather than assuming it has happened —
		// the same reason the title tests poll.
		let deadline = std::time::Instant::now() + Duration::from_secs(5);
		let live: HashSet<TerminalId> = loop {
			let live: HashSet<TerminalId> = mgr.list().into_iter().map(|t| t.id).collect();
			if !live.contains(&ours) || std::time::Instant::now() > deadline {
				break live;
			}
			std::thread::sleep(Duration::from_millis(25));
		};
		assert!(!live.contains(&ours), "the project's own shells die with it");
		assert!(live.contains(&agent), "the agent is killed by its own path, not this one");
		assert!(live.contains(&theirs), "another project's shells are untouched");

		mgr.kill_all();
	}

	/// A shell whose own directory has gone is reaped; one whose project root
	/// went is not (F23, ADR-0032).
	///
	/// **The distinction is the whole rule.** `missing` on a project is one
	/// `is_dir()` per indexer scan and it flips back when a folder returns, so
	/// an unmounted volume would kill a build running fine in a linked checkout
	/// somewhere else. The question is asked of the pane's own cwd instead.
	#[test]
	#[cfg(unix)]
	fn a_shell_is_reaped_when_its_own_cwd_goes_and_not_before() {
		let (mgr, _d, _e) = make_manager();
		let project = "11111111-aaaa-4bbb-8ccc-dddddddddddd";
		let doomed = tempfile::TempDir::new().unwrap();
		let kept = tempfile::TempDir::new().unwrap();
		let sleep = || Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]);

		let mut in_doomed = shell_req(project);
		in_doomed.cwd = Some(doomed.path().to_string_lossy().into_owned());
		let mut in_kept = shell_req(project);
		in_kept.cwd = Some(kept.path().to_string_lossy().into_owned());
		let gone = mgr.spawn_inner(in_doomed, sleep()).unwrap();
		let stays = mgr.spawn_inner(in_kept, sleep()).unwrap();

		mgr.reap_shells_with_missing_cwd();
		assert_eq!(mgr.live_count(), 2, "nothing is reaped while both directories are there");

		drop(doomed);
		mgr.reap_shells_with_missing_cwd();

		let deadline = std::time::Instant::now() + Duration::from_secs(5);
		let live: HashSet<TerminalId> = loop {
			let live: HashSet<TerminalId> = mgr.list().into_iter().map(|t| t.id).collect();
			if !live.contains(&gone) || std::time::Instant::now() > deadline {
				break live;
			}
			std::thread::sleep(Duration::from_millis(25));
		};
		assert!(!live.contains(&gone), "a shell with nowhere left to work is killed");
		assert!(live.contains(&stays), "a shell whose own directory is still there keeps running");

		mgr.kill_all();
	}

	#[test]
	fn spawn_refuses_a_cwd_that_does_not_exist() {
		let (mgr, _d, _e) = make_manager();
		let mut o = opts(80, 24);
		o.cwd = Some("/definitely/not/a/directory".into());
		let err = mgr
			.spawn_with_argv(o, Some(vec!["/bin/sh".into(), "-c".into(), "true".into()]))
			.expect_err("a missing cwd must not spawn");
		// portable-pty starts the child elsewhere rather than failing, so without
		// this guard a new session in a deleted project folder would be filed
		// under $HOME's project instead of the one that was clicked.
		assert!(matches!(err, AppError::NotFound(_)), "expected NotFound, got {err:?}");
		assert_eq!(mgr.live_count(), 0, "nothing should have been spawned");
	}

	/// A manager whose index says this session ran in `recorded`.
	fn make_manager_recording(claude_dir: PathBuf, recorded: PathBuf) -> TerminalManager {
		let (mgr, _d, _e) = make_manager_in(claude_dir);
		mgr.with_session_cwd(Arc::new(move |_| vec![recorded.clone()]))
	}

	#[test]
	fn resume_cwd_prefers_the_folder_the_transcript_is_actually_in() {
		let store = tempfile::TempDir::new().unwrap();
		let work = tempfile::TempDir::new().unwrap();
		let sid = "11111111-2222-3333-4444-555555555555";
		write_transcript(store.path(), &work.path().to_string_lossy(), sid);

		let mgr = make_manager_recording(store.path().to_path_buf(), work.path().to_path_buf());
		// The whole point: the caller would have said "the project root", and the
		// transcript is somewhere else. Spawning where the caller said turns
		// `--resume` into `--session-id` on an id Claude already knows.
		assert_eq!(mgr.resume_cwd(sid, store.path()), Some(work.path().to_path_buf()));
	}

	#[test]
	fn resume_cwd_ignores_a_recorded_folder_with_no_transcript_in_it() {
		let store = tempfile::TempDir::new().unwrap();
		let work = tempfile::TempDir::new().unwrap();
		// Row exists, transcript does not — the folder moved, or the store was
		// cleaned. Preferring it would move the session somewhere the caller did
		// not ask for and buy nothing, so the caller's cwd has to win.
		let mgr = make_manager_recording(store.path().to_path_buf(), work.path().to_path_buf());
		assert_eq!(mgr.resume_cwd("11111111-2222-3333-4444-555555555555", store.path()), None);
	}

	#[test]
	fn resume_cwd_takes_the_folder_the_transcript_is_in_when_the_session_moved() {
		let store = tempfile::TempDir::new().unwrap();
		let started = tempfile::TempDir::new().unwrap();
		let moved_to = tempfile::TempDir::new().unwrap();
		let sid = "11111111-2222-3333-4444-555555555555";
		// Claude took its store directory along, so the transcript exists only
		// under where the session ended up (F21).
		write_transcript(store.path(), &moved_to.path().to_string_lossy(), sid);

		let (mgr, _d, _e) = make_manager_in(store.path().to_path_buf());
		let ended = moved_to.path().to_path_buf();
		let began = started.path().to_path_buf();
		let mgr = mgr.with_session_cwd(Arc::new(move |_| vec![ended.clone(), began.clone()]));

		assert_eq!(mgr.resume_cwd(sid, store.path()), Some(moved_to.path().to_path_buf()));
	}

	#[test]
	fn resume_cwd_falls_back_to_where_the_session_started() {
		let store = tempfile::TempDir::new().unwrap();
		let started = tempfile::TempDir::new().unwrap();
		let moved_to = tempfile::TempDir::new().unwrap();
		let sid = "11111111-2222-3333-4444-555555555555";
		// The ordinary shape: the agent `cd`'d somewhere transient, and the store
		// directory never moved. Newest-first must not become newest-only.
		write_transcript(store.path(), &started.path().to_string_lossy(), sid);

		let (mgr, _d, _e) = make_manager_in(store.path().to_path_buf());
		let ended = moved_to.path().to_path_buf();
		let began = started.path().to_path_buf();
		let mgr = mgr.with_session_cwd(Arc::new(move |_| vec![ended.clone(), began.clone()]));

		assert_eq!(mgr.resume_cwd(sid, store.path()), Some(started.path().to_path_buf()));
	}

	#[test]
	fn resume_cwd_is_none_with_no_index_to_ask() {
		let store = tempfile::TempDir::new().unwrap();
		let (mgr, _d, _e) = make_manager_in(store.path().to_path_buf());
		// No callback wired at all — every test manager above this point, and the
		// behaviour that predates `session_cwd`. `resume_cwd` returns `None`, so
		// `opts.cwd` is used.
		assert_eq!(mgr.resume_cwd("11111111-2222-3333-4444-555555555555", store.path()), None);
	}

	/// The store key finds the transcript when the recorded cwd cannot. This is
	/// the real-world worktree shape: the agent `cd`'d into a subdirectory of the
	/// folder Claude keyed the store by, so the recorded `last_cwd` encodes to a
	/// sibling directory holding no transcript — the key still names it exactly.
	#[test]
	fn resume_cwd_uses_the_store_key_when_the_recorded_cwd_drifted_into_a_subdir() {
		let store = tempfile::TempDir::new().unwrap();
		let sid = "11111111-2222-3333-4444-555555555555";
		// Claude keyed the store by "/work"; the transcript lives under its key.
		let key = claude::encode_path(Path::new("/work"));
		let path = claude::transcript_path_by_key(store.path(), &key, sid);
		std::fs::create_dir_all(path.parent().unwrap()).unwrap();
		std::fs::write(&path, "{}\n").unwrap();

		let (mgr, _d, _e) = make_manager_in(store.path().to_path_buf());
		// The recorded cwd is a subdirectory — it encodes to "-work-sub", where no
		// transcript exists, so the cwd probe alone would return None.
		let mgr = mgr
			.with_session_cwd(Arc::new(|_| vec![PathBuf::from("/work/sub")]))
			.with_session_key(Arc::new(move |_| Some(key.clone())));

		assert_eq!(mgr.resume_cwd(sid, store.path()), Some(PathBuf::from("/work")));
	}

	/// A live session driven in a worktree is *messaged*, so "new session" mints
	/// a fresh id rather than handing that session's back (F21).
	///
	/// The regression, in the shape it actually took: a session run in a linked
	/// checkout keeps its transcript under the worktree Claude keyed the store by,
	/// and the agent had `cd`'d into a subdirectory of it — so the recorded cwd
	/// encoded to a sibling directory holding no transcript. `next_session_id`
	/// then read a busy session as "never messaged" and handed its id back, so
	/// every "new session" click reopened that worktree session instead of
	/// minting a fresh one. Only the store-key probe finds the transcript here.
	#[test]
	#[cfg(unix)]
	fn next_session_id_does_not_reuse_a_messaged_worktree_session() {
		let store = tempfile::TempDir::new().unwrap();
		let worktree = tempfile::TempDir::new().unwrap();
		let subdir = worktree.path().join("frontend");
		std::fs::create_dir_all(&subdir).unwrap();
		let project = "11111111-aaaa-4bbb-8ccc-dddddddddddd";
		let sid = "11111111-2222-3333-4444-555555555555";
		// Claude keyed the store by the worktree root; the transcript lives under
		// its key. The agent then worked in the `frontend` subdirectory, which is
		// what the index recorded as the cwd — and it encodes to a sibling
		// directory that holds no transcript.
		let key = claude::encode_path(worktree.path());
		let tpath = claude::transcript_path_by_key(store.path(), &key, sid);
		std::fs::create_dir_all(tpath.parent().unwrap()).unwrap();
		std::fs::write(&tpath, "{}\n").unwrap();

		let (mgr, _d, _e) = make_manager_in(store.path().to_path_buf());
		let recorded = subdir.clone();
		let mgr = mgr
			.with_session_cwd(Arc::new(move |_| vec![recorded.clone()]))
			.with_session_key(Arc::new(move |_| Some(key.clone())));

		let mut req = agent_req(sid, project);
		req.cwd = Some(subdir.to_string_lossy().into_owned());
		let _live = mgr
			.spawn_inner(req, Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]))
			.unwrap();

		// The project root — where a "new session" click probes — holds no
		// transcript for this session; only the worktree key does.
		let offered =
			mgr.next_session_id(project, worktree.path().parent().unwrap(), None).unwrap();
		assert_ne!(
			offered, sid,
			"a messaged worktree session must not be reused for a new session"
		);

		mgr.kill_all();
	}

	/// The same click, one step further: Claude Code's own worktree
	/// (`EnterWorktree`) *moves* a live session's transcript from the project's
	/// store directory to the worktree's, and the index — which still names the
	/// old key and the old folder — is the last to hear. Every probe that goes
	/// through a recorded location misses, so only a probe that asks the store
	/// itself "is there a transcript with this id anywhere" can answer.
	#[test]
	#[cfg(unix)]
	fn next_session_id_does_not_reuse_a_session_whose_transcript_moved() {
		let store = tempfile::TempDir::new().unwrap();
		let project_dir = tempfile::TempDir::new().unwrap();
		let worktree = project_dir.path().join(".claude/worktrees/wt");
		let subdir = worktree.join("backend");
		let project = "11111111-aaaa-4bbb-8ccc-dddddddddddd";
		let sid = "22222222-2222-3333-4444-555555555555";
		// The transcript is under the worktree's key now; nothing is left under
		// the project's.
		let tpath = claude::transcript_path(store.path(), &worktree, sid);
		std::fs::create_dir_all(tpath.parent().unwrap()).unwrap();
		std::fs::write(&tpath, "{}\n").unwrap();

		// What the index still says: the project's key, the project folder as the
		// first cwd, and a subdirectory of the worktree as the last one.
		let old_key = claude::encode_path(project_dir.path());
		let cwds = vec![subdir.clone(), project_dir.path().to_path_buf()];
		let (mgr, _d, _e) = make_manager_in(store.path().to_path_buf());
		let mgr = mgr
			.with_session_cwd(Arc::new(move |_| cwds.clone()))
			.with_session_key(Arc::new(move |_| Some(old_key.clone())));

		let mut req = agent_req(sid, project);
		req.cwd = Some(project_dir.path().to_string_lossy().into_owned());
		let _live = mgr
			.spawn_inner(req, Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]))
			.unwrap();

		let offered = mgr.next_session_id(project, project_dir.path(), None).unwrap();
		assert_ne!(offered, sid, "a session whose transcript moved is still a messaged one");

		mgr.kill_all();
	}

	#[test]
	#[cfg(unix)]
	fn spawn_runs_in_the_recorded_folder_not_the_one_it_was_given() {
		let store = tempfile::TempDir::new().unwrap();
		let work = tempfile::TempDir::new().unwrap();
		let given = tempfile::TempDir::new().unwrap();
		let sid = "11111111-2222-3333-4444-555555555555";
		write_transcript(store.path(), &work.path().to_string_lossy(), sid);

		let mgr = make_manager_recording(store.path().to_path_buf(), work.path().to_path_buf());
		let mut o = opts(80, 24);
		o.cwd = Some(given.path().to_string_lossy().into());
		let id = mgr
			.spawn_with_argv(o, Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]))
			.unwrap();

		// Copied out, and the guard dropped, *before* `kill_all` — a DashMap read
		// guard held across it deadlocks on the same shard.
		let spawned_in = mgr.terminals.get(&id).map(|h| h.cwd.clone()).unwrap();
		mgr.kill_all();
		assert_eq!(spawned_in, work.path().to_path_buf());
	}

	/// A routine's prompt is one positional argument after the id, on whichever
	/// branch the transcript probe chose (F22, ADR-0026 § 4).
	#[test]
	fn an_initial_prompt_becomes_one_positional_argument() {
		let tmp = tempfile::TempDir::new().unwrap();
		let (mut mgr, _data, _exit) = make_manager();
		mgr.set_binary(PathBuf::from("/bin/echo"));
		let mut o = opts(80, 24);
		o.cwd = Some(tmp.path().to_string_lossy().to_string());
		o.initial_prompt = Some("Triage the inbox".into());
		let argv = mgr
			.argv_for(
				claude_desc(),
				&o.session_id,
				o.initial_prompt.as_deref(),
				tmp.path(),
				Path::new(NO_STORE),
				None,
			)
			.expect("argv");
		assert_eq!(argv[0], "/bin/echo");
		assert_eq!(argv[1], "--session-id");
		assert_eq!(argv[2], o.session_id);
		assert_eq!(argv[3], "Triage the inbox");

		// An empty prompt is not an argument: it would be an empty first message.
		assert_eq!(
			mgr.argv_for(
				claude_desc(),
				&o.session_id,
				Some(""),
				tmp.path(),
				Path::new(NO_STORE),
				None
			)
			.unwrap()
			.len(),
			3
		);
		assert_eq!(
			mgr.argv_for(claude_desc(), &o.session_id, None, tmp.path(), Path::new(NO_STORE), None)
				.unwrap()
				.len(),
			3
		);
	}

	#[test]
	fn a_codex_session_takes_no_id_and_forces_the_title_items() {
		// ADR-0062: Codex mints its own id, so nothing in argv names one; F30 §
		// "Spawn": the title is how status and adoption read the session.
		let tmp = tempfile::TempDir::new().unwrap();
		let (mut mgr, _data, _exit) = make_manager();
		mgr.set_binary(PathBuf::from("/bin/echo"));
		let o = opts(80, 24);
		let argv = mgr
			.argv_for(
				codex_desc(),
				&o.session_id,
				Some("Triage the inbox"),
				tmp.path(),
				Path::new(NO_STORE),
				None,
			)
			.expect("argv");
		assert_eq!(argv[0], "/bin/echo");
		assert!(!argv.iter().any(|a| a == "--session-id" || a == "--resume"), "{argv:?}");
		assert!(!argv.iter().any(|a| a == &o.session_id), "{argv:?}");
		let c = argv.iter().position(|a| a == "-c").expect("-c");
		assert_eq!(argv[c + 1], codex::TITLE_ITEMS);
		assert_eq!(argv.last().unwrap(), "Triage the inbox");
	}

	#[test]
	fn a_stale_tab_cannot_resume_a_codex_child_even_before_the_index_has_been_repaired(
	) -> anyhow::Result<()> {
		let tmp = tempfile::TempDir::new()?;
		let day = tmp.path().join("sessions/2026/12/21");
		std::fs::create_dir_all(&day)?;
		let id = Uuid::new_v4().to_string();
		let meta = serde_json::json!({"type":"session_meta","payload":{"id":id,"cwd":tmp.path(),"parent_thread_id":Uuid::new_v4().to_string()}});
		std::fs::write(
			day.join(format!("rollout-2026-12-21T12-00-00-{id}.jsonl")),
			meta.to_string(),
		)?;
		let (mut mgr, _, _) = make_manager();
		mgr.set_binary(PathBuf::from("/bin/echo"));
		assert!(matches!(
			mgr.argv_for(codex_desc(), &id, None, tmp.path(), tmp.path(), None),
			Err(AppError::InvalidInput(_))
		));
		Ok(())
	}

	#[test]
	#[cfg(unix)]
	fn a_codex_session_starts_unknown_and_is_listed_under_its_agent() {
		// F30 § "Status": nothing reads Codex's title yet, so the honest launch
		// state is `Unknown`, not the `Working` Claude's first title corrects.
		let (mgr, _data, _exit) = make_manager();
		let mut o = opts(80, 24);
		o.agent = Some("codex".into());
		let id = mgr
			.spawn_with_argv(o.clone(), Some(vec!["/bin/sh".into(), "-c".into(), "sleep 5".into()]))
			.expect("spawn");
		let listed = mgr.list().into_iter().find(|t| t.id == id).expect("listed");
		assert_eq!(listed.agent.as_deref(), Some("codex"));
		assert_eq!(listed.status, TerminalStatus::Unknown);
		assert_eq!(mgr.working_count(), 0, "unknown is not working");

		// And a "new Claude session" click is not handed the Codex session's
		// provisional id: `next_session_id` is per agent.
		let folder = Path::new("/tmp");
		let claude = mgr.next_session_id(&o.project_id, folder, Some("claude")).unwrap();
		assert_ne!(claude, o.session_id);
		let codex = mgr.next_session_id(&o.project_id, folder, Some("codex")).unwrap();
		assert_eq!(codex, o.session_id, "an unadopted Codex session is reused");
		mgr.kill(&id).unwrap();
	}

	#[test]
	#[cfg(unix)]
	fn a_mention_into_an_unnamed_codex_session_is_refused_with_the_reason() {
		// F30 § "Add to agent context": `codex queue` needs the thread's own id,
		// which a session has only after its first turn (ADR-0062).
		let (mgr, _data, _exit) = make_manager();
		let mut o = opts(80, 24);
		o.agent = Some("codex".into());
		let id = mgr
			.spawn_with_argv(o.clone(), Some(vec!["/bin/sh".into(), "-c".into(), "sleep 5".into()]))
			.expect("spawn");
		let err = mgr
			.mention(
				&o.session_id,
				&[Mention { path: "README.md".into(), line_start: None, line_end: None }],
			)
			.expect_err("refused");
		assert!(err.to_string().contains("not named this session yet"), "{err}");
		mgr.kill(&id).unwrap();
	}

	#[test]
	fn chat_preserves_an_unsubmitted_terminal_prompt() -> std::io::Result<()> {
		let mut input = TerminalInput {
			stream: Box::new(std::io::sink()),
			edited: false,
			staged_images: 0,
			used_through: 0,
		};
		for edit in ["a", "界", "\x1b[200~pasted\x1b[201~", "\x1b[A", "\x10", "\t"] {
			input.write_keys(edit.as_bytes())?;
			input.write_keys(b"\x1b[O")?;
			input.write_keys(b"\x1b[?1;2c")?;
			assert!(input.edited, "{edit:?}");
			input.write_keys(b"\x03")?;
			input.write_keys(b"\x1b[I")?;
			assert!(!input.edited);
		}
		input.write_keys(b"text")?;
		input.write_keys(b"\r")?;
		assert!(!input.edited);
		Ok(())
	}

	// Agent PTYs start tool listeners on the host's Tokio runtime (ADR-0098).
	#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
	async fn chat_checks_the_current_pty_and_its_live_prompt() -> AppResult<()> {
		let (mgr, _data, _exit) = make_manager();
		let session = "11111111-2222-3333-4444-555555555555";
		#[cfg(unix)]
		let argv = vec!["/bin/sh".into(), "-c".into(), "sleep 15".into()];
		#[cfg(windows)]
		let argv = powershell("Start-Sleep -Seconds 15");
		let id = mgr
			.spawn_inner(agent_req(session, "11111111-aaaa-4bbb-8ccc-dddddddddddd"), Some(argv))?;
		let handle = mgr.terminals.get(&id).map(|h| h.value().clone()).expect("a live handle");
		let send = |name| mgr.send_chat(&id, name, "hello", &[]);
		assert!(send(session).is_err());
		let report = |state| {
			handle.status.lock().update(
				Source::Reports { root: Some(state), children: Default::default() },
				Evidence::NONE,
				None,
			);
		};
		report(State::Idle);
		assert!(send("another").is_err());
		mgr.write(&id, b"draft")?;
		assert!(send(session).is_err());
		assert!(!handle.status.lock().chat_ready(), "the composer knows about the draft");
		mgr.write(&id, b"\r")?;
		assert!(handle.status.lock().chat_ready());
		report(State::Blocked(Attention::Permission));
		assert!(send(session).is_err());
		// The number that approves a call answers it. It leaves no draft (F3).
		mgr.write(&id, b"1")?;
		report(State::Done);
		send(session)?;
		// A turn beside a background shell: shut while it draws, open once it
		// ends, though the root still says working (ADR-0110).
		let beside = |busy| {
			handle.status.lock().update(
				Source::Reports { root: Some(State::Working), children: shell() },
				Evidence { tree: Background::Server, busy },
				None,
			);
		};
		beside(true);
		assert!(send(session).is_err());
		beside(false);
		send(session)?;
		*handle.adopted.lock() = Some("adopted".into());
		assert!(send(session).is_err());
		mgr.kill_all();
		assert!(send("adopted").is_err());
		Ok(())
	}

	/// ADR-0107. The stub answers with its own directory and store, so the test
	/// sees what a real CLI would load from.
	#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
	#[cfg(unix)]
	async fn skills_are_listed_only_for_an_agent_past_its_startup() -> AppResult<()> {
		let dir = tempfile::tempdir()?;
		let cli = dir.path().join("claude");
		let answer = |id: &str, list: &str| {
			format!(
				r#"{{"type":"control_response","response":{{"subtype":"success","request_id":"{id}","response":{{"{list}":[{{"name":"%s"}}]}}}}}}\n"#
			)
		};
		let script = format!(
			"#!/bin/sh\nat=\"$PWD $CLAUDE_CONFIG_DIR$CLAUDE_CODE_SSE_PORT\"\nprintf '{}{}' \"$at\" \"$at\"\ncat\n",
			answer("commands", "commands"),
			answer("skills", "skills"),
		);
		crate::test_support::write_script(&cli, &script);

		let (mut mgr, _data, _exit) = make_manager();
		mgr.binary_override = Some(cli);
		let store = dir.path().join("work-profile");
		let profile = store.clone();
		let mgr = mgr.with_profile_dir(Arc::new(move |_, _, _| Some(profile.clone())));
		let session = "11111111-2222-3333-4444-555555555555";
		assert!(mgr.list_skills(session).is_err(), "nothing runs");
		let argv = vec!["/bin/sh".into(), "-c".into(), "sleep 15".into()];
		let id = mgr
			.spawn_inner(agent_req(session, "11111111-aaaa-4bbb-8ccc-dddddddddddd"), Some(argv))?;
		let handle = mgr.terminals.get(&id).map(|h| h.value().clone()).expect("a live handle");
		assert!(mgr.list_skills(session).is_err(), "no report yet");
		let report = |state| {
			handle.status.lock().update(
				Source::Reports { root: Some(state), children: Default::default() },
				Evidence::NONE,
				None,
			);
		};
		report(State::Blocked(Attention::Permission));
		assert!(mgr.list_skills(session).is_err(), "it can be the trust dialog");

		let expected = format!("{} {}", handle.cwd.canonicalize()?.display(), store.display());
		for state in [State::Idle, State::Working, State::Blocked(Attention::Question)] {
			report(state);
			let names: Vec<_> = mgr.list_skills(session)?.into_iter().map(|s| s.name).collect();
			assert_eq!(names, [expected.as_str()], "{state:?}");
		}
		report(State::Blocked(Attention::Permission));
		assert_eq!(mgr.list_skills(session)?.len(), 1, "an ordinary request, once it has worked");
		*handle.adopted.lock() = Some("adopted".into());
		assert_eq!(mgr.list_skills("adopted")?.len(), 1);
		mgr.kill_all();
		assert!(mgr.list_skills(session).is_err());
		Ok(())
	}

	/// A manager whose `claude` is `script`, and a profile with its own store.
	#[cfg(unix)]
	fn usage_of(dir: &Path, script: &str) -> anyhow::Result<(TerminalManager, Profile)> {
		let cli = dir.join("claude");
		crate::test_support::write_script(&cli, &format!("#!/bin/sh\n{script}\n"));
		let (mut mgr, _data, _exit) = make_manager();
		mgr.binary_override = Some(cli);
		let profile = Profile {
			id: "work".into(),
			agent: "claude".into(),
			name: "Work".into(),
			config_dir: dir.join("work-profile").to_string_lossy().into_owned(),
			is_default: false,
			is_app_default: false,
			missing: false,
			created_at: 0,
		};
		Ok((mgr, profile))
	}

	#[test]
	#[cfg(unix)]
	fn usage_is_asked_under_the_profile_in_the_folder_given() -> anyhow::Result<()> {
		let dir = tempfile::tempdir()?;
		let cwd = dir.path().join("usage");
		std::fs::create_dir(&cwd)?;
		let script = r#"touch "$(dirname "$0")/started"
printf '{"type":"control_response","response":{"subtype":"success","request_id":"limits","response":{"rate_limits_available":true,"rate_limits":{"limits":[{"group":"weekly","percent":7,"scope":{"model":{"display_name":"%s"}}}]}}}}\n' "$PWD $CLAUDE_CONFIG_DIR"
cat"#;
		let (mgr, mut profile) = usage_of(dir.path(), script)?;

		// Claude would create the store, so nothing is started.
		profile.missing = true;
		assert_eq!(mgr.usage(&profile, &cwd)?, AgentUsage::SignedOut);
		assert!(!dir.path().join("started").exists());

		profile.missing = false;
		let AgentUsage::Limits { limits } = mgr.usage(&profile, &cwd)? else {
			anyhow::bail!("no limits");
		};
		let expected = format!("{} {}", cwd.canonicalize()?.display(), profile.config_dir);
		assert_eq!(limits[0].scope.as_deref(), Some(expected.as_str()));
		Ok(())
	}

	/// ADR-0112: no terminal is live here, so nothing else would end it.
	#[test]
	#[cfg(unix)]
	fn quitting_ends_a_usage_question_and_starts_no_other() -> anyhow::Result<()> {
		let dir = tempfile::tempdir()?;
		let pid_file = dir.path().join("pid");
		// Ignores the end of its input, like a CLI stuck on something else.
		let script = r#"echo $$ > "$0.tmp" && mv "$0.tmp" "$(dirname "$0")/pid"; exec sleep 30"#;
		let (mgr, profile) = usage_of(dir.path(), script)?;
		let (asker, cwd) = (mgr.clone(), dir.path().to_path_buf());
		let asked = profile.clone();
		let question = std::thread::spawn(move || asker.usage(&asked, &cwd).is_err());
		let until = Instant::now() + Duration::from_secs(5);
		while !pid_file.exists() {
			assert!(Instant::now() < until, "the CLI did not start");
			std::thread::sleep(Duration::from_millis(5));
		}
		let pid: i32 = std::fs::read_to_string(&pid_file)?.trim().parse()?;
		// SAFETY: signal 0 only asks whether the process is there.
		let alive = || unsafe { libc::kill(pid, 0) == 0 };
		assert!(alive());

		let started = Instant::now();
		mgr.kill_all();
		let took = started.elapsed();
		let left = alive();
		// SAFETY: our own child, so that a failure here leaves nothing behind.
		unsafe { libc::kill(pid, libc::SIGKILL) };
		assert!(!left, "the CLI outlived the app");
		assert!(took < Duration::from_millis(600), "{took:?}");
		assert!(question.join().expect("the question"), "no answer came");

		std::fs::remove_file(&pid_file)?;
		assert!(mgr.usage(&profile, dir.path()).is_err());
		assert!(!pid_file.exists(), "started after the app began to quit");
		Ok(())
	}

	#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
	async fn chat_image_steps_stop_on_a_stale_screen_a_block_or_a_terminal_edit() -> AppResult<()> {
		let file = tempfile::Builder::new().suffix(".png").tempfile()?;
		std::fs::write(file.path(), b"\x89PNG\r\n\x1a\n")?;
		let mut batch: ChatImageBatch = serde_json::from_value(serde_json::json!({
			"images":[{"path":file.path(),"external":true}],"staged":0,"mentions":[],"text":"Look"
		}))?;
		let (mgr, data, _exit) = make_manager();
		let session = "11111111-2222-3333-4444-555555555555";
		#[cfg(unix)]
		let argv = vec!["/bin/sh".into(), "-c".into(), "printf ready; sleep 15".into()];
		#[cfg(windows)]
		let argv = powershell("Write-Output ready; Start-Sleep -Seconds 15");
		let id = mgr
			.spawn_inner(agent_req(session, "11111111-aaaa-4bbb-8ccc-dddddddddddd"), Some(argv))?;
		let handle = mgr.terminals.get(&id).map(|h| h.value().clone()).expect("a live handle");
		let observed = wait_for_screen(&data, &id, "ready");
		let report = |state| {
			handle.status.lock().update(
				Source::Reports { root: Some(state), children: Default::default() },
				Evidence::NONE,
				None,
			);
		};
		report(State::Blocked(Attention::Permission));
		assert!(mgr.image_input(session, &observed, &batch).is_err());
		report(State::Idle);
		assert!(mgr.image_input("other", &observed, &batch).is_err());
		batch.staged = 1;
		assert!(mgr.image_input(session, &observed, &batch).is_err());
		batch.staged = 0;
		mgr.image_input(session, &observed, &batch)?;
		assert_eq!(handle.writer.lock().staged_images, 1);
		assert!(mgr.send_chat(&id, session, "unrelated", &[]).is_err());
		batch.staged = 1;
		assert!(mgr.image_input(session, &observed, &batch).is_err());
		mgr.write(&id, b"\x1b[O")?;
		assert_eq!(handle.writer.lock().staged_images, 1);
		assert!(handle.status.lock().chat_ready(), "a window switch is no draft");
		mgr.write(&id, b"untouched")?;
		assert!(!handle.status.lock().chat_ready());
		assert_eq!(handle.writer.lock().staged_images, 0);
		assert!(mgr.send_chat(&id, session, "unrelated", &[]).is_err());
		mgr.kill_all();
		Ok(())
	}

	#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
	async fn chat_question_requires_a_root_block_and_only_accepts_each_screen_once() -> AppResult<()>
	{
		use crate::services::chat::QuestionInput;
		let (mgr, data, _exit) = make_manager();
		let session = "11111111-2222-3333-4444-555555555555";
		#[cfg(unix)]
		let argv = vec!["/bin/sh".into(), "-c".into(), "printf question; sleep 15".into()];
		#[cfg(windows)]
		let argv = powershell("Write-Output question; Start-Sleep -Seconds 15");
		let id = mgr
			.spawn_inner(agent_req(session, "11111111-aaaa-4bbb-8ccc-dddddddddddd"), Some(argv))?;
		let handle = mgr.terminals.get(&id).map(|h| h.value().clone()).expect("a live handle");
		let observed = wait_for_screen(&data, &id, "question");
		let answer =
			|user, codex| mgr.question_input(user, &observed, codex, &QuestionInput::Choice(1));
		let report = |reason| {
			handle.status.lock().update(
				Source::Reports {
					root: Some(State::Blocked(reason)),
					children: Default::default(),
				},
				Evidence::NONE,
				None,
			);
		};
		for reason in [Attention::Permission, Attention::Auth, Attention::Input] {
			report(reason);
			assert!(answer(session, false).is_err());
		}
		handle.status.lock().source = Source::CodexAsked;
		assert!(answer(session, false).is_err());
		report(Attention::Question);
		assert!(answer("another", false).is_err());
		assert!(answer(session, true).is_err());
		answer(session, false)?;
		assert!(answer(session, false).is_err());
		mgr.kill_all();
		Ok(())
	}

	fn wait_for_screen(data: &DataLog, id: &str, needle: &str) -> TerminalOutputAck {
		let start = Instant::now();
		loop {
			{
				let log = data.lock().expect("terminal log");
				let text = log
					.iter()
					.flat_map(|e| B64.decode(&e.bytes_b64).expect("PTY bytes"))
					.collect::<Vec<_>>();
				if String::from_utf8_lossy(&text).contains(needle) {
					let part = log.last().expect("a screen");
					return TerminalOutputAck {
						id: id.to_owned(),
						epoch: part.epoch.clone(),
						through: part.through,
					};
				}
			}
			assert!(start.elapsed() < Duration::from_secs(10), "missing PTY output");
			std::thread::sleep(Duration::from_millis(10));
		}
	}

	#[test]
	fn chat_needs_an_explicit_prompt_without_a_request() {
		let mut live = LiveStatus::new(TerminalStatus::WaitingInput);
		assert!(!live.chat_ready());
		for state in [
			State::Idle,
			State::Done,
			State::Working,
			State::Error,
			State::Blocked(Attention::Permission),
			State::Blocked(Attention::Question),
		] {
			live.source = Source::Reports { root: Some(state), children: Default::default() };
			// A failed turn leaves the prompt too (ADR-0116).
			let ready = matches!(state, State::Idle | State::Done | State::Error);
			assert_eq!(live.chat_ready(), ready);
			live.drafting = true;
			assert!(!live.chat_ready(), "over a draft in Terminal");
			live.drafting = false;
		}
		live.source = Source::CodexActionRequired;
		assert!(!live.chat_ready());
		// The prompt is there whatever the process tree holds (ADR-0110).
		live.source = Source::Reports { root: Some(State::Done), children: Default::default() };
		live.status = TerminalStatus::AwaitingProcess;
		assert!(live.chat_ready());
		// A title never is evidence of a prompt, with or without a script.
		live.source = Source::Title(TerminalStatus::WaitingInput);
		assert!(!live.chat_ready());
	}

	/// The root reports of each case in `tests/fixtures/osc-7501` and of the
	/// interruptions ADR-0116 records.
	#[test]
	fn only_a_turn_that_did_not_finish_is_cut() {
		use State::{Done, Error, Idle, Working};
		let asks = State::Blocked(Attention::Permission);
		let cuts = |states: &[State]| {
			let mut live = LiveStatus::new(TerminalStatus::Working);
			states
				.iter()
				.filter_map(|state| {
					let source =
						Source::Reports { root: Some(*state), children: Default::default() };
					let cut = live.turn_cut(&source);
					live.update(source, Evidence::NONE, None);
					cut
				})
				.collect::<Vec<_>>()
		};
		assert_eq!(cuts(&[asks, Idle]), [], "the trust dialog is no turn");
		assert_eq!(cuts(&[Idle, Working, Done, Working, asks, Working, Done]), []);
		assert_eq!(cuts(&[Idle, Working, Idle, Idle]), [QueuePause::Interrupted]);
		assert_eq!(cuts(&[Idle, Working, asks, Idle]), [QueuePause::Interrupted]);
		assert_eq!(cuts(&[Idle, Working, Error, Error, Idle]), [QueuePause::Failed]);
	}

	/// The renderer sends at a ready prompt, so what stops the queue must be
	/// written before the event that shows one (ADR-0116).
	#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
	async fn a_queue_stops_and_moves_before_the_event_that_says_so() -> AppResult<()> {
		let tmp = tempfile::TempDir::new()?;
		let db = crate::db::Db::open(tmp.path())?;
		let queues = Arc::new(ChatQueues::new(db, Arc::new(|_| {})));
		let read = {
			let queues = queues.clone();
			move || queues.load().expect("queues").pop().expect("one queue")
		};
		let (mgr, _data, _exit) = make_manager();
		let session = "11111111-2222-3333-4444-555555555555";
		#[cfg(unix)]
		let argv = vec!["/bin/sh".into(), "-c".into(), "sleep 15".into()];
		#[cfg(windows)]
		let argv = powershell("Start-Sleep -Seconds 15");
		let id = mgr
			.spawn_inner(agent_req(session, "11111111-aaaa-4bbb-8ccc-dddddddddddd"), Some(argv))?;
		let handle = mgr.terminals.get(&id).map(|h| h.value().clone()).expect("a live handle");
		queues.add(|| mgr.agent_session(&id), &id, "Next", &[])?;

		let seen = Arc::new(StdMutex::new(Vec::new()));
		let (sink, at_event) = (seen.clone(), read.clone());
		let on_status = pausing_queue(
			queues.clone(),
			Arc::new(move |e| sink.lock().unwrap().push((e.prompt_ready, at_event().paused))),
		);
		for state in [State::Working, State::Done, State::Working, State::Idle] {
			let source = Source::Reports { root: Some(state), children: Default::default() };
			transition_status(&id, &handle, &on_status, source, Evidence::NONE, None);
		}
		// A spawn is `working` already, so the first report changes nothing.
		let interrupted = Some(QueuePause::Interrupted);
		assert_eq!(*seen.lock().unwrap(), [(true, None), (false, None), (true, interrupted)]);

		let moved = Arc::new(StdMutex::new(String::new()));
		let sink = moved.clone();
		let adopted =
			moving_queue(queues, Arc::new(move |_| *sink.lock().unwrap() = read().session_id));
		adopted(SessionAdoptedEvent {
			id,
			provisional: session.into(),
			adopted: "own".into(),
			project_id: "p".into(),
		});
		assert_eq!(*moved.lock().unwrap(), "own");
		mgr.kill_all();
		Ok(())
	}

	/// Claude keeps its root `working` while a background child runs, so no
	/// `idle` or `done` ever comes. The quiet PTY is the evidence (ADR-0110).
	#[test]
	fn chat_sends_past_a_background_child_once_the_turn_is_over() {
		let background = Source::Reports { root: Some(State::Working), children: shell() };
		let mut live = LiveStatus::new(TerminalStatus::Working);
		live.update(background.clone(), Evidence { tree: Background::Work, busy: true }, None);
		assert!(!live.chat_ready(), "mid-turn");
		for (tree, status) in [
			(Background::Work, TerminalStatus::AwaitingProcess),
			(Background::Server, TerminalStatus::WaitingInput),
			(Background::Stale, TerminalStatus::WaitingInput),
			(Background::None, TerminalStatus::WaitingInput),
		] {
			live.update(background.clone(), Evidence { tree, busy: false }, None);
			assert_eq!(live.status, status);
			assert!(live.chat_ready(), "{tree:?}");
		}
		// A request over the same child is a request, not a prompt.
		let asks = Source::Reports {
			root: Some(State::Blocked(Attention::Permission)),
			children: shell(),
		};
		live.update(asks, Evidence { tree: Background::Work, busy: false }, None);
		assert!(!live.chat_ready());
	}

	/// The server and the title both read `waiting_input` with no signal, so
	/// only readiness tells the renderer that one of them takes a prompt.
	#[test]
	fn readiness_alone_is_a_change_worth_an_event() {
		let mut live = LiveStatus::new(TerminalStatus::WaitingInput);
		let background = Source::Reports { root: Some(State::Working), children: shell() };
		let quiet = Evidence { tree: Background::Server, busy: false };
		assert!(live.update(background.clone(), quiet, None));
		assert_eq!(
			(live.status, live.source.attention(), live.source.signal()),
			(TerminalStatus::WaitingInput, None, None)
		);
		assert!(!live.update(background, quiet, None));
	}

	#[test]
	fn an_unknown_agent_is_refused_not_defaulted() {
		let (mgr, _data, _exit) = make_manager();
		let mut o = opts(80, 24);
		o.agent = Some("gemini".into());
		let err = mgr.spawn_with_argv(o, Some(vec!["/bin/true".into()])).expect_err("refused");
		assert!(err.to_string().contains("unknown agent"), "{err}");
	}

	#[test]
	#[cfg(unix)]
	fn a_codex_child_gets_no_claude_variables_and_an_ambient_codex_home_is_unset() {
		// F30 § "Spawn": the variable is the agent's. Under the ambient
		// directory it is removed, exactly as `CLAUDE_CONFIG_DIR` is for Claude;
		// and Codex gets neither the IDE bridge port nor Claude's directory.
		let tmp = tempfile::TempDir::new().unwrap();
		let out = tmp.path().join("env.txt");
		let (mgr, _data, exit) = make_manager();
		let mut o = opts(80, 24);
		o.agent = Some("codex".into());
		o.cwd = Some(tmp.path().to_string_lossy().to_string());
		let script = format!(
			"printf 'CODEX[%s] CLAUDE[%s] SSE[%s]' \"${{CODEX_HOME:-}}\" \"${{CLAUDE_CONFIG_DIR:-}}\" \"${{CLAUDE_CODE_SSE_PORT:-}}\" > {}",
			out.display()
		);
		// Claude's directory is cleared first: factorai does not add one to a
		// Codex child, but a suite run from inside a session already has one to
		// inherit. The port is set, because that one is stripped.
		let codex_home = mgr.codex_dir.to_string_lossy().to_string();
		let env = EnvGuard::set(&[
			("CODEX_HOME", Some(&codex_home)),
			("CLAUDE_CONFIG_DIR", None),
			("CLAUDE_CODE_SSE_PORT", Some("1")),
		]);
		let _id = mgr
			.spawn_with_argv(o, Some(vec!["/bin/sh".into(), "-c".into(), script]))
			.expect("spawn");
		drop(env);
		let started = std::time::Instant::now();
		while exit.lock().unwrap().is_empty() && started.elapsed() < Duration::from_secs(5) {
			std::thread::sleep(Duration::from_millis(20));
		}
		let seen = std::fs::read_to_string(&out).expect("the child wrote its environment");
		assert_eq!(seen, "CODEX[] CLAUDE[] SSE[]");
	}

	#[test]
	fn the_agent_tool_server_is_registered_by_name_in_argv() {
		// **The whole point of the flag** (ADR-0029): the CLI hardcodes the IDE
		// bridge's server key to `ide` and shows the model two of its tools, so
		// factorai's own tools have to arrive under a name of their own. If this
		// argument stops being passed, every tool in `agent_tools` becomes
		// invisible to the agent while every unit test in it still passes.
		let tmp = tempfile::TempDir::new().unwrap();
		let (mut mgr, _data, _exit) = make_manager();
		mgr.set_binary(PathBuf::from("/bin/echo"));
		let o = opts(80, 24);
		let tools = AgentToolsServer::start(Arc::new(|_| Box::pin(async { None }))).expect("bind");

		let argv = mgr
			.argv_for(
				claude_desc(),
				&o.session_id,
				o.initial_prompt.as_deref(),
				tmp.path(),
				Path::new(NO_STORE),
				Some(&tools),
			)
			.expect("argv");
		let at = argv.iter().position(|a| a == "--mcp-config").expect("--mcp-config is passed");
		let config: serde_json::Value = serde_json::from_str(&argv[at + 1]).expect("valid json");
		let server = &config["mcpServers"][crate::services::agent_tools::SERVER_NAME];

		assert_ne!(
			crate::services::agent_tools::SERVER_NAME,
			"ide",
			"a server named `ide` is the one the CLI caps at two tools"
		);
		assert_eq!(server["type"], "http", "ws-ide is refused from --mcp-config");
		assert!(
			server["url"].as_str().unwrap().starts_with("http://127.0.0.1:"),
			"loopback only: {server}"
		);
		assert_eq!(
			server["headers"]["Authorization"],
			format!("Bearer {}", tools.token()),
			"the session's own token, not a shared one"
		);
		// **Merging, never replacing.** `--strict-mcp-config` would drop every
		// MCP server the user configured for themselves.
		assert!(!argv.iter().any(|a| a == "--strict-mcp-config"), "{argv:?}");
	}

	#[test]
	fn windows_dot_worktree_resumes_the_recorded_conversation() {
		let store = tempfile::tempdir().expect("store");
		let transcript = store.path().join("projects/C--repo--claude-worktrees-hotfix");
		std::fs::create_dir_all(&transcript).expect("worktree");
		std::fs::write(transcript.join("test.jsonl"), "{}\n").expect("transcript");
		assert_eq!(
			session_flag(store.path(), Path::new(r"\\?\C:\repo\.claude\worktrees\hotfix"), "test"),
			"--resume"
		);
	}

	#[test]
	fn session_flag_claims_an_id_with_no_transcript() {
		let tmp = tempfile::TempDir::new().unwrap();
		// Nothing on disk: this session does not exist yet, so the id is ours to
		// claim. `--resume` here would fail with "no conversation found". This is
		// also the shape of a folder Claude has never run in — no store directory
		// exists for it at all, and the probe still answers correctly.
		assert_eq!(
			session_flag(
				tmp.path(),
				Path::new("/tmp/proj"),
				"11111111-2222-3333-4444-555555555555"
			),
			"--session-id"
		);
	}

	#[test]
	fn session_flag_resumes_an_id_with_a_transcript() {
		let tmp = tempfile::TempDir::new().unwrap();
		let sid = "11111111-2222-3333-4444-555555555555";
		write_transcript(tmp.path(), "/tmp/proj", sid);
		// Claude rejects `--session-id` on an id it already knows ("already in
		// use"), so an existing transcript must flip us to `--resume`. This is
		// the case that makes Restart correct after the first message.
		assert_eq!(session_flag(tmp.path(), Path::new("/tmp/proj"), sid), "--resume");
	}

	#[test]
	fn session_flag_is_scoped_per_folder() {
		let tmp = tempfile::TempDir::new().unwrap();
		let sid = "11111111-2222-3333-4444-555555555555";
		write_transcript(tmp.path(), "/tmp/other", sid);
		// Same session id, different folder — not our transcript.
		assert_eq!(session_flag(tmp.path(), Path::new("/tmp/proj"), sid), "--session-id");
	}

	#[test]
	fn next_session_id_mints_a_fresh_uuid_when_nothing_is_live() {
		let tmp = tempfile::TempDir::new().unwrap();
		let (mgr, _d, _e) = make_manager_in(tmp.path().to_path_buf());
		let a = mgr.next_session_id("proj", Path::new("/tmp/proj"), None).unwrap();
		let b = mgr.next_session_id("proj", Path::new("/tmp/proj"), None).unwrap();
		assert_ne!(a, b, "each call with nothing to reuse is a new session");
		assert_eq!(a.len(), 36, "expected a uuid, got {a}");
	}

	#[test]
	#[cfg(unix)]
	fn next_session_id_reuses_a_live_session_with_no_transcript() {
		let tmp = tempfile::TempDir::new().unwrap();
		let (mgr, _d, _e) = make_manager_in(tmp.path().to_path_buf());
		let mut o = opts(80, 24);
		o.project_id = "proj".into();
		let session = o.session_id.clone();
		mgr.spawn_with_argv(o, Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]))
			.unwrap();

		// Live, never messaged → the click lands on it rather than a second claude.
		assert_eq!(mgr.next_session_id("proj", Path::new("/tmp/proj"), None).unwrap(), session);
		// A different project must not borrow it.
		assert_ne!(
			mgr.next_session_id("elsewhere", Path::new("/tmp/elsewhere"), None).unwrap(),
			session
		);
		mgr.kill_all();
	}

	/// A running session keeps the profile it started under (F25), so it is
	/// probed there: the project's current assignment names a store this
	/// session's transcript was never written to.
	#[test]
	#[cfg(unix)]
	fn next_session_id_probes_a_session_under_the_store_it_was_spawned_in() {
		let spawned_in = tempfile::TempDir::new().unwrap();
		let reassigned = tempfile::TempDir::new().unwrap();
		let assignment: Arc<StdMutex<Option<PathBuf>>> = Arc::new(StdMutex::new(None));
		let (mgr, _d, _e) = make_manager_in(spawned_in.path().to_path_buf());
		let mgr = mgr.with_profile_dir({
			let assignment = assignment.clone();
			Arc::new(move |_, _, _| assignment.lock().unwrap().clone())
		});
		let mut o = opts(80, 24);
		o.project_id = "proj".into();
		let session = o.session_id.clone();
		write_transcript(spawned_in.path(), "/tmp/proj", &session);
		mgr.spawn_with_argv(o, Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]))
			.unwrap();

		*assignment.lock().unwrap() = Some(reassigned.path().to_path_buf());
		assert_ne!(mgr.next_session_id("proj", Path::new("/tmp/proj"), None).unwrap(), session);
		mgr.kill_all();
	}

	#[test]
	#[cfg(unix)]
	fn next_session_id_skips_a_live_session_that_has_been_messaged() {
		let tmp = tempfile::TempDir::new().unwrap();
		let (mgr, _d, _e) = make_manager_in(tmp.path().to_path_buf());
		let mut o = opts(80, 24);
		o.project_id = "proj".into();
		let session = o.session_id.clone();
		write_transcript(tmp.path(), "/tmp/proj", &session);
		mgr.spawn_with_argv(o, Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]))
			.unwrap();

		// It has real content, so "new session" must not hijack it.
		assert_ne!(mgr.next_session_id("proj", Path::new("/tmp/proj"), None).unwrap(), session);
		mgr.kill_all();
	}

	fn install_opts(agent: &str) -> InstallOpts {
		InstallOpts {
			terminal_id: Uuid::new_v4().to_string(),
			agent: agent.into(),
			cols: 80,
			rows: 24,
		}
	}

	/// Run a command as an installer and wait for its exit.
	fn install(command: &str) -> (String, TerminalExitEvent) {
		let (mgr, data, exit) = make_manager();
		let id = mgr.run_installer(install_opts(agents::CODEX), command).expect("spawn");
		let deadline = Instant::now() + Duration::from_secs(30);
		let ended = loop {
			if let Some(e) = exit.lock().unwrap().iter().find(|e| e.id == id) {
				break e.clone();
			}
			assert!(Instant::now() < deadline, "the installer did not exit");
			std::thread::sleep(Duration::from_millis(20));
		};
		let output = data
			.lock()
			.unwrap()
			.iter()
			.flat_map(|e| B64.decode(&e.bytes_b64).expect("base64"))
			.collect::<Vec<u8>>();
		(String::from_utf8_lossy(&output).into_owned(), ended)
	}

	#[test]
	#[cfg(unix)]
	fn an_installer_streams_what_it_prints_and_reports_how_it_ended() {
		let (output, exit) = install("echo 'echo from the script; exit 3' | sh");
		assert!(output.contains("from the script"), "{output:?}");
		assert_eq!((exit.code, exit.killed), (Some(3), false));
	}

	/// No network: the download fails, and the shell after it has nothing to run,
	/// which is a success of its own.
	#[test]
	#[cfg(unix)]
	fn a_download_that_fails_fails_the_install() {
		let (_, exit) = install("(echo 'could not resolve host' >&2; exit 6) | sh");
		assert_eq!(exit.code, Some(6));
	}

	#[test]
	#[cfg(windows)]
	fn windows_installers_stream_and_a_failed_download_fails_them() {
		let (output, exit) = install("'Write-Host from the script; exit 3' | iex");
		assert!(output.contains("from the script"), "{output:?}");
		assert_eq!(exit.code, Some(3));
		// Port 9 on this machine: refused at once, and no name to look up.
		let (_, exit) = install("irm http://127.0.0.1:9/install.ps1 | iex");
		assert!(exit.code.is_some_and(|code| code != 0), "{exit:?}");
	}

	/// Both ways one is ended: the dialog's Cancel, and quitting.
	#[test]
	#[cfg(unix)]
	fn ending_an_installer_ends_what_it_started_even_what_ignores_a_hangup() {
		use crate::services::ide::lockfile::pid_is_alive;
		// An updater is itself the first process of its run (ADR-0129).
		for (quit, first) in [(false, false), (true, false), (false, true), (true, true)] {
			let dir = tempfile::tempdir().unwrap();
			let file = dir.path().join("pid");
			let (mgr, _data, exit) = make_manager();
			let script = format!(
				"trap \"\" HUP TERM; echo $$ > {}; while :; do sleep 1; done",
				file.display()
			);
			let command = if first { script } else { format!("echo | sh -c '{script}'") };
			let id = mgr.run_installer(install_opts(agents::CLAUDE), &command).expect("spawn");
			let deadline = Instant::now() + Duration::from_secs(10);
			let descendant: u32 = loop {
				if let Some(pid) =
					std::fs::read_to_string(&file).ok().and_then(|s| s.trim().parse().ok())
				{
					break pid;
				}
				assert!(Instant::now() < deadline, "the script did not start");
				std::thread::sleep(Duration::from_millis(20));
			};
			if quit {
				mgr.kill_all();
			} else {
				mgr.kill(&id).expect("cancel");
			}
			let deadline = Instant::now() + Duration::from_secs(5);
			while pid_is_alive(descendant) || exit.lock().unwrap().is_empty() {
				assert!(Instant::now() < deadline, "the script outlived the installer");
				std::thread::sleep(Duration::from_millis(20));
			}
			assert!(exit.lock().unwrap()[0].killed);
		}
	}

	#[test]
	#[cfg(unix)]
	fn an_installer_is_no_session_and_no_projects_shell() {
		let (mgr, _data, _exit) = make_manager();
		mgr.run_installer(install_opts(agents::CODEX), "sleep 30").expect("spawn");
		let listed = mgr.list().pop().expect("listed for a renderer that reloads");
		assert_eq!(listed.kind, TerminalKind::Installer);
		assert_eq!(listed.client_key.as_deref(), Some("install:codex"));
		assert_eq!((listed.session_id, listed.agent), (None, None));
		assert!(mgr.live_session_ids().is_empty());
		assert_eq!(mgr.working_count(), 0);
		mgr.kill_shells_for_project("");
		mgr.reap_shells_with_missing_cwd();
		assert!(!mgr.terminals.iter().any(|t| t.killed.load(Ordering::Relaxed)));
		mgr.kill_all();
	}

	/// The project's default profile is an identity to run an agent under, not
	/// where to install one.
	#[test]
	#[cfg(unix)]
	fn an_installer_runs_in_factorais_own_environment() {
		let (mgr, data, exit) = make_manager();
		let mgr = mgr.with_profile_dir(Arc::new(|_, _, _| Some(PathBuf::from("/tmp/a-profile"))));
		mgr.run_installer(install_opts(agents::CODEX), "echo \"[$CLAUDE_CONFIG_DIR$CODEX_HOME]\"")
			.expect("spawn");
		let deadline = Instant::now() + Duration::from_secs(10);
		while exit.lock().unwrap().is_empty() {
			assert!(Instant::now() < deadline);
			std::thread::sleep(Duration::from_millis(20));
		}
		let seen: Vec<u8> = data
			.lock()
			.unwrap()
			.iter()
			.flat_map(|e| B64.decode(&e.bytes_b64).expect("base64"))
			.collect();
		let seen = String::from_utf8_lossy(&seen);
		assert!(!seen.contains("a-profile"), "{seen}");
	}

	/// Codex finds its own install only in the home it is given. The second store is the
	/// one factorai was itself started with, which a session gets by leaving it out.
	#[test]
	#[cfg(unix)]
	fn an_updater_runs_under_the_store_it_was_given() {
		let tmp = tempfile::tempdir().unwrap();
		let (codex, claude) = (tmp.path().join("codex"), tmp.path().join("claude"));
		for (agent, store) in [(codex_desc(), codex), (claude_desc(), claude.clone())] {
			let (mgr, data, exit) = make_manager_in(claude.clone());
			let print = format!(
				"echo \"[${}]\" \"asks nothing: $CODEX_NON_INTERACTIVE\"; sleep 0.3",
				agent.config_dir_env
			);
			let update = Update {
				agent,
				argv: ["/bin/sh", "-c", &print].map(String::from).into(),
				config_dir: store.clone(),
				restarts_server: false,
			};
			mgr.spawn_updater(install_opts(agent.id), update).expect("spawn");
			let listed = mgr.list().pop().expect("listed for a renderer that reloads");
			assert_eq!(listed.kind, TerminalKind::Installer);
			assert_eq!(listed.client_key, Some(format!("update:{}", agent.id)));
			let deadline = Instant::now() + Duration::from_secs(10);
			while exit.lock().unwrap().is_empty() {
				assert!(Instant::now() < deadline);
				std::thread::sleep(Duration::from_millis(20));
			}
			let seen: Vec<u8> = data
				.lock()
				.unwrap()
				.iter()
				.flat_map(|e| B64.decode(&e.bytes_b64).expect("base64"))
				.collect();
			let seen = String::from_utf8_lossy(&seen);
			assert!(seen.contains(&format!("[{}]", store.display())), "{}: {seen}", agent.id);
			assert!(seen.contains("asks nothing: 1"), "{}: {seen}", agent.id);
		}
	}

	#[test]
	fn an_unknown_agent_has_no_installer() {
		let (mgr, _data, _exit) = make_manager();
		let refused = mgr.spawn_installer(install_opts("gemini"));
		assert!(matches!(refused, Err(AppError::InvalidInput(_))));
	}

	#[test]
	#[cfg(unix)]
	fn kill_all_drops_every_terminal() {
		let (mgr, _data, _exit) = make_manager();
		for _ in 0..3 {
			mgr.spawn_with_argv(
				opts(80, 24),
				Some(vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()]),
			)
			.unwrap();
		}
		assert_eq!(mgr.live_count(), 3);
		mgr.kill_all();
		// kill_all sleeps 500ms internally before removing; live_count is 0 after.
		assert_eq!(mgr.live_count(), 0);
	}

	/// The resync path (F20), which exists for a renderer that reloaded: it
	/// threw its state away while every bridge carried on.
	///
	/// Driven through a real spawn and a real client, because the thing that
	/// could break is the iteration — a bridge that is attached but not reported
	/// leaves the header saying Claude has gone from a session it is driving,
	/// and nothing else would notice.
	#[test]
	#[cfg(unix)]
	fn resync_re_announces_a_bridge_that_has_a_client_on_it() {
		use tungstenite::client::IntoClientRequest;

		let claude_dir = tempfile::tempdir().unwrap();
		let (mut mgr, _data, _exit) = make_manager_in(claude_dir.path().to_path_buf());

		let seen: Arc<StdMutex<Vec<IdeStatusEvent>>> = Arc::new(StdMutex::new(Vec::new()));
		let sink = seen.clone();
		mgr.set_ide_status_cb(Arc::new(move |e| sink.lock().unwrap().push(e)));

		// `sleep` rather than `echo`: the PTY has to outlive the assertions, or
		// the handle — and the bridge with it — is gone before we look.
		mgr.spawn_with_argv(
			opts(80, 24),
			Some(vec!["/bin/sh".into(), "-c".into(), "sleep 5".into()]),
		)
		.expect("spawn");

		// The port is in the lockfile, which is the only place production reads
		// it from either.
		let dir = crate::services::ide::lockfile::dir(claude_dir.path());
		let entry = std::fs::read_dir(&dir)
			.expect("the bridge wrote its handle")
			.flatten()
			.next()
			.expect("exactly one lockfile");
		let port: u16 = entry
			.path()
			.file_stem()
			.unwrap()
			.to_string_lossy()
			.parse()
			.expect("the filename is the port");
		let lock = crate::services::ide::lockfile::read(&entry.path()).unwrap();

		// Nothing attached yet: resync must say so rather than say nothing.
		mgr.resync_ide_status();
		{
			let events = seen.lock().unwrap();
			assert_eq!(events.len(), 1);
			assert!(!events[0].connected, "no client has connected yet");
		}
		seen.lock().unwrap().clear();

		let mut request = format!("ws://127.0.0.1:{port}").into_client_request().unwrap();
		request
			.headers_mut()
			.insert("x-claude-code-ide-authorization", lock.auth_token.parse().unwrap());
		let (_ws, _) = tungstenite::connect(request).expect("a client attaches");

		// The attach edge is asynchronous, so wait for it rather than racing it.
		for _ in 0..100 {
			if seen.lock().unwrap().iter().any(|e| e.connected) {
				break;
			}
			std::thread::sleep(Duration::from_millis(20));
		}
		seen.lock().unwrap().clear();

		mgr.resync_ide_status();

		let events = seen.lock().unwrap();
		assert_eq!(events.len(), 1, "one announcement per bridge");
		assert!(events[0].connected, "a bridge with a client on it must say so");
		assert_eq!(events[0].session_id, opts(80, 24).session_id);
	}
}
