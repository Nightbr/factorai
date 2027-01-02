import type {
	AgentId,
	IssueScope,
	ProjectTracker,
	SessionSummary,
	SettingKey,
	Tracker,
	TrackerChoice,
} from '@factorai/types';

export const queryKeys = {
	// The projects prefix covers membership changes and sessions:changed (F10).
	unread: () => ['projects', 'unread'] as const,
	unreadReply: (id: string, at: number, turn: number) => ['unread-reply', id, at, turn] as const,
	wslHosts: () => ['wsl-hosts'] as const,
	clipboardOffer: () => ['clipboard-offer'] as const,
	projects: () => ['projects'] as const,
	/** The sidebar's tree — groups and the projects in them, in order (ADR-0025).
	 *  Its own key rather than a `projects` variant: this one is the *arrangement*
	 *  and only the sidebar reads it, while `projects` is the flat membership list
	 *  that four other surfaces poll. Writing the arrangement invalidates this and
	 *  leaves those alone. */
	sidebar: () => ['sidebar'] as const,
	/** Folders an agent has worked in, for the import dialog. Separate from
	 *  `projects` because it comes from a different place — a walk of the store,
	 *  not the workspace table — and is read only while the dialog is open.
	 *  Without an agent it is the prefix, so an import invalidates both. */
	importCandidates: (agent?: AgentId) =>
		agent ? (['import-candidates', agent] as const) : (['import-candidates'] as const),
	sessions: (projectId: string) => ['sessions', projectId] as const,
	/** One project's routines (F22). Its own key rather than a `sessions`
	 *  variant: they are a different object with a different lifetime, and a
	 *  fire invalidates both for different reasons — the routine's "last run"
	 *  changed, and the project gained a session. */
	routines: (projectId: string) => ['routines', projectId] as const,
	/** The Runs tab's list (F22, the global Routines page). Without a filter it
	 *  is the prefix: a session appearing, a fire, or a routine renamed or
	 *  deleted can change any filtered view, so every one is invalidated. */
	routineRuns: (filter?: {
		projectId: string | null;
		routineId: string | null;
		deleted: boolean;
	}) =>
		filter
			? (['routine-runs', filter.projectId, filter.routineId, filter.deleted] as const)
			: (['routine-runs'] as const),
	/** Every session and routine in the workspace, for the command palette
	 *  (F32). Fetched when the palette opens, not polled. */
	paletteItems: () => ['palette-items'] as const,
	/** What the Chat composer offers for `/` (F3, ADR-0107). Sessions of one
	 *  agent, profile and folder share an entry. One the index has not seen yet
	 *  says neither, so it has its own. */
	skills: (agent: AgentId | null, sessionId: string, session?: SessionSummary) =>
		session
			? (['skills', agent, session.projectId, session.profileName, session.cwd] as const)
			: (['skills', agent, sessionId] as const),
	session: (sessionId: string, offset: number, limit: number) =>
		['session', sessionId, offset, limit] as const,
	sessionTail: (sessionId: string, limit: number) => ['session-tail', sessionId, limit] as const,
	search: (query: string, projectId: string | null) => ['search', query, projectId] as const,
	/** One directory's listing in the file tree. Keyed by absolute path so
	 *  every expanded node caches independently. */
	dir: (path: string) => ['dir', path] as const,
	/** One file's contents. Capped and uncapped reads are separate entries, so
	 *  "Show anyway" fetches rather than reusing the truncated body. */
	file: (path: string, uncapped: boolean) => ['file', path, uncapped ? 'full' : 'capped'] as const,
	/** One image's bytes. Its own namespace, not a `file` variant: the two come
	 *  from different commands and only one of them is ever right for a path. */
	image: (path: string) => ['image', path] as const,
	/** One PDF's bytes. Its own namespace for the same reason `image` is: the
	 *  path decides which command answers, and only one ever does. */
	pdf: (path: string) => ['pdf', path] as const,
	/** One media file's probe (F7, ADR-0057) — the verdict and the URL, never the
	 *  bytes. Its own namespace for the reason `image` and `pdf` have one, and
	 *  the entry a reopen must refetch: publishing the file is what makes that
	 *  URL fetchable. */
	media: (path: string) => ['media', path] as const,
	/** Whether `sops` can be driven at all (F27). No path in the key: the answer
	 *  is one per machine, the probe is cached in Rust for the run, and every
	 *  encrypted file asks the same question. */
	sopsStatus: () => ['sops-status'] as const,
	/** The AWS profiles a SOPS file could be decrypted with (F27), or `null`
	 *  for a file with no AWS KMS key. Per path: the answer comes from the
	 *  file's own metadata. */
	sopsAwsContext: (path: string) => ['sops-aws-context', path] as const,
	/** Repository state for one project. **One key per project, shared by the
	 *  Changes tab and the tree's decorations** — they read the same poll, which
	 *  is why the interval follows the panel rather than the tab (Q20). */
	gitStatus: (projectPath: string) => ['git-status', projectPath] as const,
	/** Every checkout of a project's repository (F21). Its own namespace rather
	 *  than a `gitStatus` variant for the reason `gitGraph` is: it polls at 30s
	 *  and is read whether or not the panel is open, because the session header's
	 *  badge needs it too. */
	gitWorktrees: (projectPath: string) => ['git-worktrees', projectPath] as const,
	/** One file at one revision, for a diff side. */
	gitBlob: (path: string, rev: string) => ['git-blob', path, rev] as const,
	/** One page of the commit graph (F18). The page index is part of the key so
	 *  loaded pages stay cached independently, and its own namespace rather than
	 *  a `gitStatus` variant because the two poll at different cadences. */
	gitGraph: (projectPath: string, page: number) => ['git-graph', projectPath, page] as const,
	/** One commit's detail, for the pane below the graph. */
	gitCommit: (projectPath: string, sha: string) => ['git-commit', projectPath, sha] as const,
	/** One setting Rust reads (F11). Keyed by the setting so a second key does
	 *  not invalidate the first — and read only while the modal is open. */
	setting: (key: SettingKey) => ['setting', key] as const,
	/** Every Claude profile (F25). One key for the whole list rather than one per
	 *  profile: there are a handful of rows, every reader wants all of them, and
	 *  the default is a property *of the set* — promoting one changes two rows. */
	profiles: () => ['profiles'] as const,
	/** One profile's plan limits (F36). Without an id it is the prefix. */
	usage: (profileId?: string) =>
		profileId ? (['usage', profileId] as const) : (['usage'] as const),
	/** One limit's saved percentages (F36). Not under `usage`: that prefix is what
	 *  starts a CLI again. Without a limit it is every one of the profile's. */
	usageHistory: (profileId: string, ...limit: [minutes: number, scope: string | null] | []) =>
		['usage-history', profileId, ...limit] as const,
	/** The release metadata shipped in the bundle (F29). No parameters: there is
	 *  one build, and it cannot change while the app is running — so this is
	 *  fetched once, cached forever, and read only while About is open. */
	buildInfo: () => ['build-info'] as const,
	/** Where an agent's binary is and what version it reports (F11, F30).
	 *  Invalidated when its override is saved, since the answer depends on it. */
	agentCli: (agent: AgentId) => ['agent-cli', agent] as const,
	/** What would install an agent (F30). Under `agentCli`, because saving an
	 *  override changes this answer as well. */
	agentInstaller: (agent: AgentId) => ['agent-cli', agent, 'installer'] as const,
	/** `check_gh_cli` (F33). One key: there is one `gh`. */
	ghCli: () => ['gh-cli'] as const,
	/** `check_glab_cli` (F11, F33). One key: there is one `glab`. */
	glabCli: () => ['glab-cli'] as const,
	/** `dictation_status` (F35). Kept current by `dictation:model`. */
	dictation: () => ['dictation'] as const,
	/** `dictation_microphones` (F35). Asked again each time the list opens. */
	microphones: () => ['microphones'] as const,
	/** `linear_status` (F34). One key: there is one connected workspace. */
	linear: () => ['linear'] as const,
	/** `default_tracker` (F34). */
	defaultTracker: () => ['default-tracker'] as const,
	/** Every project's: a CLI that was just found or signed in may know a host. */
	projectTrackers: () => ['project-tracker'] as const,
	/** `project_tracker`, by the project's own choice and the default. Both, because
	 *  one that does not fit is silent as a default and explained as a choice. */
	projectTracker: (
		projectId: string | null,
		own: TrackerChoice | null,
		fallback: TrackerChoice | undefined,
	) => ['project-tracker', projectId, own, fallback] as const,
	/** Everything the Issues tab shows (F34), for a change to the connection. */
	issues: () => ['issues'] as const,
	/** `linked_issues`: the store, which never waits for a tracker. */
	linkedIssues: (tracker: Tracker, scope: IssueScope) =>
		['issues', 'linked', tracker, scope.kind, scope.id] as const,
	/** `refresh_issues`: whether the tracker answered, and what it said if not. */
	issueRefresh: (source: ProjectTracker, scope: IssueScope) =>
		['issues', 'refresh', source.tracker, source.repository, scope.kind, scope.id] as const,
	/** Every search, for a connection that changed or a refresh. */
	issueSearches: () => ['issues', 'search'] as const,
	/** `search_issues`, for what is typed. */
	issueSearch: (projectId: string, source: ProjectTracker, text: string) =>
		['issues', 'search', projectId, source.tracker, source.repository, text] as const,
	/** `forge_pull_requests` for one checkout on one branch (F33). Keyed by the
	 *  checkout, not the project, because a worktree is its own branch and its
	 *  own PRs; and by the branch, so a checkout of another one asks again. */
	pullRequests: (checkout: string, branch: string | null) =>
		['pull-requests', checkout, branch] as const,
	/** `linked_pull_requests` for one session (F33). Under the same prefix, which
	 *  the refresh button invalidates. */
	linkedPullRequests: (sessionId: string | null) => ['pull-requests', 'linked', sessionId] as const,
	everyLinkedPullRequest: () => ['pull-requests', 'linked'] as const,
	/** `pull_request_sessions` for one pull request, by its URL. */
	pullRequestSessions: (url: string) => ['pull-requests', 'sessions', url] as const,
	everyPullRequestSession: () => ['pull-requests', 'sessions'] as const,
};
