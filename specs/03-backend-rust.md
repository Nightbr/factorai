# Backend (Rust / Tauri)

## Module layout (`apps/desktop/src-tauri/src/`)

```
lib.rs                # tauri::Builder, plugins, command registry, state init
main.rs               # calls lib::run()
state.rs              # AppState — the long-lived handles commands share
error.rs              # AppError (thiserror + Serialize), the command boundary
commands/
  mod.rs
  projects.rs         # list_projects, add_project, remove_project,
                      #   list_import_candidates, resolve_project_path
  sidebar.rs          # list_sidebar, reorder_sidebar,
                      #   create_group, rename_group, remove_group
  sessions.rs         # list_sessions, get_session_tail, search_sessions,
                      #   session_transcript_path, set_session_pinned,
                      #   delete_session
  palette.rs          # list_palette_items
  terminal.rs         # terminal_spawn, terminal_write, terminal_resize, terminal_kill, shell_spawn, shell_name, install_agent, update_agent
  files.rs            # read_file, write_file, read_image, read_pdf, probe_media,
                      #   list_dir, path_kinds, watch_file, unwatch_file,
                      #   reveal_in_file_manager, copy_files, rename_path, create_path,
                      #   duplicate_path, paste_files, trash_paths, clipboard_offer,
                      #   clipboard_files
  git.rs              # git_status, git_blob, git_graph, git_commit, git_blob_at
                      #   (+ git_worktrees — F21, planned)
  ide.rs              # the IDE bridge's command surface (F20)
  linear.rs           # linear_status, linear_connect, linear_disconnect (F34)
  issues.rs           # linked issues, search, link/unlink, the tracker (F34)
  routines.rs         # list/create/update/delete/set_enabled/run_now
  memory.rs           # list_plans, read_plan — PLANNED, roadmap item 2 (#14).
                      #   read_claude_md/write_claude_md dropped: F26 makes
                      #   every text file editable through write_file
  settings.rs         # get_setting, set_setting, check_claude_cli, validate_claude_binary, agent_installer
  sops.rs             # sops_status — is there a `sops` we can drive (F27);
                      #   sops_decrypt, sops_encrypt, sops_aws_context
  updates.rs          # check_update — the channel's manifest (F14, ADR-0064)
  webview.rs          # webview_crash_notice — why this renderer is a fresh one
                      #   (F17, ADR-0059); focus_window — forward on a banner
                      #   click (F31)
agents/
  mod.rs              # Discovered, display_name_for_path — the store-agnostic bits
  claude.rs           # Claude's directory encoding, transcript paths, discovery
services/
  mod.rs
  indexer.rs          # IndexerService — scan + watch + FTS upsert
  watcher.rs          # notify-rs wrapper, debounced channel
  terminal.rs         # TerminalManager — owns PTYs
  osc_title.rs        # session status out of the terminal title (ADR-0015)
  reply_images.rs     # the images a reply names, and where they may be (ADR-0125)
  term_modes.rs       # the input modes a program turned on, for a reload (ADR-0120)
  jsonl.rs            # streaming parser for session events
  shell_words.rs      # where a path starts in a shell command, and what the
                      #   shell would read there (F21)
  search.rs           # FTS query builder + result hydration
  sessions.rs         # the small `sessions` reads something outside the
                      #   command layer needs — today, a recorded cwd
  files.rs            # list_dir, read_file, read_image, read_pdf, probe_media,
                      #   path_kinds
  clipboard.rs        # files on the system clipboard, both ways (F12)
  file_ops.rs         # rename_path, create_path, duplicate_path, paste_files, trash_paths:
                      #   what the tree does to files (ADR-0126)
  sops.rs             # what a SOPS-encrypted file looks like, and where the
                      #   `sops` binary is (F27)
  file_watch.rs       # FileWatch — the one watch on the file the viewer has
                      #   open (F7), replaced on open and dropped on close
  webview_health.rs   # reload the view when its web process dies, rate-limited,
                      #   and keep the one sentence the reader is owed
                      #   (F17, ADR-0059). Linux only — wry surfaces no macOS
                      #   equivalent
  reveal.rs           # show a path in the desktop's file manager with the
                      #   file selected — `open -R` / FileManager1 (ADR-0033)
  child_env.rs        # the env diff a spawned child gets — PATH, the AppImage
                      #   strip, and CLAUDE_CODE_CHILD_SESSION
  child_output.rs     # read what a program we start prints, whoever else holds the pipe
  shell_path.rs       # ask the login shell what the user's PATH really is
  claude_cli.rs       # find_claude_binary + the version probe
  agent_updates.rs    # what installed an agent, and its latest version (ADR-0128)
  settings.rs         # the settings table, behind the commands
  secrets.rs          # SecretStore — the system keychain, or a private file
                      #   where there is none (ADR-0094)
  linear.rs           # Linear's GraphQL API, and the connection (F34)
  issues.rs           # which issues a session is about, and the last known
                      #   state of each (F34). No network
  issue_keys.rs       # the keys a branch or a prompt names, for linear.rs to
                      #   ask about (F34). No network
  pull_request_links/ # the pull requests linked to a session (F33, ADR-0101)
  pull_request_stacks.rs # the stacks they are in, as GitHub has them (ADR-0118)
  git.rs              # repository status, blobs, graph (ADR-0009)
  routines.rs         # the store, the scheduler, and RoutineRunner — the
                      #   wall-clock tick, the cap, catch-up (F22, ADR-0026)
  skills.rs           # the skills a session can run, as its own CLI lists them
                      #   (F3, ADR-0107)
  mcp_wire.rs         # JSON-RPC + the MCP envelope, shared by both servers
  agent_tools/        # factorai's own MCP server — the tools the MODEL calls
    mod.rs            #   (F22 slice 3, ADR-0029)
    server.rs         # a streamable-HTTP endpoint per session
    tools.rs          # listRoutines, createRoutine, updateRoutine,
                      #   setRoutineEnabled, linkIssue (F34), linkPullRequest
                      #   (F33) — reaching the agent as mcp__factorai__*
  ide/                # the bridge (F20, ADR-0017) — the tools the CLI calls
    mod.rs
    lockfile.rs       # ~/.claude/ide/<port>.lock — the one thing we write there
    protocol.rs       # initialize, tools/list, tools/call, two notifications
    scope.rs          # resolve_within — the boundary that matters (ADR-0017 § 3)
db/
  mod.rs              # open(), migrate(), Pool wrapper
  migrations/
    0001_init.sql
    0002_fts.sql
    0003_project_missing.sql
    0004_workspace_projects.sql
    0005_session_subagent.sql
    0006_session_worktrees.sql   # F21, planned
models/
  mod.rs              # every cross-boundary struct, one file
```

**Corrected 2026-08-21.** This block had drifted: it was missing `state.rs`,
`error.rs`, `commands/ide.rs` and all four `services/ide/` files, three services,
and two migrations, and it split `models/` into five files that have never
existed. It is the map somebody reads to decide where a new command goes, so a
stale one sends the work to the wrong file.

## Windows and WSL 2 (ADR-0098)

When a folder picker yields a WSL share, connect to its distribution before
adding the project. Reject `\\wsl.localhost` and `\\wsl$` as native project
or profile roots. Skip those paths during Windows store reconciliation to
avoid starting a distribution in the background. Exclude WSL shares from
Windows agent directory and executable discovery, including inherited
environment settings.

Windows shell commands are local. `list_wsl_hosts()` returns distribution
names without starting them. `open_wsl_host({ distro, project })` opens a
separate native window, optionally with an absolute Linux folder. The
window receives its distro and initial folder before renderer startup.
`host_home()` returns the Linux home path for terminal path expansion.
`quit_counts` is internal to the stdio transport. A timeout produces a
quit confirmation with unknown counts. The shell checks the bundled
server digest before reuse and installs a replacement atomically when
the bytes differ.
`host_error()` returns a nullable connection error. `host:disconnected`
carries the failure message and `reconnect_host()` retries and reloads.

One long-lived child runs the packaged `factorai-server`. Protocol 1
uses LF-terminated JSON, with a version handshake, multiplexed request IDs,
tagged command errors and unsolicited events. Payloads and command argument
names match the desktop contract. Each frame, including its delimiter,
is limited to 96 MiB. Oversized requests or replies fail individually.
Terminal input and resizes are ordered per PTY. A blocked paste leaves
Stop, quit and other terminals responsive. Output receipts, focus and
resume commands reach the host in wire order, independently of blocked
writes and resizes. The host retains outstanding bytes across renderer
reloads (ADR-0086). Terminal bytes stay base64. Logs go to stderr. Media previews retain their authenticated HTTP Range URL in the
native window. The Linux probe returns an opaque handle only. The Windows
media server reads chunks of at most 64 KiB with internal `media_read`
requests over stdio. No connection to Linux loopback is needed.

The server owns the entire host state, including the scheduler,
watchers and both loopback bridges. Unread replies and acknowledgements use
the host's index. Forge commands run the host's own `gh` or `glab` with that
host's settings and credentials. Both spawn commands use the renderer's
`terminalId` unchanged, including across stdio (ADR-0085).
A disconnect rejects outstanding calls
and ends the server and its terminals. A PTY that is starting at that moment,
an agent's install or update included, is waited for and then ended. On EOF the
Linux server adopts and
reaps remaining descendants, including background jobs that ignore hangup.
Never replay a command automatically.

## Tauri commands (the full surface for MVP)

All commands return `Result<T, AppError>`. `AppError` is a `thiserror` enum
with `serde::Serialize` so it crosses the bridge cleanly.

**A command that can take more than a moment is `async` and does its work in
`commands::off_main`**, which is `spawn_blocking`. A synchronous Tauri command
runs on the main thread, and that thread is also the one painting the window
and pumping every event — ADR-0035 made the libgit2 reads async after a graph
walk froze the whole application for ten seconds, and PERF-07
(`10-performance.md`) did the same for the rest. The signatures below do not
mark it, because which side of the line a command is on is a property of what
it does rather than of its contract; the ones that are, as of 2026-09-20:

- **Spawns a process, or waits on one**: `terminal_spawn`, `shell_spawn`,
  `install_agent`, `update_agent`, `profile_usage`,
  `sops_decrypt`, `sops_encrypt`, `sops_aws_context`, `check_claude_cli`, `validate_claude_binary`,
  `reveal_in_file_manager`.
- **Walks the filesystem, or reads something large**: `list_import_candidates`,
  `get_session_tail`, `list_palette_items`, `read_image`, `read_pdf`, `probe_media`, `delete_session`
  (the trash).
- **Opens a repository**: the six `git_*` commands, `set_session_worktree`,
  `ide_mention`.

A command that takes `State` cannot send it across the boundary, so each of
these clones what the work needs out of the state first. `AppState`'s handles
are cheap to clone for that reason.

```rust
// projects
// The workspace: folders you added (F1, ADR-0011). Never anything the scan
// merely found. Aggregates session_count / last_session_at per query.
list_projects() -> Vec<Project>
// Adds a folder Claude may never have run in. Canonicalizes, keys it by that
// canonical path (UNIQUE), mints a uuid, and kicks off an index of the folder —
// nothing outside the workspace is parsed. Idempotent by path.
add_project(path: String) -> Project
// Drops the folder from the workspace and purges its rows from the index.
// Touches nothing under ~/.claude; re-adding rebuilds from the transcripts.
remove_project(id: String) -> ()
// Folders an agent has worked in, read straight from the store — the index only
// covers the workspace, and the point is to show what isn't in it. One agent's
// store per call (F1 § "Import dialog"); `agent` absent is `'claude'`.
list_import_candidates(agent: Option<String>) -> Vec<ImportCandidate>
resolve_project_path(id: String) -> Option<String>

// sidebar — the tree (F1, ADR-0025)
// The rows already ordered: groups with their children, loose projects inline.
// Carries **no ordinals** — the order is the array's order, because
// `sidebar_rows.sort_order` is sparse and must not be arithmetic the renderer
// does. `list_projects` above stays flat for everyone else.
list_sidebar() -> Vec<SidebarRow>
// Writes the whole structure in one transaction. **Rejects a stale set**: the row
// ids must be exactly the sidebar's rows, each once, or nothing is written and
// this is an InvalidInput. One command rather than a scoped pair, so moving a
// project between groups is atomic.
reorder_sidebar(rows: Vec<SidebarOrder>) -> ()
// An empty group at the top of the sidebar. `name` defaults to "New group".
create_group(name: Option<String>) -> SidebarRow
rename_group(row_id: String, name: String) -> ()
// Its projects return to the top level **in the group's own position**, keeping
// the order they had inside it. Nothing is deleted.
remove_group(row_id: String) -> ()

// sessions
// Joins through discovered_projects: a project's sessions are those of every
// agent directory linked to its folder.
// SessionSummary carries `subagentOf` — set for a sub-agent transcript
// (`<session>/subagents/agent-*.jsonl`, see 02-data-model.md). list_sessions
// nests those rows directly under their parent (groups ordered by the
// parent's recency); get_session_tail resolves a sub-agent's transcript
// through its parent's directory for Claude or its indexed path for Codex.
// terminal_spawn refuses Codex child rollouts with InvalidInput.
// `cwd`, `lastCwd` and `touchedPaths` come back **resolved** (F21) — the table
// keeps the raw value, because `resume_cwd` probes `encode_path(cwd)` and claude
// encoded the path it was given. See 02-data-model.md.
list_sessions(project_id: String) -> Vec<SessionSummary>

// F10, ADR-0083. UnreadSession carries sessionId, projectId, activityAt and
// activityTurn. The workspace list carries no message bodies. A superseded
// or missing version returns None on read and false on acknowledgement.
list_unread_sessions() -> Vec<UnreadSession>
get_unread_reply(activity: UnreadSession) -> Option<String>
mark_session_viewed(activity: UnreadSession) -> bool
get_session_tail(session_id: String, limit: usize) -> SessionPage
// F3. before is an exclusive byte boundary, absent for the latest page.
// ChatPage carries chronological rows and an optional earlier boundary.
// Row kinds are user, assistant, call, result, notice (an interruption, or
// the summary of a background task's notification) and end. A result with no callId is
// what the human's own command printed. task is on a background task's notice:
// completed, failed, stopped, or update for one that has not ended.
// Claude's queued_command attachments, from the human or a task, are rows too.
// An end row is where a turn ended (ADR-0111), with no text. It comes from
// Claude Code's turn_duration record or from Codex's task_complete for a root
// turn, with durationMs as the CLI counted it. An interruption gives its notice
// and an end with interrupted set and no duration: Claude Code's interruption
// record gives both, Codex's <turn_aborted> message gives the notice, in the
// user's role or the developer's, and its turn_aborted event for a root turn
// the human interrupted gives the end. An end is not a message: it does not
// count towards a page's 24.
// Surface public text blocks only. On user rows and results, imageCount counts
// the images the transcript holds, which leave no placeholder in the text. A
// user row can be images alone, with no text. Never return the image contents
// here: read_chat_image does, one at a time.
// images on an assistant row lists the images its text names that are there to
// show, as {index, path} (ADR-0125). index counts the missing ones too, so it
// stays the same when a file goes. services/reply_images.rs reads the names and
// holds the folders they may be in. A path outside is refused on its text,
// before the filesystem is asked about it, then links are resolved.
// A page holds up to 24 messages. It ends at the first message past 96 rows,
// tool calls included, and at 192 rows whatever they are. A row's
// text is at most 16 KiB. A longer JSON input has its long fields shortened,
// so it still parses. failed is Claude's is_error, or what the head of a Codex
// output says. patch is on the result of an applied edit: Claude's
// structuredPatch as unified diff hunks.
// Resolve the indexed file by id. Bound bytes read and text returned. A 1 MiB
// window that does not fill its page widens, up to 16 MiB.
read_chat(session_id: String, before: Option<u64>) -> ChatPage
// F3. One image of a user, assistant or result row, as a data: URL. key is the
// row's, index its place among that row's images. Reads one record, at most
// 16 MiB. An assistant row's image is a file of up to 8 MiB that its text names,
// looked up again as read_chat does. The type comes from the image's own bytes.
// Anything but a format the viewer shows is InvalidInput. A row or an index with
// no image, a file that is gone and one outside the folders are NotFound.
read_chat_image(session_id: String, key: String, index: usize) -> String
// F3, ADR-0109. Write a pasted image to pasted-images/ in the data directory,
// readable by the user alone, and answer with its absolute path. InvalidInput
// unless its bytes are a PNG, JPEG or WebP up to 8 MiB. A launch removes the
// ones over a day old.
save_pasted_image(base64: String) -> String
// SessionSummary also carries `worktree` (F21) — the checkout the agent last
// signalled, LEFT JOINed from `session_worktrees`. Joined into the list rather
// than fetched per session: the sidebar draws a mark from it on every row, and
// it has to be right on first paint, before any event has had a reason to fire.
// **The human's revert.** Idempotent — the control is drawn from state a
// double-click can outrun.
clear_session_worktree(session_id: String) -> ()
// **The human's picker** (F21): root this session's panel on a checkout they
// chose. Writes the same row the bridge's signal path writes, because a pick and
// a signal answer one question and two records of one fact would need a
// precedence rule between them. Validated against `project_path`'s repository,
// not against `path`'s own — the renderer only offers this project's checkouts,
// and this is the half that does not trust it. A path that is not one of them,
// or whose directory is gone, is InvalidInput.
set_session_worktree(session_id: String, project_path: String, path: String) -> ()
// Pin or unpin a session (F2, migration 0015). A pinned session leads its
// project's list — sidebar and project page — where recency can no longer push
// it below the fold; `list_sessions`' ORDER BY is where that happens, keyed on
// the *group's* pin so a pinned parent takes its sub-agents with it. Emits
// `sessions:changed` for the project, like every other write that reorders a
// list. **NotFound for a session that is not indexed**: a live session with no
// transcript yet has no row to keep the pin on, and is already at the top of the
// list by the live-first rule.
set_session_pinned(session_id: String, pinned: bool) -> ()
// The one write into the agent's store that is not fork (ADR-0027, F2): moves
// `<store dir>/<id>.jsonl` and the `<id>/` sub-agent directory to the OS trash,
// then drops the session's rows — sessions, messages, session_worktrees,
// session_routines — in one transaction and emits `sessions:changed`. The same
// four tables and the same order Indexer::reap_deleted uses, because it is the
// same removal arriving by a different route.
// **InvalidInput while the session has a live PTY**, and InvalidInput for a
// sub-agent id: one belongs to its parent's directory, and its parent's
// transcript still references it. A trash that refuses (a store on a filesystem
// without one) is an error and deletes nothing — there is no unlink fallback.
delete_session(session_id: String) -> ()
// Where a session's transcript file is, absolute. For the sidebar row's
// `Copy transcript path` (F2): the file is what gets fed to another agent, to
// `jq`, or to a bug report, and deriving it by hand means knowing Claude's
// directory encoding. Addressed by the recorded store key like every other read
// here, so a sub-agent's nested path is right too. Returned whether or not the
// file is still on disk — a transcript that moved since the last scan is one of
// the reasons to ask.
session_transcript_path(session_id: String) -> String

// An offset-paged `get_session` sat here until 2026-08-16. It outlived the
// JSONL viewer it was written for and was never called again — deleted rather
// than kept "available", see 05-features.md F3.
// Scoped to the workspace — see F4. Nothing outside it was ever indexed.
search_sessions(query: String, project_id: Option<String>, limit: usize) -> Vec<SearchHit>
// NOTE: fork_session was specced but cut from the MVP (see 05-features.md F6).
// SearchHit = { sessionId, projectId, projectName, projectPath, title, role,
// snippet } — no event_index, the FTS index stores no per-event position.
// `title` is JOINed from sessions and the two project fields from projects, so
// a row can say which codebase a hit came from and draw the same name-hashed
// icon the sidebar does.

// palette (F32, ADR-0081)
// Every session and every routine in the workspace, for the command palette to
// match, in one read rather than a `list_sessions` per project. Sessions newest
// first, sub-agent transcripts left out (they open under their parent);
// routines by name. Scoped to the workspace by inner joins, as search is (F4).
// Async, off the main thread: a workspace can hold thousands of sessions.
list_palette_items() -> PaletteItems
// PaletteItems = { sessions: [{ id, projectId, title, updatedAt }],
//                  routines: [{ id, projectId, name, enabled }] }
// Thin on purpose: the project's name and the status dot are already in the
// renderer, so neither crosses the bridge again here.

// routines (F22, ADR-0026, ADR-0028)
// A project's scheduled prompts. `create` and `update` take the cron string —
// the presets and the `Custom…` field both write that one representation — and
// reject an expression `croner` cannot parse **or that projects no next run**,
// so a routine that can never fire cannot be saved. Name and prompt are bounded,
// and a project holds at most 20 routines; all of it is enforced in the service
// so the IDE bridge's tool group answers identically (ADR-0028).
//
// Every write here goes through the announcing layer that emits
// `routines:changed`, which is the same one the bridge's tools use.
list_routines(project_id: String) -> Vec<Routine>
create_routine(input: RoutineInput) -> Routine
// Full replacement — the editor is a form and holds every field. It reaches the
// shared patch path as a patch with nothing left out; the bridge sends a subset.
update_routine(id: String, input: RoutineInput) -> Routine
// Leaves a running session alone. The caller confirms first; this does not ask.
delete_routine(id: String) -> ()
// Stops (or resumes) future fires only — never touches a live session.
set_routine_enabled(id: String, enabled: bool) -> ()
// Fires now, through the same path the runner uses, including the overlap skip
// and the concurrency cap. Returns the session id, or None when it was skipped.
run_routine_now(id: String) -> Option<SessionId>
// The fires the runner decided on that nothing has started yet (ADR-0030). The
// renderer asks once on mount, because `routine:fire` reaches whoever is
// listening at the instant it is emitted and the launch tick — the one that
// catches up what was missed while the app was closed — runs before this window
// has a single listener. Sweeps as it reads: a claim past its grace period or its
// catch-up window is dropped, with the reason left on the routine's row.
routine_pending_fires() -> Vec<FireEvent>
// The sessions routines started, across projects, newest `session_routines`
// start first — the global page's Runs tab (ADR-0080). Read-only, on the reader
// pool. Inner-joined to `sessions` and `projects`, so a run whose session was
// deleted or whose project was removed is not returned; a deleted routine's
// runs are (its link is nulled, not cascaded), and `deleted_routines` asks for
// exactly those. Same columns and mapper as `list_sessions`.
list_routine_runs(filter: RoutineRunsFilter { project_id?, routine_id?,
                  deleted_routines, limit, offset }) -> Vec<SessionSummary>

// terminal
start_session(project_id: String) -> SessionId          // see "Session ids" below
terminal_spawn(opts: SpawnOpts) -> Spawned              // terminal_id, session_id, project_id, cwd?, cols, rows, initial_prompt?, agent? → { id, agent } (F30)
terminal_write(id: TerminalId, data: String) -> ()
// F3. Only a ready agent PTY matching both ids. Validate every mention
// before writing a single bracketed paste and submit. Recheck identity,
// shutdown, prompt status and unsubmitted terminal input at the writer.
// Ready is promptReady below: one rule for the composer and the writer.
// No automatic retry. ChatMention is { path, line_start?, line_end?, external? }.
// external skips the checkout scope for what the human chose in the native
// picker or dropped, and is sent by its full path (ADR-0121).
send_chat(id: TerminalId, session_id: String, text: String, mentions: Vec<ChatMention>) -> ()
// F3, ADR-0107. What the session's own CLI says it can run: { name,
// description, argument_hint?, aliases, source }. Starts a short-lived process
// in the session's folder and profile. Rejects unless the agent is live and has
// been past its startup dialogs.
list_skills(session_id: String) -> Vec<Skill>
// F36, ADR-0112. How much of its plan a profile has used, from the agent's CLI
// run once in an empty folder: { state: 'limits', limits: [{ window_minutes?,
// scope?, percent, resets_at? }] }, { state: 'signedOut' } or { state:
// 'noLimits' }. Rejects when the CLI does not answer or cannot be read. Saves the
// limits for usage_history.
profile_usage(id: String) -> AgentUsage
// F36, ADR-0115. One limit's current period and up to four past ones, oldest
// first: [{ starts_at, resets_at, points: [{ at, percent }] }]. Empty when none
// was saved. Starts no CLI.
usage_history(id: String, window_minutes: u32, scope: Option<String>) -> Vec<UsagePeriod>
// F3, ADR-0103. A single step of an explicit answer. observed carries the
// terminal id, epoch and cumulative position last parsed by xterm. Require
// the same output position, live agent, blocking question and last call.
// Input kinds are choice (1–9), down, previous, next, text (single line),
// clear and confirm. clear is Ctrl+U in Claude Code and Tab in Codex (ADR-0108).
// No call_id is a question Claude Code shows and has not recorded (ADR-0106).
// Refuse that for Codex, and once the transcript ends in a question.
chat_question_input(session_id: String, observed: TerminalOutputAck, call_id: Option<String>, input: QuestionInput) -> ()
// F3, ADR-0104. An image turn carries images [{path, external}], text,
// mentions and the number staged. Validate the entire batch before each
// step. Paste one quoted path without Enter. Submit only after the last
// image, on a fresh output position with the same PTY and ready prompt.
chat_image_input(session_id: String, observed: TerminalOutputAck, batch: ChatImageBatch) -> ()
// F3, ADR-0116. `services::chat_queue`. ChatQueue = { sessionId, terminalId?,
// paused?: interrupted | failed, cards: [{ id, text, mentions, state: waiting |
// sending | failed, error? }] }. Every change is answered by one `chat:queue`
// with the whole queue, never by the command.
// chat_queues is read once, by a renderer that has just loaded: a card still
// `sending` then belonged to the one before it and becomes `failed`.
chat_queues() -> Vec<ChatQueue>
// queue_chat rejects what send_chat or chat_image_input would refuse.
queue_chat(id: TerminalId, text: String, mentions: Vec<ChatMention>) -> ()
// Before any byte. Rejects unless the card is there and none is being sent.
// Without by_hand also unless it is first, `waiting`, and the queue is not
// paused and belongs to this terminal.
claim_queued_chat(id: TerminalId, card_id: String, by_hand: bool) -> ()
settle_queued_chat(card_id: String, error: Option<String>) -> () // None: it was sent, and goes
resume_chat_queue(id: TerminalId) -> ()        // gives the queue to this terminal
delete_queued_chat(card_id: String) -> ()
clear_chat_queue(session_id: String) -> ()     // all but one being sent

// dictation (F35, ADR-0105). Desktop only: `services::dictation` is Tauri state
// of its own, outside `AppState`, and a WSL window answers these itself.
// A model is parakeet | whisper.
dictation_status() -> DictationStatus          // models: [{ id, state: missing | downloading | ready, received_bytes, size_bytes }], unsupported?
dictation_microphones() -> Vec<Microphone>     // { id, name } of those connected. Opens none
dictation_download_model(model) -> ()          // resolves when it is there, or was cancelled
dictation_cancel_download(model) -> ()
dictation_delete_model(model) -> ()            // ends a dictation that is using it
dictation_start(id: String, options: DictationOptions) -> () // resolves once the microphone is live. `id` is the renderer's; options: model, language?, microphone?
dictation_stop(id: String) -> String           // what was said, empty when nothing was
dictation_cancel(id: Option<String>) -> ()     // None: whichever there is, for a renderer that has just loaded

terminal_output_ack(acks: Vec<TerminalOutputAck>) -> ()
terminal_output_resume(ids: Vec<TerminalId>, epoch: String) -> ()
terminal_output_focus(id: TerminalId) -> ()
terminal_resize(id: TerminalId, cols: u16, rows: u16) -> ()
terminal_kill(id: TerminalId) -> ()
terminal_list() -> Vec<TerminalStatusDto>       // every kind; `kind` says which
// The footer shell (F23, ADR-0031, ADR-0032). Separate from `terminal_spawn`
// because it shares only the PTY: no transcript probe, no IDE bridge, no tool
// server, no routine to mark started. `cwd` is required — there is no transcript
// to fall back to. No session id: a shell belongs to the project (ADR-0032).
// `client_key` is the renderer's pane key, round-tripped so a reloaded renderer
// can re-find the pane a live shell belongs to; Rust never reads it.
// `profile_id` runs the shell under that profile, over the project's, to sign in
// to it (F36). Without one it is the project's, as for every other shell.
shell_spawn(opts: ShellSpawnOpts) -> TerminalId  // terminal_id, client_key, project_id, cwd, cols, rows, profile_id?
// A shell's whole lifetime is the project it was opened in. Called by
// `Remove project` and by nothing about a session. The agent is killed by the
// caller's own `terminal_kill`, on the id it already holds.
shell_kill_for_project(project_id: String) -> ()
// The basename of the shell `shell_spawn` runs — `zsh`, `bash`, `fish` — so a
// chip can be labelled before its process exists and after it is gone (F23 as
// amended by F24). One value per app: `$SHELL`, else `/bin/zsh`.
shell_name() -> String
// F30 § "Installing an agent", ADR-0127. Runs the vendor's installer in a PTY of
// kind `installer`, once the human has confirmed the command `agent_installer`
// gave. Takes the agent and never a command. Streams, exits and is killed like
// every other PTY.
install_agent(opts: InstallOpts) -> TerminalId   // terminal_id, agent, cols, rows
// What `install_agent` would run, and the site it downloads from: { command,
// site }. Null while the agent's path is overridden. In a distribution it is the Linux
// installer, since the WSL server answers.
agent_installer(agent: String) -> Option<AgentInstaller>
// F30 § "Updating an agent", ADR-0129. Runs `<binary> update` in a PTY of kind
// `installer`, for an install that the vendor's installer made. Reads the disk again
// and refuses any other. `None`, with nothing started, when it would restart the agent's
// background server and the caller did not say that it may.
update_agent(opts: InstallOpts, may_restart_server: bool) -> Option<TerminalId>
// Probes for the claude binary so the UI can explain a missing CLI rather than
// failing at spawn time. Honours the F11 override, so this and the spawn path
// can never name different binaries — which is why it lives in `settings.rs`
// rather than beside the terminal commands.
check_claude_cli() -> ClaudeCliStatus
// The renderer's answer to `app:quit-requested`: kill every PTY, then let the
// window close (ADR-0005). The event only fires when Claude is *working*
// somewhere (ADR-0020); a close with idle PTYs kills them in Rust and never
// reaches the renderer.
app_quit_confirmed() -> ()
// TerminalStatusDto = { id, sessionId, projectId, status, attention, signal,
//   promptReady, lastActivity, kind, clientKey, cwd, agent, modes }. Shells
//   have a null sessionId.
// modes is the input modes the program has on, such as mouse reports, in the
// order to set them, for the xterm a reload builds (ADR-0120).
// attention is permission | question | auth | input | null (ADR-0082).
// signal is idle | done | error | action_required | null (F28, ADR-0084).
// action_required is a Codex title with no report, and F31's request (ADR-0097).
// promptReady says Chat may send (F3, ADR-0110): the turn is over, as
// waiting_input or awaiting_process, nothing unsent was typed in Terminal, and
// the root reports idle, done or error (ADR-0116), or reports working over a
// child while the PTY is quiet. Never from a title.
// The four fields travel atomically in terminal:status on any change.
// Work guards always read status. A request can coexist with awaiting_process.
// status is `working | awaiting_process | waiting_input | stopped | unknown`
// (F10, F30). There is no `idle`, and `running` was renamed `working` when its
// meaning narrowed — a live PTY at the prompt is `waiting_input`, not `working`.
// `awaiting_process` is idle with a background shell of the agent's own still
// running (ADR-0077).

// files
read_file(path: String, max_bytes: Option<usize>) -> FileContents     // size, binary + truncated + lossy flags
// The one command that writes a file's contents (F26). Atomic:
// canonicalise (so a symlinked `.env` writes its target), temp file in the same
// directory, copy the original's mode, fsync, rename over. Creates the file if
// it has gone; never creates a parent directory. Project files only — never an
// agent's store (ADR-0039), and never exposed to agents over the MCP tool
// server (ADR-0029), which have `Write` and `Edit` of their own. It answers
// with the file it just wrote, as `read_file` would describe it: the renderer's
// cached read is stale the instant this returns, and the two alternatives are
// re-reading a file we just held or recomputing the line count in TypeScript —
// a second definition of an answer Rust already has.
write_file(path: String, contents: String) -> FileContents
// Rename in place, from the tree (F12, ADR-0126). `new_name` is a name, not a
// path. Answers with the new path. Never replaces: see § `file_ops`.
rename_path(path: String, new_name: String) -> String
// An empty file or folder in `parent`, from the tree (F12, ADR-0126). Answers with
// its path. Never replaces, and never makes the parent.
create_path(parent: String, name: String, is_dir: bool) -> String
// Copy beside itself under the first free name, from the tree (F12, ADR-0126).
// Answers with the copy's path.
duplicate_path(path: String) -> String
// Copy files from anywhere into a folder, from the tree (F12, ADR-0126).
paste_files(paths: Vec<String>, into: String) -> PasteOutcome
// Move to the OS trash, from the tree (F12, ADR-0027, ADR-0126). Per path: what
// went, and what did not with its reason. Never deletes for good by itself: see
// § `file_ops` for the question Windows asks.
trash_paths(paths: Vec<String>) -> TrashOutcome
// Images for the viewer (F7): base64 + a mime sniffed from the magic bytes,
// never from the extension. Refuses a non-image or an oversized file rather
// than truncating — half a PNG is a decode error, not a smaller PNG.
read_image(path: String, max_bytes: Option<usize>) -> ImageContents
// PDFs for the viewer (F7): the whole file as base64 for pdf.js to parse in the
// renderer. Refuses anything not starting `%PDF-`, and anything over its own
// 32MB cap — larger than an image's because a scan legitimately is. No mime (it
// can only be one thing) and no page count (pdf.js reads it from these bytes).
read_pdf(path: String, max_bytes: Option<usize>) -> PdfContents
// Media for the viewer (F7, ADR-0057): a verdict and a URL, and no bytes at all
// — the element fetches the file from the loopback media server in the ranges it
// asks for. Reads 512 bytes to sniff the container, then publishes that one file
// to the server, which is the only thing that ever adds to it. Refuses a positive
// mismatch (a picture, a PDF, an archive, text) and plays an unrecognised
// container anyway; see the ADR for why those differ.
probe_media(path: String) -> MediaProbe
list_dir(path: String, root: Option<String>) -> DirListing            // one level, capped, git-ignored flagged
// Batch stat for the terminal's link provider (F19): is each of these a file,
// a directory, or nothing? One call per hovered line, so it takes a list.
path_kinds(paths: Vec<String>) -> Vec<PathKind>                       // file | directory | missing
// The viewer's watch on the file it has open (F7). One at a time: `watch_file`
// replaces whatever was being watched, and the renderer releases it on close.
// `unwatch_file` names the path so a cleanup that lands after the next file's
// `watch_file` is a no-op rather than a killed watch; it answers whether it
// stopped anything.
watch_file(path: String) -> ()
unwatch_file(path: String) -> bool
// Why this renderer is a fresh one (F17, ADR-0059). `Some(sentence)` when the
// last web process crashed and the view was reloaded under the reader, `None`
// otherwise — which is every boot but those. **Asked, not emitted**: at the
// moment of the crash there is no renderer to receive an event, and one emitted
// after the reload races the listener being registered. Cleared as it is
// answered, so asking on every boot is safe.
webview_crash_notice() -> Option<String>
// Bring the window to the front: un-minimised, raised and focused (F31). What
// a click on a desktop notification calls. A command and not the window API,
// because on GNOME `unminimize` is ignored for a minimised window and
// `set_focus` is skipped while it is minimised; on Linux this also calls GTK's
// `present`. Every step is best effort and nothing is returned: a desktop that
// refuses focus is not an error.
focus_window() -> ()
// Whether `sops` can be driven at all (F27), for the viewer's Decrypt control:
// found on the child PATH, what version it reports, and whether that is under
// the 3.9 floor. Asked before the control is pressed, so a missing or too-old
// install is a control that says why rather than one that fails when clicked.
// Reads no key material and touches no file.
sops_status() -> SopsStatus
// Decrypt one SOPS file (F27). The plaintext is returned to the renderer and
// **never written anywhere**: `sops` puts it on stdout, it lands in the
// viewer's buffer, and no draft, index or diff ever sees it. Errors arrive
// classified — none of your keys, no key material at all, a MAC that no longer
// matches — with `sops`'s own words kept on the end rather than swallowed.
// `aws_profile` is the viewer's AWS profile choice for a file keyed by AWS KMS,
// set as `AWS_PROFILE` on that one child and never written into the file.
sops_decrypt(path: String, aws_profile: Option<String>) -> String
// Encrypt the viewer's buffer and write it over the file (F27, ADR-0045). The
// recipients come from the file being replaced, not from `.sops.yaml`, and the
// result is verified against them before anything is written. Plaintext goes in
// on stdin; the only thing written is the ciphertext, through `write_file`.
sops_encrypt(path: String, plaintext: String, aws_profile: Option<String>) -> FileContents
// The AWS profiles a SOPS file could be decrypted with (F27 § "Choosing the
// AWS profile"), or `null` when its metadata names no AWS KMS key, which is
// what hides the picker on every other file. Profile names and account ids from
// the shared config and credentials files; no credential is read into it.
sops_aws_context(path: String) -> Option<SopsAwsContext>
// Show a path in the desktop's file manager with the file **selected** (F7,
// ADR-0033) — a different question from `plugin-shell`'s `open`, which hands
// the file to the application that owns its type. NotFound on a path that has
// gone, InvalidInput on a relative one, Process when the desktop has no way to
// be asked at all.
reveal_in_file_manager(path: String) -> ()
// Files and folders on the system clipboard, for another application to paste
// (F12). Fails, and leaves the clipboard alone, if one of them is gone. The desktop
// answers it in a WSL window, with the paths Windows opens (ADR-0098).
copy_files(paths: Vec<String>) -> ()
// Whether the clipboard has files, which on macOS reads none of them, and the files
// (F12). Both answered by the desktop, like copy_files. `unreachable` is a WSL
// window's.
clipboard_offer() -> ClipboardOffer   // "files" | "nothing" | "unreachable"
clipboard_files() -> Vec<String>
// NOTE: file_diff(path, original, modified) -> DiffPayload was specced and
// never built. Monaco's createDiffEditor (ADR-0007) diffs two strings itself,
// so a Rust hunk list has no consumer. Dropped in ADR-0009; the diff viewer is
// fed by git_blob + read_file.

// git (ADR-0009). Every one of these is an async command running its libgit2
// read on the blocking pool (ADR-0035): a sync command runs on the main thread,
// and a walk there froze the window for as long as the repository took.
git_status(project_path: String) -> GitStatus                         // whole repo, grouped, capped
git_blob(path: String, rev: GitRev) -> Option<FileContents>           // rev = head | index
// graph (F18). All three registered 2026-08-17 with the rail; this block said
// "PLANNED, none of these three are registered yet" until 2026-08-21.
git_graph(project_path: String, offset: usize, limit: usize) -> GitGraph   // lanes assigned in Rust
git_commit(project_path: String, sha: String) -> Option<GitCommitDetail>   // body + changed files
git_blob_at(path: String, commit: String, max_bytes: Option<usize>) -> Option<FileContents>
// worktrees (F21, ADR-0019). Every checkout git knows, main and linked.
// Read-only like the rest, and it doubles as the IDE bridge's path scope.
git_worktrees(project_path: String) -> Vec<GitWorktree>

// forge (F33, ADR-0082). Each one spawns `gh` or `glab` on the blocking pool;
// the checks and the list reach the network. None of them fails for a CLI
// missing, signed out or offline: those are states in the payload.
check_gh_cli() -> ForgeCliStatus                              // honours github.binary
validate_gh_binary(path: String) -> ClaudeCliStatus           // the override field's blur check
check_glab_cli() -> ForgeCliStatus                            // honours gitlab.binary
validate_glab_binary(path: String) -> ClaudeCliStatus         // the same, for glab
forge_pull_requests(checkout_path: String) -> PullRequests    // every PR (or MR) whose head is that branch, and their stacks
// the ones linked to a session (ADR-0101). A link is named by its URL.
linked_pull_requests(session_id: String) -> Vec<LinkedPullRequest> // asks each forge; latest link first, each with its stack
link_pull_request(session_id: String, url: String) -> Option<String> // by hand, so it undoes an unlink; why not, or null
unlink_pull_request(session_id: String, url: String)
undo_unlink_pull_request(session_id: String, url: String)    // the link as it was; asks no forge
pull_request_sessions(url: String) -> Vec<PullRequestSession> // linked to it, in any project

// linear (F34, ADR-0094). None of them fails for a refused key, an offline
// network or a locked keychain: those are states in the payload. The key goes in
// through `linear_connect` and no command hands it back.
linear_status() -> LinearStatus                               // opens the keychain, asks Linear
linear_connect(key: String) -> LinearStatus                   // this attempt's; stored only when `connected`
linear_disconnect() -> LinearStatus                           // `message` when the key could not be deleted

// issues (F34). The scope is `{ kind: 'session' | 'project', id }`. The first
// reads the store and answers offline; the next two ask the project's tracker,
// and like the commands above their failures are states.
linked_issues(tracker: Tracker, scope: IssueScope) -> Vec<LinkedIssue> // latest link first
refresh_issues(project_id: String, scope: IssueScope, by_hand: bool) -> IssueAnswer // stores the answer; `issues` is empty
search_issues(project_id: String, text: String) -> IssueAnswer // '' = open ones; a key, number or URL; else a search
link_issue(session_id: String, issue: Issue)                  // by hand, so it undoes an unlink
unlink_issue(session_id: String, tracker: Tracker, workspace_id: String, issue_id: String)
default_tracker() -> TrackerChoice                            // the setting, or what the connection implies
project_tracker(project_id: String) -> ProjectTracker         // what the choice comes to; may run `gh` or `glab auth status`
set_project_tracker(project_id: String, tracker: Option<TrackerChoice>) // null = the app's default

// memory / plans — PLANNED. Neither is registered yet (roadmap item 2 (#14)).
// `read_claude_md` / `write_claude_md` were here and are dropped: F26 makes
// every text file editable, so the tree reads a path and `write_file` writes
// one. A per-file command pair would be a wrapper around both.
list_plans(project_path: String) -> Vec<PlanRef>
read_plan(path: String) -> String

// settings (F11). The key is a mirrored union, not a free string; the value is
// a String, and `None` means unset.
get_setting(key: SettingKey) -> Option<String>
set_setting(key: SettingKey, value: Option<String>) -> ()
// Probe one path as if it were the binary override, without saving it — what
// the settings page's override field validates with on blur.
validate_claude_binary(path: String) -> ClaudeCliStatus

// updates (F14, ADR-0064). Checks the channel the `updateChannel` setting names
// and hands back the plugin's own `Update` resource id, so download and install
// stay the plugin's commands. `update` is None when nothing is newer.
// installOnRestart is true on Windows, where installing exits the process.
check_update() -> UpdateCheck { channel: "stable" | "alpha", update: Option<UpdateMetadata>, installOnRestart: bool }
// Run before launching NSIS (ADR-0098). Reject if another factorai process
// could lose its sessions, including a separate WSL workspace.
ensure_single_instance_for_update() -> ()
```

## Tauri events (Rust → JS only)

| Event                  | Payload                              | Source              |
| ---------------------- | ------------------------------------ | ------------------- |
| `indexer:progress`     | `{ processed, total, phase }`        | IndexerService      |
| `sessions:changed`     | `{ projectId, sessionIds: [...], issues, pullRequests }` — `issues`: one names an issue it did not name before (F34); `pullRequests`: one has a linked pull request it did not have (F33) | watcher |
| `terminal:data`        | `{ id, epoch, through, bytesB64: base64 }`              | TerminalManager     |
| `terminal:status`      | `{ id, status, attention, signal, promptReady, lastActivity }` | TerminalManager |
| `terminal:exit`        | `{ id, code, killed }`               | TerminalManager     |
| `dictation:level`      | `{ id, level }` | the microphone, every 80 ms while it is open; `level` is 0 to 1 (F35) |
| `dictation:ended`      | `{ id }` | the microphone closed by itself. `dictation_stop` still answers (F35) |
| `dictation:model`      | `DictationStatus` | every change to a speech model, and a download five times a second (F35) |
| `chat:queue`           | `ChatQueue` | a session's whole queue, after each change. No cards: it was just emptied. A cut turn pauses it before its `terminal:status` leaves (F3, ADR-0116) |
| `session:adopted`      | `{ id, provisional, adopted, projectId }` | TerminalManager — a Codex session took its agent's id (F30, ADR-0062) |
| `session:worktree`     | `{ sessionId, path, branch }`        | IDE bridge (F21)    |
| `routine:fire`         | `{ routineId, routineName, projectId, sessionId, prompt, cwd, openTab }` | RoutineRunner (F22). `openTab` is already resolved against the app-wide default (ADR-0076) |
| `routines:changed`     | `{ projectId }`                      | routines service (F22 slice 3) |
| `file:changed`         | `{ path }`                           | FileWatch (F7)      |

`session:worktree` is the one event whose source is the IDE bridge rather than a
service, and it fires **after** the write to `session_worktrees`, never before:
the renderer's job is to render a fact, and an event that arrives ahead of its
row is a fact the next reload disagrees with (F21).

**`routine:fire` is the one event that is not allowed to be the only copy of what
it says** (ADR-0030). An emit reaches whoever is listening at that instant and
nobody else, and this one is emitted from `setup()` on launch — before the webview
has loaded the bundle. So it is a *reminder* of a `routine_claims` row: re-emitted
every tick until the session starts, and readable on demand through
`routine_pending_fires`. Any future event that asks the renderer to *do* something,
rather than to render something, inherits the same requirement.

PTY output is base64-encoded bytes, not UTF-8 strings — Claude prints ANSI
that contains invalid UTF-8 boundaries when chunked. The renderer decodes
into a Uint8Array and writes straight to xterm.

## Services

### `IndexerService`

Single struct, owns a tokio task and a handle for the watcher. Public API:

```rust
impl Indexer {
  pub fn for_app(db: Db, app: AppHandle) -> Self;
  pub fn with_callbacks(db: Db, on_progress: ProgressCb, on_changed: ChangedCb) -> Self;
  pub fn full_scan(&self) -> AppResult<()>;
  pub fn scan_dir_path(&self, profile_id: &str, dir: &Path) -> AppResult<()>;
  pub fn scan_live_codex(&self) -> AppResult<()>; // once a second, from the watcher (F30)
}
```

**Corrected 2026-09-20.** It is `Indexer`, not `IndexerService`; the scan is
synchronous on a named `std::thread` rather than a tokio task; and the parser is
`services::jsonl::EventIter` over a `std::io::BufReader`, not
`tokio::io::BufReader::lines()`.

Scan algorithm: walk the projects directory, and for each `.jsonl` compare
`(mtime, size)` against the row and parse only if they differ or
`parse_version` is behind.

**When it does parse, it parses the appended tail, not the file** (PERF-03,
`10-performance.md`). Transcripts are append-only, so the row carries
`indexed_bytes` — where the last pass finished — and the next pass seeks there
and reads on, appending to `messages` rather than deleting and rebuilding the
session's rows. On a 31MB transcript one appended turn costs 32ms instead of
4.7s.

Four things send it back to a full parse, and each of them is a way the prefix
could have stopped being what was already read: `parse_version` is behind, the
row predates migration 0021 and so has no `title_kind` to settle a tail title
against, the file is smaller than `indexed_bytes`, or the byte at
`indexed_bytes` is not a line boundary (a transcript rewritten to the same size
or larger). The parser streams a line at a time either way, so memory is bounded
by the longest line rather than by the file.

### `WatcherService`

Wraps `notify::RecommendedWatcher` with a debounced channel (500ms,
implemented with `tokio::sync::mpsc` + a coalescing buffer). Emits batched
change events. Watches `~/.claude/projects` recursively but ignores
non-`.jsonl` files.

Once a second it also asks for what no event says: `scan_live_codex`, for the
running Codex sessions whose rollout grew while it stayed open, and
`scan_codex_file` again for a new rollout that had no first line yet (F30
§ "Discovery").

### `FileWatch`

The watch on **one** file: whatever the viewer has open (F7). A
`Mutex<Option<Active>>`, where `Active` is the path plus a
`notify_debouncer_mini::Debouncer` held only to be dropped — dropping it stops
the debouncer thread and releases the backend watch, so an app with no viewer
open holds neither.

Three decisions worth keeping:

- **The watch is on the parent directory, non-recursive, filtered by file
  name.** A watch on the file follows the inode, and an agent that saves by
  writing `foo.md.tmp` and renaming it over `foo.md` leaves that watch pointing
  at an inode nothing will touch again. The directory sees the write, the
  rename, the delete and the recreate.
- **Debounce is 250ms**, shorter than the indexer's 1s: this one decides how
  long the file you are looking at keeps showing text that is no longer in it,
  and it still collapses a rewrite that arrives as truncate-then-fill into one
  refresh.
- **`unwatch` is path-scoped.** The renderer's close and its next open are two
  calls; a bare `unwatch()` arriving late would kill a watch that had already
  moved on.

The event carries the path only — the contents come back through `read_file` /
`read_image` / `read_pdf`, so a refresh cannot show something a reopen wouldn't,
and no bytes cross the bridge for a file the reader has left.

### `TerminalManager`

Windows uses portable-pty's command builder with ConPTY. `CreateProcessW`
receives the pseudoconsole and a kill-on-close Job Object together, so even a
launcher that immediately starts another process stays inside the job.
Stopping the session, the launcher exiting or the application terminating
closes the job. Folder watching uses the native notify backend.
Windows reveal uses Explorer. WSL projects use the Linux implementations
inside their selected host (ADR-0098).

Owns the `DashMap<TerminalId, Terminal>`. On `terminal_spawn`:

1. Resolve binary via `find_claude_binary()` (see below).
2. Build argv: `[claude, <flag>, <session_id>]`, where the flag comes from the
   transcript probe under "Session ids" — with cwd from options or the
   session's last known cwd.
3. Open PTY via `portable_pty::native_pty_system().openpty(size)`.
4. The renderer supplies a fresh canonical UUID in `terminalId` for both
   spawn commands (ADR-0085). Reject malformed or live duplicate IDs before
   launching. Return that same ID. The reader fills a buffer on a blocking
   thread and a flusher emits ordered `terminal:data` pieces. The waiter
   reaps the child and sets Stopped. After the last flush and its receipt,
   remove the handle and emit exactly one `terminal:exit`. A descendant can
   keep the slave open. Allow 500 ms after child exit for the reader, excluding
   time blocked on capacity. A stopped consumer must still be able to resume.
   A factorai kill releases the wait for receipts immediately. Quit
   cancels outstanding waits. Never emit data after exit.

**Output credit (ADR-0086).** Count raw bytes. The event's `through` is
the exclusive cumulative offset in this PTY's stream. The epoch starts
as the terminal UUID. `terminal_output_resume` changes the listed streams
to a fresh renderer UUID, resetting their send cursors to the last receipt.
Repeating the same resume is harmless. `terminal_output_ack` accepts
`{ id, epoch, through }` entries for complete events in the current epoch.
Ignore stale epochs, duplicate, regressive, unknown and unsent offsets.
Receipts release the entire prefix and wake waiting readers.
`terminal_output_focus` moves the window reserve to the named terminal.
Killing and writing input do not acquire output capacity. A confirmed stop
cancels the receipt wait immediately. Emit already admitted bytes and drain
any further PTY output without displaying it so a child closing a full
slave can finish even when its renderer is gone.

**A second kind of PTY, since F23: the footer shell** (ADR-0031, ADR-0032).
`spawn_shell` runs bare `$SHELL` through the same `spawn_inner`, so the cwd
refusal, the `child_env` diff, the reader and the waiter are shared — and skips
steps 1, 2 and the bridge entirely. The handle carries a `kind`, and
`session_id` is `Option<String>`, `None` for a shell — so the four passes that
mean "the session" get asked which kind they mean rather than remembering to
filter: `next_session_id`, `live_session_ids`, `working_count` and
`resync_ide_status`. A shell's `OSC 0` is read by nobody: it is not classified
as a status, because a shell sets titles too and classifying one would report
the user's prompt as Claude working, and since F24 it is not a name either —
the chip is labelled with the shell's basename from `shell_name`.
`shell_kill_for_project` is the whole of a shell's lifetime rule, alongside the
reap that kills a pane whose own cwd has gone.

**A third kind: the installer** (F30 § "Installing an agent", ADR-0127).
`spawn_installer` runs the command of the agent's descriptor in the human's home,
through `bash -o pipefail -c`, or PowerShell with `$ErrorActionPreference =
'Stop'`, so that a failed download is a failed install. It has no session and no
project, so none of the passes above count, reap or resume it, and it runs in
factorai's own environment with no profile's store set. Its `client_key` is
`install:<agent>`, for a renderer that reloads. On Linux and macOS, ending one,
by `terminal_kill` or by quitting, signals its **process group**: `SIGTERM`, then
`SIGKILL` 300 ms later, also when the leader itself ignores the hangup. The waiter
does it before it reaps the leader, so the group's id cannot belong to another
process yet.

**An agent's updater is of the same kind** (F30 § "Updating an agent", ADR-0129).
`spawn_updater` runs the binary itself, with no shell, and sets the store that
`agent_updates` named for it. Only `~/.claude` and `~/.codex` are left unsaid: unlike a
session, it also names a store that factorai itself was started with. Its `client_key`
is `update:<agent>`. Both kinds of run have `CODEX_NON_INTERACTIVE=1`: Codex before 0.135.0
runs its installer without it, and a question in this output has nobody to answer it.

5. **Status comes from the live PTY reader** (F10, F30, ADR-0082). The
   descriptor selects Claude reports with title fallback, Codex reports with
   titles for ID adoption and fallback (ADR-0099), or no status capability. The reader runs before buffering for
   display. Only that reader can negotiate. A reply is fixed and only the
   first exact query in the first ten seconds of a Claude PTY is eligible.

   Claude's idle watch samples the process tree every 1.5s (ADR-0077) while
   the source can depend on a shell. This includes a root request, a missing
   root after negotiation and a working root with a reported worker.
   A sample belongs to one source revision. Discard it after a newer
   observation or exit, even if the visible status happens to match again.
   `transition_status` orders the reader, watcher and waiter. Read the tree
   outside that lock. Emit execution and attention in a single event and
   clear attention on exit.

**The child's environment is ours, as a diff** (`services/child_env`). A session
inherits our env, because `HOME`, `USER`, `SHELL`, `SSH_AUTH_SOCK`, `LANG`, the
proxy variables and `NODE_EXTRA_CA_CERTS` are exactly what a shell in a project
needs. A minimal environment built by hand is a long tail of subtler bugs — git
over SSH stops working, output stops being UTF-8, a corporate CA bundle goes
missing — so `changes_for_current_env()` never constructs one; there is no
`env_clear` and no hardcoded environment anywhere on this path. Three things about
"ours" are nonetheless wrong for a child, and all three are fixed in that one
helper, at the one place a child is spawned.

#### `PATH` comes from the login shell, not from us

A GUI application does not have the user's `PATH`. Launched from Finder, the
Dock, LaunchServices or a `.desktop` file it inherits launchd's / the session
manager's environment, and no rc file has ever run in the process — so Homebrew
(`/opt/homebrew/bin` on Apple Silicon, `/usr/local/bin` on Intel) is absent, and
so is every version-manager shim (nvm, mise, asdf, fnm, volta). A session handed
that `PATH` breaks in everything that resolves a program by name, and none of
the breakage names the cause:

- A hook runs as `/bin/sh -c "<command>"`. `/bin/sh` is found because it is
  invoked absolutely; the bare `bash` *inside* the command goes through `PATH`
  and isn't — `SessionStart:startup hook error … /bin/sh: bash: command not
  found`. The plugin invoking `bash` by name is correct and is the messenger,
  not the bug; rewriting hook commands to use absolute paths is not the fix.
- A stdio MCP server is launched as `npx` / `node` / `uvx` / `docker` and fails
  its JSON-RPC handshake — `Failed to reconnect to <server>: -32000`. (A server
  listed as "needs authentication" is unrelated: that is OAuth awaiting login.)
- A `statusLine` command fails silently, with no banner at all.
- `git`, `gh`, `pnpm`, `uv` and everything else the agent runs from `Bash`.

The tell is that the same config works when `claude` is started from a terminal.
That difference *is* the diagnosis.

So `services/shell_path` **asks a shell** — the `fix-path-for-mac` pattern VS
Code and most Electron developer tools use, treated as prior art rather than
reinvented. `$SHELL -ilc 'printf "%s" "<START>${PATH}<END>"'`, once, on a thread
spawned from `setup()` so the window never waits on `~/.zshrc`, cached in a
`OnceLock` for the app's lifetime. Five details are what make it work on real
machines rather than in principle:

- **Both flags.** `-l` sources `~/.zprofile`, where Homebrew's `shellenv`
  usually lands; `-i` sources `~/.zshrc`, where nvm / mise / asdf usually land.
  Either alone misses half of them.
- **Sentinels, not raw stdout.** An interactive shell talks — MOTD,
  powerlevel10k's instant prompt, `direnv`, version-manager banners.
- **Stdin from `/dev/null`, and a 5s timeout**, because an interactive shell may
  block waiting to be typed at. The wait is for the shell and not for the end of
  its output, which a program started from an rc file can hold open for good
  (§ "What a child prints"). The child is killed afterwards in every case, the only
  thing that stops a stuck shell outliving the app.
- **`$SHELL`, not an assumption of zsh.** `/bin/zsh` is only the guess for when
  `$SHELL` is unset, and no further shells are tried after it: a `$SHELL` that
  cannot be run is pathological, and the fallback floor is a better answer than
  a cascade that quietly consults rc files the user does not use.
- **A floor when that fails**, exercised whenever resolution errors or times
  out: `/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`.
  Both Homebrew prefixes, because one of them is wrong on half of macOS.

Empty entries are dropped from whatever comes back, and a `PATH` with nothing
left in it is refused: an empty entry means the current directory, and a
session's cwd is a project checkout someone else may have written to. The value
is handled as bytes throughout, since a `PATH` is not required to be UTF-8 and
lossy conversion corrupts an entry rather than failing.

At startup, `warm()` also checks that `bash` and `node` resolve against the
`PATH` it settled on, and warns with both if not. A clear "could not resolve
your shell environment" line in the log beats `/bin/sh: bash: command not found`
surfacing three layers down as a hook error.

Note what is *not* the fix: patching `env.PATH` in `~/.claude/settings.json`.
That is a per-machine workaround which fixes nothing for anyone else and masks
this during testing.

#### And the AppImage runtime comes back out

Under an AppImage "ours" is the user's environment with `linuxdeploy`'s private
runtime pushed in front of it, and handing that on means every session, and
everything it runs, resolves libraries and data files out of a squashfs mount
belonging to a different program. Observed: `PYTHONHOME=$APPDIR/usr/` kills any
`python3` with
`ModuleNotFoundError: No module named 'encodings'`, and
`LD_LIBRARY_PATH=$APPDIR/usr/lib/…` makes another GTK binary load *our*
WebKitGTK, which then can't find its own helper processes.

The rule is one sentence — **drop the path-list entries that live inside an
AppImage runtime mount**, and unset anything left empty — because AppRun builds
each of them as `$APPDIR/…:$ORIGINAL`, so removing our entries leaves exactly
what the user had. No list of variable names is hardcoded: AppRun's set has
grown before, and a name list would silently stop covering it. A value with no
such entry is passed through byte for byte rather than split and rejoined, so the
rewrite can't touch a `GTK_THEME=Adwaita:dark` or an `LS_COLORS`. `APPDIR` /
`APPIMAGE` / `ARGV0` / `OWD` go too — leaving one behind while the paths it names
are gone is worse than either.

**"A runtime mount" is wider than `$APPDIR`, and it had to be — corrected
2026-08-20.** `$APPDIR` is the mount *this process* runs from, so matching only
it strips only the newest layer of a nested launch. Found on the machine this app
is developed on: an agent session under a release build had `APPDIR` correctly
unset and that build's mount correctly gone from every path, and still carried
**two older mounts** in `LD_LIBRARY_PATH`, `PATH`, `XDG_DATA_DIRS`, `PYTHONPATH`,
`PERLLIB`, `QT_PLUGIN_PATH` and the `GST_*` pair — the app had been launched from
inside an older copy of itself and inherited them. So `pnpm dev` in that session
still died on `WebKitNetworkProcess`, from a build that already had this module.

So an entry is also ours to drop when any of its path components is a `.mount_*`
directory, which is what the AppImage runtime names its squashfuse mountpoint.
Both halves earn their place: `$APPDIR` is authoritative and covers a mountpoint
not named like one (`--appimage-extract-and-run` gives a `squashfs-root`), and
the shape covers every mount `$APPDIR` cannot know about. It is matched on the
path component, not on `/tmp/.mount_`, because `TMPDIR` is the user's to set.

Two consequences worth stating, because both reverse something this spec used to
say:

- **A mount that is not ours goes too.** The old reasoning was that "two
  AppImages running at once is ordinary", so a sibling mount was not ours to
  touch. The premise was wrong — two AppImages side by side never appear in each
  *other's* environment, since the runtime only prepends to its own process tree.
  A sibling mount can only be in ours if we were launched from inside it, and
  then its squashfs is as wrong for our child as our own.
- **It is no longer a no-op outside an AppImage.** A dev build has no `$APPDIR`,
  so under the old rule a `pnpm dev` spawning a session stripped nothing at all —
  while inheriting a mount from the agent shell that started it. That is the
  daily case here: the app being developed from inside a session of the released
  app. With no `$APPDIR` *and* no mount anywhere, it is still a no-op.

**It is expressed as a diff, and that is load-bearing.**
`CommandBuilder::new()` seeds itself from `std::env::vars_os()`, so the child
already holds everything we have and `env()` only ever *overrides* a key.
Handing it a freshly-computed clean environment therefore changes nothing about
the variables that matter, because the ones to drop are exactly the ones such a
list omits — and an omitted key keeps its inherited value. `EnvChanges` splits
`remove` from `set` and `apply_to` issues `env_remove` for the former; removals
have to be spoken aloud.

v0.5.0 shipped that bug: the rule was right, unit-tested nine ways, and applied
nothing. The regression test drives a real `CommandBuilder` and asserts
`get_env("APPDIR")` is `None` — reintroduce the fault and it is the only test
that fails, which is precisely why the others weren't enough.

**The two rules meet on `PATH`, and the order matters.** `with_path` has the last
word on that key, so it first takes `PATH` out of whatever the strip decided
about it — a stale `remove` left behind would have `apply_to` unset the
variable we are there to set. The value then goes through the strip anyway,
because the shell we asked inherited *our* `PATH` and both zsh and bash extend
the one they are given rather than build a fresh one: on a machine running the
AppImage, `$SHELL -ilc` demonstrably answers with `$APPDIR/usr/bin` still on the
front. If the strip empties it, the floor is used.

**And the same lesson applies one level out**, which is why
`terminal::tests::a_child_runs_with_the_login_shell_path` spawns a real PTY
running `printf '%s' "$PATH"` and compares it to `shell_path::child_path()`.
Every test at the `EnvChanges` layer still passes with the
`changes_for_current_env()` call deleted from the spawn site; that one does not.
A right rule that never reaches the process is the failure mode this module has
already shipped once.

Note this is a *second*, independent source of the `XDG_DATA_DIRS` breakage
described in `.claude/skills/backend-conventions/SKILL.md` § Tauri gotchas — that
one is Turborepo stripping the
variable, this one is the AppImage prepending to it.

#### And `CLAUDE_CODE_CHILD_SESSION` goes, or transcripts stop existing

Found 2026-08-18 while probing the CLI for F10's title sequences: a `claude` that
inherits `CLAUDE_CODE_CHILD_SESSION` starts with **transcript saving off** and
says so in its banner — `Transcript saving is off — inherited
CLAUDE_CODE_CHILD_SESSION marker`. The variable is how Claude Code marks a
process it spawned itself, so any session factorai launches while running under
one inherits the marker and writes no `.jsonl` at all.

That is not a cosmetic loss. No transcript means no row for the indexer, nothing
to search, and `session_flag`'s probe (ADR-0008) sees no file — so the *next*
launch of the same id picks `--session-id` on an id Claude already knows and
fails with "already in use". The symptom appears one step removed from the cause,
exactly like the `PATH` class of bug above.

It is stripped for the same reason `$APPDIR` is: it describes our process, not the
child's. Same rule shape, same helper, and it is why that helper strips rather
than constructs — a hand-built environment would never have contained this
variable, but it also would not have contained `SSH_AUTH_SOCK`.

On `terminal_kill`: signal child (`child.kill()`), drop the PTY pair.

On window close (`tauri::WindowEvent::CloseRequested`) — two counts, two
different jobs (ADR-0020): `working_count()` decides whether to ask,
`live_count()` says what dies.

1. If **`working_count() > 0`**, prevent close and emit
   `app:quit-requested { liveCount, workingCount }` to the frontend, which
   shows a confirm dialog naming both numbers.
2. If confirmed (`app_quit_confirmed` command), call `kill_all()` on the
   manager (SIGTERM, then SIGKILL after 500ms grace), then `app.exit(0)`.
3. If cancelled, dismiss.
4. If **nothing is working**, no event and no dialog —
   call `kill_all()` here, synchronously, and let the close proceed. The
   confirm was the only caller of `kill_all` on a close, so skipping the
   dialog without this would leave those children to `Drop`, which the
   exit path does not promise to run. Synchronous because the 500ms
   SIGTERM grace has to elapse before the process goes. With no PTY live it
   still ends a usage question that is running (ADR-0112), and returns at once
   when there is none.

`kill_all()` is also wired to `Drop` on `TerminalManager` as a last-ditch
backstop so we never leak children on crashes. **No orphan zombies, ever.**

### Session ids

factorai names its own sessions — see ADR-0008 for why. Two consequences for
this module.

*Scoped 2026-09-22 (F30): everything in this section is Claude's `Spawn`
capability, `IdSource::Ours`. Codex takes no id at launch; its sessions start
under a provisional id and adopt the uuid Codex writes into the terminal title —
[ADR-0062](adr/0062-a-session-id-the-agent-mints-is-adopted-from-its-title.md),
F30 § "A new Codex session, and the id it gets". `SpawnOpts` gains
`agent: Option<AgentId>` for the launch override, and `start_session` returns
`{ id, provisional }`. `session_flag` is unreachable for a Codex spawn and a
test asserts its argv never carries `--session-id` or `--resume`.*

**`SpawnOpts` carries `{ session_id, project_id, cwd?, cols, rows,
initial_prompt? }`.** There is no `resume_session_id` and no mode flag: the
caller supplies the id, and `session_flag()` decides how it reaches the CLI by
probing for `<claude_dir>/projects/<project_id>/<session_id>.jsonl`.

**`initial_prompt` appends one positional argument** to whichever argv the probe
chose, so a routine's prompt arrives as `claude --session-id <id> "<prompt>"` or
`claude --resume <id> "<prompt>"` (F22, ADR-0026 § 4). It is `None` for every
human-started session, which is every caller but the routine runner. Passing it
as argv rather than writing it into the PTY is what makes the delivery atomic —
a write races the CLI's own startup and lands in a trust dialog when it loses.

| transcript | argv                          |
| ---------- | ----------------------------- |
| exists     | `claude --resume <id>`        |
| missing    | `claude --session-id <id>`    |

Probing per spawn (rather than remembering how a session started) is what
makes Restart correct for a session that was created new and has since been
messaged.

The transcript is located from the **folder**, via
`agents::claude::transcript_path(claude_dir, cwd, session_id)`. It used to be a
join on `project_id`, back when that was the encoded directory name; a project
id is a uuid now and says nothing about where Claude writes. The folder is
exactly what Claude encodes, and it is the only thing we have for a project
Claude has never run in — which is precisely the case that needs
`--session-id`.

**And so the folder is not simply `opts.cwd`. Corrected 2026-08-21** —
`resume_cwd()` asks the index where this session was recorded as running and uses
that instead when it finds a transcript there. Without it, a session whose
transcript lives anywhere other than the folder the caller named — started in a
subdirectory, or in another worktree (F21) — misses the probe, claims
`--session-id` for an id Claude already knows, and loses the conversation.

Two things about its shape are deliberate. It reads the index through a
`session_cwd` **callback**, the same shape as `user_binary` below and for the
identical reason: the manager needs an answer from a database it should not hold.
And it requires the transcript to *actually be there* rather than trusting the
row — the recorded folder is worth preferring precisely because the transcript is
in it, so a stale row falls through to `opts.cwd` rather than relocating the
session.

This cannot live in the renderer, which is where it was first specified.
`Terminal.tsx` learns a session's recorded cwd from a query that resolves after
the component has mounted and spawned, so a renderer-side fix is correct only
when that query happened to be cached.

**`start_session(project_id)` returns the id to route to.** A fresh v4 UUID,
unless the project already has a live session with no transcript — one that
has never been messaged, and so is indistinguishable from the one being asked
for. That reuse keeps an impatient double-click from starting two `claude`
processes. It lives here rather than in the renderer because the sidebar's
per-project button fires on projects whose session list was never fetched, and
because the filesystem can't lag the way the index can.

**"Has a transcript" asks the store, not a recorded location.** The probe looks
for `<id>.jsonl` in the project folder's store directory first, then in every
directory under the store's `projects/`, under the store the live session was
spawned in rather than the project's current profile. Claude Code moves a live
session's transcript when the agent enters one of its own worktrees
(`.claude/worktrees/<name>`), and the index's key and cwds still name the
directory it left; probing only those read a messaged session as unmessaged,
and `+` kept reopening it until a restart.

### What a child prints

`services/child_output.rs`. **What a program we start prints is not read to the end
of a standard pipe**, so not with `Command::output()` or `wait_with_output()`. A
pipe ends when the last program that holds it is gone, and that can be another one
than ours: one that ours started and left running, or, on macOS, any program
started at the same moment. macOS has no way to make a pipe that other children do
not inherit; the standard library makes it and then closes it to them, and a program
started in between keeps it. The answer then waited for that program, or was
dropped at a deadline.

- **`output`, and `file` for a caller with its own deadline**: temporary files that
  remove themselves, read once the program has exited. For `gh` and `glab`, a CLI's
  `--version`, the lookups of a binary, the login shell's `PATH`, `codex queue` and
  `lsof`.
- **`output_in_memory`**, for `sops`: pipes both ways, so that no secret is on the
  disk (ADR-0045). On macOS each one is made as a named pipe, which opening closes
  to other children in the same step, and its name is removed before it is used.
  This also covers the input: another program that held it open would keep `sops`
  waiting for the end of the plaintext.
- **Dictation** keeps its own pipes, since what somebody said does not belong in a
  file either. Neither side waits for the end of one: the recording starts with its
  length, the answer is one line, and a child that ended without one is a crash
  (ADR-0105).

A program that stays and talks over its pipes line by line does not need this. Nor
does `list_wsl_hosts`, which runs on Windows only and has a deadline.

### `find_claude_binary()` — three-tier discovery

*Generalised 2026-09-22 (F30 § "Spawn"): `find_agent_binary(descriptor,
override)` takes the binary name and the candidate list from the agent's
descriptor ([ADR-0060](adr/0060-an-agent-is-four-capabilities-each-of-which-may-be-absent.md));
`find_claude_binary` is that call with Claude's descriptor. The three tiers
below are unchanged. `check_claude_cli` / `validate_claude_binary` become
`check_agent_cli(agent)` / `validate_agent_binary(agent, path)`, the Claude
names kept as aliases for one release.*

Three tiers because no single one is sufficient: the inherited `PATH` misses
GUI launches, a login shell misses nothing but is slow and can fail, and a
candidate list misses anything installed somewhere new.

```rust
pub fn find_claude_binary() -> Result<PathBuf, AppError> {
    // 1. `which claude` in the inherited PATH (Tauri-launched process).
    if let Some(p) = which_claude() { return Ok(p); }

    // 2. User's login shell — handles macOS GUI launches that don't
    //    inherit a terminal PATH (homebrew, mise, asdf shims).
    //    Try $SHELL first, then /bin/zsh, /bin/bash.
    //    Invocation: `$SHELL -lc 'command -v claude'`
    if let Some(p) = which_claude_via_user_shell() { return Ok(p); }

    // 3. Probe a known list of common install locations.
    if let Some(p) = probe_known_candidates() { return Ok(p); }

    Err(AppError::NotFound("claude CLI not found".into()))
}
```

Windows searches for native executables on PATH and in the user install
directory, and for Codex also in `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`,
where its installer puts it.
In the WSL server, the first two tiers pass over a path on a Windows drive
(`/mnt/<letter>/`), which is on the `PATH` because WSL adds Windows' own (F30).

Known candidates on Linux and macOS:

```
$HOME/.local/bin/claude
$HOME/.claude/local/claude
$HOME/.local/share/mise/shims/claude
$HOME/.asdf/shims/claude
$HOME/.npm-global/bin/claude
$HOME/.npm/bin/claude
$HOME/.linuxbrew/bin/claude
$HOME/.nvm/versions/node/*/bin/claude   # glob, sorted, deepest version first
/opt/homebrew/bin/claude
/usr/local/bin/claude
/home/linuxbrew/.linuxbrew/bin/claude
```

After resolution, validate by running `claude --version` with a 2s
timeout.

**Nothing is cached, and that plan is dropped.** This section used to describe
writing `claude.binary`, `claude.version` and `claude.resolved` back to the
`settings` table as a resolution cache, re-validated at launch. It was never
built, and F11 is why it should not be: `claude.binary` now holds the **user's
override** — a value nobody but a human writes — and a cache sharing that key
could not tell a probe's guess from somebody's choice. The probe is a `which`
plus a `--version` and runs at spawn time; that is cheap enough not to need a
cache, and a cache is what would go stale the day `claude` moves.

The override *is* exposed in the UI as of F11 (§ F11 in `05-features.md`), which
supersedes this section's "runtime override only, no settings UI for MVP".

### `CLAUDE_HOME` and projects dir

```rust
fn claude_dir() -> PathBuf {
    if let Some(env) = std::env::var_os("CLAUDE_HOME") {
        return PathBuf::from(env);
    }
    dirs::home_dir().expect("no home dir").join(".claude")
}
```

No settings override for the projects dir in MVP. Adding it later is a
one-line change once the path is read in one place.

### `RoutineRunner`

**Planned — F22, [ADR-0026](adr/0026-a-routine-runs-without-a-tab.md).**
The only service that starts agent work nobody asked for at that moment, which
is why its rules are here rather than left to the caller.

**One thread, one wall-clock tick, asking "what is due?"** — never a timer per
routine and never a tick count. A suspended laptop counts no ticks, so due-ness
is always `now` against `last_fire_at` and `croner`'s occurrence search.

**A named `std::thread`, like the indexer's scan and the watcher, and not
`tokio::spawn`.** Found by running it: `setup()` is called before Tauri's runtime
exists, so a task spawned there panics with *"there is no reactor running"* on the
main thread before the window appears. The loop blocks on a sleep and does no
async work, so it wants no runtime at all.

- **It mints the session id** and writes a `routine_claims` row *before* emitting
  `routine:fire`, the same write-then-emit ordering `session:worktree` follows and
  for the same reason: an event ahead of its row is a fact the next reload
  disagrees with.
- **A fire is claimed, then recorded — never both at once** (ADR-0030).
  `last_run_at`, `last_session_id` and the `session_routines` row are written by
  `Runner::mark_started`, which `terminal_spawn` calls: the one place in the app a
  PTY comes into existence, and therefore the only honest answer to *did it
  start*. Until then the occurrence is unconsumed and the claim holds it, so a
  fire nobody picked up is retried rather than recorded as a run that happened.
- **It does not spawn.** The renderer does, into a hidden pooled terminal with no
  tab (ADR-0026 § 2). So a fire needs a live renderer, which is the same window
  the schedule already needs open.
- **A fire nobody started is re-emitted, then given up on.** Every tick re-emits
  claims older than one tick, and the renderer drains all of them on mount — which
  is what makes the launch-time catch-up fire arrive at a listener that exists at
  all. A claim past `CLAIM_GRACE_MS` (five minutes) or past its routine's
  catch-up window is dropped with the reason on the row: silence was the original
  bug, and the row is the only surface that can explain it while you are away.
- **Overlap skips.** A routine whose previous session is still live does not fire;
  the skip is recorded so the list can say so.
- **A cap with a queue**, `routines.max_concurrent` from `settings`. Ten projects
  firing at `:00` start N and queue the rest in due order — queued, not skipped.
- **Catch-up runs at startup**, inside each routine's window (its own
  `catchup_hours`, else `routines.catchup_hours`), and **coalesces**: five missed
  hourly fires are one run. It is not a separate mechanism — the first tick is
  immediate, and a missed occurrence is simply one whose latest instance is in
  the past.
- **The database is reached by callback**, `Arc<dyn Fn…>`, the same shape
  `TerminalManager`'s `user_binary` and `session_cwd` use — the runner needs
  answers from a database it should not hold.

#### The routine store, and its two callers

`services/routines.rs` also holds the rows and the rules, separably from the
runner: the **store** is plain SQL, the **scheduler** is `plan()` — a pure
function from a set of routines plus a clock to a list of things to do — and the
runner is the thread that drives them.

Two callers reach the store, and **both go through one announcing layer**
(`create_and_announce` / `update_and_announce` / `delete_and_announce`), which
writes and then emits `routines:changed { projectId }`. The Tauri commands are
one caller; the IDE bridge's tool group is the other (F22 slice 3, ADR-0028).
One emitter rather than one per caller, for the reason `session:worktree` has
one.

- **`update_partial` is the only row-writing update.** The editor's command sends
  a patch with every field set, which is full replacement; the bridge sends a
  subset. `catchup_hours` is a double option, because `NULL` there means *inherit
  the app-wide default* and the wire has to distinguish "leave it" from "clear
  it".
- **Only the fields a patch carries are validated.** A routine written under an
  older `croner` must not become impossible to switch off.
- **Validation is the store's, so neither caller can be laxer**: a cron must
  parse *and* project a next run, name and prompt are bounded, and a project
  holds at most `MAX_PER_PROJECT` (20) routines.
- **Provenance is a parameter, not a field.** Both writes take the session that
  asked, or `None` for a human at the editor. The bridge binds it per session in
  `start_bridge`, which is the only layer that knows which session it is — the
  same place the project scope is bound, and for the same reason.

The tool server reaches all of this through a `RoutineStore` of closures on
`TerminalManager`, exactly as `WorktreeStore` works and for the identical
reason: the manager needs answers from a database it should not hold.

### Two MCP servers, and why

**`services/ide/` is the CLI-facing one and `services/agent_tools/` is the
model-facing one**, and the split is not ours to avoid (ADR-0029). The CLI
registers whatever it discovers in `~/.claude/ide/` under the hardcoded key
`ide`, then filters that server's tools down to `executeCode` and
`getDiagnostics` before offering the model anything. So the bridge's tools work
because **the CLI calls them** — `openFile`, `at_mentioned`, `/ide` — and a tool
added there for an agent to call would be served correctly and never offered.

|  | `ide` | `agent_tools` |
| --- | --- | --- |
| Found by | `~/.claude/ide/<port>.lock` | `--mcp-config` at spawn |
| Named | `ide` (the CLI's literal) | `factorai` |
| Transport | `ws-ide` (WebSocket) | `http` |
| Called by | the CLI | the model |

Both are per session, both are started in `TerminalManager::spawn`, both are held
on the `TerminalHandle` and stopped by the same `Drop` — one lifetime each, tied
to the PTY, which is how ADR-0005's teardown covers them without a second
mechanism. `services/mcp_wire.rs` holds what they share: the JSON-RPC envelope,
the tool-result-versus-transport-error distinction, and `initialize`.

**A tool may ask the network**, so the tool server's handler returns a future.
`linkIssue` (F34) does: `IssueLinker`, closures on `TerminalManager` like
`RoutineStore`, reaches the `link_for_agent` of the project's tracker. So does
`linkPullRequest` (F33), through `PullRequestLink`. The
session's id is read after it answers, because a Codex session may take its agent's id meanwhile
(`session:adopted`), and a session that has ended has none. A link it makes emits
`sessions:changed`.

`--strict-mcp-config` is **never** passed with our `--mcp-config`: it would make
ours the only MCP servers a session has and silently drop every one the user
configured. There is a test for that sentence.

**Three behaviours of the CLI make `agent_tools` findable**, all read out of
2.1.251 and all asserted by tests, because nothing in CI can prove they still
hold:

| What | Where | Read as |
| --- | --- | --- |
| Server instructions | `initialize` result's `instructions` | injected into the session as `## factorai …` (`mcp_instructions_delta`) |
| Eager loading | tool `_meta["anthropic/alwaysLoad"]` | `alwaysLoad: e.config.alwaysLoad === true \|\| M._meta?.[…] === true` |
| Search matching | tool `_meta["anthropic/searchHint"]` | feeds ToolSearch when a tool is deferred |

The per-tool `_meta` route is used rather than the server-config `alwaysLoad`
flag, because the config flag is server-wide and only `createRoutine` has to be
present unprompted. Standard MCP `annotations.readOnlyHint` is set on
`listRoutines` alone, which the CLI reads for `isReadOnly()` and
`isConcurrencySafe()`.

### `Search`

Query FTS5 with the user's input, expand using `MATCH 'token*'` for
prefixes. Hydrate hits by joining back to `sessions`. Return snippets via
`snippet()` SQL function.

### `files`

`list_dir(path, root?) -> DirListing` lists **one** directory — there is no
recursion in the backend at all. The file tree (F12) expands lazily, one call
per opened node, which is what keeps `node_modules` / `.venv` / symlink cycles
from ever being walked.

Rules, all enforced in Rust so the renderer stays dumb:

- `.git` is skipped. Every other dotfile and cache directory is listed —
  `.claude/` is one of the more interesting directories in this app.
- `ignored` is set on entries git would ignore, so the tree can dim
  `node_modules` / `target` / `dist` without a second round trip. The repo is
  discovered and opened **once per call** and reused for every entry; outside a
  repo the flag is simply `false` everywhere. A failure to open the repo is not
  an error — the listing is still a valid listing, just undecorated.
- Sort is directories first, then case-insensitive by name (ties broken
  case-sensitively so the order is total).
- Capped at `MAX_ENTRIES` (2000) **after** sorting, so the prefix is
  deterministic. `total` reports what was found and `truncated` says whether
  anything was cut.
- A symlink is flagged (`isSymlink`), and `symlinkOutsideRoot` is set when its
  target resolves outside `root` or can't be resolved at all. The tree shows
  those rows but won't expand them.
- Missing path → `NotFound`. A file rather than a directory →
  `InvalidInput`. An unreadable directory → `Io("permission denied: …")`,
  which the tree renders as an inline row instead of a toast.
- Individual entries that fail mid-iteration (a racing delete) are skipped
  rather than failing the whole listing.

`read_file(path, max_bytes?) -> FileContents` backs the viewer (F7):

- Binary is decided by a null byte in the first 8KB. Binary files return
  **empty** `contents` with `isBinary` set — no point shipping bytes the UI
  won't render — but `size` is still reported so the card can say how big the
  thing it's refusing to show is.
- `max_bytes` defaults to 5MB. We read one byte past the cap to detect
  overflow without re-stat'ing a file that may have changed underneath us,
  then cut to the cap and set `truncated`. `size` is always the true size on
  disk. The UI offers "Show anyway", which refetches with `max_bytes: None`.
- Invalid UTF-8 without null bytes is read **lossily** rather than rejected: a
  latin-1 source file is still worth reading, and real binaries were already
  ruled out. **`lossy` says so** (added by F26), because every invalid byte came
  back as U+FFFD and writing that buffer to disk would destroy the original
  bytes — so a lossy read opens read-only.
- **`sopsEncrypted` says the contents are a SOPS-encrypted file** (added by
  F27), decided from the metadata block in the bytes and never from the name.
  Ciphertext is readable and never writable — an edit invalidates its MAC — so
  this is the fifth read-only reason the viewer's footer can name. A truncated
  read reports `false`: SOPS writes the block at the end of the file, so the
  evidence is exactly what the cap cut off.
- No `mime` field. It existed in the original spec to pick a viewer, but the
  renderer resolves a language from the extension through Monaco's own
  language registry (ADR-0007), so a `mime_guess` dependency would be a
  second and worse source of the same answer.

`path_kinds(paths) -> Vec<PathKind>` is what lets F19's link provider be
generous about what looks like a path and still not produce false links. It
`symlink_metadata`s each entry and answers `file` / `directory` / `missing`,
in the order given so the caller can zip it against its own candidate list.

- **Batched because the caller is batched**: xterm hands the provider one
  hovered line, which may hold several candidates, and one round trip per line
  beats one per token.
- **Never an error.** An unreadable path, a broken symlink, a path that is
  neither — all `missing`. A stat failing is an answer here, not a fault: the
  question is only ever "can I usefully open this", and the renderer has nothing
  it would do differently with a reason.
- Symlinks are followed for the *kind* (a link to a file is a file), which is
  what a reader means by clicking one. `list_dir`'s escape-flagging exists to
  stop the tree *browsing* out of a project; opening one file the agent just
  named is not that.

**Reads are the whole of this service until F26**, which adds `write_file` — the
first thing factorai writes that a human typed. The boundary it sits on is
ADR-0039: project files yes, an agent's own store never, which is ADR-0004's rule
generalised rather than weakened.

`write_file(path, contents)`:

- **Canonicalises first.** A symlinked `.env` — a very common layout — must have
  its target written, not be replaced by a regular file.
- **Temp file in the same directory, then rename.** Same filesystem, so the
  rename is atomic; a crash or a full disk leaves the previous contents intact.
  A temp file in `/tmp` would make the rename a cross-device copy and lose that.
- **Copies the original's Unix permission bits** onto the temp file before the
  rename, so a `0600` secrets file does not come back `0644` with the process
  umask. On Windows, replacement uses a private temporary file and
  `ReplaceFileW` to retain the destination's access control list.
- **Creates the file if it is gone**, at the same path. It does not create parent
  directories: a missing parent means the tree moved, and guessing is worse than
  failing.
- **Answers with the file it wrote.** No cap is applied: this is the text the
  editor held, and it decoded, so there is nothing to truncate.
- Errors are the same shapes the reads use — `permission denied`,
  `is a directory`, `NotFound` for a missing parent.

### `clipboard`

Files on the system clipboard, both ways (F12). Desktop only: in a WSL window
`host::route` answers these on the Windows side (ADR-0098).

- **`copy_files(paths)`** is all or nothing. `arboard` leaves out a path it cannot
  resolve and says nothing, so every path is checked first: `NotFound` for one that
  is gone, `InvalidInput` for a relative one.
- `arboard` writes on macOS and Windows. The Windows clipboard is emptied first,
  since 3.6 adds the files to what is there, and a text field would go on pasting
  the text copied before them.
- GTK writes on Linux, on the main thread. It offers `text/uri-list` and
  `x-special/gnome-copied-files`; `arboard` 3.6 offers only the first, and Thunar
  and Nemo paste nothing without the second.
- A symlink is resolved, so its target is what gets pasted.
- **`clipboard_offer()` does not read the files on macOS.** It asks the pasteboard
  which kinds it holds, which raises no question to the person. Reading does, from
  the release that turns that on, so `clipboard_files()` waits for the click. Windows
  and Linux ask nobody, and there it reads the list.
- **`clipboard_files()`** gives each name as the disk spells it: AppKit decomposes
  accents, and a URI list on Linux ends its lines with CRLF.
- **WSL**: a copy gives Windows `\\wsl.localhost\<distro>\…`. A paste goes the other
  way: that share, or a drive as `/mnt/<letter>`. The distribution is asked whether
  it can open every one, and answers `unreachable` if not, for a network share or a
  drive mounted elsewhere.

### `file_ops`

What the file tree does to the files it shows (F12, ADR-0126). Only the renderer
calls these, for something the human pressed, and none is an MCP tool. They run
off the main thread.

`rename_path(path, new_name) -> String` answers with the new path:

- `path` is absolute, and `new_name` is one name. An empty name, `.`, `..`, a path
  separator and a null byte are `InvalidInput`, worded for the field in the tree.
  Windows refuses its own reserved characters too.
- **A taken name is refused by the rename itself**: `renameat2` with
  `RENAME_NOREPLACE`, `RENAME_EXCL` on macOS, `MoveFileExW` without
  `MOVEFILE_REPLACE_EXISTING`. A broken symlink and an empty folder hold a name
  too. A filesystem that does not know the flag gets a check and then a rename.
- A new name that differs only in case, and leads to the same entry, is a plain
  rename: on a disk that folds case, the file itself is what holds that name.
- Nothing follows the last component, so a symlink is renamed and its target is
  not.
- Its errors are the shapes of `write_file`: `NotFound`, `permission denied`.

`create_path(parent, name, is_dir) -> String` answers with the path it made:

- The name follows the rules of `rename_path`, and one that is taken is refused by
  the call that creates: `O_EXCL` for a file, `mkdir` for a folder.
- A missing parent is `NotFound`, and is not made.

`duplicate_path(path) -> String` answers with the copy's path:

- **Built in a temporary folder beside the original, then renamed into place** with
  the rename that never replaces, trying `x copy`, `x copy 2` and on until one is
  free. Half a copy never has the copy's name, and a failure removes the temporary
  folder.
- The temporary folder is `.factorai-copy-…`. It is closed to other users, since
  what is copied may be, and it ignores itself for git, so an agent that stages
  everything does not take it. Quitting in the middle of a copy leaves it there.
- Permission bits are kept. A folder its owner may not write in gets its own only
  once it is in place, since it could not be moved before. Symlinks are read and
  made again, not followed. On macOS a copy is not "Locked", which would keep it
  from being moved into place.
- A socket, a pipe or a device in a folder fails the copy and is named. Reading a
  pipe would wait for ever, and leaving it out would not be a copy.

`paste_files(paths, into) -> PasteOutcome { pasted, failed: [{ path, reason }] }`
copies each one into `into` as `duplicate_path` does, trying its own name first. One
that fails does not stop the others. A folder is refused when `into` is that folder
or inside it, compared as the disk resolves both.

`trash_paths(paths) -> TrashOutcome { trashed, failed: [{ path, reason }] }`:

- One path at a time, and on past a failure, so the caller knows which tabs and
  edits to let go. A relative path is `InvalidInput` before anything moves.
- **The disk decides, not the call**: a path is `trashed` when nothing is there
  afterwards. The tabs and the edits that close are chosen by this answer, and a
  file an agent removed first is one nobody needs told about.
- The entry itself is asked about and moved, so a symlink goes and its target
  stays.
- On macOS through `NSFileManager`, not the `trash` crate's default. That one asks
  the Finder through AppleScript and waits for an automation permission. The crate
  warns that the Finder's "Put Back" can be missing this way on some systems.
- On Windows the crate lets the system ask about a file the recycle bin cannot
  take, too big or on a network share. Only a yes there deletes for good.
- In WSL the trash is the distribution's own.

### `sops`

Two questions, deliberately in one module rather than spread across `files.rs`
and a command — see [F27](05-features.md#f27--a-sops-encrypted-file-opened-in-the-viewer).

`is_encrypted(text) -> bool` is asked on **every** text read, so it is a scan of
text already in hand: no process, no key, no I/O. It looks for the metadata
block SOPS writes beside the ciphertext — a `sops` section carrying `mac`,
`version` and at least one key source (`age`, `pgp`, `kms`, `gcp_kms`,
`azure_kv`, `hc_vault`) — in the four spellings SOPS emits, one per output
format: nested under `sops:` in YAML, under `"sops"` in JSON (which is also the
`binary` format), flattened to `sops_*` keys in dotenv, and as a `[sops]`
section in INI. All three keys are required so that an ordinary file with a
`sops:` key of its own is not called encrypted; JSON is parsed with `serde_json`
and the other three are scanned line-wise, because no YAML parser is in the tree
and pulling one in to read four key *names* would be a dependency for a question
this answers exactly.

`decrypt(path) -> String` runs `sops decrypt <path>` and answers with stdout.
`decrypt`, not `-d`: the subcommand is the spelling 3.9 introduced and the floor
guarantees, and it leaves no room for a path to be read as a flag. The child
inherits the user's environment, because that is where every key lives; the
plaintext is a `String` from stdout to the bridge, so nothing on disk holds it
at any point (§ "What a child prints"). Non-UTF-8 output is refused rather than read lossily — a
`binary`-format file can hold anything, and U+FFFD where a byte was would
re-encrypt to a different file.

Failures classify on the **exit code** (`128` could not retrieve key, `51` MAC
mismatch, `24`/`25` decryption, `1` with `metadata not found`, `2`/`100`
unreadable), with the stderr separating the two key cases — no identity at all
versus no identity that matches — and every unclassified case forwarded
verbatim. Recipients for the not-authorised message are read from the file's own
metadata, since `sops` has already failed by then.

`encrypt(path, plaintext) -> FileContents` re-makes the file: it reads the
ciphertext it is about to replace, builds one key flag per backend that
metadata names (`--age`, `--pgp`, `--kms`, `--gcp-kms`, `--azure-kv`,
`--hc-vault-transit`), reproduces whichever shape setting the file carries
(`encrypted_regex` / `unencrypted_regex` / `encrypted_suffix` /
`unencrypted_suffix` — SOPS writes exactly one and rejects two), passes
`--filename-override <path>` so the output format is the input's, and feeds the
plaintext on stdin. **ADR-0045** is why the keys come from the file rather than
from `.sops.yaml`. The new ciphertext's key identifiers are compared against the
old one's **before** the write, and a difference refuses the save; key groups are
refused outright, since flags describe one flat set. The write itself is
`files::write_file`, so it is atomic and keeps the original's `0600`.

`decrypt` and `encrypt` take an optional AWS profile name and set it as
`AWS_PROFILE` on that child, after `child_env`, so the viewer's choice wins over
whatever the app was started with. `aws_context(path) -> Option<SopsAwsContext>`
answers `None` unless the file's metadata has the `kms` backend and at least one
ARN, which is what keeps the picker off every other file. Otherwise it returns
the profiles `services::aws_config` reads from the shared config and
credentials files (names and account ids only, `AWS_CONFIG_FILE` /
`AWS_SHARED_CREDENTIALS_FILE` honoured), the accounts in the ARNs, a suggestion
matched by account, the file's own `aws_profile`, and the app's `AWS_PROFILE`.
An IAM Identity Center session that has expired, and a credential chain that
ended at EC2 IMDS, are classified ahead of the exit code, with the fix named;
other AWS refusals keep the verbatim path.

`status() -> SopsStatus` resolves the binary on the **child** `PATH`
(`shell_path::child_path`) by walking its entries, then runs
`sops --version --disable-version-check` with the usual child environment
(`child_env`, for the AppImage `LD_LIBRARY_PATH` strip). `--disable-version-check`
is required, not cosmetic: without it the probe reaches GitHub for a release
check, and opening a file must not become a network call. Cached in a
`OnceLock` for the run.

### `reveal`

`reveal_in_file_manager(path)` shows a path in the desktop's own file manager
**with the file selected** (F7). One function, two platform arms, and the
selection is the whole point of it — opening the containing folder and leaving
the reader to find the row again in a directory of two hundred is most of the
work still to do.

- **macOS:** `open -R`, which is Finder's own reveal.
- **Linux:** `org.freedesktop.FileManager1.ShowItems` on the session bus, the
  freedesktop interface Nautilus, Dolphin, Nemo, Thunar and PCManFM implement,
  spoken through `dbus-send` rather than a D-Bus crate — one method call with no
  reply to read is not worth a dependency. `--print-reply` is load-bearing and
  not for its output: without it the message goes out with no reply expected, a
  missing `FileManager1` is answered to nobody, `dbus-send` exits 0, and the
  fallback below never runs on the desktops that need it. `--reply-timeout`
  bounds the wait, because the name is bus-activatable and a cold file manager
  is a process start.
- **The Linux fallback is `xdg-open` on the parent directory**, for a desktop
  with no `FileManager1`. It loses the selection, which is why it is the
  fallback and not the implementation.

**Both children get `child_env`'s diff**, through
`EnvChanges::apply_to_command` — the `std::process::Command` half of the same
type the terminal applies to a PTY builder. Everything here ends up starting a
GTK application, `xdg-open` by exec'ing one and `dbus-send` by activating one on
the bus, and handing that our own environment is exactly the AppImage failure
`child_env` documents: `LD_LIBRARY_PATH` pointing into a squashfs mount holding
*our* WebKitGTK, which a file manager that loads it cannot find helper processes
for.

**The path is validated here rather than at the file manager.** A relative path
is `InvalidInput` — resolving one would resolve it against *our* cwd, which is
not the project's — and a path that has gone is `NotFound`, because a file
manager handed one opens the user's home directory on some desktops and does
nothing at all on others, and "nothing happened" is the one outcome a reader
cannot tell from a bug in this app. `symlink_metadata`, so revealing a symlink
reveals the link and not its target: that is the row that was clicked.

The `file://` URI is percent-encoded from the path's **bytes**. A Unix path is
not required to be UTF-8, and a lossy conversion would name a different file
rather than fail.

### `git`

Backs the Changes tab and the tree's status decorations (F13). All of it is
**read**: nothing here stages, discards, checks out or commits. See ADR-0009 for
why this is libgit2 and not `git` on PATH.

`git_status(project_path) -> GitStatus`:

- The repository is found with `Repository::discover()` **from the project
  root**, so a project that is a subdirectory of a monorepo reports that repo's
  changes — including changes above itself. Not a repo → `GitStatus { repo:
  None, .. }`, which is a success, not an error: "this project isn't versioned"
  is an answer the UI renders, not a failure it toasts.
- `head` is the full SHA that `HEAD` resolves to, or `None` on an unborn branch.
  **Added by F18**, and not because the graph needs it — the graph walks `HEAD`
  itself. It exists because `branch: None` conflated two states the session
  header's badge has to tell apart: a detached `HEAD`, where there is a commit to
  name, and an unborn branch, where there isn't. The badge went quiet in both
  rather than guessing "detached"; with `head` it shows the short SHA in the
  first case and stays quiet in the second.
- Each changed path produces one **row per group**: `staged` (HEAD ↔ index),
  `unstaged` (index ↔ worktree), `conflicted`. A partly-staged file legitimately
  appears twice, once in each group, with its own line counts — that is the only
  version in which the numbers add up.
- `status` per row is one of `modified | added | deleted | renamed | typechange
  | untracked | conflicted`. Renames carry `oldRelPath`.
- `relPath` is relative **to the project root**, not the repo root, so a change
  one directory up reads `../packages/types/index.ts` and is visibly not yours.
  `path` is absolute, and is what the viewer and `git_blob` take.
- Untracked files are included **and recursed into**
  (`recurse_untracked_dirs(true)`, VS Code's `-uall`), so three new files in a
  new directory are three rows. An earlier draft collapsed a new directory to a
  single row; that hides the most common thing an agent does. The cap below is
  the guard against a stray `npm install` in an unignored tree — not the
  recursion setting.
- **Cap first, compute stats second.** Rows are truncated to `MAX_CHANGES`
  before any patch is generated. This ordering is the whole performance story:
  a status walk is cheap, but `Patch::line_stats()` reads *both sides of every
  changed file*, so generating patches for a change set you're about to throw
  away is the one way to make a 3s poll hurt. VS Code splits this differently —
  its `git status` never computes line counts at all, and `--numstat` is a
  separate command — which is the same insight expressed as two calls instead
  of one ordering rule. We keep one call (one IPC beat per poll) and pay for it
  with the ordering.
- `additions` / `deletions` then come from `Patch::line_stats()` on the
  surviving rows, with `context_lines(0)` since we want counts and not context.
  Binary deltas set `isBinary` and report no counts; deltas over
  `MAX_STAT_BYTES` report none either.
- `MAX_CHANGES` is **500**, with `total` and `truncated` reported exactly like
  `list_dir`. VS Code's equivalent limit is 10 000 — it renders a virtualized
  list and can afford them. We would mount 10 000 buttons into WebKitGTK, which
  is how the JSONL viewer froze the session view (F3, `c6374d6`). 500 is chosen
  against *our* renderer, not against git.

`git_blob(path, rev) -> Option<FileContents>` reads one file at `head` (the
commit's tree) or `index` (the staging area), reusing `FileContents` so the
viewer treats it exactly like a `read_file` result — same binary and truncation
semantics, same caps.

**`None` is a real answer, not an error.** A file that was added has no HEAD
side; a deleted file has no worktree side. The diff viewer renders the missing
side as empty, which is what "added" and "deleted" look like. Returning
`NotFound` here would turn the two most ordinary rows in the list into error
toasts.

A path outside the checkout, and **the checkout root itself**, are `None` too:
the root (a main checkout's or a linked worktree's, the viewer may hold either)
is a directory with an empty repo-relative path, and git2's
`Index::get_path` unwraps libgit2's error for an empty path, which aborted the
app (#79). **Any other directory is `None` as well**, at either revision: the
index has no entry for a directory, and in a commit's tree a directory is a
tree entry, not a blob, so reading it as one is an error from libgit2 rather
than an absence. The entry's kind is checked before the lookup. `git_blob_at`
applies both guards.

The worktree side of a diff is not served here — it's `read_file`, which already
exists and already handles binaries, caps and lossy UTF-8.

#### The graph (F18)

Three commands, **all registered 2026-08-17 with the rail**; this said "planned,
none registered yet" until 2026-08-21. All read-only, all in `services/git.rs`
behind `commands/git.rs`, and the renderer still never learns libgit2 exists.

`git_graph(project_path, offset, limit) -> GitGraph` walks the DAG and **assigns
lanes in Rust**. The payload is per-commit: full SHA, short SHA, subject, body,
author name, author and committer timestamps, parent SHAs, the refs pointing at
it, **its lane index**, and per row the set of lanes passing through plus where
forks and joins land. The renderer draws SVG from that; it does not hold a
parent-adjacency graph and does not compute layout. See Q23.

- Refs are enumerated with `repo.references()`: local branches, remote-tracking
  branches, tags, and `HEAD`. All of them are pushed into one revwalk, sorted
  `TOPOLOGICAL | TIME`. `refs/remotes/*/HEAD` is dropped at this layer rather
  than in the UI — it is a symbolic ref duplicating another ref we already
  return, so returning it means every consumer has to know to ignore it.
- **Paging is an offset with a full re-walk**, not a resumable cursor. Each call
  walks from the same pushed refs, skips `offset`, and returns the next `limit`
  with lanes recomputed over the whole prefix. That is deterministic for a given
  set of refs, so page 4's lanes cannot disagree with page 1's — which is the
  failure the alternative invites: threading the open-lane frontier through an
  opaque cursor means either a server-side cache to invalidate when refs move, or
  a client that reflows every append. Re-walking 1 200 commits to serve the
  fourth page is microseconds of libgit2; lane instability is visible and
  permanent.
- **The re-walk is paid once per set of refs** (ADR-0035, 2026-09-04). With
  `TOPOLOGICAL` in the sort libgit2 traverses the whole reachable history before
  yielding the first row, so on a large repository the first page costs the
  entire history — and until this date it did so on every 30s poll, every switch
  back to the tab and every "Load more". Pages are now cached per gitdir under the
  refs digest, and a call whose digest still matches pays only `collect_refs`.
  The digest covers every ref's oid, which branch `HEAD` is on, and each local
  branch's upstream — everything a chip can change on without an oid moving. The
  walk logs `refs_ms` / `walk_ms` / `total_ms` at `debug`, so a slow machine can
  report where its time goes.
- The payload reports the refs it walked against (a cheap digest is enough). If
  that changes between pages, the renderer invalidates back to page 1 rather than
  splicing a page walked against different refs onto one that wasn't.
- `limit` is **300** by default. `total` is not reported: counting a 200 000-commit
  repository to render "300 of N" costs a full walk on every poll, which is the
  one thing paging exists to avoid. The absence of a further page is signalled by
  a short return, the same way a shallow clone signals its own floor.
- An unborn `HEAD` returns an empty commit list, not an error. So does a project
  with no repository, alongside `repoRoot: None` — the same shape `git_status`
  established, for the same reason.

`git_commit(project_path, sha) -> Option<GitCommitDetail>` is the detail pane's
one call: full message, author and committer, parents, and the commit's changed
files **as `GitChange` rows** so the renderer reuses F13's row component rather
than growing a second file-row type. A merge diffs against its **first parent**;
the response names which parent it used, so the label in the UI is not a
convention the renderer has to remember. `None` when the SHA doesn't resolve —
a stale row clicked after a force-push is not an error.

`git_blob_at(path, commit, max_bytes) -> Option<FileContents>` is the left side of
a commit's diff. **A third command rather than widening `GitRev`**: `GitRev` is a
two-value string union that F13's viewer plumbing already depends on, and turning
it into a string-or-object union to carry a SHA churns every existing call site
and both sides of a hand-mirrored type (§ IPC) to serve one new caller. `None`
follows `git_blob`'s rule — a file absent at that commit is an answer.

#### Worktrees (F21)

`git_worktrees(project_path) -> Vec<GitWorktree>` returns **every checkout the
repository knows**, main and linked, each with `path`, `branch`, `head`,
`isMain`, `locked`, `prunable` and `exists`. Shipped 2026-08-21;
[ADR-0019](adr/0019-a-worktree-is-a-checkout-not-a-project.md) is what it
is allowed to do.

- **Keyed by the repository, not by the project.** Discovery is
  `Repository::discover()` from the project root exactly as `git_status` does,
  and the set is then read off that repository — so a project that *is* a linked
  worktree returns the same set as one that is the main checkout. Symmetry is
  the point: it is the same repository whichever door you came in by.
- **The main checkout is found from `commondir`, not from the worktree list.**
  libgit2's `worktrees()` lists only the *linked* ones, so the main tree has no
  entry to read; for a linked worktree the repository's `commondir` is the main
  repository's `.git`, whose parent is the main checkout. That is what makes the
  symmetry above one `parent()` rather than a second `Repository::open`.
- A sibling `worktree_paths()` returns just the paths, for the bridge — which
  asks per resolve and has no use for branches, locks or SHAs, each of which
  costs a `Repository::open` of the checkout.
- **Nothing is filtered.** `locked` and `prunable` are reported rather than
  hidden, and a checkout whose directory is gone comes back with `exists:
  false`. Filtering the unusable ones means a session whose cwd is inside one
  resolves to the project instead, with nothing on screen saying why.
- A **bare** repository contributes no main-checkout row; its linked worktrees
  list normally. Not a repository at all returns an empty vector, matching
  `git_status`'s "this project isn't versioned is an answer, not a failure".
- Read-only, like everything else in this module. `git2` stays
  `default-features = false`; ADR-0009 is untouched and there is no
  `worktree add` here.

**It is also the bridge's scope, and that is the load-bearing use.**
`services/ide/scope.rs` resolves against the **union** of these paths, recomputed
per resolve rather than cached at connect — a worktree the agent created a second
ago is the case the feature exists for. The set is derived here, from git, and
never from anything the client sent: ADR-0019 § 2 is why the agent's
`setWorktree` moves what the panel shows and cannot move what the bridge allows.

### `forge`

`services/forge.rs`, F33 and [ADR-0082](adr/0082-forges-are-read-through-their-own-cli.md).
Reads pull requests by running `gh` and parsing its `--json` output. factorai
stores no credential.

- **The binary** comes from `agent_cli::find_binary("gh", override)`, the
  agents' three tiers keyed by name. The override is `SettingKey::GhBinaryPath`
  (`github.binary`), read through `settings::gh_binary_override`.
- **Every spawn has a deadline**: 15 seconds for `gh auth status`, 20 for
  `gh pr list`. `gh` runs with `GH_PROMPT_DISABLED`, `GH_NO_UPDATE_NOTIFIER`,
  `GH_NO_EXTENSION_UPDATE_NOTIFIER` and `NO_COLOR` set, after
  `child_env::changes_for_current_env()`.
- **`gh auth status --json hosts`** gives the hosts. An older `gh` without
  `--json` is read from its text form instead.
- **The known hosts** are a process-wide cache, filled by `check` and by a
  `pull_requests` that meets an unknown host while the cache is missing or more
  than ten minutes old. A `gh` that times out counts as asked, so an offline
  machine polling a GitLab checkout does not spawn `gh auth status` every
  minute, and a later `gh auth login --hostname` for an Enterprise host is seen
  within ten minutes. `is_github_host` reads it and never spawns, because
  `git::remote_host` calls it on every status poll.
- **Parsing is lenient.** Every `gh` field is read with a default, so a field an
  older `gh` lacks reads as absent. The two shapes in `statusCheckRollup`
  (`CheckRun` and `StatusContext`) are read into one.
- **Tests** run a fake `gh` script against `tests/fixtures/forge/`, in a real
  repository made with `git2`.

**GitLab** is `services/glab.rs` (#142), on the same model and sharing
`forge::run`, the branch rule and the check roll-up. `forge::pull_requests`
picks the forge from the remote's host: a GitHub host, then a GitLab host, then
`gh`'s and `glab`'s host caches refreshed in that order.

- **The binary** is `find_binary("glab", override)`, the override
  `SettingKey::GlabBinaryPath` (`gitlab.binary`) through
  `settings::glab_binary_override`. `glab` also runs with `NO_PROMPT`,
  `GLAB_CHECK_UPDATE=false` and `GLAB_SEND_TELEMETRY=false`.
- **`glab auth status --all --output json`** gives the hosts. It exits 1 when
  any host fails, with the JSON still on stdout, so its exit code is not read. A
  `glab` without `--output` (Ubuntu ships 1.36) is read from its text form.
  Its own host cache works as `gh`'s; `is_gitlab_host` is `gitlab.com`, a
  subdomain of it, or a cached host, and `git::remote_host` reads it.
- **One `glab api graphql` call** lists the MRs: the project's
  `mergeRequests(sourceBranches: [branch], state: all, first: 50, sort:
  UPDATED_DESC)` with each one's `detailedMergeStatus`, diff stats, source
  project, and its head pipeline's jobs (retried ones left out). The project
  asked is the one behind a remote named `upstream` on the same host, else
  `origin`'s when the branch is pushed elsewhere, else the push remote's; an MR
  is kept when its source project is the push remote's. A `project: null`
  answer refreshes the host cache before it is called signed out or failed.
- **A missing CLI counts as asked** in both host caches, so `find_binary`'s
  login-shell tier does not run on every poll of a checkout on no forge; a
  timed-out auth check keeps the hosts already known.
  20 seconds, like `gh pr list`.
- **Tests** run a fake `glab` script against the same fixtures folder.

### `pull_request_links`

`services/pull_request_links/`, F33 and
[ADR-0101](adr/0101-a-pull-request-is-linked-by-what-made-it-not-by-a-mention.md).
The `session_pull_requests` table.

- **`Reference::parse`** reads the URL of a pull request or a merge request. Its
  shape says which forge: `/pull/N` is GitHub's, `/merge_requests/N` GitLab's. It
  gives every spelling of one page the same URL, and refuses a URL with a password
  in it, or with a character that no repository name has.
- **`Finder`** is fed a transcript by the indexer: Claude's events, and for Codex
  each line's payload, from inside `RolloutIter`. **It adds no event**, because
  events are counted (ADR-0083). A call and its answer are often in two reads of a
  growing file, so an answer whose call it has not seen is looked up in the part
  read before. Only for an answer that has such a URL.
- **Codex** writes an `item_completed` record of each finished command, with the
  command and its output together. `function_call` and `function_call_output` are
  read too, for a rollout without those records.
- **`linked`** asks about a session's latest 20 links: per host, one `gh api
  graphql` for all of them, or one `glab api graphql` per five, since GitLab
  refuses a query over 200 points and a merge request costs 34. Hosts are asked at
  the same time. The queries run through `forge_issues`' two `ask` functions.
  A GitLab host that does not answer one query is not sent the next. An error
  GitHub gives for one of them is that one's, by the error's `path`.
- **A host is asked only when its CLI knows it.** For one it does not, the caches of
  `forge` are read again when they are 30 seconds old, and always for a link by hand
  or by the agent. Any other is `signedOut`, with the command to sign in.
- **`link_by_hand` and `link_for_agent`** ask the forge first, then for the session's
  id, which can change meanwhile (ADR-0062), and store the URL the forge answers
  with. `adopt` and `forget_session` are called where the issues' are.
- **Tests**: `tests/pull_request_links.rs` scans real stores, and
  `tests/linked_pull_requests.rs` runs a stub `gh` and `glab`.

### `pull_request_stacks`

`services/pull_request_stacks.rs`, F33 and
[ADR-0118](adr/0118-a-stack-is-the-forges-own-or-read-from-branch-names.md). GitHub
only: on GitLab, and where GitHub has no stack, the renderer reads one from the branch
names (`lib/pullRequests.ts`).

- **`describe`** is the query of `pull_request_links`, with the id of each one's
  `PullRequest.stack` in it. When any is in a stack, a second `gh api graphql` asks for
  each stack once, through one pull request of it: its base branch and at most 100
  entries, each a whole pull request with its position, counted from the bottom. Asked
  for on every linked one, a stack comes, and counts against the account's API budget,
  as often as it has links. When the second question fails, the pull requests are shown
  without a stack.
- **`of_listed`** asks for the stacks of a branch's first 20 pull requests, after
  `gh pr list`, which has no field for it, in the same two questions. A branch with none is not asked about. When
  it fails, the pull requests are shown without a stack.
- **A host that refuses the field** (`Field 'stack' doesn't exist on type`) is asked again
  without it, and is kept in a process-wide set, so that later polls ask once.
- A stack of which only one pull request can be seen is none.
- **Tests**: `tests/pull_request_stacks.rs` runs a stub `gh`.

### `secrets`

`services/secrets.rs`, [ADR-0094](adr/0094-linear-is-read-over-its-api-with-a-key-in-the-keychain.md).
`SecretStore` keeps one secret per account name.

- **`Keychain` is a trait** with a `set`, a `get` and a `delete`, implemented by
  the Secret Service on Linux (including WSL), the login keychain on macOS
  and Credential Manager on Windows (ADR-0098). The Windows host uses a
  generic credential local to the current user and machine. Only a missing
  item counts as absent. A storage error never writes the key to disk as a
  fallback. Tests exercise the fallback rules with an in-memory keychain.
- **`SecretError` has three cases and the difference is the design.**
  `NoKeychain` (no session bus, nothing on it that is the Secret Service, or no
  default keyring) falls back to the file on Linux. `Refused` never does, and it
  is every other failure: locked, its prompt dismissed, timed out, denied. The
  absent cases are the list, in `unopened`. `File` is the private file failing.
- **`save` returns where the secret went** and the caller stores that, so `read`
  goes to one place rather than guessing. `tidy`, called once it is stored,
  removes the file an earlier save left. `delete` clears both homes: a keychain
  that was away when the key was replaced still has the older one.
- **`writing()` is held across a secret and the row that names it**, by `connect`
  and `disconnect`. A read never holds it.
- **A call to the Secret Service has 25 seconds**, on a bus connection of our own,
  because `secret-service` sets no limit. The human's time to answer a prompt is
  not a call and has none.
- **The keychain session is opened per call**, so a keyring started or unlocked
  while factorai runs is found. A call can block for as long as the human takes
  to answer an unlock prompt, so it goes through `off_main`.
- **An account name is letters, digits, `-` and `_`**, checked before it becomes
  a file name, because part of it comes from the tracker's answer.
- **The real keychain** has one ignored test. Windows CI runs it with a
  disposable credential. To run it by hand, use
  `cargo test --lib system_keychain -- --ignored`.

### `agent_updates`

`services/agent_updates.rs`, F30 § "An agent with a newer release" and
[ADR-0128](adr/0128-an-agents-latest-version-is-asked-of-what-installed-it.md). It reads
the disk and makes at most one request. It changes nothing. What would is
`Inspected::update`, for `update_agent` to run
([ADR-0129](adr/0129-an-agent-is-updated-by-its-own-updater.md)).

- **The path that is read is the real one**, behind every link. A shim of mise or asdf
  leads to the version manager and not to the agent, so the link is read too.
- **`inspect` is the disk and `ask` is the network.** The first runs on a blocking
  thread: it reads files, and on a system with dnf it asks `rpm` which package the binary
  came with.
- **Claude Code's managed settings** are `managed-settings.json` and the parts in
  `managed-settings.d`, the last part first. Policies from a server, a macOS profile or
  the Windows registry are not read.
- **`check_agent_update(agent)`** takes its status from `check_agent_cli`, so an
  override is honoured. Its settings are those of the agent's default profile.
- **Whether factorai can update an install** is read from the disk as well: the vendor's
  folders and, on Linux and macOS, `access(2)` on them. For Codex also its version, the
  `CODEX_HOME` that holds it, and a background server's folders in there.
- **A version is compared as semver.** An answer that is not a version is no answer.
- **10 seconds to connect, 15 in all.** A failure is logged at debug level and returned
  as `unanswered`, not as an error.
- **`FACTORAI_AGENT_FEEDS`** points a dev build at a stub that serves every feed. A
  release build does not read it.
- **Tests** (`tests/agent_updates.rs`) run against a stub server on loopback.

### `linear`

`services/linear.rs`, F34. The API client, and `status`, `connect` and
`disconnect` over it, the `tracker_connections` row and `SecretStore`.

- **`reqwest` with the updater's TLS setup**: `rustls-no-provider`, and `ring`
  installed as the process default by whichever of the two runs first. 10 seconds
  to connect, 15 in all, and no redirect is followed. The client is built by the
  first request.
- **A personal key is the whole `Authorization` header**, with no `Bearer`. The
  header is marked sensitive, so it prints as such in a debug line. An API
  error can echo the header. Only a local description of the failure reaches
  the renderer or the agent.
- **`connect` stores in this order**: the key, then the row, then the deletion of
  the workspace it replaced. A key that Linear or the keychain refuses writes no
  row.
- **The key stays in memory once read**, so the poll opens the keychain once a
  run. Disconnecting or connecting forgets it, and so does a key Linear refuses.
  A poll never asks again a keychain that said no: only the refresh button does,
  because an unlock prompt needs somebody there to answer it.
- **`refresh`** asks for the linked issues in one query, by id, 250 at most and
  open ones first. An id Linear leaves out of its answer is marked `missing`.
  Beside that query goes one for the keys `issue_keys` noted for the scope and
  nobody has answered for, 100 at most, by team and number, which links the issues
  it gets. By hand it also asks again about those that were not issues, after the
  new ones. Each answer is kept whatever became of the other.
- **`search`** looks up what is shaped like a key or a Linear URL, and searches
  for anything else. A key that names no issue (`UTF-8`) is searched for too. A
  URL of another workspace says so instead.
- **`link_for_agent`** is `linkIssue`: one issue by key, linked with the source
  `agent`, or the reason it was not, in words for the agent.
- **`FACTORAI_LINEAR_ENDPOINT`** points a dev build at a stub. A release build
  does not read it.
- **Tests** (`tests/linear_connection.rs`) run against a stub server on loopback
  and a keychain in memory. One ignored test sends every query to the real API
  with a key read from the file `FACTORAI_LINEAR_KEY_FILE` names.

### `issues`

`services/issues.rs`, F34. The `issues` and `session_issues` tables, and nothing
about the network. A link carries its tracker, so every query names one.

- **`link` says whether it changed anything.** A hand revives a dismissed link;
  a branch, a prompt or an agent leaves it dismissed.
- **Links of another workspace stay stored** and are not listed. They come back
  when that workspace is connected again.
- **`adopt`** moves a session's links when its id changes (`session:adopted`).
- **Tests** are in `tests/linked_issues.rs`, against the same stub.

### `trackers`

`services/trackers.rs`, F34 and
[ADR-0096](adr/0096-a-forges-issues-are-read-through-its-cli.md). The
`project_trackers` table, the default, and **`source`**: what a project's choice
comes to, worked out from its remotes each time.

- **`forge::issue_remotes`** gives the remotes in order, from the repository's
  configuration alone. The first one on a host that `gh`, `glab` or, by
  remote, either knows is the repository.
- **`Hosts::Known` never spawns**: it reads the caches of `gh`'s and `glab`'s hosts. Starting a
  session uses it to decide on `linkIssue`. Everything else uses `Hosts::Ask`,
  which runs `gh auth status`, `glab`'s or both while a remote on an unknown host
  comes before the first known one, each at most every ten minutes, and so belongs on the blocking pool.

### `forge_issues`

`services/forge_issues/`, F34 and ADR-0096. `refresh`, `search` and
`link_for_agent`, as `linear` has them, over a repository. `github.rs` and
`gitlab.rs` are what `gh` and `glab` are asked and how they answer.

- **`gh api graphql`, one query per question.** A refresh asks for the numbers the
  scope's sessions name and for the linked issues by id, 100 at most, together.
- **`glab api graphql` takes several.** GitLab refuses a query over 250 points of
  complexity. The numbers cost about 100 whatever their count, and each id about 13,
  so five ids go beside the numbers and the rest by ten. When a later query fails,
  what the earlier ones said is kept and nothing is marked `missing`.
- **GitLab gives no error for what a login cannot see**, only a `null`, and it
  answers nobody at all. So `currentUser` is in every query: without one the state
  is `signedOut`, whatever came back.
- **What it printed is read whatever it exited with.** `gh` exits 1 when a number
  is a pull request or an id is gone: a `null` in the data and a `NOT_FOUND`
  beside it. Another error beside the data means something was withheld (an
  organisation's SSO), so nothing absent from that answer is marked `missing`.
- **A renamed repository.** On GitHub, `repository()` follows the old name, `search` does not,
  and URLs and keys have the present one. The first refresh of a run asks for it,
  even with nothing else to ask; it is kept in memory, and `trackers::source` gives
  the repository under it.
- **Every refresh asks for the repository too.** An id that is gone and one this
  login cannot see are the same `null`, so with no repository in the answer nothing
  is marked `missing`.
- **Tests** (`tests/github_issues.rs`, `tests/gitlab_issues.rs`) run a stub `gh` or
  `glab` in a real repository made with `git2`.

### `issue_keys`

`services/issue_keys.rs`, F34. The `session_issue_keys` table.

- **`named_by`** reads one transcript event: the branch in `gitBranch`, which
  `agents/codex.rs` fills from a rollout's first line, and the issue URLs of a
  prompt the human wrote. Keys, numbers and URLs of every tracker are noted: which
  one the project uses can change, and a transcript is read once. The indexer calls it for every event it parses, a
  sub-agent's excepted, and `PARSE_VERSION` 8 reads older transcripts again.
- **`remember_worktree`** adds the branch of the linked worktree a session works
  in, when the tab asks about that session. Its transcript may never name it. Which
  checkout that is follows the panel's order (F21), and git is read with no hold on
  the database.
- **`pending` and `settle`** are the two halves of a tracker's `refresh`: what to
  ask, and what the answer links. `Asking` says which rows are this tracker's, and
  for a forge this repository's.

### `settings`

**Shipped 2026-08-20 with F11.** Three commands over the `settings` table
migration `0001` created, backing F11's Rust-readable half — the two below plus
`validate_claude_binary`, and `check_claude_cli` moved into the same module
because it is the one command whose answer the table changes. Preferences the renderer alone reads do **not** come through
here — they live in `prefsStore` on localStorage (ADR-0013).

`get_setting(key) -> Option<String>` and `set_setting(key, value)`.

**The key is a mirrored union, not a `String`.** `SettingKey` is a Rust enum with
`#[serde(rename_all = "camelCase")]` and a hand-written TS union beside it, the same
pattern `GitRev`, `GitGroup` and `GitRefKind` follow (§ IPC). A free-form string key
is `any` wearing a different hat: nothing catches a typo, a misspelled key silently
reads as "unset", and "what settings exist?" becomes a grep instead of a type. Two
commands still scale to any number of keys — which is the reason not to write one
typed command per setting.

**The value is a `String`, and `None` means unset.** Not a JSON value: every key so
far is a scalar, and the one thing a JSON column would buy — a structured
preference — is exactly what should live in `prefsStore` instead. `set_setting(key,
None)` deletes the row, which is how the F11 Claude section clears an override and
returns to auto-detection. That distinction matters: an empty string is a *set*
value that happens to be empty, and would break the probe.

Keys, as of F11:

| `SettingKey` | Row key | Read by | Notes |
| --- | --- | --- | --- |
| `claudeBinaryPath` | `claude.binary` | `find_claude_binary` | Absolute path. Unset → the three-tier probe |
| `routinesCatchupHours` | `routines.catchup_hours` | `RoutineRunner` | App-wide catch-up default (F22); a routine may override it in its own row |
| `routinesMaxConcurrent` | `routines.max_concurrent` | `RoutineRunner` | How many routine sessions may start at once; the rest queue |
| `issuesDefaultTracker` | `issues.default_tracker` | `default_tracker` | `linear`, `github`, `gitlab`, `remote` or `none` (F34). Unset is Linear once it is connected |
| `updateChannel` | `updates.channel` | `check_update` | `alpha`, or unset for stable (F14, ADR-0064). Anything else reads as stable |

**The serde name and the row key differ on purpose.** The dotted namespace is
what this table was created with and what an operator sees in `sqlite3`; the
mapping lives in `SettingKey::column()` alone. Adding a key means adding a
variant *and* a match arm, which is the point — neither can be forgotten
silently.

Roadmap item 31's release channel is the second key and the reason this half ships
now rather than waiting for a second caller.

**`find_claude_binary` takes the override as a parameter.** Its signature becomes
`find_claude_binary(override: Option<&Path>) -> AppResult<PathBuf>`, checked before
the three tiers, and `check_cli(override)` takes it too. Two things follow, and both
are the point:

- **Every** caller honours the override, so the F11 Claude section cannot report
  "not installed" while spawning works. Reusing `TerminalManager`'s existing
  `binary_override` field would have done exactly that, since `check_cli` calls the
  finder directly.
- `claude_cli.rs` gains **no** database dependency — the caller resolves the setting
  and passes a path, so the module stays a pure function of its input and its tests
  stay as they are.

`TerminalManager::binary_override` keeps its current meaning (a test seam) and is
not overloaded to carry a user setting. The user's path reaches the spawn through
a **callback** — `with_user_binary(Arc<dyn Fn() -> Option<PathBuf>>)`, wired to
the table in `lib.rs`, the same shape as the indexer's `live_ids`. Read per
spawn, which is what makes "running sessions are unaffected, the next one uses
the new path" true without anything having to invalidate a cache.

**`installed` means the binary resolved, not that `--version` answered.** A
resolved path with `version: None` is a real state — a wrapper script, a
half-finished install, a `--version` that hangs — and the settings page presents
it as such. Folding it into `installed: false` would let a version probe veto a
binary that spawns sessions perfectly well, which is the same class of mistake as
`check_cli` ignoring the override.

## State management

`tauri::State<AppState>` exposes:

```rust
struct AppState {
  db: Db,                 // one writer + up to four pooled read-only connections
  indexer: Arc<Indexer>,
  terminals: TerminalManager,
  claude_dir: PathBuf,
  data_dir: PathBuf,
  ui: Arc<UiState>,       // what the renderer has on screen, for the IDE bridge
  routines: Arc<RoutineRunner>,
  watch: Arc<watcher::Control>,
  file_watch: Arc<FileWatch>,
  secrets: Arc<SecretStore>,   // opens the keychain on use, never at launch
  linear: Arc<linear::Client>, // opens no connection until the first request
}
```

**Corrected 2026-09-20.** This block said `DbHandle` with an "r2d2-style pool,
4 connections" and listed five fields; neither was ever true. There is no r2d2,
and there were four more fields. What is there now, after PERF-02
(`10-performance.md`):

- **`Db::with` / `Db::with_mut` take one writer connection behind a
  `parking_lot::Mutex`.** Everything that needs a transaction, or one
  consistent view across several statements, goes through them, and they
  serialise against each other exactly as they always did.
- **`Db::read` takes a pooled connection opened read-only**, up to four kept
  idle, more opened on demand rather than waited for. In WAL a reader does not
  wait for the writer, so the surfaces that poll — `list_sidebar` every two
  seconds, `list_sessions` every five per expanded project — no longer stall
  behind an indexer commit. The connections are read-only so that a caller
  which turns out to write fails at the call rather than silently writing from
  outside the single-writer discipline.

Constructed in `setup()` after `app.path().app_data_dir()` resolves — which is
derived from `identifier`, so a dev build lands in `dev.factorai-dev` rather
than beside the installed release (ADR-0024). The indexer kicks off its first
scan from `setup()` on a **named `std::thread`**, not `tokio::spawn`: it is a
long synchronous walk, and the runner and the watcher are started the same way
for the same reason.

## Errors

```rust
#[derive(Debug, thiserror::Error, serde::Serialize)]
#[serde(tag = "kind", content = "message")]
pub enum AppError {
  #[error("io: {0}")]            Io(String),
  #[error("db: {0}")]            Db(String),
  #[error("not found: {0}")]     NotFound(String),
  #[error("invalid input: {0}")] InvalidInput(String),
  #[error("process: {0}")]       Process(String),
}
```

Conversion from `anyhow::Error`, `rusqlite::Error`, `std::io::Error` via
`From` impls. The frontend receives a tagged union it can `switch` on.

## Permissions (`capabilities/default.json`)

```json
{
  "permissions": [
    "core:default",
    "shell:allow-open",
    "clipboard-manager:allow-write-image",
    "clipboard-manager:allow-write-text",
    "dialog:default",
    "fs:default",
    "process:default",
    "updater:default",
    "process:allow-restart",
    "core:webview:allow-set-webview-zoom",
    "core:window:allow-close",
    "notification:allow-is-permission-granted",
    "notification:allow-notify",
    "notification:allow-register-listener",
    "notification:allow-remove-listener"
  ]
}
```

**The notification grants are four single permissions, not the plugin's
`default` set** (F31, ADR-0079). `allow-notify` sends a banner;
`allow-register-listener` and `allow-remove-listener` are the click;
`allow-is-permission-granted` is called by the plugin's own init script at
load, and without it every boot logs a refused command. Bringing the window
forward on a click needs no grant: it is the app's own `focus_window`.

`fs` is configured to allow `$HOME/.claude/**` (read) and the project's own
`$APPDATA/**` (read+write). We do **not** grant blanket FS access. Project
file reads inside the user's repo go through a typed command that checks
the path is under a known project cwd.

`shell:allow-open` needs a **custom validation regex** in
`tauri.conf.json > plugins > shell > open`:

```json
"open": "((mailto:|tel:)[\\w+][^\\s]*|https?://\\w[^\\s]*|/[\\w.][^\\n]*)"
```

The plugin's default regex is URL-only
(`^((mailto:\w+)|(tel:\w+)|(https?://\w+)).+`), so "open in default app" on a
*file path* fails validation — the symptom is an unhandled rejection reading
"Scoped command argument at position 0 was found, but failed regex
validation". The last branch permits absolute POSIX paths on macOS and Linux,
requiring a word character or
dot after the slash so flag-like arguments (`-i`, `--enable-debugging`) can't
pass as paths — the plugin's docs warn about exactly that.

`tauri.windows.conf.json` replaces that path branch with absolute drive paths
and `\\wsl.localhost\<distribution>\…`. A leading slash can name a Windows
switch such as `/R`. Arbitrary network shares are outside the scope.

**The outer parentheses are load-bearing.** The plugin wraps the pattern in
`^...$`, and with top-level alternation that reads as "starts with A" OR
"ends with B" — a path scope written as `^A|B$` would accept anything merely
*ending* in a path, e.g. `relative/path.md`. `tests/shell_open_scope.rs`
pins this: it parses the real `tauri.conf.json` and asserts what the scope
accepts and rejects, because this is a config value with no compile-time
check whose only failure signal is a rejected promise in the webview.
