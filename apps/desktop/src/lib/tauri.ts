import type {
	AgentInstaller,
	AgentUsage,
	ChatImageBatch,
	ChatPage,
	QuestionInput,
	TerminalOutputAck,
	ClaudeCliStatus,
	DirListing,
	FileChangedEvent,
	FileContents,
	GitCommitDetail,
	GitGraph,
	GitRev,
	GitStatus,
	GitWorktree,
	Forge,
	ForgeCliStatus,
	Issue,
	IssueAnswer,
	IssueScope,
	IssueSource,
	LinearStatus,
	LinkedIssue,
	LinkedPullRequest,
	MergeStatus,
	PullRequest,
	PullRequests,
	PullRequestSession,
	PullRequestStack,
	ImageContents,
	ImportCandidate,
	IdeOpenFileEvent,
	IdeStatusEvent,
	IndexerProgressEvent,
	InstallOpts,
	MediaProbe,
	Mention,
	PaletteItems,
	PathKind,
	PdfContents,
	Profile,
	ProfileInput,
	ProfilesChangedEvent,
	Project,
	ProjectTracker,
	QuitRequestedEvent,
	Routine,
	RoutineFireEvent,
	RoutinesChangedEvent,
	RoutineInput,
	RoutineRunsFilter,
	RunNowResult,
	SearchHit,
	SessionPage,
	SessionSummary,
	UnreadSession,
	SessionWorktreeEvent,
	SessionsChangedEvent,
	SettingKey,
	ShellSpawnOpts,
	SopsAwsContext,
	SopsStatus,
	SpawnOpts,
	DictationEndedEvent,
	DictationLevelEvent,
	DictationOptions,
	DictationStatus,
	Microphone,
	SpeechModelId,
	SpeechModelState,
	SpeechModelStatus,
	TerminalDataEvent,
	TerminalExitEvent,
	UpdateCheck,
	TerminalId,
	TerminalKind,
	TerminalStatusDto,
	TrashOutcome,
	ClipboardOffer,
	PasteOutcome,
	TerminalStatusEvent,
	UiSnapshot,
	SidebarOrder,
	SidebarRow,
	Skill,
	AgentId,
	AgentUpdateCheck,
	SessionAdoptedEvent,
	Spawned,
	Tracker,
	TrackerChoice,
	ChatQueue,
	ChatMention,
	UsagePeriod,
} from '@factorai/types';
import { createTerminalDelivery } from './terminalDelivery';
import { noteCommandFailure } from '@lib/commandFailures';
import { mockChatQueue } from './mockChatQueue';
import { basename, isWindowsPath, isWithin, parentPath, rebasePath } from '@lib/paths';
import { desktopPath, distro, windowsHost, wslFolder } from '@lib/wsl';
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { type Banner, type NotificationTarget, targetOf } from '@lib/notifications';
import { type UnlistenFn, listen as tauriListen } from '@tauri-apps/api/event';

/// True when running inside a Tauri webview (window.__TAURI_INTERNALS__ is
/// injected). False under plain `vite dev` — the mocks below kick in.
///
/// Exported so features that talk to a plugin rather than to our own commands
/// (the updater, F14) can no-op in browser-only mode instead of importing a
/// plugin that has nothing to talk to.
export function isTauri(): boolean {
	return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function invoke<T>(name: string, args?: Record<string, unknown>): Promise<T> {
	try {
		return await (isTauri() ? tauriInvoke<T>(name, args) : mockInvoke<T>(name, args));
	} catch (err) {
		noteCommandFailure(name, err);
		throw err;
	}
}

async function listen<T>(name: string, handler: (payload: T) => void): Promise<UnlistenFn> {
	if (isTauri()) return tauriListen<T>(name, (e) => handler(e.payload));
	return mockListen<T>(name, handler);
}

// Blocking writes run off the UI thread. Serialize only input to the same
// PTY, so a paste cannot reorder later keystrokes or stall another session.
const inputs = new Map<TerminalId, Promise<void>>();
function terminalWrite(id: TerminalId, data: string): Promise<void> {
	return orderedInput(id, () => invoke<void>('terminal_write', { id, data }));
}
function orderedInput(id: TerminalId, write: () => Promise<void>): Promise<void> {
	const next = inputs.get(id)?.then(write, write) ?? write();
	inputs.set(id, next);
	const done = () => {
		if (inputs.get(id) === next) inputs.delete(id);
	};
	void next.then(done, done);
	return next;
}

export const cmd = {
	listWslHosts: () => invoke<string[]>('list_wsl_hosts'),
	openWslHost: (distro: string, project: string | null) =>
		invoke<void>('open_wsl_host', { distro, project }),
	hostError: () => invoke<string | null>('host_error'),
	reconnectHost: () => invoke<void>('reconnect_host'),
	/** The workspace: folders you added. Never anything Claude merely touched. */
	listProjects: () => invoke<Project[]>('list_projects'),
	resolveProjectPath: (id: string) => invoke<string | null>('resolve_project_path', { id }),
	/** Add a folder to the workspace, whether or not Claude has ever run in it.
	 *  Idempotent by canonical path, so neither the picker nor the import dialog
	 *  can produce duplicates. Also indexes the folder, since nothing outside
	 *  the workspace is parsed. */
	addProject: (path: string) => invoke<Project>('add_project', { path }),
	/** Remove a folder from the workspace. Touches nothing on disk; drops this
	 *  project's rows from the index, which re-adding rebuilds. */
	removeProject: (id: string) => invoke<void>('remove_project', { id }),
	/** Folders one agent has worked in, for the import dialog. Read from its
	 *  store rather than the index — the point is to show what *isn't* indexed. */
	listImportCandidates: (agent: AgentId) =>
		invoke<ImportCandidate[]>('list_import_candidates', { agent }),
	/** The sidebar's tree — groups and the projects in them, already ordered
	 *  (F1, ADR-0025). Separate from `listProjects`, which stays flat for the tab
	 *  strip, the project route, the import dialog and search. */
	listSidebar: () => invoke<SidebarRow[]>('list_sidebar'),
	/** Write the whole sidebar structure at once. **Rejects a stale set** — if
	 *  `rows` is not exactly the sidebar's rows, each once, nothing is written and
	 *  this throws, so an arrangement computed against a tree that has since
	 *  changed cannot be applied. The caller invalidates and refetches on that
	 *  error. One call, so moving a project between groups is atomic. */
	reorderSidebar: (rows: SidebarOrder[]) => invoke<void>('reorder_sidebar', { rows }),
	/** A new empty group at the top of the sidebar. `name` defaults to
	 *  "New group", which the renderer then opens for editing. */
	createGroup: (name?: string) => invoke<SidebarRow>('create_group', { name }),
	renameGroup: (rowId: string, name: string) => invoke<void>('rename_group', { rowId, name }),
	/** Remove a group. Its projects return to the top level **in the group's own
	 *  position**, keeping the order they had inside it. Nothing is deleted. */
	removeGroup: (rowId: string) => invoke<void>('remove_group', { rowId }),
	listUnreadSessions: () => invoke<UnreadSession[]>('list_unread_sessions'),
	getUnreadReply: (activity: UnreadSession) =>
		invoke<string | null>('get_unread_reply', { activity }),
	markSessionViewed: (activity: UnreadSession) =>
		invoke<boolean>('mark_session_viewed', { activity }),
	listSessions: (projectId: string) => invoke<SessionSummary[]>('list_sessions', { projectId }),
	readChat: (sessionId: string, before: number | null) =>
		invoke<ChatPage>('read_chat', { sessionId, before }),
	/** The skills a running session can call, from its own CLI (F3, ADR-0107).
	 *  Starts a process, so ask once and cache. Rejects for a session that is
	 *  not running or has not reached its first prompt. */
	listSkills: (sessionId: string) => invoke<Skill[]>('list_skills', { sessionId }),
	/** One image the human sent, a tool returned or a reply names, as a `data:`
	 *  URL (F3). `key` is the row's, `index` its place among that row's images. */
	readChatImage: (sessionId: string, key: string, index: number) =>
		invoke<string>('read_chat_image', { sessionId, key, index }),
	/** Keep an image from the clipboard as a file the agent can read, and answer
	 *  with its path (F3, ADR-0109). Rejects what is not a PNG, JPEG or WebP up
	 *  to 8 MiB. */
	savePastedImage: (base64: string) => invoke<string>('save_pasted_image', { base64 }),
	getSessionTail: (sessionId: string, limit?: number) =>
		invoke<SessionPage>('get_session_tail', { sessionId, limit }),
	searchSessions: (query: string, projectId?: string, limit?: number) =>
		invoke<SearchHit[]>('search_sessions', { query, projectId, limit }),
	/** The absolute path of a session's transcript file (F2), for the sidebar
	 *  row's `Copy transcript path`. Answers where the session lives whether or
	 *  not the file is still on disk — that case is one reason to ask. */
	sessionTranscriptPath: (sessionId: string) =>
		invoke<string>('session_transcript_path', { sessionId }),
	/** Pin or unpin a session (F2). A pinned session leads its project's list in
	 *  the sidebar and on the project page, where recency can no longer push it
	 *  below the fold.
	 *
	 *  Indexed sessions only: a live session with no transcript yet has no row to
	 *  keep the pin on, and is already at the top of the list by the live-first
	 *  rule. Emits `sessions:changed`, so every list refetches through the path it
	 *  already has. */
	setSessionPinned: (sessionId: string, pinned: boolean) =>
		invoke<void>('set_session_pinned', { sessionId, pinned }),
	/** Delete a session (F2, ADR-0027): its transcript to the OS trash, its rows
	 *  out of the index, then `sessions:changed`. The only write into the agent's
	 *  store that is not fork.
	 *
	 *  **Refuses while the session is running.** Stopping it is the caller's job
	 *  — `useDeleteSession` does it, for the reason `useRemoveProject` kills in
	 *  the renderer: a kill that fails has to leave the tab standing. */
	deleteSession: (sessionId: string) => invoke<void>('delete_session', { sessionId }),

	/** List one directory. `root` is the project root — only used to flag
	 *  symlinks that point out of the project. */
	listDir: (path: string, root?: string) => invoke<DirListing>('list_dir', { path, root }),
	/** Read a file for the viewer. `maxBytes` omitted uses the backend's 5MB
	 *  default; pass null to lift the cap after warning the user. */
	readFile: (path: string, maxBytes?: number | null) =>
		invoke<FileContents>('read_file', { path, maxBytes }),
	/** Write a file from the viewer's editor (F26). Atomic, follows a symlink
	 *  to its target, and keeps the original's permission bits — see
	 *  `services::files::write_file`. Rejects rather than creating a parent
	 *  directory that has gone. */
	writeFile: (path: string, contents: string) =>
		invoke<FileContents>('write_file', { path, contents }),
	/** Rename a file or a folder in the folder it is in, and answer with its new
	 *  path (F12, ADR-0126). Rejects a name that is taken, and never replaces. */
	renamePath: (path: string, newName: string) => invoke<string>('rename_path', { path, newName }),
	/** Make an empty file or folder in a folder, and answer with its path (F12,
	 *  ADR-0126). Rejects a name that is taken. */
	createPath: (parent: string, name: string, isDir: boolean) =>
		invoke<string>('create_path', { parent, name, isDir }),
	/** Copy a file or folder beside itself, and answer with the copy's path (F12,
	 *  ADR-0126). */
	duplicatePath: (path: string) => invoke<string>('duplicate_path', { path }),
	/** Move files and folders to the OS trash (F12, ADR-0027). Resolves with what
	 *  went and what did not, and never deletes what the trash refuses. */
	trashPaths: (paths: string[]) => invoke<TrashOutcome>('trash_paths', { paths }),
	/** Read an image for the viewer (F7). Rejects a file whose magic bytes
	 *  aren't a displayable format, which is the caller's cue to fall back to
	 *  the binary card. */
	readImage: (path: string, maxBytes?: number | null) =>
		invoke<ImageContents>('read_image', { path, maxBytes }),
	/** Read a PDF for the viewer (F7). Rejects anything that doesn't start
	 *  `%PDF-`, so a `.pdf` that is really a zip falls back to the binary card
	 *  instead of failing inside pdf.js. */
	readPdf: (path: string, maxBytes?: number | null) =>
		invoke<PdfContents>('read_pdf', { path, maxBytes }),
	/** Decide whether a file can be played and grant the webview permission to
	 *  fetch it (F7, ADR-0057). Rejects anything whose bytes are positively
	 *  something else — a picture, a PDF, an archive, text — which is the
	 *  binary-card fallback; an unrecognised *container* is not a rejection,
	 *  because the element's demuxer is better than ours.
	 *
	 *  Answers with the URL the element fetches from (ADR-0057) — a loopback
	 *  address naming an opaque id, never a path. */
	probeMedia: (path: string) => invoke<MediaProbe>('probe_media', { path }),
	/** Whether `sops` can be driven at all (F27). Answered from the resolved
	 *  child PATH and cached in Rust for the run — the viewer asks before it
	 *  offers Decrypt, so a missing or too-old install is a disabled control
	 *  that says why rather than a button that fails when pressed. */
	sopsStatus: () => invoke<SopsStatus>('sops_status'),
	/** Decrypt a SOPS file and hand back the plaintext (F27).
	 *
	 *  **The plaintext lives in the renderer's memory and nowhere else**: it is
	 *  never written to disk, never drafted, and never handed to a diff. `sops`
	 *  writes it to stdout, so nothing on disk holds it at any point either.
	 *  Rejects with a sentence naming which failure this was — no key of yours
	 *  opens it, no key material at all, a MAC that no longer matches — with
	 *  `sops`'s own words kept on the end. */
	sopsDecrypt: (path: string, awsProfile?: string | null) =>
		invoke<string>('sops_decrypt', { path, awsProfile: awsProfile ?? null }),
	/** Encrypt a buffer and write it over the SOPS file at `path` (F27,
	 *  ADR-0045).
	 *
	 *  **The recipients are the file's own**, read from the metadata of what is
	 *  being replaced rather than re-derived from `.sops.yaml`, and the result
	 *  is compared against them before anything is written — a save that would
	 *  change who can open the file is refused. Answers with the encrypted file
	 *  as written, so the cache can be corrected without a second read. */
	sopsEncrypt: (path: string, plaintext: string, awsProfile?: string | null) =>
		invoke<FileContents>('sops_encrypt', { path, plaintext, awsProfile: awsProfile ?? null }),
	/** The AWS profiles a SOPS file could be decrypted with, or `null` when its
	 *  metadata names no AWS KMS key — the picker is shown only for a file that
	 *  has one (F27 § "Choosing the AWS profile"). Names and account ids only. */
	sopsAwsContext: (path: string) => invoke<SopsAwsContext | null>('sops_aws_context', { path }),
	/** Classify a batch of paths for the terminal's link provider (F19), in the
	 *  order given. Never rejects: everything that isn't an openable path comes
	 *  back `missing`. */
	pathKinds: (paths: string[]) => invoke<PathKind[]>('path_kinds', { paths }),
	/** Show a path in the desktop's file manager with the file **selected**
	 *  (F7, ADR-0033). Not `openExternally`, which hands the file to the
	 *  application that owns its type; this answers where it lives. Rejects on
	 *  a path that has gone, and on a desktop with no `FileManager1` it falls
	 *  back to opening the parent folder without the selection. */
	revealInFileManager: (path: string) => invoke<void>('reveal_in_file_manager', { path }),
	/** Put files and folders on the system clipboard, for another application to
	 *  paste (F12). */
	copyFiles: (paths: string[]) => invoke<void>('copy_files', { paths }),
	/** Whether the clipboard has files to paste. On macOS it reads none of them, so it
	 *  can be asked without the human having asked for anything (F12). */
	clipboardOffer: () => invoke<ClipboardOffer>('clipboard_offer'),
	/** The files on the clipboard. macOS may ask the human first. */
	clipboardFiles: () => invoke<string[]>('clipboard_files'),
	/** Copy files from anywhere into a folder (F12, ADR-0126). Settles with what
	 *  became of each one. */
	pasteFiles: (paths: string[], into: string) =>
		invoke<PasteOutcome>('paste_files', { paths, into }),
	/** Watch the file the viewer just opened, so an edit made while it is on
	 *  screen arrives as `file:changed` (F7). One watch at a time: this replaces
	 *  whatever was being watched, and the *directory* is what is watched, so an
	 *  atomic save survives. */
	watchFile: (path: string) => invoke<void>('watch_file', { path }),
	/** Release the watch on `path`. Named rather than bare so a cleanup that
	 *  lands after the next file's `watchFile` cannot kill the live watch —
	 *  answers whether it stopped anything. */
	unwatchFile: (path: string) => invoke<boolean>('unwatch_file', { path }),
	/** Tell the backend what is on screen, so the IDE bridge can answer for it
	 *  rather than guess (F20). Fire-and-forget: a report that goes missing
	 *  leaves a stale-but-honest picture. */
	ideReportUi: (snapshot: UiSnapshot) => invoke<void>('ide_report_ui', { snapshot }),
	/** Ask every bridge to re-announce itself, as `ide:status` events. Called
	 *  once at boot: a renderer reload loses the events that got us here while
	 *  every bridge carries on (F20). */
	ideResync: () => invoke<void>('ide_resync'),
	/** Hand files, or a run of lines in one, to a session's agent (F20).
	 *
	 *  Rejects when the session has no bridge or Claude is not attached — this
	 *  is a gesture the human just made, so it has to fail where they can see
	 *  it rather than in a log. */
	ideMention: (sessionId: string, mentions: Mention[]) =>
		invoke<void>('ide_mention', { sessionId, mentions }),

	/** Forget which checkout a session was working in (F21) — the header badge's
	 *  revert. Idempotent: a session that never signalled is a no-op. */
	clearSessionWorktree: (sessionId: string) =>
		invoke<void>('clear_session_worktree', { sessionId }),

	/** Root a session's panel on a checkout the human picked (F21).
	 *
	 *  `projectPath` is what the checkout is validated against, so a path from
	 *  another repository is rejected in Rust rather than trusted from here. */
	setSessionWorktree: (sessionId: string, projectPath: string, path: string) =>
		invoke<void>('set_session_worktree', { sessionId, projectPath, path }),

	/** Repository state for the Changes tab and the tree's decorations (F13).
	 *  A project outside a repository resolves with `repoRoot: null` rather
	 *  than rejecting. */
	gitStatus: (projectPath: string) => invoke<GitStatus>('git_status', { projectPath }),
	/** One file at HEAD or in the index, for the left side of a diff. Resolves
	 *  null when the path doesn't exist at that revision — an added file has no
	 *  HEAD side, and that is a row in the list, not an error. */
	gitBlob: (path: string, rev: GitRev, maxBytes?: number | null) =>
		invoke<FileContents | null>('git_blob', { path, rev, maxBytes }),
	/** Every checkout of the repository this project sits in — the main working
	 *  tree and every linked worktree (F21). Not filtered: a locked, prunable or
	 *  missing checkout is a row with those flags set. An empty array means "not
	 *  a repository", the success `gitStatus` reports as `repoRoot: null`. */
	gitWorktrees: (projectPath: string) => invoke<GitWorktree[]>('git_worktrees', { projectPath }),
	/** Where `gh` is, its version and the hosts it is signed in to, honouring
	 *  the `ghBinaryPath` override (F33, ADR-0082). Spawns `gh auth status`,
	 *  which reaches the network. */
	checkGhCli: () => invoke<ForgeCliStatus>('check_gh_cli'),
	/** Probe one path as if it were the `gh` override, without saving it. No
	 *  fallback to the probe, no network. */
	validateGhBinary: (path: string) => invoke<ClaudeCliStatus>('validate_gh_binary', { path }),
	/** `glab`'s, honouring the `glabBinaryPath` override (F11, F33). Spawns
	 *  `glab auth status`, which reaches the network. */
	checkGlabCli: () => invoke<ForgeCliStatus>('check_glab_cli'),
	/** Probe one path as if it were the `glab` override, without saving it. */
	validateGlabBinary: (path: string) => invoke<ClaudeCliStatus>('validate_glab_binary', { path }),
	/** Whether dictation can start, and where its speech models are (F35). */
	dictationStatus: () => invoke<DictationStatus>('dictation_status'),
	/** The microphones there are now. Opens none. */
	dictationMicrophones: () => invoke<Microphone[]>('dictation_microphones'),
	/** Fetch a speech model. Resolves when it is there, or when the download was
	 *  cancelled; `dictation:model` reports the progress. */
	dictationDownloadModel: (model: SpeechModelId) =>
		invoke<void>('dictation_download_model', { model }),
	dictationCancelDownload: (model: SpeechModelId) =>
		invoke<void>('dictation_cancel_download', { model }),
	dictationDeleteModel: (model: SpeechModelId) => invoke<void>('dictation_delete_model', { model }),
	/** Open the microphone (F35). Resolves once it is live, which the first time
	 *  waits for the human to allow it. `id` names this dictation. */
	dictationStart: (id: string, options: DictationOptions) =>
		invoke<void>('dictation_start', { id, options }),
	/** Close the microphone and answer with what was said, empty when that was
	 *  nothing. */
	dictationStop: (id: string) => invoke<string>('dictation_stop', { id }),
	/** Close the microphone and forget it. Null for whichever dictation there is. */
	dictationCancel: (id: string | null) => invoke<void>('dictation_cancel', { id }),
	/** Whether Linear answers for the stored key (F34, ADR-0094). Opens the
	 *  keychain, which may ask the human to unlock it, and reaches the network. */
	linearStatus: () => invoke<LinearStatus>('linear_status'),
	/** Check a personal API key with Linear and keep it. The answer is about this
	 *  attempt: nothing is stored unless it is `connected`. */
	linearConnect: (key: string) => invoke<LinearStatus>('linear_connect', { key }),
	/** Forget the workspace and delete the key. `message` says so when the key
	 *  could not be deleted. */
	linearDisconnect: () => invoke<LinearStatus>('linear_disconnect'),
	/** The issues linked in a scope, as `tracker` last described them (F34). Reads
	 *  the store, so it answers offline. */
	linkedIssues: (tracker: Tracker, scope: IssueScope) =>
		invoke<LinkedIssue[]>('linked_issues', { tracker, scope }),
	/** Ask the project's tracker about those issues again. `byHand` may make the keychain ask
	 *  the human to unlock it; the poll never does. */
	refreshIssues: (projectId: string, scope: IssueScope, byHand: boolean) =>
		invoke<IssueAnswer>('refresh_issues', { projectId, scope, byHand }),
	/** Nothing typed is the open issues most likely meant; a key, a number or a URL
	 *  is that issue; anything else is searched for. */
	searchIssues: (projectId: string, text: string) =>
		invoke<IssueAnswer>('search_issues', { projectId, text }),
	/** Link by hand, which is also what undoes an unlink. */
	linkIssue: (sessionId: string, issue: Issue) => invoke<void>('link_issue', { sessionId, issue }),
	unlinkIssue: (sessionId: string, issue: Issue) =>
		invoke<void>('unlink_issue', {
			sessionId,
			tracker: issue.tracker,
			workspaceId: issue.workspaceId,
			issueId: issue.id,
		}),
	/** The choice a project that does not make its own gets. */
	defaultTracker: () => invoke<TrackerChoice>('default_tracker'),
	/** What a project's choice, or the default, comes to. May wait for `gh`. */
	projectTracker: (projectId: string) => invoke<ProjectTracker>('project_tracker', { projectId }),
	/** Null goes back to the app's default. */
	setProjectTracker: (projectId: string, tracker: TrackerChoice | null) =>
		invoke<void>('set_project_tracker', { projectId, tracker }),
	/** Every PR (or GitLab MR) whose head is the branch checked out at
	 *  `checkoutPath` — the checkout the panel shows (F21), not the project
	 *  root (F33). Never rejects for a missing CLI, signed out or offline:
	 *  those are `status`. */
	forgePullRequests: (checkoutPath: string) =>
		invoke<PullRequests>('forge_pull_requests', { checkoutPath }),
	/** The pull requests linked to a session, each as its forge describes it now
	 *  (F33). One that could not be read says why: this never rejects for it. */
	linkedPullRequests: (sessionId: string) =>
		invoke<LinkedPullRequest[]>('linked_pull_requests', { sessionId }),
	/** Link by hand, which is also what undoes an unlink. Resolves to why the URL
	 *  was not linked, or null when it was. */
	linkPullRequest: (sessionId: string, url: string) =>
		invoke<string | null>('link_pull_request', { sessionId, url }),
	/** By the URL of the link, not the forge's. */
	unlinkPullRequest: (sessionId: string, url: string) =>
		invoke<void>('unlink_pull_request', { sessionId, url }),
	/** Take back an unlink: the link is as it was, and no forge is asked. */
	undoUnlinkPullRequest: (sessionId: string, url: string) =>
		invoke<void>('undo_unlink_pull_request', { sessionId, url }),
	/** The sessions a pull request is linked to, in any project. */
	pullRequestSessions: (url: string) =>
		invoke<PullRequestSession[]>('pull_request_sessions', { url }),
	/** One page of the commit graph, lanes already assigned in Rust (F18).
	 *  `offset` pages through a full re-walk rather than resuming a cursor, so
	 *  page 4's lanes cannot disagree with page 1's. */
	gitGraph: (projectPath: string, offset: number, limit: number) =>
		invoke<GitGraph>('git_graph', { projectPath, offset, limit }),
	/** One commit's message, parents and changed files. Resolves null when the
	 *  SHA doesn't resolve — a row clicked after a force-push is stale, not an
	 *  error worth a toast. */
	gitCommit: (projectPath: string, sha: string) =>
		invoke<GitCommitDetail | null>('git_commit', { projectPath, sha }),
	/** One file at an arbitrary commit — the left side of a commit's diff.
	 *  Separate from `gitBlob` rather than widening `GitRev` to carry a SHA. */
	gitBlobAt: (path: string, commit: string, maxBytes?: number | null) =>
		invoke<FileContents | null>('git_blob_at', { path, commit, maxBytes }),

	/** One setting Rust reads, or null when it has never been set (F11).
	 *  Preferences only this side reads live in `prefsStore`, not here. */
	getSetting: (key: SettingKey) => invoke<string | null>('get_setting', { key }),
	/** Write one setting. **`null` deletes it**, which is not the same as an
	 *  empty string: unset is what sends the binary lookup back to its probe. */
	setSetting: (key: SettingKey, value: string | null) =>
		invoke<void>('set_setting', { key, value }),
	/** Look for an update on the channel the setting names (F14, ADR-0064).
	 *  Never called outside Tauri — `useUpdater` consults the fixture there. */
	checkUpdate: () => invoke<UpdateCheck>('check_update'),
	ensureSingleInstanceForUpdate: () => invoke<void>('ensure_single_instance_for_update'),
	/** Where an agent's binary is and what version it reports, **honouring the
	 *  override** — so this and the spawn path can never name different binaries
	 *  (F11, F30). */
	checkAgentCli: (agent: AgentId) => invoke<ClaudeCliStatus>('check_agent_cli', { agent }),
	/** Whether an agent has a newer release, and how this install is upgraded
	 *  (F30, ADR-0128). Makes one request to the feed of whatever installed it. */
	checkAgentUpdate: (agent: AgentId) => invoke<AgentUpdateCheck>('check_agent_update', { agent }),
	/** What would install an agent, or null when an override is set: it has no
	 *  fallback, so an install could not make the agent found (F30, ADR-0127). */
	agentInstaller: (agent: AgentId) => invoke<AgentInstaller | null>('agent_installer', { agent }),
	/** Probe one path as if it were the override, without saving it — what the
	 *  settings page's override field validates with on blur. No fallback to the
	 *  probe, so a typo comes back `installed: false` instead of showing a tick
	 *  beside a path that does not work. */
	validateAgentBinary: (agent: AgentId, path: string) =>
		invoke<ClaudeCliStatus>('validate_agent_binary', { agent, path }),
	/** Every Claude profile, default first (F25). */
	listProfiles: () => invoke<Profile[]>('list_profiles'),
	/** How much of its plan a profile has used (F36, ADR-0112). Starts the agent's
	 *  CLI once and waits for its answer, up to fifteen seconds. */
	profileUsage: (id: string) => invoke<AgentUsage>('profile_usage', { id }),
	/** One limit's current period and up to four past ones, oldest first, from
	 *  the answers saved so far (F36, ADR-0115). Asks no CLI. */
	usageHistory: (id: string, windowMinutes: number, scope: string | null) =>
		invoke<UsagePeriod[]>('usage_history', { id, windowMinutes, scope }),
	/** Create one, making its config directory if it is missing and leaving it
	 *  **empty** — the CLI populates it on first run and asks the user to log in,
	 *  which is the only place authentication happens. */
	createProfile: (input: ProfileInput) => invoke<Profile>('create_profile', { input }),
	renameProfile: (id: string, name: string) => invoke<Profile>('rename_profile', { id, name }),
	/** Promote a profile to its agent's default, demoting the previous one.
	 *  **Applies to new sessions**: the config directory is read at spawn. */
	/** Make a profile the app default (F30): its agent's default, and its
	 *  agent the one a project with no profile runs. */
	setAppDefaultProfile: (id: string) => invoke<Profile>('set_app_default_profile', { id }),
	setDefaultProfile: (id: string) => invoke<Profile>('set_default_profile', { id }),
	/** Delete one. Removes the row and **nothing on disk** — the credentials and
	 *  transcripts under its directory stay — and refuses while it is the
	 *  default. */
	deleteProfile: (id: string) => invoke<void>('delete_profile', { id }),
	/** Point a project at a profile, or clear it with `null` so the project falls
	 *  back to the agent's default (F25 slice 3).
	 *
	 *  **Applies to new sessions**: the config directory is read at spawn, so
	 *  nothing running changes — and a session that already has a transcript keeps
	 *  resuming under the profile that holds it, whatever this says. */
	setProjectProfile: (projectId: string, profileId: string | null) =>
		invoke<void>('set_project_profile', { projectId, profileId }),
	/** Where to put a profile called `name`, for the create form to pre-fill.
	 *  A command because the answer starts at `$HOME`, which the renderer has no
	 *  honest way to know. */
	suggestProfileDir: (name: string) => invoke<string>('suggest_profile_dir', { name }),
	/** The sessions routines started, across every project, newest start
	 *  first (F22, the Runs tab). Indexed sessions only: a live run with no
	 *  transcript yet comes from the store, and a deleted session or a removed
	 *  project's run has nothing left to open. */
	listRoutineRuns: (filter: RoutineRunsFilter) =>
		invoke<SessionSummary[]>('list_routine_runs', { filter }),
	/** A project's routines, oldest first (F22). */
	listRoutines: (projectId: string) => invoke<Routine[]>('list_routines', { projectId }),
	/** Every session and routine in the workspace, for the command palette
	 *  (F32). One read rather than a `list_sessions` per project. */
	listPaletteItems: () => invoke<PaletteItems>('list_palette_items'),
	/** Create one. Rejects a cron expression that cannot be parsed, so a
	 *  schedule that could never fire cannot be saved. */
	createRoutine: (input: RoutineInput) => invoke<Routine>('create_routine', { input }),
	updateRoutine: (id: string, input: RoutineInput) =>
		invoke<Routine>('update_routine', { id, input }),
	/** Delete one. **Leaves a running session alone** — killing an agent is
	 *  never a side effect of editing a schedule. */
	deleteRoutine: (id: string) => invoke<void>('delete_routine', { id }),
	/** Stop, or resume, future fires. Never touches a live session. */
	setRoutineEnabled: (id: string, enabled: boolean) =>
		invoke<void>('set_routine_enabled', { id, enabled }),
	/** Fire now, through the runner's own path — the overlap skip and the
	 *  concurrency cap included. **Always answers**: `started` with the session
	 *  id, or why nothing started. */
	runRoutineNow: (id: string) => invoke<RunNowResult>('run_routine_now', { id }),
	/** The fires the runner decided on that nothing has started yet (F22,
	 *  ADR-0030). Asked for once on mount: `routine:fire` reaches whoever is
	 *  listening when it is emitted, and the launch tick — which is what catches
	 *  up a fire missed while the app was closed — runs before this window has
	 *  registered a single listener. */
	routinePendingFires: () => invoke<RoutineFireEvent[]>('routine_pending_fires'),
	/** The session id to open for a "new session" in this project — a fresh
	 *  uuid, or a live one that has never been messaged. See ADR-0008. */
	startSession: (projectId: string, agent?: AgentId) =>
		invoke<string>('start_session', { projectId, agent }),
	terminalSpawn: (opts: SpawnOpts) => invoke<Spawned>('terminal_spawn', { opts }),
	terminalWrite,
	sendChat: (id: TerminalId, sessionId: string, text: string, mentions: ChatMention[]) =>
		orderedInput(id, () => invoke<void>('send_chat', { id, sessionId, text, mentions })),
	/** Every queue, for a window that has just loaded (F3, ADR-0116). A card that
	 *  was being sent comes back as failed. Changes arrive as `chat:queue`. */
	chatQueues: () => invoke<ChatQueue[]>('chat_queues'),
	queueChat: (id: TerminalId, text: string, mentions: ChatMention[]) =>
		invoke<void>('queue_chat', { id, text, mentions }),
	/** Take a card before delivering it. Rejects when something else has it, or
	 *  when the queue may not go on by itself and no human asked. */
	claimQueuedChat: (id: TerminalId, cardId: string, byHand: boolean) =>
		invoke<void>('claim_queued_chat', { id, cardId, byHand }),
	settleQueuedChat: (cardId: string, error: string | null) =>
		invoke<void>('settle_queued_chat', { cardId, error }),
	resumeChatQueue: (id: TerminalId) => invoke<void>('resume_chat_queue', { id }),
	deleteQueuedChat: (cardId: string) => invoke<void>('delete_queued_chat', { cardId }),
	clearChatQueue: (sessionId: string) => invoke<void>('clear_chat_queue', { sessionId }),
	chatImageInput: (sessionId: string, observed: TerminalOutputAck, batch: ChatImageBatch) =>
		orderedInput(observed.id, () =>
			invoke<void>('chat_image_input', { sessionId, observed, batch }),
		),
	chatQuestionInput: (
		sessionId: string,
		observed: TerminalOutputAck,
		callId: string | null,
		input: QuestionInput,
	) =>
		orderedInput(observed.id, () =>
			invoke<void>('chat_question_input', { sessionId, observed, callId, input }),
		),
	terminalOutputFocus: (id: TerminalId) => invoke<void>('terminal_output_focus', { id }),
	terminalResize: (id: TerminalId, cols: number, rows: number) =>
		invoke<void>('terminal_resize', { id, cols, rows }),
	terminalKill: (id: TerminalId) => invoke<void>('terminal_kill', { id }),
	terminalList: () => invoke<TerminalStatusDto[]>('terminal_list'),
	/** Open a shell in a project's footer (F23). A separate command from
	 *  `terminalSpawn` because a shell runs no transcript probe, stands up no
	 *  IDE bridge and no tool server, and starts no routine. */
	shellSpawn: (opts: ShellSpawnOpts) => invoke<TerminalId>('shell_spawn', { opts }),
	/** Run the vendor's installer. Only once the human has confirmed the command
	 *  `agentInstaller` gave (ADR-0127). */
	installAgent: (opts: InstallOpts) => invoke<TerminalId>('install_agent', { opts }),
	/** Run the updater of an agent its vendor's installer put here. Refused when the
	 *  install is a package manager's or cannot be written (F30, ADR-0129).
	 *
	 *  Null when nothing started: it would restart the agent's background server, and
	 *  `mayRestartServer` did not allow that. */
	updateAgent: (opts: InstallOpts, mayRestartServer: boolean) =>
		invoke<TerminalId | null>('update_agent', { opts, mayRestartServer }),
	/** Kill every shell in one project's footer (ADR-0032). Called by
	 *  `Remove project` and by nothing about a session — closing one says
	 *  nothing about the shells under it. The agent is killed by `terminalKill`
	 *  as it always was. */
	shellKillForProject: (projectId: string) => invoke<void>('shell_kill_for_project', { projectId }),
	/** The basename of the shell `shellSpawn` runs, which is what labels every
	 *  chip (F23 as amended by F24). One value per app, asked once at boot. */
	shellName: () => invoke<string>('shell_name'),
	appQuitConfirmed: () => invoke<void>('app_quit_confirmed'),
	/** One sentence if this renderer is running because the last one crashed and
	 *  was reloaded under the reader (F7, ADR-0059), and `null` otherwise — which
	 *  is what almost every boot gets. Asked once on mount; the backend clears it
	 *  as it answers, so asking again is safe and says nothing. */
	webviewCrashNotice: () => invoke<string | null>('webview_crash_notice'),
};

/**
 * Open a path with the OS default application. The plugin is imported lazily so
 * browser-only dev (and Playwright) never load it — there the call is only
 * recorded, for a test to read.
 */
export async function openExternally(path: string): Promise<void> {
	if (!isTauri()) {
		const failure = testFixture()?.commandFails?.open;
		if (failure) throw failure;
		recordMockCall('open', { path });
		return;
	}
	// plugin-shell 2.3.x calls this `open`; the capability grant is
	// `shell:allow-open` in capabilities/default.json.
	const { open } = await import('@tauri-apps/plugin-shell');
	await open(desktopPath(path));
}

/**
 * The user's home directory, for expanding `~` in a terminal link (F19).
 *
 * Lazily imported for the same reason as `openExternally`, and **null in
 * browser-only mode rather than a guess**: there is no home directory there, so
 * a `~/` path simply isn't a link, which is the honest answer and keeps the
 * mock layer from inventing a filesystem.
 *
 * Resolved once and cached — it cannot change while the app is running, and the
 * caller is a mouse-move handler.
 */
let homeDirCache: Promise<string | null> | undefined;

export function homeDir(): Promise<string | null> {
	homeDirCache ??= (async () => {
		if (!isTauri()) return null;
		if (distro) return invoke<string | null>('host_home').catch(() => null);
		// `core:default` carries `core:path:default`, which is what allows this.
		const { homeDir: resolve } = await import('@tauri-apps/api/path');
		// A home directory we can't resolve is one `~` doesn't expand against —
		// no worse than browser-only mode, and not worth a toast.
		return resolve().catch(() => null);
	})();
	return homeDirCache;
}

/**
 * Put text on the system clipboard.
 *
 * **Not `navigator.clipboard.writeText`.** It used to work in this webview and
 * stopped: WebKitGTK 2.52 rejects the async clipboard write with
 * `NotAllowedError: The request is not allowed by the user agent or the
 * platform in the current context`, even straight out of a click handler, so
 * every copy button in the app was one unhandled rejection with nothing on the
 * clipboard. Verified on this machine by clicking Copy SHA in the graph's
 * commit pane (F24).
 *
 * So text takes the same road images already take (F7): the clipboard plugin,
 * which talks to GTK from Rust and cannot be turned down by the webview.
 * `clipboard-manager:allow-write-text` in `capabilities/default.json` is what
 * permits it.
 *
 * Throws on failure, so a button can say so instead of showing a tick for
 * something that didn't happen.
 */
export async function copyText(text: string): Promise<void> {
	if (!isTauri()) {
		// Browser-only dev and Playwright: the web API is all there is, and in a
		// Chromium test lane it works.
		await navigator.clipboard.writeText(text);
		return;
	}
	const { writeText } = await import('@tauri-apps/plugin-clipboard-manager');
	await writeText(text);
}

/**
 * Put an image on the system clipboard (F7).
 *
 * **Not `navigator.clipboard.write`.** WebKitGTK doesn't implement
 * `ClipboardItem`, so the web API rejects and nothing reaches the clipboard.
 * Verified on this machine: after a web-API copy, `xclip -t TARGETS` still
 * offered text only. Its `writeText` is no way out either — see `copyText`
 * above, which had to come here too.
 *
 * Raw RGBA rather than the PNG bytes we already hold, because `Image.new` is
 * the one constructor that needs no decoding: `fromBytes`/`fromPath` would
 * make Tauri decode, which needs its `image-png` feature and still wouldn't
 * cover jpeg or webp. The caller has a decoded canvas anyway.
 *
 * Throws on failure, so the button can say so instead of showing a tick for
 * something that didn't happen.
 *
 * Not exported: `copyImageElement` and `copyImageFile` below are the two doors
 * onto it, and both own the decoding this expects to have been done already.
 */
async function copyImageToClipboard(
	rgba: Uint8Array,
	width: number,
	height: number,
): Promise<void> {
	if (!isTauri()) {
		// Browser-only dev and Playwright: the web API is all there is, and in a
		// Chromium test lane it works.
		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('no 2d context');
		ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
		const blob = await canvas.convertToBlob({ type: 'image/png' });
		await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
		return;
	}
	const [{ writeImage }, { Image }] = await Promise.all([
		import('@tauri-apps/plugin-clipboard-manager'),
		import('@tauri-apps/api/image'),
	]);
	await writeImage(await Image.new(rgba, width, height));
}

/**
 * Copy a decoded `<img>` to the clipboard through the canvas that turns it into
 * RGBA. The canvas is what makes jpeg, gif and webp behave exactly like png,
 * and it is why nothing has to decode images in Rust. Animation is lost, which
 * a still copy loses anyway.
 *
 * Throws on failure, so callers can say so rather than showing a tick for
 * something that didn't happen.
 */
export async function copyImageElement(img: HTMLImageElement): Promise<void> {
	const canvas = document.createElement('canvas');
	canvas.width = img.naturalWidth;
	canvas.height = img.naturalHeight;
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('no 2d context');
	ctx.drawImage(img, 0, 0);
	const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
	await copyImageToClipboard(new Uint8Array(data), canvas.width, canvas.height);
}

/**
 * Copy an image *file* to the clipboard, for the file tree's context menu
 * (F12) — where there is no `<img>` on screen to copy from, unlike the viewer.
 *
 * Reads through `read_image` (base64 + a mime sniffed from the magic bytes,
 * F7) and decodes it in a detached element, so the two copy paths converge on
 * `copyImageElement` rather than growing a second canvas dance.
 */
export async function copyImageFile(path: string): Promise<void> {
	const image = await cmd.readImage(path);
	const img = new Image();
	img.src = `data:${image.mime};base64,${image.base64}`;
	await img.decode();
	await copyImageElement(img);
}

export async function pickChatFiles(root: string): Promise<string[]> {
	if (!isTauri()) {
		recordMockCall('dialog.open', { multiple: true, defaultPath: root });
		return testFixture()?.filePick ?? [];
	}
	const { open } = await import('@tauri-apps/plugin-dialog');
	const paths = await open({
		multiple: true,
		defaultPath: desktopPath(root),
		title: 'Attach files',
	});
	return paths ?? [];
}

/**
 * Ask the OS for a folder. Resolves null when the picker is cancelled — which
 * is a normal outcome, not an error.
 *
 * `title` is what the dialog is called: "Add project" (F1) is the default, and a
 * profile's config directory (F25) is the second caller. The browser lane
 * ignores it — one `folderPick` fixture answers both, because a spec drives one
 * picker at a time.
 *
 * Lazily imported for the same reason as `openExternally`: browser-only dev and
 * Playwright have no plugin host, so a top-level import would reject rather
 * than no-op. There the fixture's `folderPick` stands in, since a native dialog
 * is otherwise unreachable from a test.
 */
export async function pickFolder(title = 'Add project folder'): Promise<string | null> {
	if (!isTauri()) {
		recordMockCall('dialog.open');
		return testFixture()?.folderPick ?? null;
	}
	// plugin-dialog 2.7.x; the capability grant is `dialog:default`.
	const { open } = await import('@tauri-apps/plugin-dialog');
	const picked = await open({
		directory: true,
		multiple: false,
		title,
		defaultPath: distro ? desktopPath('/') : undefined,
	});
	// `multiple: false` narrows it to one path, but the union still admits an
	// array — cancelling gives null either way.
	return typeof picked === 'string' ? picked : null;
}

/**
 * Show a desktop notification (F31, ADR-0079).
 *
 * **The plugin's command, not its `sendNotification`.** That function builds a
 * `window.Notification` and returns nothing, so a banner the plugin refused
 * would fail in a promise nobody holds. This is the command that wrapper ends
 * in, awaited, which is what lets Settings say a test banner was refused rather
 * than showing nothing twice. `notification:allow-notify` in
 * `capabilities/default.json` permits it.
 *
 * **It resolves when the plugin has accepted the request, which is before the
 * banner is delivered.** The plugin hands delivery to a thread of its own and
 * reports nothing back from it: a desktop with no notification server, and a
 * macOS that was told "Don't Allow", both resolve here like a banner that
 * showed. A rejection means the request itself was refused, by the capability
 * or by the bridge. So "sent" is the most any caller may say (F31).
 */
export async function sendDesktopNotification(banner: Banner): Promise<void> {
	if (!isTauri()) {
		recordMockCall('notification.notify', { ...banner });
		if (testFixture()?.notifyFails) throw new Error(testFixture()?.notifyFails);
		return;
	}
	await tauriInvoke('plugin:notification|notify', {
		options: {
			title: banner.title,
			body: banner.body,
			// The target rides in the notification itself and comes back with the
			// click: see `targetOf`.
			extra: banner.target ? { ...banner.target } : {},
		},
	});
}

/**
 * Hear a click on one of our banners (F31).
 *
 * The callback gets what the banner pointed at, or null for a summary of
 * several. **Register this before the first banner is sent**: the plugin only
 * asks the notification server to report clicks for notifications shown while
 * a listener exists, so one sent earlier is silent for good.
 *
 * In the browser lane the click is the `notification:click` mock event, which
 * is how a smoke test presses a banner no browser can show.
 */
export async function onNotificationClick(
	cb: (target: NotificationTarget | null) => void,
): Promise<UnlistenFn> {
	if (!isTauri()) {
		return mockListen<{ extra?: unknown }>('notification:click', (p) => cb(targetOf(p.extra)));
	}
	const { onAction } = await import('@tauri-apps/plugin-notification');
	const listener = await onAction((event) => {
		// `tap` is the banner itself. We register no action buttons, so anything
		// else is not ours to answer.
		if (event.actionId === 'tap') cb(targetOf(event.notification?.extra));
	});
	// Best effort: a listener the plugin has already dropped has nothing left
	// to unregister, and a teardown is no place to throw.
	return () => void listener.unregister().catch(() => undefined);
}

/**
 * Bring the window to the front, out of the dock or taskbar if it was
 * minimised (F31). What a click on a banner does before anything else.
 *
 * One command rather than the window API's `unminimize`, `show` and
 * `setFocus`: on GNOME those three leave a minimised window where it is, and
 * `focus_window` says why. It is best effort end to end and never rejects for
 * a desktop that refused.
 */
export async function focusWindow(): Promise<void> {
	if (!isTauri()) {
		recordMockCall('window.focus');
		return;
	}
	await tauriInvoke('focus_window');
}

/**
 * Browser-only stand-in for the updater's `ready` state (F14).
 *
 * Returns the fixture's staged version, or null when there's nothing to
 * announce. Inside Tauri this is never consulted — the plugin is.
 */
export function mockStagedUpdate(): string | null {
	return testFixture()?.updateReady ?? null;
}

export function mockFoundUpdate(): {
	version: string;
	checkMs?: number;
	downloadMs?: number;
} | null {
	return testFixture()?.updateFound ?? null;
}

export function mockUpdateFailure(): { message: string; version?: string } | null {
	return testFixture()?.updateFails ?? null;
}

/** Record a call the mock bridge can't perform, so tests can assert it was
 *  attempted, and with what. `relaunch()` was the first; a desktop
 *  notification is the one that needs its arguments read back. */
export function recordMockCall(name: string, args?: Record<string, unknown>): void {
	if (typeof window === 'undefined' || !testFixture()) return;
	window.__FACTORAI_TEST_CALLS__ ??= [];
	window.__FACTORAI_TEST_CALLS__.push(args ? { name, args } : { name });
}

export const terminalDelivery = createTerminalDelivery({
	ack: (acks) => invoke<void>('terminal_output_ack', { acks }),
	resume: (ids, epoch) => invoke<void>('terminal_output_resume', { ids, epoch }),
	data: async (receive) => {
		if (import.meta.env.VITE_TERMINAL_BENCH === '1' && isTauri()) {
			const { subscribe } = await import('./terminalBenchTransport');
			const off = await subscribe(receive);
			if (off) return off;
		}
		return listen<TerminalDataEvent>('terminal:data', receive);
	},
	exit: (receive) => listen<TerminalExitEvent>('terminal:exit', receive),
	kill: (id) => cmd.terminalKill(id),
});

/** Choose the ID before spawning, including the browser fixtures' pinned IDs. */
export function newTerminalId(kind: TerminalKind): TerminalId {
	if (isTauri()) return crypto.randomUUID();
	const fx = testFixture();
	if (kind === 'installer') return 'mock-installer-id';
	if (kind === 'shell') return fx?.shellSpawnId ?? `mock-shell-id-${++mockShellSpawns}`;
	return (
		fx?.terminalSpawnId ??
		(mockAgents++ === 0 ? 'mock-terminal-id' : `mock-terminal-id-${mockAgents}`)
	);
}

export const events = {
	async onFileDrag(handler: (event: import('@tauri-apps/api/webview').DragDropEvent) => void) {
		if (!isTauri()) return listen('mock:file-drag', handler);
		const { getCurrentWebview } = await import('@tauri-apps/api/webview');
		return getCurrentWebview().onDragDropEvent(({ payload }) => handler(payload));
	},
	onHostDisconnected: (cb: (reason: string) => void) => listen<string>('host:disconnected', cb),
	onIndexerProgress: (cb: (p: IndexerProgressEvent) => void) =>
		listen<IndexerProgressEvent>('indexer:progress', cb),
	onSessionsChanged: (cb: (p: SessionsChangedEvent) => void) =>
		listen<SessionsChangedEvent>('sessions:changed', cb),
	onTerminalStatus: (cb: (p: TerminalStatusEvent) => void) =>
		listen<TerminalStatusEvent>('terminal:status', cb),
	onTerminalExit: terminalDelivery.onExit,
	onQuitRequested: (cb: (p: QuitRequestedEvent) => void) =>
		listen<QuitRequestedEvent>('app:quit-requested', cb),
	/** The window came to the front. Tauri's own event, not ours — it is what
	 *  `visibilitychange` cannot tell us in a desktop shell, where a window
	 *  behind another application is still `visible` (PERF-11, `lib/queryFocus`). */
	onWindowFocus: (cb: () => void) => listen<unknown>('tauri://focus', cb),
	/** The window went behind something. */
	onWindowBlur: (cb: () => void) => listen<unknown>('tauri://blur', cb),
	/** The agent asked to show a file, through the IDE bridge (F20). */
	onIdeOpenFile: (cb: (p: IdeOpenFileEvent) => void) =>
		listen<IdeOpenFileEvent>('ide:open-file', cb),
	/** Claude attached to, or let go of, a session's bridge (F20). */
	onIdeStatus: (cb: (p: IdeStatusEvent) => void) => listen<IdeStatusEvent>('ide:status', cb),
	/** The agent is working in this checkout (F21) — either it said so through
	 *  `setWorktree`, or it opened a file in one. */
	onSessionWorktree: (cb: (p: SessionWorktreeEvent) => void) =>
		listen<SessionWorktreeEvent>('session:worktree', cb),
	/** A routine came due and the runner wants a session started (F22). Every
	 *  row is already written when this arrives, so the renderer is rendering a
	 *  fact rather than racing one. */
	onRoutineFire: (cb: (p: RoutineFireEvent) => void) =>
		listen<RoutineFireEvent>('routine:fire', cb),
	/** The file the viewer has open changed on disk (F7). Carries the path; the
	 *  renderer re-reads it through the same commands a reopen uses. */
	onFileChanged: (cb: (p: FileChangedEvent) => void) =>
		listen<FileChangedEvent>('file:changed', cb),
	/** A project's routine list changed (F22 slice 3). Emitted by every write,
	 *  which is what makes a schedule an agent wrote over the IDE bridge appear
	 *  in a Routines tab that is already open. */
	onRoutinesChanged: (cb: (p: RoutinesChangedEvent) => void) =>
		listen<RoutinesChangedEvent>('routines:changed', cb),
	/** The profile list changed (F25). Emitted by every write, and the reason
	 *  Rust emits at all is its own listener: the indexer re-reads profiles off
	 *  this. The renderer's own mutations invalidate optimistically already. */
	onProfilesChanged: (cb: (p: ProfilesChangedEvent) => void) =>
		listen<ProfilesChangedEvent>('profiles:changed', cb),
	onDictationLevel: (cb: (p: DictationLevelEvent) => void) =>
		listen<DictationLevelEvent>('dictation:level', cb),
	onDictationEnded: (cb: (p: DictationEndedEvent) => void) =>
		listen<DictationEndedEvent>('dictation:ended', cb),
	onDictationModel: (cb: (p: DictationStatus) => void) =>
		listen<DictationStatus>('dictation:model', cb),
	/** A session's queue changed (F3, ADR-0116). */
	onChatQueue: (cb: (p: ChatQueue) => void) => listen<ChatQueue>('chat:queue', cb),
	/** A session took its agent's id (F30, ADR-0062). */
	onSessionAdopted: (cb: (p: SessionAdoptedEvent) => void) =>
		listen<SessionAdoptedEvent>('session:adopted', cb),
};

// ── Mocks for browser-only dev (pnpm vite:dev without tauri) ───────────────
// Lightweight stand-ins so the renderer can boot without Rust. See
// specs/annex-A-cli-agent-patterns.md § A.7.
//
// Tests inject richer data via `window.__FACTORAI_TEST__` (set in
// tests/smoke/fixtures.ts before the page navigates). Hand-rolling
// fixtures avoids dragging msw/server mocks into the renderer.

/**
 * A stable, uuid-shaped id for a mocked project.
 *
 * Derived from the path rather than random so a fixture can predict it and a
 * re-run of the same test produces the same URLs. The real command mints a
 * genuine v4 — nothing in the renderer may depend on the id's *content*, only
 * on its stability, which is exactly what this preserves.
 */
/**
 * The fixture's sidebar, synthesised from `projects` when it has none.
 *
 * This is what lets every fixture written before groups existed keep working: a
 * flat list of projects *is* a sidebar of top-level project rows, and deriving
 * it here beats editing forty fixtures. Row ids are derived from the project id
 * so they are stable across calls — a fresh id each time would break `reorder`.
 */
function mockSidebar(fx: TestFixture | undefined): SidebarRow[] {
	if (fx?.sidebar) return fx.sidebar;
	return (fx?.projects ?? []).map((project) => ({
		kind: 'project' as const,
		rowId: `row-${project.id}`,
		project,
	}));
}

function mockUuid(seed: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < seed.length; i++) {
		h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193) >>> 0;
	}
	const hex = h.toString(16).padStart(8, '0');
	return `${hex}-0000-4000-8000-${hex}00000000`.slice(0, 36);
}

type FixturePullRequest = Omit<PullRequest, 'mergeStatus'> & { mergeStatus?: MergeStatus | null };

/** A `PullRequests` as a test writes it: `forge`, `repositories` and each PR's
 *  `mergeStatus` may be left out, and are filled in as GitHub's. */
type FixturePullRequests = Omit<
	PullRequests,
	'forge' | 'repositories' | 'pullRequests' | 'stacks'
> & {
	forge?: Forge | null;
	repositories?: string[];
	pullRequests: FixturePullRequest[];
};

interface FixtureDictation {
	/** Absent ones are missing. Mutated by the download and delete mocks. */
	models?: Partial<Record<SpeechModelId, SpeechModelState>>;
	microphones?: Microphone[];
	unsupported?: string;
	/** What `dictation_stop` hears. */
	words?: string;
	/** How long the download takes. */
	downloadMs?: number;
}

/** An update check without the status, which the mock takes from the probe. An update
 *  that factorai cannot run is the default. */
type MockAgentUpdate = Omit<AgentUpdateCheck, 'status' | 'updater' | 'restartsServer'> &
	Partial<Pick<AgentUpdateCheck, 'updater' | 'restartsServer'>>;

interface TestFixture {
	wslHosts?: string[];
	hostError?: string;
	projects?: Project[];
	/** The sidebar's tree (F1, ADR-0025). **Optional, and usually omitted**: when
	 *  a fixture declares only `projects`, the mock synthesises one top-level
	 *  project row per project in that array's order, so every fixture written
	 *  before groups existed keeps working unchanged. Declare it only to set up a
	 *  group. */
	sidebar?: SidebarRow[];
	/** Rows the import dialog offers (F1). Also what `add_project` reads a
	 *  session count off, so importing a candidate looks like importing. */
	importCandidates?: ImportCandidate[];
	unread?: (UnreadSession & { reply: string })[];
	sessionsByProject?: Record<string, SessionSummary[]>;
	sessionPages?: Record<string, SessionPage>;
	chatPages?: Record<string, ChatPage>;
	/** What `read_chat_image` answers, by `<row key>:<index>`. One left out
	 *  rejects, as an image the webview cannot show does. */
	chatImages?: Record<string, string>;
	chatFailure?: string;
	/** What the session's CLI lists. `'pending'` never answers. */
	skills?: Skill[] | 'pending';
	terminalSpawnId?: TerminalId;
	/** Emit output and exit inside the next spawn, before its promise resolves. */
	shortTerminal?: { text: string; code: number };
	liveTerminals?: TerminalStatusDto[];
	terminalListDelayMs?: number;
	/** The Chat queues (F3, ADR-0116). The mock keeps them here, as SQLite does. */
	chatQueues?: ChatQueue[];
	/** Which session each spawned terminal is, as the mock's own record. */
	agentSessions?: Record<TerminalId, string>;
	/** Make `terminal_spawn` reject with this `AppError`, as a missing CLI does. */
	terminalSpawnFails?: { kind: string; message: string };
	/** Make a command reject with this `AppError`, by name. `open` stands for the
	 *  shell plugin behind `openExternally`, which is not a command. */
	commandFails?: Record<string, { kind: string; message: string }>;
	/** The files on the system clipboard, or that a WSL window cannot open them. */
	clipboardFiles?: string[] | 'unreachable';
	/** Paths that cannot be pasted, and why (F12). */
	pasteRefuses?: Record<string, string>;
	/** Paths the OS trash refuses, and why (F12). */
	trashRefuses?: Record<string, string>;
	/** Paths that cannot be duplicated, and why (F12). */
	duplicateRefuses?: Record<string, string>;
	/** How long a duplicate takes, for what a person does meanwhile. */
	duplicateDelayMs?: number;
	/** What `webview_crash_notice` answers (F17, ADR-0059). */
	webviewCrashNotice?: string;
	/** Make `list_routine_runs` reject, for the Runs tab's error state (F22). */
	routineRunsFail?: { kind: string; message: string };
	/** The id `shell_spawn` hands back in the browser lane (F23). Distinct from
	 *  `terminalSpawnId` so a test can tell a shell's PTY from its agent's. */
	shellSpawnId?: TerminalId;
	/** Session id `start_session` hands back for a new-session click. */
	newSessionId?: string;
	searchHits?: SearchHit[];
	/** Directory listings keyed by absolute path, for the F12 file tree. */
	dirListings?: Record<string, DirListing>;
	/** File contents keyed by absolute path, for the F7 viewer. */
	files?: Record<string, FileContents>;
	/** Images keyed by absolute path, for the F7 viewer. An image-looking path
	 *  that isn't listed here rejects, which is the binary-card fallback. */
	images?: Record<string, ImageContents>;
	/** PDFs keyed by absolute path, for the F7 viewer. Same rule as `images`:
	 *  a `.pdf` path that isn't listed rejects, reaching the binary card. */
	pdfs?: Record<string, PdfContents>;
	/** Media probes keyed by absolute path, for the F7 viewer. Same rule as
	 *  `images`: a media-looking path that isn't listed rejects, reaching the
	 *  binary card. The bytes themselves never come through the bridge — the
	 *  smoke lane serves them over `mediaSrc`. */
	media?: Record<string, MediaProbe>;
	/** Repository state keyed by project path, for the F13 Changes tab. */
	gitStatuses?: Record<string, GitStatus>;
	/** Blobs keyed by `<rev>:<absolute path>`, for diff fixtures. `<rev>` is
	 *  `head`, `index`, or a commit SHA for `git_blob_at` (F18). */
	gitBlobs?: Record<string, FileContents>;
	/** Commit graph keyed by project path, for the F18 Graph tab. The mock pages
	 *  it by slicing `commits`, so one fixture exercises "Load more" too. */
	gitGraphs?: Record<string, GitGraph>;
	/** Checkouts per project path (F21). Absent means "one checkout, the project
	 *  itself" — the shape almost every project has, so a fixture only declares
	 *  this when the worktree behaviour is what it is testing. */
	gitWorktrees?: Record<string, GitWorktree[]>;
	/** Commit details keyed by SHA, for the F18 detail pane. */
	gitCommits?: Record<string, GitCommitDetail>;
	/** What `check_gh_cli` reports (F33). Absent → `gh` is not installed. */
	ghStatus?: ForgeCliStatus;
	/** What `check_glab_cli` reports (F11). Absent → `glab` is not installed. */
	glabStatus?: ForgeCliStatus;
	/** Dictation (F35). Absent → the speech model is not downloaded. */
	dictation?: FixtureDictation;
	/** What `linear_status` reports (F34). Absent → not connected. The connect
	 *  and disconnect mocks replace it, so a spec can drive the card. */
	linearStatus?: LinearStatus;
	/** What `linear_connect` answers. Absent → connected to a made-up Acme. */
	linearConnect?: LinearStatus;
	/** Which forge a project's repository is on, per project id (F34). None is on
	 *  neither. */
	repositories?: Record<string, { tracker: 'github' | 'gitlab'; path: string }>;
	/** Every issue there is (F34): what a search finds and a refresh returns.
	 *  Each is its own tracker's.
	 *  The ones assigned to you are those with `assignedToMe`. */
	issues?: Issue[];
	/** What is linked, per session. The link and unlink mocks write back into it. */
	issueLinks?: Record<string, { issueId: string; source: IssueSource; linkedAt: number }[]>;
	/** The keys each session names, which `refresh_issues` links. */
	issueKeys?: Record<string, { key: string; source: IssueSource }[]>;
	/** What `search_issues` answers instead of `connected`. */
	issueSearch?: Pick<IssueAnswer, 'state' | 'message'>;
	/** What `refresh_issues` answers instead of `connected`. */
	issueRefresh?: Pick<IssueAnswer, 'state' | 'message'>;
	/** PRs per checkout path (F33). A checkout with no entry is on no forge.
	 *  An answer without `forge` is GitHub's. */
	pullRequests?: Record<string, FixturePullRequests>;
	/** Every PR a forge can describe by its URL (F33): what a link shows, and what
	 *  one by hand must find. A link to any other is `missing`. */
	forgePullRequests?: FixturePullRequest[];
	/** The stacks a forge knows (F33): the URLs of `forgePullRequests`, top first. */
	forgeStacks?: string[][];
	/** How long the forges take to answer about the linked ones. */
	forgeDelayMs?: number;
	/** The PRs linked to each session. The link and unlink mocks write back into
	 *  it. `state` is for one that cannot be read. */
	pullRequestLinks?: Record<
		string,
		(Pick<LinkedPullRequest, 'url' | 'source' | 'linkedAt'> &
			Partial<Pick<LinkedPullRequest, 'state' | 'message'>> & { dismissed?: boolean })[]
	>;
	/** Version to report as downloaded and staged, for the F14 update badge.
	 *  The real updater is a Tauri plugin and inert in the browser, so this is
	 *  the only way to reach the `ready` state from a test. */
	updateReady?: string;
	/** Make the update check fail, for the F14 failure toast. `version` set
	 *  means an update was found and its install failed; absent, the lookup
	 *  itself did. */
	updateFails?: { message: string; version?: string };
	/** A check you ask for finds this version, downloads it for `downloadMs`
	 *  and stages it: the whole path the footer walks, for the guide's pictures. */
	updateFound?: { version: string; checkMs?: number; downloadMs?: number };
	/** Path the folder picker returns for "Add project" (F1). Absent means the
	 *  picker was cancelled — a native dialog can't be driven from a test. */
	folderPick?: string;
	filePick?: string[];
	/** Routines per project id (F22). Mutated by the create/update/delete mocks,
	 *  so a test can add one and see the list it lands in. */
	routinesByProject?: Record<string, Routine[]>;
	/** The `profiles` table (F25). Mutated by the create/rename/default/delete
	 *  mocks, so a test can drive the section and read back what it did. Absent
	 *  means the one seeded default, which is what a fresh install has. */
	profiles?: Profile[];
	/** What each profile's CLI says of its plan, by profile id (F36). A string is
	 *  the reason it could not say. A profile not named here has no plan limits,
	 *  so a test that is not about usage has no footer. */
	usage?: Record<string, AgentUsage | string>;
	/** `usage_history`'s answer, by `<profile>:<minutes>`, and `:<scope>` for a
	 *  limit that has one. Absent is a limit with nothing saved. */
	usageHistory?: Record<string, UsagePeriod[]>;
	/** Fires waiting to be started (F22, ADR-0030). */
	pendingRoutineFires?: RoutineFireEvent[];
	/** The `settings` table (F11). Mutated by `set_setting`, so a test can Save
	 *  and then assert on what the next read returns. */
	settings?: Partial<Record<SettingKey, string>>;
	/** What the three-tier probe finds when nothing is overridden. Absent means
	 *  no `claude` on this machine, which is the honest browser-only answer. */
	claudeCli?: ClaudeCliStatus;
	/** The same for `codex` (F30). Absent means not installed, which hides the
	 *  launch menu and the default-agent choice — the single-agent UI. */
	codexCli?: ClaudeCliStatus;
	/** What `check_agent_update` answers, beside the probe's status. An agent not
	 *  listed answers as an install with no feed. */
	agentUpdates?: Partial<Record<AgentId, MockAgentUpdate>>;
	/** What `install_agent` and `update_agent` reject with: it never started. */
	installFails?: { kind: string; message: string };
	/** `install_agent` and `update_agent` never answer. */
	installHangs?: boolean;
	/** `update_agent` finds a background server that no check has seen yet. */
	newServer?: boolean;
	/** What `terminal_kill` rejects with: the PTY has already gone. */
	killFails?: { kind: string; message: string };
	/** Paths that are a working `claude`, mapped to the version they report — a
	 *  null version being the "found it, couldn't run --version" state. Anything
	 *  not listed validates as not installed, which is how a test reaches the
	 *  bad-path branch of the override field. */
	claudeBinaries?: Record<string, string | null>;
	/** The same for `codex` (F30). */
	codexBinaries?: Record<string, string | null>;
	/** What the `sops` probe finds (F27). Absent means no `sops` on this
	 *  machine, which is the honest browser-only answer and the state the
	 *  disabled Decrypt control exists for. */
	sopsStatus?: SopsStatus;
	/** Plaintext keyed by absolute path, for `sops_decrypt` (F27). A path that
	 *  is not listed rejects, which is how a spec reaches the failure banner. */
	sopsPlaintext?: Record<string, string>;
	/** `sops_aws_context` keyed by absolute path (F27). A path that is not
	 *  listed answers `null`: a file with no AWS KMS key, and no picker. */
	sopsAws?: Record<string, SopsAwsContext>;
	/** Make sending a desktop notification reject with this message (F31), as a
	 *  request the bridge or the capability refused does. Delivery itself never
	 *  rejects: see `sendDesktopNotification`. */
	notifyFails?: string;
}

/** One mocked command call, recorded in order while a fixture is installed. */
interface MockCall {
	name: string;
	args?: Record<string, unknown>;
}

declare global {
	interface Window {
		__FACTORAI_TEST__?: TestFixture;
		/** Log of mocked command calls — lets smoke tests assert on the arguments
		 *  the renderer sent, not just on what it rendered. Only populated when a
		 *  fixture is installed. */
		__FACTORAI_TEST_CALLS__?: MockCall[];
		/** Fire a Rust→JS event at the renderer's listeners. Browser-only, and
		 *  only present once a fixture is installed — it is how a smoke test
		 *  reaches behaviour that only a backend event triggers. */
		__FACTORAI_EMIT__?: (event: string, payload: unknown) => void;
	}
}

function testFixture(): TestFixture | undefined {
	return typeof window !== 'undefined' ? window.__FACTORAI_TEST__ : undefined;
}

/** What the URL of a pull request names, as `Reference::parse` reads it. */
function mockReference(url: string) {
	const named = url
		.trim()
		.match(/^(?:https?:\/\/)?([\w.-]+)\/([\w./-]+?)(?:\/-)?\/(pull|merge_requests)\/(\d+)/);
	if (!named) return null;
	const [, host, repository = '', kind, number] = named;
	const gitLab = kind === 'merge_requests';
	return {
		url: `https://${host}/${repository}/${gitLab ? '-/merge_requests' : 'pull'}/${number}`,
		forge: gitLab ? ('gitLab' as const) : ('gitHub' as const),
		repository,
		number: Number(number),
	};
}

/** The round trip to a forge, as long as the fixture says. */
const mockForge = (fx: { forgeDelayMs?: number } | undefined) =>
	new Promise((resolve) => setTimeout(resolve, fx?.forgeDelayMs ?? 0));

const mockPullRequest = (pr: FixturePullRequest): PullRequest => ({
	...pr,
	mergeStatus: pr.mergeStatus ?? null,
});

/** The stack that the fixture's forge has a PR in, as the forge describes it. */
function mockStack(fx: TestFixture | undefined, url: string): PullRequestStack | null {
	const urls = fx?.forgeStacks?.find((stack) => stack.includes(url)) ?? [];
	const pullRequests = urls.flatMap((of) => {
		const pr = fx?.forgePullRequests?.find((p) => p.url === of);
		return pr ? [mockPullRequest(pr)] : [];
	});
	const bottom = pullRequests.at(-1);
	return bottom ? { baseRef: bottom.baseRef, pullRequests } : null;
}

/** `linked_pull_requests` over the fixture, the latest link first. */
function mockLinkedPullRequests(
	fx: TestFixture | undefined,
	sessionId: string,
): LinkedPullRequest[] {
	const links = (fx?.pullRequestLinks?.[sessionId] ?? []).filter((link) => !link.dismissed);
	links.sort((a, b) => b.linkedAt - a.linkedAt);
	return links.flatMap((link) => {
		const reference = mockReference(link.url);
		if (!reference) return [];
		const pr = link.state ? undefined : fx?.forgePullRequests?.find((p) => p.url === link.url);
		return {
			...reference,
			source: link.source,
			linkedAt: link.linkedAt,
			state: pr ? 'ready' : (link.state ?? 'missing'),
			message: pr ? null : (link.message ?? 'gh can see no such pull request.'),
			pullRequest: pr ? mockPullRequest(pr) : null,
			stack: pr ? mockStack(fx, pr.url) : null,
		};
	});
}

/** `linked_issues` over the fixture: each issue once, latest link first. */
function mockLinkedIssues(
	fx: TestFixture | undefined,
	tracker: Tracker,
	scope: IssueScope,
): LinkedIssue[] {
	if (!fx || (tracker === 'linear' && !fx.linearStatus)) return [];
	const sessions = Object.values(fx.sessionsByProject ?? {}).flat();
	const inScope = Object.entries(fx.issueLinks ?? {}).filter(([id]) =>
		scope.kind === 'session'
			? id === scope.id
			: fx.sessionsByProject?.[scope.id]?.some((s) => s.id === id),
	);
	const links = inScope.flatMap(([sessionId, list]) =>
		list.map(({ issueId, ...link }) => ({
			issueId,
			link: {
				...link,
				sessionId,
				sessionTitle: sessions.find((s) => s.id === sessionId)?.title ?? '',
			},
		})),
	);
	links.sort((a, b) => b.link.linkedAt - a.link.linkedAt);
	return (fx.issues ?? [])
		.filter((issue) => issue.tracker === tracker)
		.map((issue) => ({
			issue,
			links: links.filter((l) => l.issueId === issue.id).map((l) => l.link),
		}))
		.filter((l) => l.links.length > 0)
		.sort((a, b) => (b.links[0]?.linkedAt ?? 0) - (a.links[0]?.linkedAt ?? 0));
}

/** `default_tracker` over the fixture. */
function mockDefaultTracker(fx: TestFixture | undefined): TrackerChoice {
	const connected = fx?.linearStatus && fx.linearStatus.state !== 'notConnected';
	const chosen = fx?.settings?.issuesDefaultTracker as TrackerChoice | undefined;
	return chosen ?? (connected ? 'linear' : 'none');
}

/** `project_tracker` over the fixture: a default that does not fit is no tracker,
 *  and a project's own choice stays to say so. */
function mockProjectTracker(fx: TestFixture | undefined, projectId: string): ProjectTracker {
	const own = fx?.projects?.find((p) => p.id === projectId)?.tracker ?? null;
	const choice = own ?? mockDefaultTracker(fx);
	if (choice === 'linear') return { tracker: 'linear', repository: null };
	const hosted = fx?.repositories?.[projectId];
	if (hosted && (choice === hosted.tracker || choice === 'remote'))
		return { tracker: hosted.tracker, repository: hosted.path };
	const says = own === 'github' || own === 'gitlab';
	return { tracker: says ? own : null, repository: null };
}

/** What `linear_status` answers with no connection (F34). */
const LINEAR_OFF: LinearStatus = {
	state: 'notConnected',
	workspaceName: null,
	workspaceKey: null,
	userName: null,
	storage: null,
	message: null,
};

/** What the two Claude-CLI commands answer for one path, from the fixture's
 *  `claudeBinaries` map. An unlisted path is not an install — that is the branch
 *  the settings page's inline error hangs off. */
function agentStatusFor(
	agent: AgentId,
	path: string,
	fx: TestFixture | undefined,
): ClaudeCliStatus {
	const known = agent === 'codex' ? fx?.codexBinaries : fx?.claudeBinaries;
	if (!path || !known || !(path in known)) {
		return { installed: false, binaryPath: null, version: null };
	}
	return { installed: true, binaryPath: path, version: known[path] ?? null };
}

/** The profile every install has: one default, on the boot directory. What
 *  `ensure_default` writes in Rust, so a fixture that says nothing about
 *  profiles still describes a real state rather than an empty table. */
function seededDefaultProfile(): Profile {
	return {
		id: 'profile-default',
		agent: 'claude',
		name: 'Default',
		configDir: '/home/mock/.claude',
		isDefault: true,
		isAppDefault: true,
		missing: false,
		createdAt: 0,
	};
}

async function mockInvoke<T>(name: string, args?: Record<string, unknown>): Promise<T> {
	const fx = testFixture();
	if (fx) {
		window.__FACTORAI_TEST_CALLS__ ??= [];
		window.__FACTORAI_TEST_CALLS__.push({ name, args });
	}
	const failure = fx?.commandFails?.[name];
	if (failure) throw failure;
	switch (name) {
		case 'list_wsl_hosts':
			return (fx?.wslHosts ?? []) as T;
		case 'host_error':
			return (fx?.hostError ?? null) as T;
		case 'open_wsl_host':
		case 'reconnect_host':
			return undefined as T;
		case 'list_projects':
			// Alphabetical, as the real command is since ADR-0025 — the order the
			// user arranged lives on the sidebar's rows, not here.
			return [...(fx?.projects ?? [])].sort((a, b) =>
				a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }),
			) as unknown as T;
		case 'list_sidebar':
			return mockSidebar(fx) as unknown as T;
		case 'reorder_sidebar': {
			// Mutates the fixture so the renderer's next `list_sidebar` reflects it —
			// a no-op mock would make the whole feature untestable, since the point
			// of the smoke tests is that an arrangement survives a refetch.
			const order = (Array.isArray(args?.rows) ? args.rows : []) as SidebarOrder[];
			const rows = mockSidebar(fx);
			const byId = new Map<string, SidebarRow>();
			for (const row of rows) {
				byId.set(row.rowId, row);
				if (row.kind === 'group') {
					for (const child of row.children) byId.set(child.rowId, child as never);
				}
			}
			// The real command's strict check, mirrored, so a test can exercise the
			// renderer's rollback path.
			const seen = order.flatMap((r) =>
				r.kind === 'group' ? [r.rowId, ...r.children] : [r.rowId],
			);
			if (new Set(seen).size !== seen.length || seen.length !== byId.size) {
				throw new Error(`reorder_sidebar: got ${seen.length} rows for ${byId.size} in the sidebar`);
			}
			for (const id of seen) {
				if (!byId.has(id)) throw new Error(`reorder_sidebar: no such row ${id}`);
			}
			const next: SidebarRow[] = order.map((entry) => {
				if (entry.kind === 'project') {
					const row = byId.get(entry.rowId);
					if (!row || row.kind === 'group') {
						throw new Error(`reorder_sidebar: row ${entry.rowId} is a group, not a project`);
					}
					return row;
				}
				const row = byId.get(entry.rowId);
				if (!row || row.kind !== 'group') {
					throw new Error(`reorder_sidebar: row ${entry.rowId} is not a group`);
				}
				return {
					...row,
					children: entry.children.map((childId) => {
						const child = byId.get(childId);
						if (!child || child.kind === 'group') {
							throw new Error(`reorder_sidebar: ${childId} is a group and groups do not nest`);
						}
						return { rowId: child.rowId, project: child.project };
					}),
				};
			});
			if (fx) fx.sidebar = next;
			return undefined as unknown as T;
		}
		case 'create_group': {
			const name =
				typeof args?.name === 'string' && args.name.trim() ? args.name.trim() : 'New group';
			const row: SidebarRow = {
				kind: 'group',
				rowId: mockUuid(`group:${name}:${Date.now()}`),
				name,
				children: [],
			};
			// On top, as the real command does.
			if (fx) fx.sidebar = [row, ...mockSidebar(fx)];
			return row as unknown as T;
		}
		case 'rename_group': {
			const rowId = String(args?.rowId ?? '');
			const name = String(args?.name ?? '').trim();
			if (!name) throw new Error('a group needs a name');
			const rows = mockSidebar(fx);
			const target = rows.find((r) => r.rowId === rowId && r.kind === 'group');
			if (!target) throw new Error(`group ${rowId}`);
			if (fx) {
				fx.sidebar = rows.map((r) =>
					r.rowId === rowId && r.kind === 'group' ? { ...r, name } : r,
				);
			}
			return undefined as unknown as T;
		}
		case 'remove_group': {
			const rowId = String(args?.rowId ?? '');
			const rows = mockSidebar(fx);
			const index = rows.findIndex((r) => r.rowId === rowId && r.kind === 'group');
			if (index < 0) throw new Error(`group ${rowId}`);
			const group = rows[index];
			// **Spliced into the group's own position**, keeping the order they had
			// inside it — the same rule the real command implements.
			const freed: SidebarRow[] =
				group.kind === 'group'
					? group.children.map((c) => ({ kind: 'project', rowId: c.rowId, project: c.project }))
					: [];
			if (fx) fx.sidebar = [...rows.slice(0, index), ...freed, ...rows.slice(index + 1)];
			return undefined as unknown as T;
		}
		case 'add_project': {
			const path = String(args?.path ?? '');
			// Idempotent **by path**, not by id — that is the real command's rule
			// now that ids are uuids, and a test that re-adds a folder is asserting
			// exactly this.
			const existing = fx?.projects ?? [];
			const already = existing.find((p) => p.realPath === path);
			if (already) return already as unknown as T;
			const candidate = fx?.importCandidates?.find((c) => c.realPath === path);
			const project: Project = {
				id: mockUuid(path),
				realPath: path,
				displayName: basename(path),
				lastSessionAt: candidate?.lastActivityAt ?? null,
				// A folder you just added has no profile of its own: it runs under the
				// default until somebody says otherwise (F25 slice 3).
				profileId: null,
				profileName: null,
				tracker: null,
				sessionCount: candidate?.sessionCount ?? 0,
				missing: candidate?.missing ?? false,
			};
			// Write it back into the fixture so the next `list_projects` returns it,
			// as the real command's row would.
			if (fx) {
				fx.projects = [...existing, project];
				// And it stops being importable, the way the real candidate list
				// reports `alreadyOpen` against the workspace.
				for (const c of fx.importCandidates ?? []) {
					if (c.realPath === path) c.alreadyOpen = true;
				}
			}
			return project as unknown as T;
		}
		case 'remove_project': {
			const id = String(args?.id ?? '');
			if (fx) {
				const gone = fx.projects?.find((p) => p.id === id);
				fx.projects = (fx.projects ?? []).filter((p) => p.id !== id);
				// The index goes with the membership, so its sessions and its search
				// hits go too — the mock models that, or a test would "prove" the
				// removed project is still searchable.
				if (gone) {
					delete fx.sessionsByProject?.[id];
					fx.searchHits = (fx.searchHits ?? []).filter((h) => h.projectId !== id);
					for (const c of fx.importCandidates ?? []) {
						if (c.realPath === gone.realPath) c.alreadyOpen = false;
					}
				}
			}
			return undefined as unknown as T;
		}
		case 'list_import_candidates': {
			const agent = args?.agent ?? 'claude';
			return (fx?.importCandidates ?? []).filter((c) => c.agent === agent) as unknown as T;
		}
		case 'list_unread_sessions':
			return (fx?.unread ?? []).map(({ sessionId, projectId, activityAt, activityTurn }) => ({
				sessionId,
				projectId,
				activityAt,
				activityTurn,
			})) as unknown as T;
		case 'get_unread_reply':
		case 'mark_session_viewed': {
			const shown = args?.activity as UnreadSession;
			const match = fx?.unread?.find(
				(a) =>
					a.sessionId === shown.sessionId &&
					a.activityAt === shown.activityAt &&
					a.activityTurn === shown.activityTurn,
			);
			if (name === 'get_unread_reply') return (match?.reply ?? null) as unknown as T;
			if (fx && match) fx.unread = fx.unread?.filter((a) => a !== match);
			return Boolean(match) as unknown as T;
		}
		case 'list_sessions': {
			const projectId = String(args?.projectId ?? '');
			return (fx?.sessionsByProject?.[projectId] ?? []) as unknown as T;
		}
		case 'list_routine_runs': {
			// Derived from the fixture's sessions rather than a fixture of its own,
			// so a test that seeds a routine's session sees it in both lists, the
			// same way the real query joins the one table.
			if (fx?.routineRunsFail) throw fx.routineRunsFail;
			const filter = args?.filter as RoutineRunsFilter;
			const runs = Object.values(fx?.sessionsByProject ?? {})
				.flat()
				.filter((s) => s.routineStartedAt !== null)
				.filter((s) => filter.projectId === null || s.projectId === filter.projectId)
				.filter((s) =>
					filter.deletedRoutines
						? s.routineId === null
						: filter.routineId === null || s.routineId === filter.routineId,
				)
				.sort((a, b) => (b.routineStartedAt ?? 0) - (a.routineStartedAt ?? 0));
			return runs.slice(filter.offset, filter.offset + filter.limit) as unknown as T;
		}
		case 'read_chat': {
			const key =
				args?.before == null ? String(args?.sessionId) : `${args.sessionId}:${args.before}`;
			return structuredClone(
				fx?.chatPages?.[key] ?? { rows: [], before: null, skipped: false },
			) as unknown as T;
		}
		case 'list_skills':
			if (fx?.skills === 'pending') return new Promise<T>(() => {});
			return (fx?.skills ?? []) as unknown as T;
		case 'read_chat_image': {
			const url = fx?.chatImages?.[`${String(args?.key)}:${String(args?.index)}`];
			if (!url) throw { kind: 'InvalidInput', message: 'not a displayable image' };
			return url as unknown as T;
		}
		case 'save_pasted_image': {
			const base64 = String(args?.base64);
			if (!fx || !base64.startsWith('iVBORw0KGgo'))
				throw {
					kind: 'InvalidInput',
					message: 'Paste a PNG, JPEG or WebP image up to 8 MiB.',
				};
			const images = (fx.images ??= {});
			const path = `/home/user/.local/share/dev.factorai/pasted-images/pasted-${Object.keys(images).length}.png`;
			images[path] = { path, base64, mime: 'image/png', size: atob(base64).length };
			return path as unknown as T;
		}
		case 'get_session_tail': {
			const sessionId = String(args?.sessionId ?? '');
			return (fx?.sessionPages?.[sessionId] ?? {
				id: sessionId,
				events: [],
				offset: 0,
				limit: 0,
				total: 0,
			}) as unknown as T;
		}
		case 'set_session_pinned': {
			const sessionId = String(args?.sessionId ?? '');
			const pinned = Boolean(args?.pinned);
			if (fx) {
				// **The mock reorders, not just re-flags.** The real ordering is in the
				// command's `ORDER BY` — pinned group first, then recency — so a fixture
				// that only flipped the bit would let a smoke test pass on a list the
				// app never draws that way. Sub-agents stay under their parent, which
				// is the half of the sort that is easiest to lose.
				const byProject = fx.sessionsByProject ?? {};
				for (const [projectId, list] of Object.entries(byProject)) {
					if (!list.some((s) => s.id === sessionId)) continue;
					const flagged = list.map((s) => (s.id === sessionId ? { ...s, pinned } : s));
					const groupPinned = (s: (typeof flagged)[number]) =>
						flagged.find((x) => x.id === (s.subagentOf ?? s.id))?.pinned ?? false;
					byProject[projectId] = [...flagged].sort((a, b) => {
						const pin = Number(groupPinned(b)) - Number(groupPinned(a));
						if (pin !== 0) return pin;
						const leader = (s: (typeof flagged)[number]) =>
							flagged.find((x) => x.id === (s.subagentOf ?? s.id)) ?? s;
						const byGroup = leader(b).updatedAt - leader(a).updatedAt;
						if (byGroup !== 0) return byGroup;
						const parentFirst = Number(a.subagentOf !== null) - Number(b.subagentOf !== null);
						if (parentFirst !== 0) return parentFirst;
						return b.updatedAt - a.updatedAt;
					});
				}
			}
			return undefined as unknown as T;
		}
		case 'delete_session': {
			const sessionId = String(args?.sessionId ?? '');
			if (fx) {
				// The rows go, the same way the real command's transaction takes them
				// — including the sub-agents nested under it, which go with the
				// directory their parent's transcript lives in.
				const byProject = fx.sessionsByProject ?? {};
				for (const [projectId, list] of Object.entries(byProject)) {
					byProject[projectId] = list.filter(
						(s) => s.id !== sessionId && s.subagentOf !== sessionId,
					);
				}
				// And so does the search index, or a test would "prove" a deleted
				// session is still findable.
				fx.searchHits = (fx.searchHits ?? []).filter((h) => h.sessionId !== sessionId);
			}
			return undefined as unknown as T;
		}
		case 'session_transcript_path': {
			const sessionId = String(args?.sessionId ?? '');
			// The real command reads the store key recorded at index time; the mock
			// has no store, so it composes the same shape from the fixture's project
			// path — enough for a test to assert what reached the clipboard.
			const project = Object.entries(fx?.sessionsByProject ?? {}).find(([, list]) =>
				list.some((s) => s.id === sessionId),
			);
			const summary = project?.[1].find((s) => s.id === sessionId);
			const encoded = (summary?.cwd ?? '/mock/project').replace(/\/+$/, '').replaceAll('/', '-');
			return `/mock/.claude/projects/${encoded}/${sessionId}.jsonl` as unknown as T;
		}
		case 'search_sessions': {
			const query = String(args?.query ?? '').trim();
			const projectId = args?.projectId ? String(args.projectId) : null;
			if (!query) return [] as unknown as T;
			const hits = (fx?.searchHits ?? []).filter((h) => !projectId || h.projectId === projectId);
			return hits as unknown as T;
		}
		case 'list_dir': {
			const path = String(args?.path ?? '');
			const listing = fx?.dirListings?.[path];
			// An unlisted path is an empty directory, not an error — fixtures only
			// declare the paths a test actually expands.
			return (listing ?? { entries: [], total: 0, truncated: false }) as unknown as T;
		}
		case 'read_file': {
			const path = String(args?.path ?? '');
			const file = fx?.files?.[path];
			// An unlisted path rejects like a deleted file, so the viewer's
			// not-found path is reachable from a fixture.
			if (!file) throw { kind: 'NotFound', message: `path ${path}` };
			// An uncapped read is never truncated — same as the backend. Lets a
			// fixture declare `truncated: true` and have "Show anyway" resolve it.
			if (args?.maxBytes === null) return { ...file, truncated: false } as unknown as T;
			return file as unknown as T;
		}
		case 'write_file': {
			// Writes into the fixture, so a spec can save and then reopen and see
			// what it saved — the round trip is the only part of this the mock can
			// honestly stand in for.
			const path = String(args?.path ?? '');
			const contents = String(args?.contents ?? '');
			const files = fx?.files;
			if (!files) throw { kind: 'Io', message: `no fixture file at ${path}` };
			const before = files[path];
			const written = {
				...(before ?? { path, isBinary: false }),
				path,
				contents,
				size: new TextEncoder().encode(contents).length,
				// Rust counts with `lines()`, where a trailing newline ends the last
				// line rather than starting an empty one.
				lineCount: contents === '' ? 0 : contents.replace(/\r?\n$/, '').split('\n').length,
				// What was written is what the editor held: valid UTF-8, whole.
				truncated: false,
				lossy: false,
				// Whatever the file was before the write it still is: nothing the
				// editor can save turns ciphertext into plaintext or back (F27).
				sopsEncrypted: before?.sopsEncrypted ?? false,
			} as FileContents;
			files[path] = written;
			// The command answers with the file it wrote, so the renderer can put
			// it straight into its cache — see `services::files::write_file`.
			return written as unknown as T;
		}
		case 'rename_path': {
			const path = String(args?.path ?? '');
			const to = freePathInFixture(parentPath(path), String(args?.newName ?? ''));
			moveInFixture(path, to);
			return to as unknown as T;
		}
		case 'create_path': {
			const parent = String(args?.parent ?? '');
			const to = freePathInFixture(parent, String(args?.name ?? ''));
			addToFixture(parent, to, args?.isDir === true);
			return to as unknown as T;
		}
		case 'duplicate_path': {
			const path = String(args?.path ?? '');
			const refused = fx?.duplicateRefuses?.[path];
			if (refused) throw { kind: 'Io', message: refused };
			if (fx?.duplicateDelayMs) {
				await new Promise((resolve) => setTimeout(resolve, fx.duplicateDelayMs));
			}
			const parent = parentPath(path);
			return copyInFixture(path, parent) as unknown as T;
		}
		case 'clipboard_offer': {
			const files = fx?.clipboardFiles ?? [];
			if (files === 'unreachable') return files as unknown as T;
			return (files.length > 0 ? 'files' : 'nothing') as unknown as T;
		}
		case 'clipboard_files':
			return (Array.isArray(fx?.clipboardFiles) ? fx.clipboardFiles : []) as unknown as T;
		case 'paste_files': {
			const paths = (args?.paths ?? []) as string[];
			const refuses = (path: string) => fx?.pasteRefuses?.[path];
			return {
				pasted: paths
					.filter((path) => !refuses(path))
					.map((path) => copyInFixture(path, String(args?.into ?? ''))),
				failed: paths.filter(refuses).map((path) => ({ path, reason: refuses(path) ?? '' })),
			} as unknown as T;
		}
		case 'trash_paths': {
			const paths = (args?.paths ?? []) as string[];
			const refuses = (path: string) => fx?.trashRefuses?.[path];
			const trashed = paths.filter((path) => !refuses(path));
			trashed.forEach(removeInFixture);
			return {
				trashed,
				failed: paths.flatMap((path) => {
					const reason = refuses(path);
					return reason ? [{ path, reason }] : [];
				}),
			} as unknown as T;
		}
		case 'read_image': {
			const path = String(args?.path ?? '');
			const image = fx?.images?.[path];
			// Undeclared means "not a displayable image", which is how a fixture
			// reaches the fall-back-to-binary-card path without inventing bytes.
			if (!image) throw { kind: 'InvalidInput', message: `not a displayable image: ${path}` };
			return image as unknown as T;
		}
		case 'read_pdf': {
			const path = String(args?.path ?? '');
			const pdf = fx?.pdfs?.[path];
			// Undeclared means "not a PDF", the same way an undeclared image isn't
			// one — a fixture reaches the binary card by leaving the file out.
			if (!pdf) throw { kind: 'InvalidInput', message: `not a PDF: ${path}` };
			return pdf as unknown as T;
		}
		case 'probe_media': {
			const path = String(args?.path ?? '');
			const probe = fx?.media?.[path];
			// Undeclared means "not media", the same way an undeclared image
			// isn't one — a fixture reaches the binary card by leaving the file
			// out.
			if (!probe) throw { kind: 'InvalidInput', message: `not a media file: ${path}` };
			return probe as unknown as T;
		}
		case 'sops_decrypt': {
			// No `sops` and no keys in a browser: a fixture declares what the
			// plaintext would be, and a path it does not list rejects the way a
			// file none of your keys open does — which is the banner's path.
			const path = String(args?.path ?? '');
			const plain = fx?.sopsPlaintext?.[path];
			if (plain === undefined) {
				throw {
					kind: 'Process',
					message: 'none of your keys can decrypt this file. It is encrypted for age1example.',
				};
			}
			return plain as unknown as T;
		}
		case 'sops_encrypt': {
			// The mock has no `sops`, so "encrypting" is recording what would have
			// been written and handing back a file that still reads as ciphertext
			// — which is the half the renderer has to get right: the pane goes
			// back to the encrypted view, and the plaintext is gone.
			const path = String(args?.path ?? '');
			const plaintext = String(args?.plaintext ?? '');
			const files = fx?.files;
			const before = files?.[path];
			if (!files || !before) throw { kind: 'Io', message: `no fixture file at ${path}` };
			if (fx?.sopsPlaintext) fx.sopsPlaintext[path] = plaintext;
			const written = { ...before, size: before.size + 1 } as FileContents;
			files[path] = written;
			return written as unknown as T;
		}
		case 'sops_aws_context':
			return (fx?.sopsAws?.[String(args?.path ?? '')] ?? null) as unknown as T;
		case 'sops_status':
			// The mocked bridge has no PATH and no child processes, so a fixture
			// declares the answer. Absent means a machine with no `sops` — the
			// state the disabled control exists for, and the one a spec that
			// never mentions SOPS should see.
			return (fx?.sopsStatus ?? {
				usable: false,
				binaryPath: null,
				version: null,
				tooOld: false,
			}) as unknown as T;
		// No filesystem to watch in the browser. The call is still recorded, so a
		// spec can assert the viewer subscribes on open and releases on close, and
		// `__FACTORAI_EMIT__('file:changed', …)` stands in for the watch firing.
		case 'copy_files':
			if (fx) fx.clipboardFiles = (args?.paths ?? []) as string[];
			return undefined as unknown as T;
		case 'reveal_in_file_manager':
			// There is no file manager to reach from a browser tab. Resolving
			// rather than rejecting keeps a smoke test able to click the button
			// and assert the path that was asked for, which is this button's whole
			// renderer-side contract.
			return undefined as unknown as T;
		case 'watch_file':
			return undefined as unknown as T;
		case 'unwatch_file':
			return true as unknown as T;
		case 'ide_mention':
			// No bridge in browser-only mode. Resolving rather than rejecting keeps
			// a smoke test able to click the menu item and assert what was asked
			// for, which is the half that can be tested here.
			return undefined as unknown as T;
		case 'ide_resync':
			// No bridge in browser-only mode, so there is nothing to announce.
			return undefined as unknown as T;
		case 'ide_report_ui':
			// Nothing listens in browser-only mode — there is no bridge to inform.
			return undefined as unknown as T;
		case 'path_kinds': {
			const paths = (args?.paths ?? []) as string[];
			// Derived from the fixtures a test already declares rather than from a
			// field of its own: anything the viewer can open is a file, anything
			// the tree can list is a directory. So a terminal link to a fixture
			// file works without the test saying so twice, and the two can never
			// disagree about what exists.
			return paths.map((path) => {
				if (fx?.files?.[path] || fx?.images?.[path]) return 'file';
				if (fx?.dirListings?.[path]) return 'directory';
				return 'missing';
			}) as unknown as T;
		}
		case 'git_status': {
			const projectPath = String(args?.projectPath ?? '');
			// An undeclared project is one without a repository — the panel's
			// "Not a git repository" state, reachable without a fixture.
			return (fx?.gitStatuses?.[projectPath] ?? {
				repoRoot: null,
				branch: null,
				head: null,
				changes: [],
				total: 0,
				truncated: false,
			}) as unknown as T;
		}
		case 'set_session_worktree':
			// Same reasoning as the revert below: a fixture's sessions carry the
			// `worktree` they were declared with, and the renderer's own store is
			// what moves the panel — so a test asserts the call was attempted.
			recordMockCall('set_session_worktree');
			return undefined as unknown as T;
		case 'clear_session_worktree':
			// Nothing to forget in a fixture: the mock's sessions carry whatever
			// `worktree` they were declared with, and a test that needs the revert
			// asserts the call was attempted.
			recordMockCall('clear_session_worktree');
			return undefined as unknown as T;
		case 'git_worktrees': {
			const projectPath = String(args?.projectPath ?? '');
			// An undeclared project is one with a single checkout — which is what
			// `gitStatuses` alone describes, so the common fixture needs no change.
			// An *empty array* is the honest answer for "not a repository", and it
			// is what a project with no `gitStatuses` entry gets too.
			return (fx?.gitWorktrees?.[projectPath] ?? []) as unknown as T;
		}
		case 'git_blob': {
			const key = `${String(args?.rev ?? '')}:${String(args?.path ?? '')}`;
			// Absent means "the file doesn't exist at that revision", which is an
			// added or deleted file — null, never a rejection.
			return (fx?.gitBlobs?.[key] ?? null) as unknown as T;
		}
		case 'git_blob_at': {
			// Same store as `git_blob`, keyed by SHA instead of `head`/`index`.
			const key = `${String(args?.commit ?? '')}:${String(args?.path ?? '')}`;
			return (fx?.gitBlobs?.[key] ?? null) as unknown as T;
		}
		case 'git_graph': {
			const projectPath = String(args?.projectPath ?? '');
			const graph = fx?.gitGraphs?.[projectPath];
			// An undeclared project has no repository — the tab's "Not a git
			// repository" state, reachable without a fixture.
			if (!graph) {
				return {
					repoRoot: null,
					commits: [],
					laneCount: 0,
					refsDigest: '',
					hasMore: false,
				} as unknown as T;
			}
			// Page by slicing, so one fixture covers paging as well as the first
			// screen — and `hasMore` is derived rather than declared, which stops a
			// fixture claiming a page that doesn't exist.
			const offset = Number(args?.offset ?? 0);
			const limit = Number(args?.limit ?? graph.commits.length);
			const commits = graph.commits.slice(offset, offset + limit);
			return {
				...graph,
				commits,
				hasMore: offset + commits.length < graph.commits.length,
			} as unknown as T;
		}
		case 'git_commit': {
			const sha = String(args?.sha ?? '');
			// Absent means the SHA no longer resolves, which is a stale row.
			return (fx?.gitCommits?.[sha] ?? null) as unknown as T;
		}
		case 'resolve_project_path':
			return null as unknown as T;
		case 'profile_usage': {
			const usage = fx?.usage?.[String(args?.id)] ?? { state: 'noLimits' };
			if (typeof usage === 'string') throw { kind: 'Process', message: usage };
			return usage as unknown as T;
		}
		case 'usage_history': {
			const key = [args?.id, args?.windowMinutes, args?.scope].filter((v) => v != null).join(':');
			return (fx?.usageHistory?.[key] ?? []) as unknown as T;
		}
		case 'list_profiles':
			return (fx?.profiles ?? [seededDefaultProfile()]) as unknown as T;
		case 'create_profile': {
			const input = args?.input as ProfileInput;
			const list = fx?.profiles ?? [seededDefaultProfile()];
			// The two refusals worth having in the browser lane, because they are
			// the form's error paths rather than the database's: Rust enforces both
			// with a UNIQUE index, and a test that cannot reach them cannot check
			// that the message is shown.
			if (list.some((p) => p.name === input.name.trim())) {
				throw { kind: 'InvalidInput', message: 'a profile with that name already exists' };
			}
			if (list.some((p) => p.configDir === input.configDir.trim())) {
				throw {
					kind: 'InvalidInput',
					message: 'another profile already uses that directory',
				};
			}
			const created: Profile = {
				id: `profile-${list.length + 1}`,
				agent: input.agent ?? 'claude',
				name: input.name.trim(),
				configDir: input.configDir.trim(),
				isDefault: false,
				isAppDefault: false,
				missing: false,
				createdAt: Date.now(),
			};
			if (fx) fx.profiles = [...list, created];
			return created as unknown as T;
		}
		case 'rename_profile': {
			const id = String(args?.id ?? '');
			const name = String(args?.name ?? '').trim();
			const list = fx?.profiles ?? [seededDefaultProfile()];
			const updated = list.map((p) => (p.id === id ? { ...p, name } : p));
			if (fx) fx.profiles = updated;
			return updated.find((p) => p.id === id) as unknown as T;
		}
		case 'set_default_profile': {
			const id = String(args?.id ?? '');
			const list = fx?.profiles ?? [seededDefaultProfile()];
			// One default per agent, the same invariant the partial unique index
			// holds in Rust — so a mock that promoted without demoting would let a
			// test pass on a state the real table cannot be in.
			const agent = list.find((p) => p.id === id)?.agent;
			const updated = list.map((p) =>
				p.agent === agent
					? { ...p, isDefault: p.id === id, isAppDefault: p.id === id && p.isAppDefault }
					: p,
			);
			if (fx) fx.profiles = updated;
			return updated.find((p) => p.id === id) as unknown as T;
		}
		case 'set_app_default_profile': {
			const id = String(args?.id ?? '');
			const list = fx?.profiles ?? [seededDefaultProfile()];
			const agent = list.find((p) => p.id === id)?.agent;
			// One app default across agents, one default per agent — the two
			// invariants `set_app_default` holds in one transaction.
			const updated = list.map((p) => ({
				...p,
				isDefault: p.agent === agent ? p.id === id : p.isDefault,
				isAppDefault: p.id === id,
			}));
			if (fx) fx.profiles = updated;
			return updated.find((p) => p.id === id) as unknown as T;
		}
		case 'delete_profile': {
			const id = String(args?.id ?? '');
			const list = fx?.profiles ?? [seededDefaultProfile()];
			if (list.find((p) => p.id === id)?.isDefault) {
				throw {
					kind: 'InvalidInput',
					message: 'this is the default profile — make another one the default first',
				};
			}
			if (fx) fx.profiles = list.filter((p) => p.id !== id);
			return undefined as unknown as T;
		}
		case 'set_project_profile': {
			const projectId = String(args?.projectId ?? '');
			const profileId = args?.profileId as string | null;
			// Written back into the fixture, the way `set_setting` is: the sidebar and
			// the picker both read the assignment off `projects`, so a mock that did
			// not store it would show the tick springing back.
			const profile = (fx?.profiles ?? [seededDefaultProfile()]).find((p) => p.id === profileId);
			if (fx?.projects) {
				fx.projects = fx.projects.map((p) =>
					p.id === projectId
						? {
								...p,
								profileId: profile?.id ?? null,
								profileName: profile?.name ?? null,
								agent: 'claude',
							}
						: p,
				);
			}
			return undefined as unknown as T;
		}
		case 'suggest_profile_dir': {
			// `$HOME` is not knowable here, so the browser lane says so in the
			// path rather than inventing one that looks real.
			const slug = String(args?.name ?? '')
				.trim()
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-|-$/g, '');
			return `/home/mock/.factorai/profiles/${slug}` as unknown as T;
		}
		case 'list_palette_items': {
			// Derived from the per-project fixtures, so a scenario that has
			// sessions and routines has them in the palette too without a second
			// copy to keep in step.
			const sessions = Object.values(fx?.sessionsByProject ?? {})
				.flat()
				.filter((s) => s.subagentOf === null)
				.sort((a, b) => b.updatedAt - a.updatedAt)
				.map((s) => ({ id: s.id, projectId: s.projectId, title: s.title, updatedAt: s.updatedAt }));
			const routines = Object.values(fx?.routinesByProject ?? {})
				.flat()
				.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
				.map((r) => ({ id: r.id, projectId: r.projectId, name: r.name, enabled: r.enabled }));
			return { sessions, routines } satisfies PaletteItems as unknown as T;
		}
		case 'list_routines': {
			const projectId = String(args?.projectId ?? '');
			return (fx?.routinesByProject?.[projectId] ?? []) as unknown as T;
		}
		case 'create_routine': {
			const input = args?.input as RoutineInput;
			// The real command refuses an expression it cannot parse, and the
			// editor's error path is the thing worth testing here.
			if (!/^\S+( \S+){4}$/.test(input.cron.trim())) {
				throw new Error(`not a cron expression: ${input.cron}`);
			}
			const routine: Routine = {
				id: mockUuid(`routine:${input.projectId}:${input.name}`),
				projectId: input.projectId,
				name: input.name,
				cron: input.cron,
				prompt: input.prompt,
				enabled: input.enabled,
				catchupHours: input.catchupHours,
				openTab: input.openTab,
				lastFireAt: null,
				lastRunAt: null,
				lastSessionId: null,
				lastSkippedAt: null,
				lastError: null,
				createdAt: Date.now(),
				// A routine the human wrote at the editor, which is the only kind
				// the mock bridge can produce — the routine tools live on the IDE
				// bridge, which browser-only mode has no socket for.
				createdBySessionId: null,
				lastModifiedBySessionId: null,
				nextRunAt: null,
			};
			if (fx) {
				fx.routinesByProject ??= {};
				fx.routinesByProject[input.projectId] = [
					...(fx.routinesByProject[input.projectId] ?? []),
					routine,
				];
			}
			return routine as unknown as T;
		}
		case 'update_routine': {
			const id = String(args?.id ?? '');
			const input = args?.input as RoutineInput;
			const list = fx?.routinesByProject?.[input.projectId] ?? [];
			const updated = list.map((r) => (r.id === id ? { ...r, ...input } : r));
			if (fx?.routinesByProject) fx.routinesByProject[input.projectId] = updated;
			return (updated.find((r) => r.id === id) ?? null) as unknown as T;
		}
		case 'delete_routine': {
			const id = String(args?.id ?? '');
			for (const [projectId, list] of Object.entries(fx?.routinesByProject ?? {})) {
				if (fx?.routinesByProject) {
					fx.routinesByProject[projectId] = list.filter((r) => r.id !== id);
				}
			}
			return undefined as unknown as T;
		}
		case 'set_routine_enabled': {
			const id = String(args?.id ?? '');
			const enabled = args?.enabled === true;
			for (const [projectId, list] of Object.entries(fx?.routinesByProject ?? {})) {
				if (fx?.routinesByProject) {
					fx.routinesByProject[projectId] = list.map((r) => (r.id === id ? { ...r, enabled } : r));
				}
			}
			return undefined as unknown as T;
		}
		case 'routine_pending_fires':
			// Nothing waits in browser-only mode unless a fixture says so — which is
			// how a spec exercises the drain, since the event half of this path
			// cannot be replayed to a listener that was not there.
			return (fx?.pendingRoutineFires ?? []) as unknown as T;
		case 'run_routine_now':
			// Nothing spawns in browser-only mode, and there is no runner to ask —
			// so the honest answer is the one a capped run gives.
			return {
				outcome: 'capped',
				sessionId: null,
				message: 'no runner in browser-only mode',
			} as unknown as T;
		case 'get_setting': {
			const key = String(args?.key ?? '') as SettingKey;
			// Absent is a real answer — it is what "no override, keep probing"
			// looks like, and the settings page's placeholder depends on it.
			return (fx?.settings?.[key] ?? null) as unknown as T;
		}
		case 'set_setting': {
			// Written back into the fixture so a test can reopen the modal and see
			// what Save did, the way the real table would.
			const key = String(args?.key ?? '') as SettingKey;
			const value = args?.value;
			if (fx) {
				fx.settings ??= {};
				if (typeof value === 'string') fx.settings[key] = value;
				else delete fx.settings[key];
			}
			return undefined as unknown as T;
		}
		case 'check_agent_cli': {
			// Honours the override exactly as the real command does, so a fixture
			// that sets one sees the settings page report it.
			const agent = args?.agent === 'codex' ? 'codex' : 'claude';
			const override =
				agent === 'codex' ? fx?.settings?.codexBinaryPath : fx?.settings?.claudeBinaryPath;
			if (override) return agentStatusFor(agent, override, fx) as unknown as T;
			const detected = agent === 'codex' ? fx?.codexCli : fx?.claudeCli;
			return (detected ?? {
				installed: false,
				binaryPath: null,
				version: null,
			}) as unknown as T;
		}
		case 'check_agent_update': {
			const agent = args?.agent === 'codex' ? 'codex' : 'claude';
			const status = await mockInvoke<ClaudeCliStatus>('check_agent_cli', { agent });
			const unchecked = { owner: null, command: null, state: 'unchecked', latest: null };
			return {
				updater: null,
				restartsServer: false,
				...(fx?.agentUpdates?.[agent] ?? unchecked),
				status,
			} as unknown as T;
		}
		case 'agent_installer': {
			const codex = args?.agent === 'codex';
			if (codex ? fx?.settings?.codexBinaryPath : fx?.settings?.claudeBinaryPath) {
				return null as unknown as T;
			}
			return (codex
				? {
						command: 'curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh',
						site: 'chatgpt.com',
					}
				: {
						command: 'curl -fsSL https://claude.ai/install.sh | bash',
						site: 'claude.ai',
					}) as unknown as T;
		}
		case 'check_gh_cli':
			return (fx?.ghStatus ?? {
				state: 'notInstalled',
				binaryPath: null,
				version: null,
				hosts: [],
			}) as unknown as T;
		case 'check_glab_cli':
			return (fx?.glabStatus ?? {
				state: 'notInstalled',
				binaryPath: null,
				version: null,
				hosts: [],
			}) as unknown as T;
		case 'dictation_status':
			return mockDictation(fx) as unknown as T;
		case 'dictation_microphones':
			return (fx?.dictation?.microphones ?? []) as unknown as T;
		case 'dictation_download_model': {
			const dictation: FixtureDictation = fx ? (fx.dictation ??= {}) : {};
			const models = (dictation.models ??= {});
			const id = args?.model as SpeechModelId;
			models[id] = 'downloading';
			const steps = 20;
			for (let step = 0; step < steps && models[id] === 'downloading'; step++) {
				emitMock('dictation:model', mockDictation(fx, step / steps));
				await new Promise((done) => setTimeout(done, (dictation.downloadMs ?? 0) / steps));
			}
			models[id] = models[id] === 'downloading' ? 'ready' : 'missing';
			emitMock('dictation:model', mockDictation(fx));
			return undefined as T;
		}
		case 'dictation_cancel_download':
		case 'dictation_delete_model':
			if (fx?.dictation?.models) fx.dictation.models[args?.model as SpeechModelId] = 'missing';
			emitMock('dictation:model', mockDictation(fx));
			return undefined as T;
		case 'dictation_start':
		case 'dictation_cancel':
			return undefined as T;
		case 'dictation_stop':
			return (fx?.dictation?.words ?? '') as T;
		case 'linear_status':
			return (fx?.linearStatus ?? LINEAR_OFF) as unknown as T;
		case 'linear_connect': {
			const answer: LinearStatus = fx?.linearConnect ?? {
				state: 'connected',
				workspaceName: 'Acme',
				workspaceKey: 'acme',
				userName: 'Ada Lovelace',
				storage: 'keychain',
				message: null,
			};
			// As the real command: only a success is stored.
			if (fx && answer.state === 'connected') fx.linearStatus = answer;
			return answer as unknown as T;
		}
		case 'linear_disconnect':
			if (fx) fx.linearStatus = undefined;
			return LINEAR_OFF as unknown as T;
		case 'default_tracker':
			return mockDefaultTracker(fx) as unknown as T;
		case 'project_tracker':
			return mockProjectTracker(fx, String(args?.projectId)) as unknown as T;
		case 'set_project_tracker': {
			const tracker = (args?.tracker ?? null) as TrackerChoice | null;
			if (fx?.projects) {
				fx.projects = fx.projects.map((p) => (p.id === args?.projectId ? { ...p, tracker } : p));
			}
			return undefined as unknown as T;
		}
		case 'linked_issues':
			return mockLinkedIssues(
				fx,
				args?.tracker as Tracker,
				args?.scope as IssueScope,
			) as unknown as T;
		case 'refresh_issues': {
			const { tracker } = mockProjectTracker(fx, String(args?.projectId));
			const state =
				tracker === 'linear' ? (fx?.linearStatus?.state ?? 'notConnected') : 'connected';
			const scope = args?.scope as IssueScope | undefined;
			const named = scope?.kind === 'session' ? (fx?.issueKeys?.[scope.id] ?? []) : [];
			// What the session names and the tracker knows becomes a link, once.
			for (const { key, source } of named) {
				const issue = fx?.issues?.find((i) => i.key === key && i.tracker === tracker);
				const links = (scope && fx?.issueLinks?.[scope.id]) ?? [];
				if (!fx || !scope || !issue || links.some((l) => l.issueId === issue.id)) continue;
				fx.issueLinks = {
					...fx.issueLinks,
					[scope.id]: [{ issueId: issue.id, source, linkedAt: Date.now() }, ...links],
				};
			}
			return { state, message: null, ...fx?.issueRefresh, issues: [] } as unknown as T;
		}
		case 'search_issues': {
			const text = String(args?.text ?? '')
				.trim()
				.toLowerCase();
			const { tracker, repository } = mockProjectTracker(fx, String(args?.projectId));
			// `BIL-1` or its URL; on a forge `93`, `#93` or its URL.
			const url = text.match(/git(?:hub|lab)\.com\/(.+?)(?:\/-)?\/(?:issues|work_items)\/(\d+)/);
			const number = text.match(/^#?(\d+)$/)?.[1];
			const key = url
				? `${url[1]}#${url[2]}`
				: tracker !== 'linear' && number
					? `${repository?.toLowerCase()}#${number}`
					: (text.match(/issue\/([a-z0-9]+-\d+)/)?.[1] ?? text);
			const open = (i: Issue) => !['completed', 'canceled', 'duplicate'].includes(i.stateKind);
			const issues = (fx?.issues ?? [])
				.filter((i) => i.tracker === tracker)
				.filter((i) =>
					text === ''
						? (tracker !== 'linear' || i.assignedToMe) && open(i)
						: i.key.toLowerCase() === key || i.title.toLowerCase().includes(text),
				);
			const failed = fx?.issueSearch;
			return (failed
				? { ...failed, issues: [] }
				: { state: 'connected', message: null, issues }) as unknown as T;
		}
		case 'link_issue': {
			const { sessionId, issue } = args as { sessionId: string; issue: Issue };
			if (fx) {
				const links = (fx.issueLinks?.[sessionId] ?? []).filter((l) => l.issueId !== issue.id);
				fx.issueLinks = {
					...fx.issueLinks,
					[sessionId]: [{ issueId: issue.id, source: 'hand', linkedAt: Date.now() }, ...links],
				};
			}
			return undefined as unknown as T;
		}
		case 'unlink_issue': {
			const { sessionId, issueId } = args as { sessionId: string; issueId: string };
			if (fx?.issueLinks) {
				const links = fx.issueLinks[sessionId] ?? [];
				fx.issueLinks = {
					...fx.issueLinks,
					[sessionId]: links.filter((l) => l.issueId !== issueId),
				};
			}
			return undefined as unknown as T;
		}
		case 'validate_glab_binary':
		case 'validate_gh_binary': {
			// Stand in for a runnable binary by its name on the selected host.
			const binary = name === 'validate_gh_binary' ? 'gh' : 'glab';
			const status = binary === 'gh' ? fx?.ghStatus : fx?.glabStatus;
			const path = String(args?.path ?? '');
			const ok = windowsHost
				? isWindowsPath(path) &&
					!wslFolder(path) &&
					basename(path).toLowerCase() === `${binary}.exe`
				: path.endsWith(`/${binary}`);
			return {
				installed: ok,
				binaryPath: ok ? path : null,
				version: ok ? (status?.version ?? null) : null,
			} as unknown as T;
		}
		case 'forge_pull_requests': {
			const checkoutPath = String(args?.checkoutPath ?? '');
			const answer = fx?.pullRequests?.[checkoutPath];
			if (!answer) {
				return {
					status: 'noForge',
					forge: null,
					branch: null,
					repositories: [],
					pullRequests: [],
					stacks: [],
					message: null,
				} as unknown as T;
			}
			const onForge = !['noForge', 'noRepository', 'detached'].includes(answer.status);
			return {
				...answer,
				forge: answer.forge !== undefined ? answer.forge : onForge ? 'gitHub' : null,
				repositories: answer.repositories ?? [],
				pullRequests: answer.pullRequests.map(mockPullRequest),
				stacks: answer.pullRequests.flatMap((pr) => mockStack(fx, pr.url) ?? []),
			} as unknown as T;
		}
		case 'linked_pull_requests': {
			const linked = mockLinkedPullRequests(fx, String(args?.sessionId));
			// A session with none asks nobody.
			if (linked.length > 0) await mockForge(fx);
			return linked as unknown as T;
		}
		case 'link_pull_request': {
			await mockForge(fx);
			const sessionId = String(args?.sessionId);
			const reference = mockReference(String(args?.url));
			if (!reference) {
				return 'That is not the URL of a pull request, like https://github.com/octo/billing/pull/42.' as unknown as T;
			}
			const { url, repository, number } = reference;
			if (!fx?.forgePullRequests?.some((p) => p.url === url)) {
				return `gh can see no pull request ${repository}#${number} on github.com.` as unknown as T;
			}
			const others = (fx.pullRequestLinks?.[sessionId] ?? []).filter((l) => l.url !== url);
			fx.pullRequestLinks = {
				...fx.pullRequestLinks,
				[sessionId]: [{ url, source: 'hand', linkedAt: Date.now() }, ...others],
			};
			return null as unknown as T;
		}
		case 'unlink_pull_request':
		case 'undo_unlink_pull_request': {
			const { sessionId, url } = args as { sessionId: string; url: string };
			const dismissed = name === 'unlink_pull_request';
			if (fx?.pullRequestLinks) {
				const links = fx.pullRequestLinks[sessionId] ?? [];
				fx.pullRequestLinks = {
					...fx.pullRequestLinks,
					[sessionId]: links.map((l) => (l.url === url ? { ...l, dismissed } : l)),
				};
			}
			return undefined as unknown as T;
		}
		case 'pull_request_sessions': {
			const linked = Object.entries(fx?.pullRequestLinks ?? {})
				.flatMap(([sessionId, links]) => links.map((link) => ({ sessionId, ...link })))
				.filter((link) => link.url === args?.url && !link.dismissed)
				.sort((a, b) => b.linkedAt - a.linkedAt);
			return linked.flatMap(({ sessionId }): PullRequestSession[] => {
				const session = Object.values(fx?.sessionsByProject ?? {})
					.flat()
					.find((s) => s.id === sessionId);
				if (!session) return [];
				return [{ sessionId, sessionTitle: session.title, projectId: session.projectId }];
			}) as unknown as T;
		}
		case 'validate_agent_binary':
			return agentStatusFor(
				args?.agent === 'codex' ? 'codex' : 'claude',
				String(args?.path ?? ''),
				fx,
			) as unknown as T;
		case 'start_session':
			// The real command may hand back a live never-messaged session instead
			// of a fresh id (it probes the transcript on disk). The mock always
			// returns the same id — simulating the reuse rule here would only
			// assert the mock, and the renderer's path is identical either way.
			return (fx?.newSessionId ?? '00000000-0000-4000-8000-000000000000') as unknown as T;
		case 'terminal_spawn': {
			if (fx?.terminalSpawnFails) throw fx.terminalSpawnFails;
			// The agent Rust would resolve: the launch override, else Claude — the
			// mock has no profiles table to consult and no `agent.default` reader.
			const opts = args?.opts as SpawnOpts | undefined;
			const agent: AgentId =
				opts?.agent ?? (fx?.settings?.agentDefault === 'codex' ? 'codex' : 'claude');
			if (fx?.shortTerminal) {
				const { text, code } = fx.shortTerminal;
				delete fx.shortTerminal;
				const id = opts?.terminalId;
				window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa(text) });
				window.__FACTORAI_EMIT__?.('terminal:exit', { id, code, killed: false });
			}
			if (fx && opts?.terminalId && opts.sessionId)
				(fx.agentSessions ??= {})[opts.terminalId] = opts.sessionId;
			return { id: opts?.terminalId, agent } as unknown as T;
		}
		// Nothing runs: a test says what the installer printed and how it ended
		// through `__FACTORAI_EMIT__`.
		case 'install_agent':
		case 'update_agent':
			if (fx?.installFails) throw fx.installFails;
			if (fx?.installHangs) return new Promise<T>(() => {});
			if (name === 'update_agent' && fx?.newServer && !args?.mayRestartServer) {
				return null as unknown as T;
			}
			return (args?.opts as InstallOpts | undefined)?.terminalId as unknown as T;
		case 'shell_spawn':
			return (args?.opts as ShellSpawnOpts | undefined)?.terminalId as unknown as T;
		case 'shell_name':
			return 'zsh' as unknown as T;
		case 'chat_queues':
		case 'queue_chat':
		case 'claim_queued_chat':
		case 'settle_queued_chat':
		case 'resume_chat_queue':
		case 'delete_queued_chat':
		case 'clear_chat_queue':
			return mockChatQueue(name, args ?? {}, fx, (queue) =>
				window.__FACTORAI_EMIT__?.('chat:queue', queue),
			) as unknown as T;
		case 'chat_image_input':
		case 'chat_question_input':
		case 'send_chat':
			if (fx?.chatFailure) throw fx.chatFailure;
			return undefined as unknown as T;
		case 'terminal_output_ack':
		case 'terminal_output_resume':
		case 'terminal_output_focus':
		case 'terminal_write':
		case 'terminal_resize':
		case 'terminal_kill':
			if (fx?.killFails) throw fx.killFails;
			return undefined as unknown as T;
		case 'shell_kill_for_project':
		case 'app_quit_confirmed':
			return undefined as unknown as T;
		case 'terminal_list':
			if (fx?.terminalListDelayMs) {
				await new Promise((resolve) => setTimeout(resolve, fx.terminalListDelayMs));
			}
			return (fx?.liveTerminals ?? []) as unknown as T;
		// A browser has no web process of ours to lose, so there is never
		// anything to report (ADR-0059).
		case 'webview_crash_notice':
			return (fx?.webviewCrashNotice ?? null) as unknown as T;
		default:
			throw new Error(`mockInvoke: unknown command "${name}"`);
	}
}

/** Where `name` would go, or the refusal, in the words of `services::file_ops`. */
function freePathInFixture(parent: string, name: string): string {
	const refuse = (message: string) => {
		throw { kind: 'InvalidInput', message };
	};
	if (!name) refuse('A name is required.');
	if (name.includes('/')) refuse('A name cannot contain a path separator.');
	const path = `${parent}/${name}`;
	const siblings = testFixture()?.dirListings?.[parent]?.entries ?? [];
	if (siblings.some((e) => e.path === path)) refuse(`“${name}” already exists in this folder.`);
	return path;
}

/** The first names of `services::file_ops`, which is all a spec reaches. */
function copyInFixture(path: string, parent: string): string {
	const siblings = testFixture()?.dirListings?.[parent]?.entries ?? [];
	const isDir = Boolean(testFixture()?.dirListings?.[path]);
	const [, stem, extension] = /^(.+?)(\.[^.]*)?$/.exec(basename(path)) ?? [];
	const to = ['', ' copy', ' copy 2']
		.map((mark) => `${parent}/${stem}${mark}${extension ?? ''}`)
		.find((candidate) => siblings.every((e) => e.path !== candidate));
	if (!to) throw { kind: 'Io', message: 'the mock has no more names' };
	addToFixture(parent, to, isDir);
	return to;
}

function addToFixture(parent: string, path: string, isDir: boolean): void {
	const fx = testFixture();
	if (!fx) return;
	const listing = fx.dirListings?.[parent] ?? { entries: [], total: 0, truncated: false };
	const entry = {
		name: basename(path),
		path,
		isDir,
		isSymlink: false,
		symlinkOutsideRoot: false,
		size: 0,
		modifiedAt: null,
		ignored: false,
	};
	fx.dirListings = {
		...fx.dirListings,
		[parent]: { ...listing, entries: [...listing.entries, entry], total: listing.total + 1 },
		...(isDir ? { [path]: { entries: [], total: 0, truncated: false } } : {}),
	};
	if (isDir) return;
	fx.files = {
		...fx.files,
		[path]: {
			path,
			contents: '',
			size: 0,
			isBinary: false,
			truncated: false,
			lineCount: 0,
			lossy: false,
			sopsEncrypted: false,
		},
	};
}

/** Take a path out of the fixture, and what is under it, as the trash does. */
function removeInFixture(path: string): void {
	const fx = testFixture();
	if (!fx) return;
	const kept = <V>(map: Record<string, V> | undefined) =>
		Object.fromEntries(Object.entries(map ?? {}).filter(([at]) => !isWithin(at, path)));
	fx.files = kept(fx.files);
	fx.dirListings = Object.fromEntries(
		Object.entries(kept(fx.dirListings)).map(([dir, listing]) => {
			const entries = listing.entries.filter((entry) => !isWithin(entry.path, path));
			const gone = listing.entries.length - entries.length;
			return [dir, { ...listing, entries, total: listing.total - gone }];
		}),
	);
}

/** Move a path of the fixture, and what is under it, as a rename does on disk. */
function moveInFixture(from: string, to: string): void {
	const fx = testFixture();
	if (!fx) return;
	const moved = <V extends object>(map: Record<string, V> | undefined) =>
		map &&
		Object.fromEntries(
			Object.entries(map).map(([path, value]) => [
				rebasePath(path, from, to),
				'path' in value && typeof value.path === 'string'
					? { ...value, path: rebasePath(value.path, from, to) }
					: value,
			]),
		);
	fx.files = moved(fx.files);
	fx.dirListings = Object.fromEntries(
		Object.entries(fx.dirListings ?? {}).map(([dir, listing]) => [
			rebasePath(dir, from, to),
			{
				...listing,
				entries: listing.entries.map((entry) => {
					const path = rebasePath(entry.path, from, to);
					return { ...entry, path, name: basename(path) };
				}),
			},
		]),
	);
}

/** How many shells the mock bridge has "spawned", for their ids. */
let mockShellSpawns = 0;
let mockAgents = 0;

const mockListeners = new Map<string, Set<(payload: unknown) => void>>();

/**
 * Browser-only `listen`: registers the handler and lets a test fire the event.
 *
 * It used to return an unlisten function and drop the handler on the floor, so
 * no smoke test could reach behaviour an event drives — which is how M1's
 * "events wired" deliverable shipped with `sessions:changed` listened to by
 * nobody. Emitting is a *test* affordance, so the bridge is only published when
 * a fixture is installed; without one this behaves as it did.
 */
function emitMock(event: string, payload: unknown) {
	for (const fn of mockListeners.get(event) ?? []) fn(payload);
}

function mockDictation(fx: TestFixture | undefined, progress = 0): DictationStatus {
	const model = (id: SpeechModelId, sizeBytes: number): SpeechModelStatus => {
		const state = fx?.dictation?.models?.[id] ?? 'missing';
		const receivedBytes = state === 'downloading' ? Math.round(progress * sizeBytes) : 0;
		return { id, state, receivedBytes, sizeBytes };
	};
	return {
		models: [model('parakeet', 485_425_504), model('whisper', 886_381_728)],
		unsupported: fx?.dictation?.unsupported ?? null,
	};
}

async function mockListen<T>(name: string, handler: (payload: T) => void): Promise<UnlistenFn> {
	const wrapped = (payload: unknown) => handler(payload as T);
	const handlers = mockListeners.get(name) ?? new Set();
	handlers.add(wrapped);
	mockListeners.set(name, handlers);
	if (testFixture() && typeof window !== 'undefined') {
		window.__FACTORAI_EMIT__ = emitMock;
	}
	return async () => {
		handlers.delete(wrapped);
	};
}
