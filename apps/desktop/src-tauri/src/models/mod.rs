use serde::{Deserialize, Serialize};

/// A folder in the workspace. Mirrors `@factorai/types` `Project`.
///
/// `real_path` is not optional: a project *is* a folder, so it always has one.
/// That was not true of the old model, where a project was a directory in
/// Claude's store whose folder we might never have identified.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
	/// uuid v4. Not derived from the path — see migration 0004.
	pub id: String,
	pub real_path: String,
	pub display_name: String,
	/// Aggregated over the sessions of every agent directory linked to this
	/// folder. Computed per query rather than stored: the numbers change
	/// whenever the indexer runs, and a stale count is worse than a join.
	pub last_session_at: Option<i64>,
	pub session_count: i64,
	/// The folder is gone from disk. Set by the scan, not computed per
	/// `list_projects` — that query is polled every 2s (F1).
	pub missing: bool,
	/// Which Claude profile this project's **new** sessions run as (F25 slice 3).
	/// `None` means the agent's default, which is what no `project_profiles` row
	/// means — so an install that has never assigned anything writes no rows.
	///
	/// Carried on the project rather than fetched separately because the right
	/// click menu that changes it is drawn from this list, which the sidebar
	/// already polls.
	pub profile_id: Option<String>,
	/// That profile's name, for the menu and the header. `None` alongside a
	/// `None` id.
	pub profile_name: Option<String>,
	/// The tracker this project chose (F34). `None` means the app's default,
	/// which is what no row means.
	pub tracker: Option<TrackerChoice>,
}

/// One row of the sidebar's tree (F1, ADR-0025). Mirrors `@factorai/types`
/// `SidebarRow`.
///
/// **The order is the array's order**, and a group's contents are the array
/// order of `children` — neither carries its ordinal across the boundary.
/// `sidebar_rows.sort_order` is sparse by design (`MIN(sort_order) - 1` puts a
/// new row on top without renumbering), so an ordinal the renderer could see
/// would be a number it must not do arithmetic with. What the renderer sends
/// back is ids in order, and `reorder_sidebar` assigns the numbers.
///
/// A tagged union on the TS side: `{ kind: 'project', … }` / `{ kind: 'group',
/// … }`, the same discriminated shape `AppError` uses.
///
/// **`rename_all_fields` is not optional, and its absence is invisible.** On an
/// enum, `rename_all` renames the *variants* — it does nothing to the fields
/// inside them, so this type shipped emitting `row_id` while `@factorai/types`
/// declared `rowId`. Nothing caught it: `tsc` cannot see across the boundary, and
/// the smoke tests fabricate camelCase in `mockInvoke` rather than going through
/// serde. What it cost was every write command silently addressing `undefined` —
/// see `tests/wire_shape.rs`, which now pins the emitted JSON.
///
/// Note how the drift was *asymmetric*, which is what made it hard to see:
/// [`SidebarChild`] is a struct, where `rename_all` does apply to fields, so a
/// group's children arrived correctly while the rows holding them did not.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SidebarRow {
	/// A project sitting at the top level.
	Project {
		/// The row's own id, not the project's. Durable, and what
		/// `reorder_sidebar` is addressed by.
		row_id: String,
		project: Project,
	},
	/// A group, and the projects filed into it.
	Group {
		row_id: String,
		name: String,
		/// Possibly empty — a group you made and have not filled yet is a
		/// container you made on purpose (F1).
		children: Vec<SidebarChild>,
	},
}

/// A project inside a group. Its own type rather than a reused [`SidebarRow`]
/// because a group cannot contain a group — the schema's
/// `CHECK (kind = 'project' OR parent_id IS NULL)` says so, and this makes the
/// same statement in the type the renderer reads.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarChild {
	pub row_id: String,
	pub project: Project,
}

/// One folder an agent has worked in that isn't in the workspace yet — a row in
/// the "Import from Claude Code" list (F1).
///
/// Built from `read_dir` and `stat` alone, so the dialog opens instantly no
/// matter how much history the store holds. Nothing here is indexed until you
/// import it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
	/// Which agent's store this came from. `'claude'` today.
	pub agent: String,
	/// The agent's own directory name — the stable key for the row.
	pub key: String,
	pub real_path: String,
	pub display_name: String,
	pub session_count: i64,
	pub last_activity_at: Option<i64>,
	/// The folder is gone from disk. Still importable — every transcript is
	/// still there and only *starting* a session is impossible (F1).
	pub missing: bool,
	/// Already in the workspace. The row renders checked and disabled rather
	/// than being hidden, so the list answers "is this one already in?".
	pub already_open: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadSession {
	pub session_id: String,
	pub project_id: String,
	pub activity_at: i64,
	pub activity_turn: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
	pub id: String,
	pub project_id: String,
	pub title: String,
	pub created_at: i64,
	pub updated_at: i64,
	pub turn_count: i64,
	pub cwd: Option<String>,
	/// Set when this is a sub-agent transcript (`<session>/subagents/agent-*`):
	/// the id of the session that spawned it. Such sessions are readable
	/// read-only and can never be resumed — `claude --resume` looks for a
	/// top-level transcript, which an agent id has none of.
	pub subagent_of: Option<String>,
	/// The checkout of the project's repository this session is working in, as
	/// last signalled through the IDE bridge (F21). `None` for the ordinary
	/// case — no signal, so the checkout is derived from `cwd` instead.
	///
	/// **A record, not a guarantee**: the path can have been removed since, so
	/// the renderer validates it against `git_worktrees` and falls back.
	pub worktree: Option<String>,
	/// The **last** `cwd` the transcript records, where `cwd` is the first (F21).
	///
	/// This is how the panel notices an agent that moved into a worktree without
	/// saying so. Only ever read through containment against the repository's
	/// checkouts, which is what makes the churn between the two harmless — see
	/// migration 0008.
	pub last_cwd: Option<String>,
	/// The recent **absolute** paths this session's tools named, oldest first
	/// (F21, migration 0010).
	///
	/// The signal for an agent that drives another checkout by absolute path and
	/// so never moves its cwd at all. Read through the same containment as the two
	/// cwds, and — unlike them — only believed where it lands in a *linked*
	/// checkout: the renderer takes the most recent entry that does and ignores
	/// the rest, which is what makes a harvest loose enough to include shell
	/// commands safe. F21 § "Which checkout a session is showing" has why.
	pub touched_paths: Vec<String>,
	/// The routine that started this session, when one did (F22).
	///
	/// `routine_id` outlives the routine — `session_routines.routine_id` is
	/// `ON DELETE SET NULL`, so a deleted routine leaves the session marked with
	/// a name of `None` rather than pretending a human started it.
	pub routine_id: Option<String>,
	/// That routine's name, for the origin icon's tooltip. `None` when the
	/// routine has been deleted since.
	pub routine_name: Option<String>,
	/// When the routine started this session — `session_routines.created_at`,
	/// written at spawn.
	///
	/// **The durable half of the label.** A routine's session is shown as its
	/// routine plus the moment it ran, and until Claude writes a transcript the
	/// only copy of that moment is in the renderer's memory. This is what keeps
	/// it once the session has a title of its own, and across a reload.
	pub routine_started_at: Option<i64>,
	/// The profile this session **is running or ran under** (F25 slice 3) — the
	/// one whose store holds its transcript, which is what a resume has to use.
	///
	/// `None` for a session the scan has not seen yet: there is no transcript, so
	/// there is nothing to have been written anywhere, and a spawn falls through
	/// to the project's assignment.
	pub profile_name: Option<String>,
	/// Which agent wrote this transcript — the profile's agent (F30). What the
	/// session header's mark reads for a session that is not live.
	pub agent: String,
	/// Whether the user pinned this session to the top of its project's list
	/// (F2, migration 0015).
	///
	/// **This session's own pin, not its group's.** A sub-agent sorts with the
	/// session that spawned it and cannot be pinned itself, so this is always
	/// `false` on a sub-agent row even while it travels above unpinned sessions
	/// because its parent is pinned.
	pub pinned: bool,
}

/// One full-text search result. Mirrors `@factorai/types` `SearchHit`.
/// Identifies a *session* (no per-event position — the FTS index stores none).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
	pub session_id: String,
	pub project_id: String,
	/// Workspace display name and folder of the project the hit belongs to,
	/// JOINed alongside the title. The path travels because the renderer's
	/// project icon hashes its hue from it.
	pub project_name: String,
	pub project_path: String,
	pub title: String,
	pub role: String,
	pub snippet: String,
	/// Which agent wrote the session (F30): the profile's agent, for the mark
	/// beside the title.
	pub agent: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPage {
	pub id: String,
	pub events: Vec<SessionEvent>,
	pub offset: usize,
	pub limit: usize,
	pub total: usize,
}

/// Tolerant JSONL event shape. See specs/02-data-model.md § "Session JSONL
/// format". `extra` captures any fields we don't model so the renderer can
/// still display them.
///
/// Only `event_type` is required. Real Claude session files include meta
/// events (`mode`, `permission-mode`, `ai-title`, `file-history-snapshot`,
/// …) that have none of the conversational fields below — we tolerate
/// them rather than treat them as malformed.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionEvent {
	#[serde(rename = "type")]
	pub event_type: String,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub uuid: Option<String>,
	#[serde(rename = "parentUuid", default, skip_serializing_if = "Option::is_none")]
	pub parent_uuid: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub timestamp: Option<String>,
	#[serde(rename = "sessionId", default, skip_serializing_if = "Option::is_none")]
	pub session_id: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub cwd: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub version: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub message: Option<SessionMessage>,
	#[serde(flatten)]
	pub extra: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionMessage {
	pub role: String,
	pub content: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexerProgress {
	pub processed: u32,
	pub total: u32,
	pub phase: IndexerPhase,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IndexerPhase {
	Scanning,
	Parsing,
	Idle,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionsChanged {
	pub project_id: String,
	pub session_ids: Vec<String>,
	/// One of them names an issue it did not name before (F34).
	pub issues: bool,
	/// One of them has a linked pull request it did not have before (F33).
	pub pull_requests: bool,
}

/// One entry in a project directory listing. Mirrors `@factorai/types`
/// `DirEntry`. See specs/05-features.md F12.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
	pub name: String,
	/// Absolute path on disk — the renderer passes it straight back to
	/// `list_dir` when expanding, so it never has to join paths itself.
	pub path: String,
	/// True for directories and for symlinks that resolve to one.
	pub is_dir: bool,
	pub is_symlink: bool,
	/// A symlink whose target resolves outside the project root (or can't be
	/// resolved at all). The tree shows it but refuses to expand it.
	pub symlink_outside_root: bool,
	/// Bytes for files, 0 for directories.
	pub size: u64,
	/// Epoch milliseconds, `None` if the platform or filesystem won't say.
	pub modified_at: Option<i64>,
	/// Git would ignore this path. The tree dims it. Always false outside a
	/// repository, or when the repository can't be opened — an undecorated
	/// listing is still a correct listing (F12).
	pub ignored: bool,
}

/// One directory's worth of entries. `total` counts what we found before the
/// entry cap, so the UI can report how many rows it isn't showing.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
	pub entries: Vec<DirEntry>,
	pub total: usize,
	pub truncated: bool,
}

/// What a path on disk turns out to be, for the terminal's link provider (F19).
///
/// Three states and no error case on purpose. The only question the caller has
/// is "can I usefully open this", and there is nothing it would do differently
/// with a *reason* — a broken symlink, a permission error and a path that was
/// never there all mean the same thing to a link that therefore isn't one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PathKind {
	File,
	Directory,
	/// Absent, unreadable, or neither a file nor a directory.
	Missing,
}

/// A file's contents for the viewer. Mirrors `@factorai/types` `FileContents`.
/// See specs/05-features.md F7.
///
/// No `mime` field: the viewer resolves a language from the extension using
/// Monaco's own language registry (ADR-0007), so a mime guess would be a
/// second, worse source of the same answer.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContents {
	pub path: String,
	/// Empty when `is_binary`, or cut at the cap when `truncated`.
	pub contents: String,
	/// True size on disk, whatever we actually returned.
	pub size: u64,
	/// A null byte turned up in the first 8KB.
	pub is_binary: bool,
	/// The file is longer than the requested cap.
	pub truncated: bool,
	/// Lines in `contents` (0 for empty or binary).
	pub line_count: usize,
	/// The bytes did not decode as UTF-8 and `contents` carries U+FFFD where
	/// they were (F26). The read is still worth showing — a latin-1 source file
	/// is readable — but writing this string back would destroy the original
	/// bytes, so the viewer opens a lossy file read-only.
	pub lossy: bool,
	/// `contents` is a SOPS-encrypted file (F27), decided from the metadata
	/// block in the bytes themselves and never from the filename — see
	/// [`crate::services::sops::is_encrypted`].
	///
	/// Ciphertext is readable and never writable: an edit invalidates the MAC,
	/// so this is the fifth read-only reason in the viewer's footer. The way to
	/// change one is Decrypt, edit the plaintext, and encrypt on save.
	pub sops_encrypted: bool,
}

/// What the viewer needs to know about `sops` before it offers to use it.
///
/// Shaped like [`crate::services::agent_cli::ClaudeCliStatus`] and for the
/// same reason: "the binary resolved" and "the binary answered `--version`" are
/// different facts, and folding the second into the first lets a version probe
/// veto an install that works. The extra field here is [`Self::too_old`],
/// because unlike `claude` there is a floor below which the subcommands we call
/// do not exist.
///
/// Mirrors `@factorai/types` `SopsStatus`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SopsStatus {
	/// A `sops` we could run, new enough to have the subcommands we call. The
	/// one question the footer's control asks.
	pub usable: bool,
	/// Where it was found, for the message when it is not usable.
	pub binary_path: Option<String>,
	/// `3.13.1`, from `sops --version`. `None` for a binary that did not answer
	/// — a wrapper script, a broken install — which is a real state and not the
	/// same as absent.
	pub version: Option<String>,
	/// Found, answered, and older than [`MIN_VERSION`].
	pub too_old: bool,
}

/// What the viewer needs to choose the AWS profile a SOPS file is decrypted
/// with (F27 § "Choosing the AWS profile"). Only produced for a file whose
/// metadata names an AWS KMS key; any other file has no picker at all.
///
/// Mirrors `@factorai/types` `SopsAwsContext`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SopsAwsContext {
	/// Every profile in the shared config and credentials files, by name.
	pub profiles: Vec<AwsProfile>,
	/// The accounts the file's KMS keys live in, read out of their ARNs.
	pub account_ids: Vec<String>,
	/// A profile signing in to the file's account, when one does: the
	/// environment's own `AWS_PROFILE` if it is one of them, else the first by
	/// name.
	pub suggested: Option<String>,
	/// A non-empty `aws_profile` in the file's own metadata. `sops` uses it
	/// whatever the environment says, so the picker shows it and is locked.
	pub file_profile: Option<String>,
	/// `AWS_PROFILE` in the app's environment, when it has one.
	pub env_profile: Option<String>,
}

/// One named profile from `~/.aws/config` or `~/.aws/credentials`. A name and
/// an account, never a credential.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AwsProfile {
	pub name: String,
	/// From `sso_account_id`, `aws_account_id` or a `role_arn`, when the
	/// profile names one. What the suggestion matches against.
	pub account_id: Option<String>,
}

/// One image, ready for an `<img src>` (F7).
///
/// Separate from [`FileContents`] rather than a field on it. `FileContents` is
/// shared with `git_blob`, and its `contents` is text the viewer puts into
/// Monaco; base64 image bytes are neither. Keeping them apart also keeps the
/// cost apart — nothing pays for an image encode unless it asked for an image.
///
/// This one *does* carry a `mime`, unlike `FileContents`, and for the opposite
/// reason: there is no language registry to defer to, `<img>` needs the type in
/// the data URI, and we know it exactly because we read the magic bytes.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageContents {
	pub path: String,
	/// Sniffed from the file's own bytes, never from its extension.
	pub mime: String,
	/// Standard base64 of the whole file, for a `data:` URL.
	pub base64: String,
	/// True size on disk, in bytes.
	pub size: u64,
}

/// One PDF's bytes, for pdf.js to parse in the renderer (F7).
///
/// Shaped like [`ImageContents`] minus the `mime`: there is exactly one type
/// this can be, because `read_pdf` refuses anything that isn't `%PDF-`, so a
/// field restating it would be a constant crossing the bridge.
///
/// No page count either. Counting pages means parsing the document, and the
/// renderer is about to do that anyway — pdf.js reports `numPages` from the
/// same bytes. A second, weaker PDF parser in Rust could only ever disagree
/// with it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfContents {
	pub path: String,
	/// Standard base64 of the whole file.
	pub base64: String,
	/// True size on disk, in bytes.
	pub size: u64,
}

/// Which element the renderer mounts for a media file (F7).
///
/// Decided from the extension rather than the bytes, because the bytes often
/// cannot tell: an `.m4a` and an `.mp4` are both `ftyp`, and a `.ogg` and an
/// `.ogv` are both `OggS`. The container sniff answers a different question —
/// *is this media at all* — and the two verdicts are kept apart for that
/// reason.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaKind {
	Video,
	Audio,
}

/// One playable file, and the permission to fetch it (F7, ADR-0057).
///
/// Carries no bytes at all, which is what separates it from [`ImageContents`]
/// and [`PdfContents`]. A video is streamed from the media server in ranges
/// the media element asks for, so the only thing that has to cross the IPC
/// bridge is the verdict — is this media, what is it, how big — plus the
/// canonical path the renderer turns into a URL.
///
/// **The renderer fetches `url`, never `path`.** `path` is the canonical path on
/// disk and is for the things that are about the *file* — the reveal, the open
/// in another app, the tab. `url` is a loopback address naming an opaque id and
/// carrying the run's bearer token, and it is the only way to the bytes.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProbe {
	/// The canonical path on disk. Canonical because the probe resolved it, so
	/// a file reached through a symlink has one identity here.
	pub path: String,
	/// Where the media element fetches this file from (ADR-0057). Filled in by
	/// the command rather than the service: the service decides *whether* this
	/// is media, and the server decides where it lives.
	pub url: String,
	pub kind: MediaKind,
	/// The container's own type where the magic bytes name one, and the type
	/// implied by the extension where they do not. Unlike `ImageContents.mime`
	/// this is not a promise the bytes were recognised — see
	/// `services::files::probe_media` for why an unrecognised container is
	/// still played.
	pub mime: String,
	/// True size on disk, in bytes. There is no cap to compare it against; it
	/// is here for the viewer's footer.
	pub size: u64,
}

/// Which side of git a blob is read from (F13). The worktree isn't here: that
/// side is `read_file`, which already handles caps, binaries and lossy UTF-8.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitRev {
	/// The commit HEAD points at.
	Head,
	/// The staging area.
	Index,
}

/// Which comparison a change row belongs to. A partly-staged file legitimately
/// produces one row in `Staged` and another in `Unstaged`, each with its own
/// line counts — that is the only version where the numbers add up (Q19).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitGroup {
	/// HEAD ↔ index.
	Staged,
	/// Index ↔ worktree.
	Unstaged,
	/// Unmerged path. Diffs HEAD ↔ worktree, markers and all.
	Conflicted,
}

/// What happened to a path, in the group it appears in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitChangeKind {
	Modified,
	Added,
	Deleted,
	Renamed,
	Typechange,
	Untracked,
	Conflicted,
}

/// One row in the Changes tab (F13).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChange {
	/// Absolute path on disk. What the viewer and `git_blob` take.
	pub path: String,
	/// Path relative to the *project* root, so a change above the project reads
	/// `../packages/types/index.ts` and is visibly not yours.
	pub rel_path: String,
	pub group: GitGroup,
	pub kind: GitChangeKind,
	/// Previous path for a rename, relative to the project like `rel_path`.
	pub old_rel_path: Option<String>,
	/// `None` for binary deltas and for files over the stat cap — the row still
	/// exists, it just carries no counts.
	pub additions: Option<usize>,
	pub deletions: Option<usize>,
	pub is_binary: bool,
}

/// The repository's state for one project, or the absence of a repository.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
	/// Absolute path of the repository's working directory, `None` when the
	/// project isn't in a repository at all. That is a success, not an error:
	/// "not versioned" is something the UI renders (F13).
	pub repo_root: Option<String>,
	/// Current branch, or `None` on a detached HEAD / an empty repository.
	pub branch: Option<String>,
	/// Full SHA that HEAD resolves to, `None` on an unborn branch.
	///
	/// Added by F18, and not because the graph needs it — the graph walks HEAD
	/// itself. `branch: None` conflated two states the session header's badge has
	/// to tell apart: a detached HEAD, where there *is* a commit to name, and an
	/// unborn branch, where there isn't. With this the badge shows a short SHA in
	/// the first case and stays quiet in the second.
	pub head: Option<String>,
	pub changes: Vec<GitChange>,
	/// Rows found before the cap, so the UI can say how many it isn't showing.
	pub total: usize,
	pub truncated: bool,
}

// ── Worktrees (F21) ────────────────────────────────────────────────────────

/// One checkout of a repository — the main one or a linked worktree.
///
/// **Every checkout git knows is a row, including the broken ones.** `locked`,
/// `prunable` and `exists: false` are reported rather than filtered, because a
/// session whose cwd is inside a checkout we hid resolves somewhere else with
/// nothing on screen saying why (F21, ADR-0019).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktree {
	/// Absolute path of the checkout's working directory.
	pub path: String,
	/// Git's own name for a linked worktree — the directory under
	/// `.git/worktrees/`. `None` for the main checkout, which has no such entry.
	pub name: Option<String>,
	/// Short branch name at this checkout's HEAD. `None` on a detached HEAD or an
	/// unborn branch, exactly as `GitStatus::branch` is.
	pub branch: Option<String>,
	/// Full SHA this checkout's HEAD resolves to, `None` on an unborn branch.
	pub head: Option<String>,
	/// The repository's main working tree, as opposed to a linked worktree. A
	/// bare repository has none and so contributes no row at all.
	pub is_main: bool,
	/// `git worktree lock` was used on it. Reported, not acted on: we never
	/// write to git (ADR-0009 § 4 of ADR-0019).
	pub locked: bool,
	/// Git considers the entry prunable — usually because its directory is gone.
	pub prunable: bool,
	/// The working directory is on disk. `false` is a checkout you can still see
	/// in the list but cannot be shown, and `set_worktree` refuses it.
	pub exists: bool,
}

// ── The graph (F18) ────────────────────────────────────────────────────────

/// What kind of ref points at a commit, which is what decides its chip.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitRefKind {
	/// `refs/heads/*`.
	LocalBranch,
	/// `refs/remotes/*`, minus each remote's own `HEAD` — that is a symbolic ref
	/// duplicating one we already return, so it is dropped in the service rather
	/// than left for every consumer to know to ignore.
	RemoteBranch,
	/// `refs/tags/*`, peeled through annotated tag objects to a commit.
	Tag,
	/// A detached HEAD. A HEAD that is on a branch sets `is_head` on that branch
	/// instead, so the renderer can fold it into one `HEAD→main` chip.
	Head,
}

/// One ref pointing at a commit in the graph.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRef {
	/// Short name: `main`, `origin/main`, `v0.3.0`.
	pub name: String,
	pub kind: GitRefKind,
	/// HEAD points here. Lets the renderer draw `HEAD→main` as one chip.
	pub is_head: bool,
	/// For a local branch whose upstream is on this same commit, that upstream's
	/// short name — so the renderer can collapse the pair into `main ≡origin`
	/// instead of spending two slots saying the same thing. `None` when there is
	/// no upstream or it has diverged, in which case the two refs are on
	/// different rows anyway and there is nothing to collapse.
	pub upstream_in_sync: Option<String>,
}

/// How one lane line is drawn through a row.
///
/// Split by geometry rather than by git meaning, because geometry is what the
/// renderer needs: a `Through` line spans the row, an `Incoming` one stops at the
/// node, an `Outgoing` one starts there. Naming them for merges and branches
/// instead would invert in a newest-first walk — a lane *converging* on a commit
/// from below is where a branch forked off, not where it merged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitGraphEdgeKind {
	/// Neither starts nor ends here: top edge to bottom edge.
	Through,
	/// Converges on this row's commit: top edge to the node.
	Incoming,
	/// Leaves this row's commit: the node to the bottom edge.
	Outgoing,
}

/// One line segment in a row's slice of the rail.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitGraphEdge {
	pub from_lane: usize,
	pub to_lane: usize,
	/// Whose colour this segment takes. A converging branch keeps its own lane's
	/// colour all the way into the node, which is what makes it traceable.
	pub lane: usize,
	pub kind: GitGraphEdgeKind,
}

/// One commit in the graph, laid out.
///
/// No message body: at 300 commits a page that would be the bulk of the payload
/// for something only the detail pane reads, and `git_commit` serves that.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitGraphCommit {
	/// Full 40-character SHA. Full rather than short because a later
	/// session↔commit join needs it and truncating now would mean re-walking.
	pub sha: String,
	pub short_sha: String,
	/// First line of the message, already trimmed.
	pub subject: String,
	pub author_name: String,
	/// Lower-cased and trimmed, because it is an identity key rather than a
	/// display string: the renderer derives a per-author avatar from it, and
	/// `Ada@Example.com` and `ada@example.com` are the same person.
	pub author_email: String,
	/// Epoch **milliseconds**, per the convention `modified_at` sets — git counts
	/// in seconds, so this is converted at the boundary.
	pub author_time: i64,
	pub commit_time: i64,
	/// Full SHAs, first parent first. More than one means a merge.
	pub parents: Vec<String>,
	pub refs: Vec<GitRef>,
	pub lane: usize,
	pub edges: Vec<GitGraphEdge>,
}

/// One page of the graph.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitGraph {
	/// Absolute path of the repository's working directory, `None` when the
	/// project isn't in one — the same shape `GitStatus` uses, for the same
	/// reason: the panel renders "not versioned", it does not toast it.
	pub repo_root: Option<String>,
	pub commits: Vec<GitGraphCommit>,
	/// Lanes live anywhere in the prefix walked so far, so the renderer can pick
	/// one pitch for the whole list. Computed over the prefix rather than the
	/// returned page so it only ever grows as you load more — a pitch that
	/// shrank and grew per page would reflow the rows above.
	pub lane_count: usize,
	/// A digest of the refs this page was walked against. If it changes between
	/// pages the renderer refetches from the first page rather than splicing a
	/// page walked against different refs onto one that wasn't.
	pub refs_digest: String,
	/// False when the walk ended before `limit` was reached — there is no further
	/// page. Deliberately not a total: counting a 200 000-commit repository to
	/// render "300 of N" costs a full walk on every poll, which is the one thing
	/// paging exists to avoid.
	pub has_more: bool,
	/// Which forge `origin` points at, so a remote-branch chip can wear the right
	/// icon. Read from the remote's configured URL — a config read, not a network
	/// one; ADR-0009 still holds and transport is not linked in.
	pub remote_host: RemoteHost,
}

/// The forge a remote URL names. Only what changes an icon — this is not an
/// integration, and nothing here talks to any of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoteHost {
	GitHub,
	GitLab,
	/// A remote exists but is somewhere else, or there is no remote at all. Both
	/// draw the generic mark, so they do not need telling apart.
	Other,
}

/// What `check_gh_cli` or `check_glab_cli` found (F33, ADR-0082): where the
/// forge's CLI is, and whether it can answer for anyone. Mirrors
/// `@factorai/types` `ForgeCliStatus`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeCliStatus {
	pub state: ForgeCliState,
	pub binary_path: Option<String>,
	pub version: Option<String>,
	/// Every host the CLI's auth status reports, signed in or not. Empty when the CLI
	/// is missing or knows no host.
	pub hosts: Vec<ForgeHost>,
}

/// The four states the Integrations section draws.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ForgeCliState {
	/// No binary at the override, or none the three tiers found.
	NotInstalled,
	/// The CLI is here and knows no host it can use: run its `auth login`.
	SignedOut,
	/// At least one host answered with a valid login.
	Connected,
	/// A host is configured but did not answer — offline, or a VPN is down.
	Unreachable,
}

/// Whether factorai can read Linear, and as whom (F34, ADR-0094). A failure is
/// a `state`, never an `Err`. Mirrors `@factorai/types` `LinearStatus`.
///
/// **The key is never in it.** The renderer hands one over to connect and
/// nothing hands it back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinearStatus {
	pub state: LinearState,
	pub workspace_name: Option<String>,
	/// The workspace's part of its URLs: `linear.app/<workspace_key>`.
	pub workspace_key: Option<String>,
	pub user_name: Option<String>,
	/// Where the key is. `None` when there is no connection.
	pub storage: Option<SecretHome>,
	/// What went wrong, in words for the human. `None` when nothing did.
	pub message: Option<String>,
}

/// An issue tracker factorai reads (F34, ADR-0096). Mirrors `@factorai/types`
/// `Tracker`, and is the `tracker` column of every table that has one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tracker {
	Linear,
	GitHub,
	GitLab,
}

impl Tracker {
	pub fn as_str(self) -> &'static str {
		match self {
			Tracker::Linear => "linear",
			Tracker::GitHub => "github",
			Tracker::GitLab => "gitlab",
		}
	}

	pub fn name(self) -> &'static str {
		match self {
			Tracker::Linear => "Linear",
			Tracker::GitHub => "GitHub",
			Tracker::GitLab => "GitLab",
		}
	}
}

/// Which issue tracker the human chose, for a project or for the app (F34).
/// Mirrors `@factorai/types` `TrackerChoice`. `None` is a choice like any other:
/// no Issues tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrackerChoice {
	Linear,
	GitHub,
	GitLab,
	/// GitHub or GitLab, whichever hosts the project.
	#[serde(rename = "remote")]
	ByRemote,
	None,
}

impl TrackerChoice {
	pub fn as_str(self) -> &'static str {
		match self {
			TrackerChoice::Linear => "linear",
			TrackerChoice::GitHub => "github",
			TrackerChoice::GitLab => "gitlab",
			TrackerChoice::ByRemote => "remote",
			TrackerChoice::None => "none",
		}
	}

	/// `None` for a tracker this version does not have, which reads as no choice.
	pub fn parse(value: &str) -> Option<Self> {
		match value {
			"linear" => Some(TrackerChoice::Linear),
			"github" => Some(TrackerChoice::GitHub),
			"gitlab" => Some(TrackerChoice::GitLab),
			"remote" => Some(TrackerChoice::ByRemote),
			"none" => Some(TrackerChoice::None),
			_ => None,
		}
	}
}

/// What a project's choice comes to (F34). Mirrors `@factorai/types`
/// `ProjectTracker`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTracker {
	/// `None` is no Issues tab.
	pub tracker: Option<Tracker>,
	/// The repository its issues are in: `octo/billing`. `None` for Linear, and
	/// for a project with no remote on the forge that was chosen for it.
	pub repository: Option<String>,
}

/// Where an issue stands, in the kinds Linear groups every workflow's own states
/// into; another tracker's states map onto them. The state's name is what is
/// shown; this picks its mark and whether the issue is still open.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IssueStateKind {
	Triage,
	Backlog,
	Unstarted,
	Started,
	Completed,
	Canceled,
	Duplicate,
}

impl IssueStateKind {
	pub fn as_str(self) -> &'static str {
		match self {
			IssueStateKind::Triage => "triage",
			IssueStateKind::Backlog => "backlog",
			IssueStateKind::Unstarted => "unstarted",
			IssueStateKind::Started => "started",
			IssueStateKind::Completed => "completed",
			IssueStateKind::Canceled => "canceled",
			IssueStateKind::Duplicate => "duplicate",
		}
	}

	/// A kind Linear adds later is an open issue nobody has started.
	pub fn parse(value: &str) -> Self {
		match value {
			"triage" => IssueStateKind::Triage,
			"backlog" => IssueStateKind::Backlog,
			"started" => IssueStateKind::Started,
			"completed" => IssueStateKind::Completed,
			"canceled" => IssueStateKind::Canceled,
			"duplicate" => IssueStateKind::Duplicate,
			_ => IssueStateKind::Unstarted,
		}
	}
}

/// One issue, as its tracker described it at `fetched_at` (F34). Mirrors
/// `@factorai/types` `Issue`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
	pub tracker: Tracker,
	/// Linear's id for the workspace, or the forge's host.
	pub workspace_id: String,
	/// The tracker's own id. The key changes when an issue moves to another team
	/// or its repository is renamed.
	pub id: String,
	/// What a human calls it: `BIL-142`, or `octo/billing#93`.
	pub key: String,
	pub title: String,
	pub url: String,
	pub state_name: String,
	pub state_kind: IssueStateKind,
	/// Linear's word for it. `None` when the issue has no priority, and on a
	/// forge, which has none.
	pub priority: Option<String>,
	/// A forge's labels. Empty for Linear, whose cards show the priority.
	pub labels: Vec<String>,
	pub assignee: Option<String>,
	pub assigned_to_me: bool,
	/// The start of the description, as plain text on one line.
	pub excerpt: String,
	pub fetched_at: i64,
	/// The tracker answered and no longer has it, so the rest is the last it said.
	pub missing: bool,
}

/// How an issue came to be linked to a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IssueSource {
	Hand,
	Branch,
	Prompt,
	Agent,
}

impl IssueSource {
	pub fn as_str(self) -> &'static str {
		match self {
			IssueSource::Hand => "hand",
			IssueSource::Branch => "branch",
			IssueSource::Prompt => "prompt",
			IssueSource::Agent => "agent",
		}
	}

	pub fn parse(value: &str) -> Self {
		match value {
			"branch" => IssueSource::Branch,
			"prompt" => IssueSource::Prompt,
			"agent" => IssueSource::Agent,
			_ => IssueSource::Hand,
		}
	}
}

/// One session an issue is linked to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueLink {
	pub session_id: String,
	/// Empty when the session has none yet, as in `SessionSummary`.
	pub session_title: String,
	pub source: IssueSource,
	pub linked_at: i64,
}

/// An issue and the sessions in scope it is linked to, latest link first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedIssue {
	pub issue: Issue,
	pub links: Vec<IssueLink>,
}

/// Whose linked issues: one session's, or every session's of a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "id", rename_all = "camelCase")]
pub enum IssueScope {
	Session(String),
	Project(String),
}

/// What came of asking a tracker. Like [`LinearStatus`], a failure is a state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueAnswer {
	pub state: TrackerState,
	/// What went wrong, in words for the human.
	pub message: Option<String>,
	/// What was found, for a search. Empty for a refresh, whose issues are read
	/// back from the store.
	pub issues: Vec<Issue>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LinearState {
	NotConnected,
	Connected,
	/// Linear answered and refused the key: revoked, or not allowed to read.
	KeyRejected,
	/// Linear did not answer, or is limiting requests.
	Unreachable,
	/// The keychain, or the file standing in for it, did not give or take the key.
	KeyUnavailable,
}

/// Whether a tracker answered, and if not, what stands in the way: Linear's own
/// states, and those of a forge read through its CLI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackerState {
	/// It answered.
	Connected,
	/// Linear has no key.
	NotConnected,
	KeyRejected,
	KeyUnavailable,
	/// The forge's CLI was not found.
	CliMissing,
	/// The forge's CLI is not signed in to the repository's host.
	SignedOut,
	/// The project has no remote on the forge chosen for it.
	NoRepository,
	/// It did not answer, or is limiting requests.
	Unreachable,
	/// It answered with something else than issues.
	Failed,
}

impl From<LinearState> for TrackerState {
	fn from(state: LinearState) -> Self {
		match state {
			LinearState::NotConnected => TrackerState::NotConnected,
			LinearState::Connected => TrackerState::Connected,
			LinearState::KeyRejected => TrackerState::KeyRejected,
			LinearState::Unreachable => TrackerState::Unreachable,
			LinearState::KeyUnavailable => TrackerState::KeyUnavailable,
		}
	}
}

/// Where a credential was stored (ADR-0094).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SecretHome {
	Keychain,
	/// A private file, unencrypted, on a Linux system with no keychain.
	File,
}

/// One host from `gh auth status` or `glab auth status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeHost {
	pub host: String,
	pub login: Option<String>,
	/// The account the CLI uses for this host when it has several.
	pub active: bool,
	/// The login was checked against the host and is valid.
	pub ok: bool,
}

/// Every pull request whose head is one checkout's branch (F33). A failure is
/// a `status`, never an `Err`: offline or signed out is something to explain,
/// not to toast. Mirrors `@factorai/types` `PullRequests`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequests {
	pub status: PullRequestsStatus,
	/// Which forge answered, once the remote's host is known to be one: what
	/// the tab draws (GitHub's or GitLab's mark, PR or MR). `None` for
	/// `noForge`, `noRepository` and `detached`.
	pub forge: Option<Forge>,
	/// The branch that was looked up: the upstream's name when the local branch
	/// tracks one, since that is the head GitHub knows. `None` when detached or
	/// not a repository.
	pub branch: Option<String>,
	/// The checkout's own repositories, like `github.com/octo/billing`: its remotes',
	/// whatever the status. A pull request linked from any other is shown with its
	/// name.
	pub repositories: Vec<String>,
	/// Open first, then by last update, newest first.
	pub pull_requests: Vec<PullRequest>,
	/// The stacks they are in, as GitHub gives them. Empty on GitLab.
	pub stacks: Vec<PullRequestStack>,
	/// `gh`'s own words, for `failed` only.
	pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PullRequestsStatus {
	/// The query ran; `pull_requests` may still be empty.
	Ready,
	/// The checkout is not in a git repository.
	NoRepository,
	/// HEAD is detached, so there is no branch to look a PR up by.
	Detached,
	/// The remote is on no forge we read: not GitHub, not GitLab, nor a host
	/// `gh` or `glab` is signed in to.
	NoForge,
	/// The forge's CLI (`gh` or `glab`) was not found.
	CliMissing,
	SignedOut,
	Unreachable,
	/// Several remotes and `gh` would not pick one: `gh repo set-default`.
	NoDefaultRepo,
	/// Anything else `gh` refused, with its message.
	Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
	pub number: u64,
	pub title: String,
	pub url: String,
	pub state: PullRequestState,
	pub is_draft: bool,
	pub head_ref: String,
	pub base_ref: String,
	pub additions: u64,
	pub deletions: u64,
	/// RFC 3339, as GitHub sends it.
	pub updated_at: String,
	pub review_decision: Option<ReviewDecision>,
	/// GitLab's merge status, in place of a review decision. `None` on GitHub,
	/// and on an MR that is no longer open.
	pub merge_status: Option<MergeStatus>,
	pub checks: Vec<PullRequestCheck>,
	pub rollup: CheckRollup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PullRequestState {
	Open,
	Closed,
	Merged,
}

/// Pull requests that sit on each other, as the forge gives them (F33, ADR-0115).
/// Mirrors `@factorai/types` `PullRequestStack`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestStack {
	/// The branch that the bottom one merges into.
	pub base_ref: String,
	/// Two at least, the top one first.
	pub pull_requests: Vec<PullRequest>,
}

/// How a pull request came to be linked to a session (F33, ADR-0101). Mirrors
/// `@factorai/types` `PullRequestSource`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PullRequestSource {
	Hand,
	/// The session created it, or its agent says that it worked on it.
	Transcript,
	/// The agent's `linkPullRequest`.
	Agent,
}

impl PullRequestSource {
	pub fn as_str(self) -> &'static str {
		match self {
			PullRequestSource::Hand => "hand",
			PullRequestSource::Transcript => "transcript",
			PullRequestSource::Agent => "agent",
		}
	}

	pub fn parse(value: &str) -> Self {
		match value {
			"transcript" => PullRequestSource::Transcript,
			"agent" => PullRequestSource::Agent,
			_ => PullRequestSource::Hand,
		}
	}
}

/// A pull request linked to a session, and what its forge says of it now (F33).
/// Mirrors `@factorai/types` `LinkedPullRequest`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedPullRequest {
	/// The link's own, by which it is unlinked. The forge's can differ, when the
	/// repository was renamed since.
	pub url: String,
	pub forge: Forge,
	/// `octo/billing`, as the link spells it.
	pub repository: String,
	pub number: u64,
	pub source: PullRequestSource,
	/// Epoch ms.
	pub linked_at: i64,
	pub state: PullRequestLinkState,
	/// Why there is no `pull_request`, in words for the human.
	pub message: Option<String>,
	/// `Some` exactly when `state` is `ready`.
	pub pull_request: Option<PullRequest>,
	/// The stack it is in, itself included. `None` on GitLab.
	pub stack: Option<PullRequestStack>,
}

/// Whether a linked pull request's forge described it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PullRequestLinkState {
	Ready,
	/// The forge answered and has none there, or none this login can see.
	Missing,
	CliMissing,
	/// Not signed in to its host, or on a host that neither CLI knows.
	SignedOut,
	Unreachable,
	Failed,
}

/// One session a pull request is linked to, in any project (F33). Mirrors
/// `@factorai/types` `PullRequestSession`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestSession {
	pub session_id: String,
	pub session_title: String,
	pub project_id: String,
}

/// A forge factorai reads through its own CLI (ADR-0082).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Forge {
	GitHub,
	GitLab,
}

/// What stands between an open GitLab merge request and its merge: GitLab's
/// `detailedMergeStatus`, folded into the cases worth a different sentence.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MergeStatus {
	Mergeable,
	NeedsApproval,
	ChangesRequested,
	Conflict,
	NeedsRebase,
	PipelineRunning,
	PipelineMustPass,
	DiscussionsOpen,
	Draft,
	/// GitLab is still working it out.
	Checking,
	/// Any other rule of the project's: a blocking MR, a status check, a
	/// title pattern, locked paths.
	Blocked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewDecision {
	Approved,
	ChangesRequested,
	ReviewRequired,
}

/// One check run or commit status on the PR's head.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestCheck {
	pub name: String,
	pub status: CheckStatus,
	pub url: Option<String>,
	pub started_at: Option<String>,
	pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckStatus {
	Pending,
	Success,
	Failure,
	/// Neutral, skipped or cancelled: finished, and neither a pass nor a fail.
	Neutral,
}

/// One word for all of a PR's checks: any failure wins, then anything still
/// running, then success. `None` when the PR has no checks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckRollup {
	None,
	Pending,
	Success,
	Failure,
}

/// One file touched by a commit.
///
/// `GitChange` minus `group`: a commit's diff is not staged, unstaged or
/// conflicted, and giving it one of those labels to reuse the type would be a
/// lie in the payload to save a struct. The *row component* is shared instead.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFile {
	/// Absolute path on disk.
	pub path: String,
	/// Relative to the *project* root, like `GitChange::rel_path`.
	pub rel_path: String,
	pub kind: GitChangeKind,
	pub old_rel_path: Option<String>,
	pub additions: Option<usize>,
	pub deletions: Option<usize>,
	pub is_binary: bool,
}

/// Everything the detail pane shows for one commit.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetail {
	pub sha: String,
	pub short_sha: String,
	pub subject: String,
	/// Everything after the subject, trimmed. Empty when there is no body.
	pub body: String,
	pub author_name: String,
	pub author_email: String,
	/// Epoch milliseconds, like `GitGraphCommit`.
	pub author_time: i64,
	pub committer_name: String,
	pub commit_time: i64,
	pub parents: Vec<String>,
	/// The parent `files` is diffed against — the first parent, named here so the
	/// UI can label it rather than re-deriving a convention. `None` for a root
	/// commit, whose files are all additions against the empty tree.
	pub diff_parent: Option<String>,
	pub files: Vec<GitCommitFile>,
	/// Files found before the cap, and whether it bit — same contract as
	/// `GitStatus`, because a merge can legitimately touch thousands.
	pub total: usize,
	pub truncated: bool,
}

/// One Claude identity, isolated by config directory (F25, [ADR-0036]).
/// Mirrors `@factorai/types` `Profile`.
///
/// A profile is a directory plus a name. It holds no credential — the directory
/// does, and the CLI put it there when the user logged in.
///
/// [ADR-0036]: ../../../../specs/adr/0036-a-profile-is-a-config-directory-passed-per-spawn.md
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
	/// uuid v4. Not derived from the directory — see migration 0017.
	pub id: String,
	/// Which agent this is an identity for: `claude` or `codex` (F30). Chosen
	/// at creation, never changed.
	pub agent: String,
	pub name: String,
	pub config_dir: String,
	/// Every project with no assignment for this agent spawns under it. Exactly
	/// one per agent, enforced by a partial unique index.
	pub is_default: bool,
	/// **The** default (F30, ADR-0061): its agent's default *and* the agent
	/// `agent.default` names, so a project with no profile at all runs under
	/// it. Exactly one across every agent; computed from the setting, never
	/// stored on the row.
	pub is_app_default: bool,
	/// The directory is not on disk. Computed per query rather than stored: the
	/// list is short, it is read only when Settings is open, and a stored flag
	/// would need a scan to clear it after a remount.
	///
	/// **Missing is not an error state.** The scan skips such a profile rather
	/// than reaping its sessions, and the next spawn creates the directory —
	/// where the CLI asking for a login is the correct, visible outcome.
	pub missing: bool,
	pub created_at: i64,
}

/// What `createProfile` accepts. `isDefault` is not part of it: a profile is
/// promoted through `set_default_profile`, which is one statement that has to
/// clear the old default in the same transaction.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInput {
	pub name: String,
	pub config_dir: String,
	/// Which agent this is an identity for (F30, ADR-0061 § 5): chosen in the
	/// form, fixed for the profile's life. Absent means Claude — the renderer
	/// that predates the picker, and every test fixture.
	#[serde(default)]
	pub agent: Option<String>,
}

/// A setting Rust reads, keyed by a mirrored union rather than a free string
/// (F11, ADR-0013). Preferences only the renderer reads do not come through
/// here — they live in `prefsStore` on localStorage.
///
/// **Why an enum and not a `String`.** A free-form key is `any` wearing a
/// different hat: nothing catches a typo, a misspelled key silently reads as
/// "unset", and "what settings exist?" becomes a grep instead of a type. Two
/// commands over an enum still scale to any number of keys, which is the reason
/// not to write one typed command per setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SettingKey {
	/// Absolute path to the `claude` binary. Unset → the three-tier probe in
	/// `services::agent_cli` decides.
	ClaudeBinaryPath,
	/// The same for `codex` (F30). One variant per agent rather than a
	/// parameterised key: the column name is what an operator sees in `sqlite3`.
	CodexBinaryPath,
	/// Which agent a project with no assigned profile runs (F30, ADR-0061):
	/// `claude` or `codex`. Unset → `claude`.
	AgentDefault,
	/// How many hours late a routine may still run when factorai was closed at
	/// its scheduled time (F22). The app-wide default; a routine's own
	/// `catchup_hours` overrides it, and `0` means "never run late".
	RoutinesCatchupHours,
	/// How many routine sessions may start at once (F22). The rest queue in due
	/// order and run late — ten projects firing at `:00` must not become ten
	/// `claude` processes.
	RoutinesMaxConcurrent,
	/// Whether a routine's session opens in a tab when it fires (F22,
	/// ADR-0076): `true`, or unset for off. The app-wide default; a routine's
	/// own `open_tab` overrides it. Off is stored as no row, the way
	/// `updates.channel` stores stable.
	RoutinesOpenTab,
	/// Which update channel the updater polls (F14, ADR-0064): `stable` or
	/// `alpha`. Unset → `stable`. Rust reads it because the check runs there —
	/// the plugin's JS `check()` cannot be given an endpoint.
	UpdateChannel,
	/// Absolute path to the `gh` binary (F33, ADR-0082). Unset → the same
	/// three-tier probe the agents use.
	GhBinaryPath,
	/// Absolute path to the `glab` binary (F33, ADR-0082). Unset → the same
	/// probe.
	GlabBinaryPath,
	/// The issue tracker of a project that does not choose its own (F34):
	/// a [`TrackerChoice`]. Unset → Linear once it is connected.
	IssuesDefaultTracker,
}

impl SettingKey {
	/// The `settings.key` column value this key is stored under.
	///
	/// Deliberately *not* the serde name: the dotted namespace is the convention
	/// migration `0001` set for that table, and it is what an operator poking at
	/// the database with `sqlite3` sees. The mapping lives here alone, so the two
	/// vocabularies cannot drift.
	pub fn column(self) -> &'static str {
		match self {
			SettingKey::ClaudeBinaryPath => "claude.binary",
			SettingKey::CodexBinaryPath => "codex.binary",
			SettingKey::AgentDefault => "agent.default",
			SettingKey::RoutinesCatchupHours => "routines.catchup_hours",
			SettingKey::RoutinesMaxConcurrent => "routines.max_concurrent",
			SettingKey::RoutinesOpenTab => "routines.open_tab",
			SettingKey::UpdateChannel => "updates.channel",
			SettingKey::GhBinaryPath => "github.binary",
			SettingKey::GlabBinaryPath => "gitlab.binary",
			SettingKey::IssuesDefaultTracker => "issues.default_tracker",
		}
	}
}

/// A project's scheduled prompt (F22, [ADR-0026]). Mirrors `@factorai/types`
/// `Routine`.
///
/// `next_run_at` is **derived**, not stored: it is what `cron` projects from
/// now, computed per query so a row can never carry a stale one. `None` means
/// the expression cannot fire again — which for a valid cron is only reachable
/// by an impossible date, and for an invalid one is caught before it is saved.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
	pub id: String,
	pub project_id: String,
	pub name: String,
	/// The 5-field expression. The preset picker and the `Custom…` field both
	/// write this, so there is one representation of a schedule.
	pub cron: String,
	/// The session's first message, passed as argv (ADR-0026 § 4).
	pub prompt: String,
	pub enabled: bool,
	/// `None` inherits the app-wide `routines.catchup_hours`; `0` never runs
	/// late.
	pub catchup_hours: Option<i64>,
	/// `None` inherits the app-wide `routines.open_tab`; `Some` is this
	/// routine's own answer (ADR-0076).
	pub open_tab: Option<bool>,
	/// The last occurrence the scheduler consumed, run or skipped. The marker
	/// due-ness is computed against.
	pub last_fire_at: Option<i64>,
	/// When a session last actually started — written at spawn, so a run
	/// kill-on-quit took still counts (F22).
	pub last_run_at: Option<i64>,
	pub last_session_id: Option<String>,
	/// When a fire was last dropped because the previous session was still
	/// live. What lets the list say "skipped 10:00, still running".
	pub last_skipped_at: Option<i64>,
	pub last_error: Option<String>,
	pub created_at: i64,
	/// The session that created this routine over the IDE bridge, or `None` for
	/// one a human wrote in the editor (F22 slice 3, ADR-0028).
	///
	/// **`None` means a human**, not "unknown": every row written before the
	/// column existed came from the editor, and every bridge write since carries
	/// an id. No foreign key — see migration `0014`.
	pub created_by_session_id: Option<String>,
	/// The session that last changed it, on the same terms. An agent may amend a
	/// routine a human wrote, and this is the only thing that says so.
	pub last_modified_by_session_id: Option<String>,
	/// Derived per query from `cron`. Epoch ms.
	pub next_run_at: Option<i64>,
}

/// What the command palette searches (F32, ADR-0081): every session and every
/// routine in the workspace, in one read.
///
/// **Thin on purpose.** The palette matches titles and names and draws one row
/// per hit; everything else a row needs — the project's name, the status dot —
/// the renderer already holds. Shipping `SessionSummary` for every session in
/// the workspace would carry touched paths and worktrees nobody here reads.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteItems {
	pub sessions: Vec<PaletteSession>,
	pub routines: Vec<PaletteRoutine>,
}

/// One session the palette can jump to. Sub-agent transcripts are left out:
/// they open read-only, under their parent, and are not somewhere you go.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteSession {
	pub id: String,
	pub project_id: String,
	/// Empty when the agent has not titled it yet, as in `SessionSummary`.
	pub title: String,
	pub updated_at: i64,
}

/// One routine the palette can open in its project's Routines tab.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteRoutine {
	pub id: String,
	pub project_id: String,
	pub name: String,
	pub enabled: bool,
}

/// What `create_routine` and `update_routine` accept.
///
/// Separate from [`Routine`] because the run state is the runner's to write:
/// a client that could send `last_run_at` could rewrite whether something ran.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineInput {
	pub project_id: String,
	pub name: String,
	pub cron: String,
	pub prompt: String,
	pub enabled: bool,
	pub catchup_hours: Option<i64>,
	/// `None` inherits the app-wide default (ADR-0076). Defaulted so a caller
	/// that predates the field still deserializes.
	#[serde(default)]
	pub open_tab: Option<bool>,
}

/// The speech models there are (F35). Mirrors `@factorai/types` `SpeechModelId`.
#[cfg(feature = "desktop")]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SpeechModelId {
	Parakeet,
	Whisper,
}

/// Where a speech model is (F35). Mirrors `@factorai/types` `SpeechModelState`.
#[cfg(feature = "desktop")]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SpeechModelState {
	Missing,
	Downloading,
	Ready,
}

/// One speech model on this computer (F35). Mirrors `@factorai/types`
/// `SpeechModelStatus`.
#[cfg(feature = "desktop")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechModelStatus {
	pub id: SpeechModelId,
	pub state: SpeechModelState,
	/// Of the download that is running, 0 without one.
	pub received_bytes: u64,
	pub size_bytes: u64,
}

/// Whether dictation can start, and what is missing if not (F35). Mirrors
/// `@factorai/types` `DictationStatus`.
#[cfg(feature = "desktop")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationStatus {
	pub models: Vec<SpeechModelStatus>,
	/// Why this computer cannot run them. `None` when it can.
	pub unsupported: Option<String>,
}

/// How to dictate: the renderer's preferences (F35, ADR-0013). Mirrors
/// `@factorai/types` `DictationOptions`.
#[cfg(feature = "desktop")]
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationOptions {
	pub model: SpeechModelId,
	/// The code of the language spoken. `None` lets the model tell.
	pub language: Option<String>,
	/// A [`Microphone`]'s id. `None` for the system's default.
	pub microphone: Option<String>,
}

/// A microphone there is now (F35). Mirrors `@factorai/types` `Microphone`.
#[cfg(feature = "desktop")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Microphone {
	pub id: String,
	pub name: String,
}
