/**
 * Helpers for installing a settable mock Tauri bridge into the renderer
 * before the page loads.
 *
 * Installed via `page.addInitScript` so the global lands on `window` before
 * any module runs. The renderer's `lib/tauri.ts`
 * mockInvoke() reads from `window.__FACTORAI_TEST__`.
 */

import type {
	AgentId,
	AgentUpdateCheck,
	AgentUsage,
	ChatPage,
	ChatRow,
	ClaudeCliStatus,
	DirEntry,
	DirListing,
	FileContents,
	GitChange,
	GitCommitDetail,
	GitGraph,
	GitGraphCommit,
	GitRef,
	GitStatus,
	GitWorktree,
	ImageContents,
	MediaProbe,
	ImportCandidate,
	PdfContents,
	Profile,
	Project,
	Routine,
	RoutineFireEvent,
	SearchHit,
	SessionPage,
	SessionSummary,
	UnreadSession,
	SettingKey,
	SopsStatus,
	Microphone,
	SpeechModelId,
	SpeechModelState,
	TerminalId,
	TerminalStatusDto,
	SidebarRow,
	Skill,
	ForgeCliStatus,
	Issue,
	IssueAnswer,
	IssueSource,
	LinearStatus,
	LinkedPullRequest,
	PullRequest,
	PullRequests,
	UsagePeriod,
} from '@factorai/types';
import { readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import { expect, type Locator, type Page } from '@playwright/test';

type FixturePullRequest = Omit<PullRequest, 'mergeStatus'> & {
	mergeStatus?: PullRequest['mergeStatus'];
};

/** An update check without the status, which the mock takes from the probe. An update
 *  that factorai cannot run is the default. */
type MockAgentUpdate = Omit<AgentUpdateCheck, 'status' | 'updater' | 'restartsServer'> &
	Partial<Pick<AgentUpdateCheck, 'updater' | 'restartsServer'>>;

export interface TestFixture {
	/** Dictation (F35). A model that is absent is not downloaded. The
	 *  download and delete mocks change `models`; `words` is what is heard. */
	dictation?: {
		models?: Partial<Record<SpeechModelId, SpeechModelState>>;
		microphones?: Microphone[];
		unsupported?: string;
		words?: string;
		downloadMs?: number;
	};
	wslHosts?: string[];
	hostError?: string;
	projects?: Project[];
	/** The sidebar's tree (F1, ADR-0025). **Optional, and usually omitted**: a
	 *  fixture that declares only `projects` gets one top-level project row per
	 *  project, in that array's order, synthesised by the mock — which is how
	 *  every fixture written before groups existed keeps working unchanged.
	 *  Declare it only to set up a group. */
	sidebar?: SidebarRow[];
	/** Rows the import dialog offers (F1). Read from Claude's store rather than
	 *  the index, so this is deliberately independent of `projects`. */
	importCandidates?: ImportCandidate[];
	unread?: (UnreadSession & { reply: string })[];
	sessionsByProject?: Record<string, SessionSummary[]>;
	/** Routines per project id (F22). The create/update/delete mocks mutate it,
	 *  so a spec can add one and see the list it lands in. */
	routinesByProject?: Record<string, Routine[]>;
	/** The `profiles` table (F25). Mutated by the create/rename/default/delete
	 *  mocks, so a spec can drive the Profiles section and read back what it did.
	 *  Absent means the one seeded default a fresh install has. */
	profiles?: Profile[];
	/** What each profile's CLI says of its plan, by profile id (F36). A string is
	 *  the reason it could not say. A profile not named here has no plan limits,
	 *  so the sidebar has no footer. */
	usage?: Record<string, AgentUsage | string>;
	/** What was saved of a limit (F36), oldest period first: by
	 *  `<profile>:<minutes>`, and `:<scope>` for a limit that has one. A limit not
	 *  named here has nothing saved. */
	usageHistory?: Record<string, UsagePeriod[]>;
	/** Fires the runner has decided on and nothing has started yet (F22,
	 *  ADR-0030) — what `routine_pending_fires` answers on mount. The launch-time
	 *  catch-up fire arrives this way and no other: a `routine:fire` event emitted
	 *  from Rust's `setup()` has no listener yet. */
	pendingRoutineFires?: RoutineFireEvent[];
	sessionPages?: Record<string, SessionPage>;
	chatPages?: Record<string, ChatPage>;
	/** What `read_chat_image` answers, by `<row key>:<index>`. */
	chatImages?: Record<string, string>;
	chatFailure?: string;
	/** What the session's CLI lists for the composer (F3, ADR-0107).
	 *  `'pending'` never answers. */
	skills?: Skill[] | 'pending';
	terminalSpawnId?: TerminalId;
	/** Emit output and exit inside the next spawn, before its promise resolves. */
	shortTerminal?: { text: string; code: number };
	liveTerminals?: TerminalStatusDto[];
	terminalListDelayMs?: number;
	/** Make `terminal_spawn` reject with this `AppError`, as a missing CLI does. */
	terminalSpawnFails?: { kind: string; message: string };
	/** Make any command reject with this `AppError`, by name. `open` stands for
	 *  the shell plugin that opens files and links outside the app. */
	commandFails?: Record<string, { kind: string; message: string }>;
	/** What the app says after a web process crash (F17). Omit for none. */
	webviewCrashNotice?: string;
	/** The id `shell_spawn` hands back (F23). Pin it and every pane of a chip
	 *  gets the same PTY, so only a one-pane spec should — what it buys is a
	 *  known id to fire `terminal:data` at. Unpinned, the mock counts spawns. */
	shellSpawnId?: TerminalId;
	/** Session id `start_session` hands back for a new-session click (F6). The
	 *  mock falls back to a fixed uuid, so a spec only sets this when it wants
	 *  to talk about the id. */
	newSessionId?: string;
	searchHits?: SearchHit[];
	/** Directory listings keyed by absolute path (F12 file tree). Paths the
	 *  test never expands can be omitted — the mock treats them as empty. */
	dirListings?: Record<string, DirListing>;
	/** File contents keyed by absolute path (F7 viewer). An unlisted path makes
	 *  read_file reject with NotFound, same as a deleted file. */
	files?: Record<string, FileContents>;
	/** Images keyed by absolute path (F7 viewer). An image-looking path that
	 *  isn't listed rejects, which is how the binary-card fallback is reached. */
	images?: Record<string, ImageContents>;
	/** Media probes keyed by absolute path (F7 viewer, ADR-0057). Same rule as
	 *  `images`: an unlisted media path rejects and reaches the binary card.
	 *  The bytes are not here — `probe_media` never carries any — and the file
	 *  the element fetches is served by `serveMediaFixtures` below. */
	media?: Record<string, MediaProbe>;
	/** Repository state keyed by project path (F13 Changes tab). An unlisted
	 *  project has no repository — the "Not a git repository" state. */
	gitStatuses?: Record<string, GitStatus>;
	/** Blobs keyed by `<rev>:<absolute path>`. Absent means the file doesn't
	 *  exist at that revision, which is an added or deleted file. */
	gitBlobs?: Record<string, FileContents>;
	/** Checkouts keyed by project path (F21). Absent means one checkout, the
	 *  project itself — the shape almost every project has, so a spec only
	 *  declares this when worktrees are what it is testing. */
	gitWorktrees?: Record<string, GitWorktree[]>;
	/** What `check_gh_cli` / `check_glab_cli` report (F11, F33). Absent → not
	 *  installed. */
	ghStatus?: ForgeCliStatus;
	glabStatus?: ForgeCliStatus;
	/** What `linear_status` and `linear_connect` report (F34). Absent → not
	 *  connected, and a connect that works. */
	linearStatus?: LinearStatus;
	linearConnect?: LinearStatus;
	/** Every issue Linear has (F34): what a search finds and a refresh returns.
	 *  The ones assigned to you are those with `assignedToMe`. */
	issues?: Issue[];
	/** What is linked, per session. The link and unlink mocks write back into it. */
	issueLinks?: Record<string, { issueId: string; source: IssueSource; linkedAt: number }[]>;
	/** The keys each session names, which `refresh_issues` links. */
	issueKeys?: Record<string, { key: string; source: IssueSource }[]>;
	/** What `search_issues` and `refresh_issues` answer instead of `connected`. */
	issueSearch?: Pick<IssueAnswer, 'state' | 'message'>;
	issueRefresh?: Pick<IssueAnswer, 'state' | 'message'>;
	/** PRs (or GitLab MRs) per checkout path (F33). No entry → `noForge`. An
	 *  answer without `forge` is GitHub's, and a PR without `mergeStatus` has
	 *  none. */
	pullRequests?: Record<
		string,
		Omit<PullRequests, 'forge' | 'repositories' | 'pullRequests' | 'stacks'> & {
			forge?: PullRequests['forge'];
			repositories?: string[];
			pullRequests: FixturePullRequest[];
		}
	>;
	/** Every PR a forge can describe by its URL (F33): what a link shows, and what
	 *  one by hand must find. A link to any other is `missing`. */
	forgePullRequests?: FixturePullRequest[];
	/** The stacks a forge knows: the URLs of `forgePullRequests`, top first. */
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
	gitGraphs?: Record<string, GitGraph>;
	gitCommits?: Record<string, GitCommitDetail>;
	/** Version to report as downloaded and staged, for the F14 update badge. */
	updateReady?: string;
	/** Make the update check fail (F14's failure toast); `version` set means the
	 *  update was found and its install failed. */
	updateFails?: { message: string; version?: string };
	/** A check you ask for finds this version, downloads it for `downloadMs`
	 *  and stages it: the whole path the footer walks, for the guide's pictures. */
	updateFound?: { version: string; checkMs?: number; downloadMs?: number };
	/** Path the folder picker returns for "Add project" (F1). Omit to have the
	 *  picker behave as if it were cancelled — a native dialog can't be driven
	 *  from a test, so this is the only way through that flow. */
	folderPick?: string;
	filePick?: string[];
	/** The `settings` table (F11). `set_setting` writes back into it, so a spec
	 *  can Save and then assert on what the next read returns. */
	settings?: Partial<Record<SettingKey, string>>;
	/** What the three-tier probe finds when nothing is overridden. Omit for a
	 *  machine with no `claude` on it, which is the browser-only default. */
	claudeCli?: ClaudeCliStatus;
	/** The same for `codex` (F30). Omit for the single-agent UI. */
	codexCli?: ClaudeCliStatus;
	/** What the update check answers for each agent, beside the probe's status (F30).
	 *  Omit for an install with no feed to ask. */
	agentUpdates?: Partial<Record<AgentId, MockAgentUpdate>>;
	/** What `install_agent` and `update_agent` reject with: it never started. */
	installFails?: { kind: string; message: string };
	/** `install_agent` and `update_agent` never answer. */
	installHangs?: boolean;
	/** `update_agent` finds a background server that no check has seen yet. */
	newServer?: boolean;
	/** What `terminal_kill` rejects with: the PTY has already gone. */
	killFails?: { kind: string; message: string };
	/** Paths that are a working `claude`, mapped to the version they report.
	 *  Anything not listed validates as not installed — which is how a spec
	 *  reaches the override field's inline error. */
	claudeBinaries?: Record<string, string | null>;
	/** The same for `codex` (F30). */
	codexBinaries?: Record<string, string | null>;
	/** What the `sops` probe finds (F27). Omit for a machine with no `sops` on
	 *  it — the browser-only default, and the state the disabled Decrypt
	 *  control exists for. */
	sopsStatus?: SopsStatus;
	/** Plaintext keyed by absolute path, for `sops_decrypt` (F27). A path that
	 *  is not listed rejects, which is how a spec reaches the failure banner. */
	sopsPlaintext?: Record<string, string>;
	/** Make sending a desktop notification reject with this message (F31), as a
	 *  request the bridge or the capability refused does. Delivery itself never
	 *  rejects: see `sendDesktopNotification`. */
	notifyFails?: string;
}

declare global {
	interface Window {
		__FACTORAI_TEST__?: TestFixture;
		/** Fire a Rust→JS event at the renderer (see `mockListen` in lib/tauri.ts).
		 *  Present once a fixture is installed and something has subscribed. */
		__FACTORAI_EMIT__?: (event: string, payload: unknown) => void;
		/** Mocked command calls in order — see `mockInvoke` in lib/tauri.ts. Lets
		 *  a test assert on the arguments the renderer sent. */
		__FACTORAI_TEST_CALLS__?: Array<{ name: string; args?: Record<string, unknown> }>;
	}
}

/** Open the file panel and return its footer, where the updater and the zoom
 *  controls are (specs/05-features.md F14, F15). The panel starts closed. */
export async function openPanelFooter(page: Page): Promise<Locator> {
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	const footer = page.getByTestId('panel-footer');
	await expect(footer).toBeVisible();
	return footer;
}

/**
 * Install `window.__FACTORAI_TEST__` before the renderer boots. Call
 * before `page.goto(...)`.
 */
export async function installMockBridge(page: Page, fixture: TestFixture): Promise<void> {
	watchForRendererTrouble(page);
	await serveMediaFixtures(page);
	await page.addInitScript((fx) => {
		(window as unknown as { __FACTORAI_TEST__: typeof fx }).__FACTORAI_TEST__ = fx;
	}, fixture);
}

/** Where the smoke lane serves media from. In the app the URL comes from the
 *  media server (ADR-0057); a fixture mints its own, and this is the prefix
 *  `serveMediaFixtures` answers on. */
const MEDIA_PREFIX = '/__media/';

/** Binary fixtures live in `tests/fixtures/`, one level up — the home for data
 *  any test lane needs, not just this one, and it keeps the directory from
 *  colliding with this file's own name.
 *
 *  `__dirname` rather than `import.meta.url`: the repo is CJS, and Playwright's
 *  transform leaves the latter as an `exports` reference that throws before a
 *  single test runs. */
const MEDIA_DIR = join(__dirname, '..', 'fixtures', 'media');

/** Enough to serve what `fixtures/media/` holds. The real protocol sniffs; this
 *  only has to name the files committed beside it. */
const MEDIA_TYPES: Record<string, string> = {
	'.mp4': 'video/mp4',
	'.webm': 'video/webm',
	'.mp3': 'audio/mpeg',
};

/**
 * Serve the committed media fixtures to the `<video>` / `<audio>` element
 * (F7, ADR-0057).
 *
 * **A route intercept rather than a file the dev server hosts.** `public/` is
 * copied verbatim into the shipped `.app` and `.AppImage`, so a fixture placed
 * there would ride into the release; a Vite middleware would put test-only
 * plumbing in the renderer's build config and create a URL that exists in dev
 * and 404s in the shipped app. This is neither — it lives in the test lane.
 *
 * **It answers ranges**, because Chromium's media element asks for them and a
 * flat `200` makes it give up on a file it could otherwise play. That is the
 * same `206` / `Content-Range` contract the media server implements for the
 * real thing, which is what keeps the fixture honest about the shape of what it
 * stands in for.
 *
 * A path the directory does not have is fulfilled as a 404, which is how a spec
 * reaches the element's error card without committing a deliberately broken
 * file.
 */
async function serveMediaFixtures(page: Page): Promise<void> {
	await page.route(`**${MEDIA_PREFIX}*`, async (route) => {
		const path = new URL(route.request().url()).pathname;
		const asked = decodeURIComponent(path.slice(path.indexOf(MEDIA_PREFIX) + MEDIA_PREFIX.length));
		// The basename only, and only from the fixture directory: the renderer
		// hands us whatever absolute path a fixture declared, and nothing in a
		// test should be able to turn that into a read anywhere on this machine.
		const file = join(MEDIA_DIR, basename(asked));
		let body: Buffer;
		try {
			body = await readFile(file);
		} catch {
			await route.fulfill({ status: 404, body: '' });
			return;
		}

		const contentType = MEDIA_TYPES[extname(asked).toLowerCase()] ?? 'application/octet-stream';
		const range = /^bytes=(\d*)-(\d*)$/.exec(route.request().headers().range ?? '');
		if (!range) {
			await route.fulfill({
				status: 200,
				headers: { 'content-type': contentType, 'accept-ranges': 'bytes' },
				body,
			});
			return;
		}

		const start = range[1] ? Number(range[1]) : 0;
		const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
		await route.fulfill({
			status: 206,
			headers: {
				'content-type': contentType,
				'accept-ranges': 'bytes',
				'content-range': `bytes ${start}-${end}/${body.length}`,
			},
			body: body.subarray(start, end + 1),
		});
	});
}

/**
 * Print anything the renderer says about its own failure, tagged with the page's
 * url, as it happens.
 *
 * Every spec goes through `installMockBridge` before it navigates, which is why
 * this lives here rather than in a fixture each spec would have to import.
 *
 * The failure it exists for looks like nothing at all: a locator that never
 * resolves, thirty seconds of waiting, and a call log that says only
 * `waiting for getByRole(...)`. Whether the shell threw while mounting, a chunk
 * failed to load, or the page simply never got there is invisible from the test
 * side — Playwright reports the symptom and the cause stays in the browser. A
 * `pageerror` or a failed document request is the one line that separates those
 * cases, and it costs nothing to print on every run.
 */
function watchForRendererTrouble(page: Page): void {
	const where = () => page.url() || '(no url yet)';
	page.on('pageerror', (err) => {
		console.error(`[renderer] uncaught at ${where()}: ${err.message}`);
	});
	page.on('crash', () => {
		console.error(`[renderer] the page crashed at ${where()}`);
	});
	page.on('requestfailed', (req) => {
		// Only the ones that can leave the app half-mounted. An image or a font
		// the mock never serves is not news.
		if (req.resourceType() !== 'document' && req.resourceType() !== 'script') return;
		console.error(
			`[renderer] ${req.resourceType()} request failed: ${req.url()} — ${
				req.failure()?.errorText ?? 'no reason given'
			}`,
		);
	});
}

/**
 * Project ids the specs route by.
 *
 * Exported rather than spelled out at each call site: since ADR-0011 an id is a
 * uuid the backend mints, so a spec cannot derive one from a path any more —
 * and the ones that tried were the ones that broke when identity changed.
 * Uuid-shaped on purpose, so a fixture never teaches the old model.
 */
export const FOO_ID = 'p0000001-0000-4000-8000-000000000001';
export const ZULU_ID = 'p0000002-0000-4000-8000-000000000002';
export const ALPHA_ID = 'p0000003-0000-4000-8000-000000000003';

export function chatRow(key: string, kind: ChatRow['kind'], text: string): ChatRow {
	return {
		key,
		kind,
		text,
		timestamp: '2026-12-22T12:15:00Z',
		name: null,
		callId: null,
		failed: false,
		truncated: false,
	};
}

/** One routine in `FOO`, with the fields a spec cares about overridable (F22). */
export function routineFixture(over: Partial<Routine> = {}): Routine {
	return {
		id: 'routine-0000-4000-8000-000000000001',
		projectId: FOO_ID,
		name: 'Nightly triage',
		cron: '0 2 * * *',
		prompt: 'Triage anything that failed overnight.',
		enabled: true,
		catchupHours: null,
		openTab: null,
		lastFireAt: null,
		lastRunAt: null,
		lastSessionId: null,
		lastSkippedAt: null,
		lastError: null,
		createdAt: Date.now() - 86_400_000,
		createdBySessionId: null,
		lastModifiedBySessionId: null,
		nextRunAt: null,
		...over,
	};
}

/** A second project, `zulu`, for specs that need two (F22's global page). */
export function zuluProject(): Project {
	return {
		id: ZULU_ID,
		realPath: '/home/alice/code/zulu',
		displayName: 'zulu',
		lastSessionAt: Date.now() - 5 * 3_600_000,
		sessionCount: 1,
		sortOrder: 1,
		missing: false,
		profileId: null,
		profileName: null,
		tracker: null,
		agent: 'claude',
	};
}

/** A session a routine started (F22) — or, with `routine` null, one whose
 *  routine has since been deleted. A factory for `routineFixture`'s reason. */
export function routineRunFixture(
	id: string,
	projectId: string,
	routine: { id: string; name: string } | null,
	startedAt: number,
	title = '',
): SessionSummary {
	return {
		id,
		projectId,
		title,
		createdAt: startedAt,
		updatedAt: startedAt,
		turnCount: 3,
		cwd: null,
		subagentOf: null,
		worktree: null,
		lastCwd: null,
		touchedPaths: [],
		routineId: routine?.id ?? null,
		routineName: routine?.name ?? null,
		routineStartedAt: startedAt,
		pinned: false,
		profileName: 'Default',
		agent: 'claude',
	};
}

/** Small fixture factory for the common "one project, one session" shape. */
export function fixtureOneProjectOneSession(): TestFixture {
	const project: Project = {
		id: FOO_ID,
		realPath: '/home/alice/code/foo',
		displayName: 'foo',
		lastSessionAt: Date.now() - 60_000,
		sessionCount: 1,
		sortOrder: 0,
		missing: false,
		// No assignment: the project runs under the default profile, which is what
		// every install starts as (F25 slice 3).
		profileId: null,
		profileName: null,
		tracker: null,
		agent: 'claude',
	};
	const session: SessionSummary = {
		id: 'session-uuid-001',
		projectId: project.id,
		title: 'Refactor the auth middleware',
		createdAt: Date.now() - 3_600_000,
		updatedAt: Date.now() - 60_000,
		turnCount: 42,
		cwd: project.realPath,
		subagentOf: null,
		worktree: null,
		lastCwd: null,
		touchedPaths: [],
		routineId: null,
		routineName: null,
		routineStartedAt: null,
		pinned: false,
		profileName: 'Default',
		agent: 'claude',
	};
	return {
		projects: [project],
		sessionsByProject: { [project.id]: [session] },
		sessionPages: {
			[session.id]: {
				id: session.id,
				events: [],
				offset: 0,
				limit: 100,
				total: 42,
			},
		},
	};
}

/**
 * One project with **two** sessions, for the footer's scope claims (F23,
 * ADR-0032).
 *
 * The chips belong to the project, so what needs two sessions is every
 * assertion about a chip surviving a gesture aimed at one of them: opened under
 * the first, still there under the second, and still there after the first is
 * closed.
 */
export function fixtureTwoSessionsOneProject(): TestFixture {
	const base = fixtureOneProjectOneSession();
	const project = base.projects?.[0];
	if (!project) throw new Error('base fixture has no project');
	const first = base.sessionsByProject?.[project.id]?.[0];
	if (!first) throw new Error('base fixture has no session');

	const second: SessionSummary = {
		...first,
		id: 'session-uuid-002',
		title: 'Wire the settings modal',
		updatedAt: Date.now() - 120_000,
	};

	return {
		...base,
		projects: [{ ...project, sessionCount: 2 }],
		sessionsByProject: { [project.id]: [first, second] },
		sessionPages: {
			...base.sessionPages,
			[second.id]: { id: second.id, events: [], offset: 0, limit: 100, total: 3 },
		},
	};
}

/**
 * One project whose repository has a second checkout, and a session working in
 * it (F21).
 *
 * The worktree is a **sibling** of the project folder rather than nested inside
 * it, because that is where real ones live — and because a nested one would let a
 * containment bug pass.
 */
export function fixtureSessionInAWorktree(): TestFixture {
	const base = fixtureOneProjectOneSession();
	const project = base.projects?.[0];
	if (!project) throw new Error('base fixture has no project');
	const main = base.sessionsByProject?.[project.id]?.[0];
	if (!main) throw new Error('base fixture has no session');

	const worktreePath = '/home/alice/code/worktrees/feature-x';
	// A rolled-up session: Claude ran it in the worktree, so its cwd is not the
	// project folder, and `worktree` is what the agent signalled.
	const inWorktree: SessionSummary = {
		id: 'session-uuid-002',
		projectId: project.id,
		title: 'Add the worktree switcher',
		createdAt: Date.now() - 600_000,
		updatedAt: Date.now() - 30_000,
		turnCount: 7,
		cwd: worktreePath,
		subagentOf: null,
		worktree: worktreePath,
	};

	return {
		...base,
		sessionsByProject: { [project.id]: [inWorktree, main] },
		sessionPages: {
			...base.sessionPages,
			[inWorktree.id]: { id: inWorktree.id, events: [], offset: 0, limit: 100, total: 7 },
		},
		// The branch badge lives beside the worktree mark, so the spec that asserts
		// "two facts, not one" needs a repository for the project.
		gitStatuses: {
			[project.realPath]: {
				repoRoot: project.realPath,
				branch: 'main',
				head: 'a'.repeat(40),
				changes: [],
				total: 0,
				truncated: false,
			},
			[worktreePath]: {
				repoRoot: project.realPath,
				branch: 'feature-x',
				head: 'b'.repeat(40),
				changes: [],
				total: 0,
				truncated: false,
			},
		},
		gitWorktrees: {
			[project.realPath]: [
				{
					path: project.realPath,
					name: null,
					branch: 'main',
					head: 'a'.repeat(40),
					isMain: true,
					locked: false,
					prunable: false,
					exists: true,
				},
				{
					path: worktreePath,
					// git's own worktree name — the leaf directory. Deliberately the
					// same as the branch here so the "both marks agree" spec is not
					// accidentally satisfied by the branch: `checkoutLabel` reads
					// `name`, and the branch badge reads `branch`.
					name: 'feature-x',
					branch: 'feature-x',
					head: 'b'.repeat(40),
					isMain: false,
					locked: false,
					prunable: false,
					exists: true,
				},
			],
		},
		// The tree the panel must root on once it follows the session.
		dirListings: {
			...base.dirListings,
			[worktreePath]: {
				entries: [
					{
						name: 'switcher.ts',
						path: `${worktreePath}/switcher.ts`,
						isDir: false,
						isSymlink: false,
						symlinkOutsideRoot: false,
						size: 120,
						modifiedAt: Date.now(),
						ignored: false,
					},
				],
				total: 1,
				truncated: false,
			},
		},
	};
}

/**
 * The shape F21 actually failed in (found 2026-08-21, in a real session).
 *
 * The agent was asked to open a worktree. It created one, moved into it, and
 * **never signalled**: no `setWorktree`, no `openFile` in the worktree. So
 * `worktree` is null and the only trace is that the session's *last* cwd is the
 * worktree while its first is still the project.
 */
export function fixtureAgentMovedWithoutSaying(): TestFixture {
	const base = fixtureSessionInAWorktree();
	const project = base.projects?.[0];
	if (!project) throw new Error('base fixture has no project');
	const sessions = base.sessionsByProject?.[project.id];
	if (!sessions) throw new Error('base fixture has no sessions');

	return {
		...base,
		sessionsByProject: {
			[project.id]: sessions.map((session) =>
				session.id === 'session-uuid-002'
					? {
							...session,
							// Nothing was ever recorded, because nothing was ever said.
							worktree: null,
							// It *started* in the project — this is the field the fallback
							// used to read, and why the panel stayed on main.
							cwd: project.realPath,
							lastCwd: '/home/alice/code/worktrees/feature-x',
							touchedPaths: [],
							routineId: null,
							routineName: null,
							routineStartedAt: null,
						}
					: session,
			),
		},
	};
}

/**
 * The shape F21 failed in a second time, and the noise it failed in a third time
 * with (2026-08-24, twice, in the same user's sessions).
 *
 * The agent created a worktree and then drove it entirely through
 * `git -C ../worktree …` and absolute paths. Its own cwd never moved, so both
 * cwds still name the project — correctly — and there is nothing to follow but
 * the paths its tools named.
 *
 * **The list ends on noise on purpose.** The harvest behind it reads shell
 * command lines, so most of what it collects belongs to no checkout at all; the
 * resolution has to read back past that to the most recent path that does, and a
 * fixture whose last entry is the answer would not notice if it stopped.
 */
export function fixtureAgentWorkedByAbsolutePath(): TestFixture {
	const base = fixtureSessionInAWorktree();
	const project = base.projects?.[0];
	if (!project) throw new Error('base fixture has no project');
	const sessions = base.sessionsByProject?.[project.id];
	if (!sessions) throw new Error('base fixture has no sessions');

	return {
		...base,
		sessionsByProject: {
			[project.id]: sessions.map((session) =>
				session.id === 'session-uuid-002'
					? {
							...session,
							worktree: null,
							// Where it started *and* where it still is. Neither says
							// anything, and both are right.
							cwd: project.realPath,
							lastCwd: project.realPath,
							touchedPaths: ['/home/alice/code/worktrees/feature-x/src/switcher.ts', '/dev/null'],
							routineId: null,
							routineName: null,
							routineStartedAt: null,
						}
					: session,
			),
		},
	};
}

/**
 * A repository whose second checkout is on no branch at all (F21).
 *
 * The state the header used to say nothing about: a detached `HEAD` gave the
 * branch badge nothing to print, so beside a checkout mark that was present the
 * gap read as "this app has no idea", not as "there is no branch".
 */
export function fixtureDetachedCheckout(): TestFixture {
	const base = fixtureSessionInAWorktree();
	const project = base.projects?.[0];
	if (!project) throw new Error('base fixture has no project');
	const worktreePath = '/home/alice/code/worktrees/feature-x';
	const head = 'c'.repeat(40);

	return {
		...base,
		gitStatuses: {
			...base.gitStatuses,
			[worktreePath]: {
				repoRoot: project.realPath,
				branch: null,
				head,
				changes: [],
				total: 0,
				truncated: false,
			},
		},
		gitWorktrees: {
			[project.realPath]: (base.gitWorktrees?.[project.realPath] ?? []).map((w) =>
				w.path === worktreePath ? { ...w, branch: null, head } : w,
			),
		},
	};
}

/** A parent session plus two nested sub-agents — the F2 nesting shape, with
 *  the project's count covering only the parent (sub-agents don't count). */
export function fixtureWithSubagents(): TestFixture {
	const base = fixtureOneProjectOneSession();
	const project = base.projects?.[0];
	if (!project) throw new Error('base fixture has no project');
	const parent = base.sessionsByProject?.[project.id]?.[0];
	if (!parent) throw new Error('base fixture has no session');

	const agent = (id: string, title: string, ageMs: number): SessionSummary => ({
		id,
		projectId: project.id,
		title,
		createdAt: Date.now() - ageMs,
		updatedAt: Date.now() - ageMs,
		turnCount: 12,
		cwd: project.realPath,
		subagentOf: parent.id,
		worktree: null,
		lastCwd: null,
		touchedPaths: [],
		routineId: null,
		routineName: null,
		routineStartedAt: null,
		pinned: false,
	});

	const agents = [
		agent('agent-1111', 'Explore the sidebar component', 50_000),
		agent('agent-2222', 'Design the hide-project plan', 40_000),
	];

	return {
		...base,
		sessionsByProject: { [project.id]: [parent, ...agents] },
		sessionPages: {
			...base.sessionPages,
			// The tail page the read-only view fetches on open.
			'agent-1111': {
				id: 'agent-1111',
				events: [
					{
						type: 'user',
						uuid: 'u1',
						timestamp: '2026-08-15T19:02:00.000Z',
						sessionId: 'agent-1111',
						message: { role: 'user', content: 'Explore the repo, search breadth medium' },
					},
					{
						type: 'assistant',
						uuid: 'a1',
						timestamp: '2026-08-15T19:03:00.000Z',
						sessionId: 'agent-1111',
						message: {
							role: 'assistant',
							content: [
								{ type: 'text', text: 'Found the sidebar at components/layout/Sidebar.tsx' },
							],
						},
					},
				],
				offset: 0,
				limit: 100,
				total: 2,
			},
		},
	};
}

function entry(path: string, name: string, over: Partial<DirEntry> = {}): DirEntry {
	return {
		name,
		path: `${path}/${name}`,
		isDir: false,
		isSymlink: false,
		symlinkOutsideRoot: false,
		size: 128,
		modifiedAt: null,
		ignored: false,
		...over,
	};
}

function listing(entries: DirEntry[], over: Partial<DirListing> = {}): DirListing {
	return { entries, total: entries.length, truncated: false, ...over };
}

/** A real 1×1 transparent PNG — actual bytes, so the `<img>` genuinely decodes
 *  and `naturalWidth` reports something rather than the load handler never
 *  firing. */
const ONE_PIXEL_PNG =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function image(path: string, over: Partial<ImageContents> = {}): ImageContents {
	return { path, mime: 'image/png', base64: ONE_PIXEL_PNG, size: 70, ...over };
}

/**
 * A real two-page PDF — 850 bytes, with a correct xref table, two Helvetica
 * pages reading "Page one" and "Page two".
 *
 * Genuine bytes rather than a stub for the same reason `ONE_PIXEL_PNG` is:
 * pdf.js actually parses this in a worker, and a fixture it rejects would test
 * the error path while claiming to test rendering. Two pages, not one, so the
 * page counter has something to count.
 */
const TWO_PAGE_PDF =
	'JVBERi0xLjQKJeLjz9MKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIg' +
	'Pj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUiA0IDAgUl0g' +
	'L0NvdW50IDIgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAg' +
	'UiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMgNSAwIFIgL1Jlc291cmNlcyA8' +
	'PCAvRm9udCA8PCAvRjEgNyAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL1R5cGUg' +
	'L1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMg' +
	'NiAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNyAwIFIgPj4gPj4gPj4KZW5kb2Jq' +
	'CjUgMCBvYmoKPDwgL0xlbmd0aCAzOSA+PgpzdHJlYW0KQlQgL0YxIDI0IFRmIDMwIDEwMCBU' +
	'ZCAoUGFnZSBvbmUpIFRqIEVUCmVuZHN0cmVhbQplbmRvYmoKNiAwIG9iago8PCAvTGVuZ3Ro' +
	'IDM5ID4+CnN0cmVhbQpCVCAvRjEgMjQgVGYgMzAgMTAwIFRkIChQYWdlIHR3bykgVGogRVQK' +
	'ZW5kc3RyZWFtCmVuZG9iago3IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBl' +
	'MSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDgKMDAwMDAwMDAwMCA2' +
	'NTUzNSBmIAowMDAwMDAwMDE1IDAwMDAwIG4gCjAwMDAwMDAwNjQgMDAwMDAgbiAKMDAwMDAw' +
	'MDEyNyAwMDAwMCBuIAowMDAwMDAwMjUzIDAwMDAwIG4gCjAwMDAwMDAzNzkgMDAwMDAgbiAK' +
	'MDAwMDAwMDQ2OCAwMDAwMCBuIAowMDAwMDAwNTU3IDAwMDAwIG4gCnRyYWlsZXIKPDwgL1Np' +
	'emUgOCAvUm9vdCAxIDAgUiA+PgpzdGFydHhyZWYKNjI3CiUlRU9GCg==';

/**
 * A real RC4-encrypted one-page PDF whose user password is `letmein`.
 *
 * Genuine encryption, not a flag: pdf.js decides this is locked by failing to
 * derive a key, so a fixture that merely claimed to be encrypted would never
 * reach the unlock path at all. One page, reading "Secret page" once open.
 */
const LOCKED_PDF =
	'JVBERi0xLjQKJeLjz9MKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIg' +
	'Pj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50' +
	'IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVk' +
	'aWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMgNSAwIFIgL1Jlc291cmNlcyA8PCAvRm9u' +
	'dCA8PCAvRjEgNCAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL1R5cGUgL0ZvbnQg' +
	'L1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iago1IDAgb2Jq' +
	'Cjw8IC9MZW5ndGggNDIgPj4Kc3RyZWFtClSvYyRzgd/ZKApEOzX0LNmbU/23GbCYhm/jGv0b' +
	'ERuz4rvEgqEsUWBZGQplbmRzdHJlYW0KZW5kb2JqCjYgMCBvYmoKPDwgL0ZpbHRlciAvU3Rh' +
	'bmRhcmQgL1YgMSAvUiAyIC9PIDw4MTcxOTZjOGM0MTM2MzlmNjM4YmQ1NDA5ZDI2ZWE4ODhj' +
	'NDkwNThmNmEzM2Q2NDBjNTlmMGI0YTQyZTUyNDlkPiAvVSA8YmU1MThlOTAxZTQ3ZjVkNDRh' +
	'ZGI2MzM2ZjIxZGJmZmZkNGU2ODg2ZTJkYmZhMmNhZmM4MGViNGM4NjQwMjY0NT4gL1AgLTEg' +
	'Pj4KZW5kb2JqCnhyZWYKMCA3CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAxNSAwMDAw' +
	'MCBuIAowMDAwMDAwMDY0IDAwMDAwIG4gCjAwMDAwMDAxMjEgMDAwMDAgbiAKMDAwMDAwMDI0' +
	'NyAwMDAwMCBuIAowMDAwMDAwMzE3IDAwMDAwIG4gCjAwMDAwMDA0MDkgMDAwMDAgbiAKdHJh' +
	'aWxlcgo8PCAvU2l6ZSA3IC9Sb290IDEgMCBSIC9FbmNyeXB0IDYgMCBSIC9JRCBbPDAwMDEw' +
	'MjAzMDQwNTA2MDcwODA5MGEwYjBjMGQwZTBmPiA8MDAwMTAyMDMwNDA1MDYwNzA4MDkwYTBi' +
	'MGMwZDBlMGY+XSA+PgpzdGFydHhyZWYKNjA0CiUlRU9GCg==';

/** One media probe. No bytes, because `probe_media` carries none — the file the
 *  element fetches is whatever `serveMediaFixtures` finds under the same
 *  basename in `fixtures/media/`. `path` is the canonical one the renderer must
 *  ask for (ADR-0057); in a fixture it is simply the path itself. */
function media(path: string, kind: MediaProbe['kind'], mime: string, size: number): MediaProbe {
	// In the app this is a loopback URL the media server minted; here it is a
	// path `serveMediaFixtures` answers, which is the same contract from the
	// renderer's side — it fetches whatever the probe hands it.
	return { path, url: `${MEDIA_PREFIX}${encodeURIComponent(basename(path))}`, kind, mime, size };
}

function pdf(path: string, over: Partial<PdfContents> = {}): PdfContents {
	return { path, base64: TWO_PAGE_PDF, size: 850, ...over };
}

function contents(path: string, text: string, over: Partial<FileContents> = {}): FileContents {
	return {
		path,
		contents: text,
		size: text.length,
		isBinary: false,
		truncated: false,
		// Mirrors Rust's `lines().count()`: a trailing newline ends the last line
		// rather than starting an empty one.
		lineCount: text ? text.replace(/\n$/, '').split('\n').length : 0,
		// Fixtures are text somebody typed into this file, so it decoded (F26).
		lossy: false,
		// Encrypted is the exception, not the default: a fixture that wants
		// ciphertext says so, the way the Rust detector would (F27).
		sopsEncrypted: false,
		...over,
	};
}

/**
 * Base shape plus a two-level file tree under the project root, including the
 * awkward cases: a symlink out of the project (not expandable) and a truncated
 * directory (the "N more entries" row).
 *
 * Also carries `files` for the F7 viewer: a readable source file, a binary, an
 * oversized one, and `main.py`, which is deliberately **absent** from `files`
 * so read_file rejects it the way a deleted file would.
 *
 * And `images`: `logo.png` is a real PNG, while `broken.png` looks like one by
 * name and is absent here — which is how the viewer's "the extension lied"
 * fallback is reached, since routing is by extension but the verdict is the
 * backend's.
 */
export function fixtureWithFileTree(): TestFixture {
	const base = fixtureOneProjectOneSession();
	const root = base.projects?.[0]?.realPath ?? '';
	const apps = `${root}/apps`;

	return {
		...base,
		dirListings: {
			[root]: listing([
				entry(root, 'apps', { isDir: true }),
				entry(root, 'vendor', { isDir: true, isSymlink: true, symlinkOutsideRoot: true }),
				entry(root, 'Cargo.toml'),
				entry(root, 'README.md'),
				// `.jsonc`, not `.json`, so it covers both halves at once: JSON is
				// the one language `basic-languages` omits, and the two dialect
				// extensions are ours rather than Monaco's.
				entry(root, 'knip.jsonc'),
				entry(root, 'logo.png'),
				entry(root, 'mark.svg'),
				entry(root, 'broken.png'),
				entry(root, 'spec.pdf'),
				entry(root, 'locked.pdf'),
				entry(root, 'clip.mp4'),
				entry(root, 'clip.webm'),
				entry(root, 'song.mp3'),
				// Declared in the tree and *not* in `media` below, the way
				// `broken.png` is left out of `images`: the probe rejects it and
				// the binary card is what the reader gets.
				entry(root, 'notreally.mp4'),
				// Probed fine and served as a 404 by `serveMediaFixtures`, because
				// no such file sits in `fixtures/media/` — which is the element's
				// own error card, reached without committing a broken file.
				entry(root, 'vanished.mp4'),
				entry(root, 'data.bin'),
				entry(root, 'huge.log'),
				entry(root, 'main.py'),
				entry(root, 'secrets.yaml'),
			]),
			// 2 of 12 — exercises the truncation row.
			[apps]: listing([entry(apps, 'desktop', { isDir: true }), entry(apps, 'index.ts')], {
				total: 12,
				truncated: true,
			}),
		},
		files: {
			[`${root}/Cargo.toml`]: contents(
				`${root}/Cargo.toml`,
				'[package]\nname = "foo"\nversion = "0.1.0"\n',
			),
			[`${root}/README.md`]: contents(
				`${root}/README.md`,
				[
					// Frontmatter, which is lifted out of the document and laid out as
					// fields (F7). One field per shape the panel distinguishes: a
					// scalar, a list, a null, a nested map and a URL.
					'---',
					'title: foo',
					'reviewers: ["Noé Pion", "Laurent Anadon"]',
					'notion_source: null',
					'links:',
					'  issue: https://example.com/ENG-3150',
					'---',
					'',
					'# foo',
					'',
					'A test project. See [the guide](docs/guide.md) or',
					'[the website](https://example.com).',
					'',
					// One image per branch of the resolver: a raster read through
					// read_image, an SVG read through read_file, and one whose file is
					// absent, where the alt text stands in for it.
					'![the logo](logo.png)',
					'',
					'![the mark](./mark.svg)',
					'',
					'![a gap](img/gone.png)',
					'',
					'| Package | Purpose |',
					'| --- | --- |',
					'| `foo-core` | Shared helpers |',
					'',
					// One fence per branch of the `pre` override: a diagram, a
					// diagram mermaid cannot parse, and a fence that is just code.
					'```mermaid',
					'graph TD',
					'  Session --> Terminal',
					'```',
					'',
					'```mermaid',
					'notadiagram TD',
					'  nothing mermaid knows how to draw',
					'```',
					'',
					'```ts',
					'const answer = 42;',
					'```',
					'',
				].join('\n'),
			),
			[`${root}/docs/guide.md`]: contents(`${root}/docs/guide.md`, '# Guide\n\nDeeper docs.\n'),
			[`${root}/knip.jsonc`]: contents(
				`${root}/knip.jsonc`,
				'{\n\t// a comment, which strict JSON would not allow\n\t"entry": ["src/main.tsx"]\n}\n',
			),
			// Text, not bytes — so it reaches the viewer through read_file like any
			// source file, and gets markdown's rendered/source treatment. The
			// non-ASCII label is deliberate: it is what rules out `btoa`.
			[`${root}/mark.svg`]: contents(
				`${root}/mark.svg`,
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">\n<title>café</title>\n<circle cx="10" cy="10" r="9" fill="currentColor"/>\n</svg>\n',
			),
			// Not an image by name, so it goes through read_file and is the case
			// the binary card was built for.
			[`${root}/data.bin`]: contents(`${root}/data.bin`, '', {
				isBinary: true,
				size: 20_480,
				lineCount: 0,
			}),
			// Came back cut at the backend's cap; the footer should offer "Show
			// anyway", and the uncapped re-read resolves it (see mockInvoke).
			[`${root}/huge.log`]: contents(`${root}/huge.log`, 'x'.repeat(64), {
				size: 12_582_912,
				truncated: true,
			}),
			// A SOPS-encrypted file (F27). Ciphertext trimmed to the shape the
			// backend's detector answers on — the renderer never parses it, it
			// only renders what `sopsEncrypted` says about it.
			[`${root}/secrets.yaml`]: contents(
				`${root}/secrets.yaml`,
				[
					'api_key: ENC[AES256_GCM,data:C5LpI9JZ,iv:xEumiTGq,tag:kJrpIPlM,type:str]',
					'sops:',
					'    age:',
					'        - recipient: age183pmep5vqgx4ld244frt0eaulz8kct2stjj9hau42njhwc44makqlsumed',
					'    mac: ENC[AES256_GCM,data:k5c7moHO,iv:Vue/bB8a,tag:pk07Gf7q,type:str]',
					'    version: 3.13.1',
					'',
				].join('\n'),
				{ sopsEncrypted: true },
			),
			// A bare filename with an extension, which is the shape `terraform`
			// prints its errors against — and the case F19's grammar allows only
			// because every candidate is verified against disk (item 56).
			[`${root}/main.tf`]: contents(
				`${root}/main.tf`,
				'resource "aws_instance" "web" {\n  ami = "ami-000000"\n}\n',
			),
			// Long enough that `&line=` has somewhere off-screen to land (F19).
			// Deliberately **not** in `dirListings`: it is reached by URL, which is
			// also how a terminal link reaches a file — through `?file=`, not
			// through the tree.
			[`${root}/src/deep.ts`]: contents(
				`${root}/src/deep.ts`,
				`${Array.from({ length: 400 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n')}\n`,
			),
		},
		// `broken.png` is deliberately missing: the mock rejects an unlisted
		// image path exactly as the backend rejects wrong magic bytes.
		images: { [`${root}/logo.png`]: image(`${root}/logo.png`) },
		// `notreally.pdf` is missing for the same reason on the PDF side: routed
		// here by extension, refused by the backend for its magic bytes.
		media: {
			[`${root}/clip.mp4`]: media(`${root}/clip.mp4`, 'video', 'video/mp4', 4932),
			[`${root}/clip.webm`]: media(`${root}/clip.webm`, 'video', 'video/webm', 752),
			[`${root}/song.mp3`]: media(`${root}/song.mp3`, 'audio', 'audio/mpeg', 4407),
			[`${root}/vanished.mp4`]: media(`${root}/vanished.mp4`, 'video', 'video/mp4', 4932),
		},
		pdfs: {
			[`${root}/spec.pdf`]: pdf(`${root}/spec.pdf`),
			[`${root}/locked.pdf`]: pdf(`${root}/locked.pdf`, { base64: LOCKED_PDF, size: 898 }),
		},
	};
}

/**
 * The same tree, on a machine that has a usable `sops` and a key that opens
 * `secrets.yaml` (F27).
 *
 * Its own factory rather than a field on the base: **the default is a machine
 * with no `sops`**, which is what every spec that never mentions SOPS should
 * see, and what the disabled Decrypt control exists for.
 */
export function fixtureFileTreeWithSops(): TestFixture {
	const tree = fixtureWithFileTree();
	const root = tree.projects?.[0]?.realPath ?? '';
	return {
		...tree,
		sopsStatus: {
			usable: true,
			binaryPath: '/opt/homebrew/bin/sops',
			version: '3.13.1',
			tooOld: false,
		},
		sopsPlaintext: {
			[`${root}/secrets.yaml`]: 'api_key: sk-live-abc123\nnested:\n    token: hunter2\n',
		},
	};
}

/** `apps` with a session running in it and a linked worktree inside it (F12). */
export function fixtureFolderInUse(): { fixture: TestFixture; session: string } {
	const fixture = fixtureFileTreeInTwoCheckouts();
	const project = fixture.projects?.[0];
	const session = project && fixture.sessionsByProject?.[project.id]?.[0];
	const linked = project && fixture.gitWorktrees?.[project.realPath]?.[1];
	if (!project || !session || !linked) throw new Error('the fixture has no session or worktree');
	linked.path = `${project.realPath}/apps/wt`;
	fixture.liveTerminals = [
		{
			id: 'pty-1',
			sessionId: session.id,
			projectId: project.id,
			status: 'waiting_input',
			attention: null,
			signal: null,
			promptReady: true,
			lastActivity: 0,
			kind: 'agent',
			clientKey: null,
			cwd: `${project.realPath}/apps`,
			agent: 'claude',
			modes: [],
		},
	];
	return { fixture, session: session.title };
}

/**
 * A tree in **both checkouts**, and a session in each (F7, F21).
 *
 * The strip is per checkout, so what needs two of them is every assertion about
 * a session switch that changes the subject rather than only the route: the
 * carried file belongs to a tree the new checkout does not have, and the pane
 * has to come back to that checkout's own last file instead.
 */
export function fixtureFileTreeInTwoCheckouts(): TestFixture {
	const tree = fixtureWithFileTree();
	const worktree = fixtureSessionInAWorktree();
	const project = tree.projects?.[0];
	if (!project) throw new Error('base fixture has no project');
	const switcher = '/home/alice/code/worktrees/feature-x/switcher.ts';

	return {
		...worktree,
		projects: [{ ...project, sessionCount: 2 }],
		dirListings: { ...tree.dirListings, ...worktree.dirListings },
		files: {
			...tree.files,
			[switcher]: contents(switcher, 'export const switcher = true;\n'),
		},
	};
}

/**
 * A file tree in **two projects**, one session each (F7, ADR-0043).
 *
 * The strip is per checkout and `?file=` rides across a navigation, so the one
 * thing a single project cannot show is what happens when the subject changes
 * outright: the file the last project was reading is in no tree this one has.
 */
export function fixtureFileTreeInTwoProjects(): TestFixture {
	const base = fixtureWithFileTree();
	const foo = base.projects?.[0];
	if (!foo) throw new Error('base fixture has no project');

	const zulu: Project = {
		id: ZULU_ID,
		realPath: '/home/alice/code/zulu',
		displayName: 'zulu',
		lastSessionAt: Date.now() - 30_000,
		sessionCount: 1,
		sortOrder: 1,
		missing: false,
		profileId: null,
		profileName: null,
		tracker: null,
		agent: 'claude',
	};
	const zuluRoot = zulu.realPath;
	const zuluSession: SessionSummary = {
		id: 'zulu-session-001',
		projectId: zulu.id,
		title: 'Port the importer',
		createdAt: Date.now() - 600_000,
		updatedAt: Date.now() - 30_000,
		turnCount: 7,
		cwd: zuluRoot,
		subagentOf: null,
		worktree: null,
		lastCwd: null,
		touchedPaths: [],
		routineId: null,
		routineName: null,
		routineStartedAt: null,
		pinned: false,
	};

	return {
		...base,
		projects: [foo, zulu],
		sessionsByProject: { ...base.sessionsByProject, [zulu.id]: [zuluSession] },
		sessionPages: {
			...base.sessionPages,
			[zuluSession.id]: { id: zuluSession.id, events: [], offset: 0, limit: 100, total: 0 },
		},
		dirListings: {
			...base.dirListings,
			[zuluRoot]: listing([entry(zuluRoot, 'importer.ts'), entry(zuluRoot, 'zulu.toml')]),
		},
		files: {
			...base.files,
			[`${zuluRoot}/importer.ts`]: contents(
				`${zuluRoot}/importer.ts`,
				'export const importer = true;\n',
			),
		},
	};
}

/**
 * The file tree, and **two sessions to switch between** (F7).
 *
 * What a session switch can break is invisible in a project with one session:
 * the viewer is app-level and the file it is showing rides in `?file=`, so a
 * navigation that does not carry the param empties the pane.
 */
export function fixtureFileTreeTwoSessions(): TestFixture {
	const base = fixtureWithFileTree();
	const project = base.projects?.[0];
	if (!project) throw new Error('base fixture has no project');
	const first = base.sessionsByProject?.[project.id]?.[0];
	if (!first) throw new Error('base fixture has no session');

	const second: SessionSummary = {
		...first,
		id: 'session-uuid-002',
		title: 'Wire the settings modal',
		updatedAt: Date.now() - 120_000,
	};

	return {
		...base,
		projects: [{ ...project, sessionCount: 2 }],
		sessionsByProject: { [project.id]: [first, second] },
		sessionPages: {
			...base.sessionPages,
			[second.id]: { id: second.id, events: [], offset: 0, limit: 100, total: 3 },
		},
	};
}

/**
 * A project whose folder has been deleted since it was indexed (F1 + F6).
 *
 * `realPath` is still set — a project is a folder, so it always has one. What
 * `missing` adds is that we know exactly where it was and it isn't there: the
 * row stays openable, since every transcript survives, and only *starting* a
 * session is impossible.
 */
export function fixtureMissingProject(): TestFixture {
	const base = fixtureOneProjectOneSession();
	const project = base.projects?.[0];
	if (!project) throw new Error('base fixture has no project');
	return { ...base, projects: [{ ...project, missing: true }] };
}

/** Same base shape plus a couple of search hits for the /search route. */
export function fixtureWithSearchHits(): TestFixture {
	const base = fixtureOneProjectOneSession();
	const project = base.projects?.[0];
	const projectId = project?.id ?? '';
	const sessionId = base.sessionsByProject?.[projectId]?.[0]?.id ?? '';
	const searchHits: SearchHit[] = [
		{
			sessionId,
			projectId,
			// A hit carries its own project label — the backend JOINs it, so the
			// fixture states it rather than having the view look it up.
			projectName: project?.displayName ?? '',
			projectPath: project?.realPath ?? '',
			title: 'Refactor the auth middleware',
			role: 'user',
			snippet: 'please refactor the auth middleware to use jwt …',
			agent: 'claude',
		},
	];
	return { ...base, searchHits };
}

function change(relPath: string, root: string, over: Partial<GitChange> = {}): GitChange {
	return {
		path: `${root}/${relPath}`,
		relPath,
		group: 'unstaged',
		kind: 'modified',
		oldRelPath: null,
		additions: 3,
		deletions: 1,
		isBinary: false,
		...over,
	};
}

/**
 * Base shape plus a repository mid-edit (F13): one staged file, the same file
 * further modified in the worktree (the partly-staged case that is the reason
 * the index is modelled at all), an untracked addition, a conflicted path, a
 * binary, and a sibling change above the project root.
 */
export function fixtureWithChanges(): TestFixture {
	const base = fixtureWithFileTree();
	const root = base.projects?.[0]?.realPath ?? '';

	const changes: GitChange[] = [
		change('src/auth.ts', root, {
			group: 'conflicted',
			kind: 'conflicted',
			additions: null,
			deletions: null,
		}),
		change('src/index.ts', root, { group: 'staged', additions: 4, deletions: 0 }),
		change('src/index.ts', root, { group: 'unstaged', additions: 2, deletions: 1 }),
		change('src/new-file.ts', root, { kind: 'untracked', additions: 12, deletions: 0 }),
		change('logo.png', root, { isBinary: true, additions: null, deletions: null }),
		change('../packages/types/index.ts', root, { kind: 'modified', additions: 1, deletions: 1 }),
	];

	return {
		...base,
		gitStatuses: {
			[root]: {
				repoRoot: root,
				branch: 'main',
				head: SHA_TIP,
				changes,
				total: changes.length,
				truncated: false,
			},
		},
		files: {
			...base.files,
			// The worktree side of `src/index.ts`, so the unstaged diff has a file
			// on the right rather than the absent side a deletion gets — which is
			// what makes that side editable (F26).
			[`${root}/src/index.ts`]: contents(`${root}/src/index.ts`, 'export const a = 2;\n'),
		},
		gitBlobs: {
			[`index:${root}/src/index.ts`]: contents(`${root}/src/index.ts`, 'export const a = 1;\n'),
			[`head:${root}/src/index.ts`]: contents(`${root}/src/index.ts`, 'export const a = 0;\n'),
			// The same file at two commits, for a `<parent>..<sha>` diff — the one
			// F18 opens from the graph, and the one that is read-only at both ends.
			[`${SHA_TIP}:${root}/src/index.ts`]: contents(
				`${root}/src/index.ts`,
				'export const a = 1;\n',
			),
			[`${SHA_MERGE}:${root}/src/index.ts`]: contents(
				`${root}/src/index.ts`,
				'export const a = 0;\n',
			),
		},
	};
}

/**
 * Two projects, the second holding more sessions than the sidebar shows, for
 * the F1 sort menu and the F2 expandable session list.
 *
 * `zulu` sorts after `alpha` by name but is listed first, which is what
 * `list_projects` does — recency order, not alphabetical.
 */
export function fixtureTwoProjectsManySessions(): TestFixture {
	const zulu: Project = {
		id: ZULU_ID,
		realPath: '/home/alice/code/zulu',
		displayName: 'zulu',
		lastSessionAt: Date.now() - 1_000,
		sessionCount: 12,
		// zulu first by hand, which is also what the old recency default showed.
		sortOrder: 0,
		missing: false,
	};
	const alpha: Project = {
		id: ALPHA_ID,
		realPath: '/home/alice/code/alpha',
		displayName: 'alpha',
		lastSessionAt: Date.now() - 90_000,
		sessionCount: 1,
		sortOrder: 1,
		missing: false,
	};

	// 12 sessions, oldest first on purpose: the sidebar has to reorder them.
	const zuluSessions: SessionSummary[] = Array.from({ length: 12 }, (_, i) => ({
		id: `zulu-session-${String(i).padStart(2, '0')}`,
		projectId: zulu.id,
		title: `Zulu task ${i}`,
		createdAt: Date.now() - 500_000,
		updatedAt: Date.now() - (12 - i) * 60_000,
		turnCount: i + 1,
		cwd: zulu.realPath,
		subagentOf: null,
		worktree: null,
		lastCwd: null,
		touchedPaths: [],
		routineId: null,
		routineName: null,
		routineStartedAt: null,
		pinned: false,
	}));

	return {
		projects: [zulu, alpha],
		sessionsByProject: {
			[zulu.id]: zuluSessions,
			[alpha.id]: [
				{
					id: 'alpha-session-1',
					projectId: alpha.id,
					title: 'Alpha only task',
					createdAt: Date.now() - 900_000,
					updatedAt: Date.now() - 90_000,
					turnCount: 3,
					cwd: alpha.realPath,
					subagentOf: null,
					worktree: null,
					lastCwd: null,
					touchedPaths: [],
					routineId: null,
					routineName: null,
					routineStartedAt: null,
					pinned: false,
				},
			],
		},
	};
}

/**
 * An empty workspace with folders available to import (F1).
 *
 * The point of the shape: `importCandidates` is independent of `projects`,
 * because since ADR-0011 the two come from different places — one is a walk of
 * Claude's store, the other is what you added. One row is already in the
 * workspace and one folder has been deleted, since those are the two states the
 * dialog has to render differently.
 */
export function fixtureImportCandidates(): TestFixture {
	const known: Project = {
		id: 'p0000004-0000-4000-8000-000000000004',
		realPath: '/home/alice/code/known',
		displayName: 'known',
		lastSessionAt: Date.now() - 10_000,
		sessionCount: 4,
		sortOrder: 0,
		missing: false,
	};
	const candidate = (
		realPath: string,
		sessionCount: number,
		extra: Partial<ImportCandidate> = {},
	): ImportCandidate => ({
		agent: 'claude',
		key: `-${realPath.replace(/^\/+/, '').replace(/\//g, '-')}`,
		realPath,
		displayName: realPath.split('/').filter(Boolean).pop() ?? realPath,
		sessionCount,
		lastActivityAt: Date.now() - 3_600_000,
		missing: false,
		alreadyOpen: false,
		...extra,
	});

	return {
		projects: [known],
		importCandidates: [
			candidate('/home/alice/code/known', 4, { alreadyOpen: true }),
			candidate('/home/alice/code/pelican', 17),
			candidate('/home/alice/code/heron', 2),
			// Deleted on disk. Still importable — every transcript survives, and
			// only starting a session in it is impossible.
			candidate('/home/alice/code/vanished', 9, { missing: true }),
		],
	};
}

/** Forty hex characters, so a SHA passes the `?diff=<a>..<b>` URL validation
 *  that guards a hand-edited link. The last two digits identify the commit. */
function sha(n: number): string {
	return `${String(n).padStart(2, '0').repeat(2)}`.padEnd(40, 'abcdef0123456789');
}

export const SHA_TIP = sha(1);
export const SHA_MERGE = sha(2);
export const SHA_SIDE = sha(3);
export const SHA_MAIN = sha(4);
export const SHA_BASE = sha(5);

function ref(name: string, kind: GitRef['kind'], over: Partial<GitRef> = {}): GitRef {
	return { name, kind, isHead: false, upstreamInSync: null, ...over };
}

function commit(
	over: Partial<GitGraphCommit> & Pick<GitGraphCommit, 'sha' | 'subject'>,
): GitGraphCommit {
	return {
		shortSha: over.sha.slice(0, 7),
		authorName: 'Titouan',
		authorTime: 1_760_000_000_000,
		commitTime: 1_760_000_000_000,
		parents: [],
		refs: [],
		lane: 0,
		edges: [],
		...over,
	};
}

/**
 * A history with a merge in it, so the rail has two lanes and something to draw
 * (specs/05-features.md F18).
 *
 * Lanes and edges are spelled out rather than computed: the layout is Rust's job
 * and has its own tests in `services/git.rs`, so what these exercise is the
 * renderer's half — chip folding, the `+N` cut, selection and the detail pane.
 *
 * The tip carries the four-ref case F18 is designed around: HEAD on a branch
 * that is in sync with its upstream, plus a tag. It should fold to
 * `HEAD→main ≡origin` and `v0.3.0` rather than spending four slots.
 */
export function fixtureWithGraph(): TestFixture {
	const base = fixtureWithChanges();
	const root = base.projects?.[0]?.realPath ?? '';

	const commits: GitGraphCommit[] = [
		commit({
			sha: SHA_TIP,
			subject: 'fix: an untagged build says so in its crash report',
			parents: [SHA_MERGE],
			refs: [
				ref('main', 'localBranch', { isHead: true, upstreamInSync: 'origin/main' }),
				ref('origin/main', 'remoteBranch'),
				ref('v0.3.0', 'tag'),
			],
			edges: [{ fromLane: 0, toLane: 0, lane: 0, kind: 'outgoing' }],
		}),
		commit({
			sha: SHA_MERGE,
			subject: 'merge: the side branch',
			parents: [SHA_MAIN, SHA_SIDE],
			edges: [
				{ fromLane: 0, toLane: 0, lane: 0, kind: 'incoming' },
				{ fromLane: 0, toLane: 0, lane: 0, kind: 'outgoing' },
				{ fromLane: 0, toLane: 1, lane: 1, kind: 'outgoing' },
			],
		}),
		commit({
			sha: SHA_MAIN,
			subject: 'docs: log the four items that landed',
			parents: [SHA_BASE],
			edges: [
				{ fromLane: 0, toLane: 0, lane: 0, kind: 'incoming' },
				{ fromLane: 0, toLane: 0, lane: 0, kind: 'outgoing' },
				{ fromLane: 1, toLane: 1, lane: 1, kind: 'through' },
			],
		}),
		commit({
			sha: SHA_SIDE,
			subject: 'feat: work done on the side branch',
			parents: [SHA_BASE],
			lane: 1,
			refs: [ref('side', 'localBranch')],
			edges: [
				{ fromLane: 0, toLane: 0, lane: 0, kind: 'through' },
				{ fromLane: 1, toLane: 1, lane: 1, kind: 'incoming' },
				{ fromLane: 1, toLane: 1, lane: 1, kind: 'outgoing' },
			],
		}),
		commit({
			sha: SHA_BASE,
			subject: 'chore: where the two branches parted',
			edges: [
				{ fromLane: 0, toLane: 0, lane: 0, kind: 'incoming' },
				{ fromLane: 1, toLane: 0, lane: 1, kind: 'incoming' },
			],
		}),
	];

	return {
		...base,
		gitGraphs: {
			[root]: {
				repoRoot: root,
				commits,
				laneCount: 2,
				refsDigest: 'deadbeefdeadbeef',
				hasMore: false,
			},
		},
		gitCommits: {
			[SHA_MERGE]: {
				sha: SHA_MERGE,
				shortSha: SHA_MERGE.slice(0, 7),
				subject: 'merge: the side branch',
				body: 'A body paragraph, which the row had no room for.',
				authorName: 'Titouan',
				authorEmail: 'titouan@example.invalid',
				authorTime: 1_760_000_000_000,
				committerName: 'Titouan',
				commitTime: 1_760_000_000_000,
				// Two parents, so the pane has to say which one the diff is against.
				parents: [SHA_MAIN, SHA_SIDE],
				diffParent: SHA_MAIN,
				files: [
					{
						path: `${root}/src/index.ts`,
						relPath: 'src/index.ts',
						kind: 'modified',
						oldRelPath: null,
						additions: 7,
						deletions: 2,
						isBinary: false,
					},
				],
				total: 1,
				truncated: false,
			},
		},
	};
}

/**
 * Two projects, each with its own history, for the switching path (F18).
 *
 * The blind spot this covers: page count, selection and the lane pitch are all
 * keyed on the active project, and a graph that kept the previous project's
 * commits — or its selection — would be showing someone else's history under the
 * right name. `zulu` and `alpha` share no SHAs, so a leak is unambiguous.
 */
export function fixtureTwoProjectGraphs(): TestFixture {
	const base = fixtureTwoProjectsManySessions();
	const [zulu, alpha] = base.projects ?? [];

	const graph = (prefix: string, count: number, laneCount: number, root: string): GitGraph => ({
		repoRoot: root,
		commits: Array.from({ length: count }, (_unused, i) =>
			commit({
				sha: `${prefix}${String(i).padStart(2, '0')}`.padEnd(40, '0'),
				subject: `${prefix} commit ${i}`,
			}),
		),
		laneCount,
		refsDigest: `${prefix}-digest`,
		hasMore: false,
	});

	return {
		...base,
		gitStatuses: {
			// Only zulu is dirty, so the hollow HEAD marker has to move with the
			// project rather than staying wherever it was first drawn.
			[zulu.realPath]: {
				repoRoot: zulu.realPath,
				branch: 'main',
				head: `aa${'00'}`.padEnd(40, '0'),
				changes: [change('dirty.ts', zulu.realPath, {})],
				total: 1,
				truncated: false,
			},
			[alpha.realPath]: {
				repoRoot: alpha.realPath,
				branch: 'main',
				head: `bb${'00'}`.padEnd(40, '0'),
				changes: [],
				total: 0,
				truncated: false,
			},
		},
		gitGraphs: {
			[zulu.realPath]: graph('aa', 3, 2, zulu.realPath),
			[alpha.realPath]: graph('bb', 2, 1, alpha.realPath),
		},
		// One detail per project, worded so the pane's contents name which project
		// it came from — the assertion that a restored selection is *this* history's
		// and not the other one's.
		gitCommits: {
			['aa00'.padEnd(40, '0')]: detail('aa00'.padEnd(40, '0'), 'zulu', zulu.realPath),
			['bb00'.padEnd(40, '0')]: detail('bb00'.padEnd(40, '0'), 'alpha', alpha.realPath),
		},
	};
}

function detail(sha: string, project: string, root: string): GitCommitDetail {
	return {
		sha,
		shortSha: sha.slice(0, 7),
		subject: `${project} commit 0`,
		body: `Belongs to ${project}.`,
		authorName: 'Titouan',
		authorEmail: 'titouan@example.invalid',
		authorTime: 1_760_000_000_000,
		committerName: 'Titouan',
		commitTime: 1_760_000_000_000,
		parents: [],
		diffParent: null,
		files: [
			{
				path: `${root}/only-in-${project}.ts`,
				relPath: `only-in-${project}.ts`,
				kind: 'added',
				oldRelPath: null,
				additions: 1,
				deletions: 0,
				isBinary: false,
			},
		],
		total: 1,
		truncated: false,
	};
}

/**
 * More commits than one page holds, for the paging path (F18).
 *
 * Worth its cost: `GRAPH_PAGE` is 300 and this repo has fewer commits than that,
 * so **"Load more" had never run once** — not in a test and not in the app. The
 * mock pages by slicing and derives `hasMore`, so one fixture drives both pages.
 */
export function fixtureLongHistory(): TestFixture {
	const base = fixtureWithChanges();
	const root = base.projects?.[0]?.realPath ?? '';
	const TOTAL = 430;

	return {
		...base,
		gitGraphs: {
			[root]: {
				repoRoot: root,
				commits: Array.from({ length: TOTAL }, (_unused, i) =>
					commit({
						sha: `cc${String(i).padStart(4, '0')}`.padEnd(40, '0'),
						subject: `commit ${i}`,
					}),
				),
				laneCount: 1,
				refsDigest: 'long-digest',
				hasMore: true,
			},
		},
	};
}

/**
 * A repository whose only commit is its root, for the no-parent path (F18).
 *
 * `diffParent: null` is the one branch of the detail pane that a normal commit
 * never reaches: the heading changes, the parents line is absent entirely, and
 * the diff URL's left side is empty because the comparison is against the empty
 * tree.
 */
export function fixtureRootCommit(): TestFixture {
	const base = fixtureWithChanges();
	const root = base.projects?.[0]?.realPath ?? '';
	const first = 'ff'.padEnd(40, '0');

	return {
		...base,
		gitGraphs: {
			[root]: {
				repoRoot: root,
				commits: [
					commit({
						sha: first,
						subject: 'chore: the first commit',
						refs: [ref('main', 'localBranch', { isHead: true })],
					}),
				],
				laneCount: 1,
				refsDigest: 'root-digest',
				hasMore: false,
			},
		},
		gitCommits: {
			[first]: {
				sha: first,
				shortSha: first.slice(0, 7),
				subject: 'chore: the first commit',
				body: '',
				authorName: 'Titouan',
				authorEmail: 'titouan@example.invalid',
				authorTime: 1_760_000_000_000,
				committerName: 'Titouan',
				commitTime: 1_760_000_000_000,
				parents: [],
				diffParent: null,
				files: [
					{
						path: `${root}/README.md`,
						relPath: 'README.md',
						kind: 'added',
						oldRelPath: null,
						additions: 12,
						deletions: 0,
						isBinary: false,
					},
				],
				total: 1,
				truncated: false,
			},
		},
	};
}

/**
 * Two projects with one of them filed into a group, plus an empty group.
 *
 * Built on top of `fixtureTwoProjectsManySessions` so every session, status and
 * count in that fixture still applies — what this adds is only the *arrangement*
 * (F1, ADR-0025). Declaring `sidebar` is the opt-in: a fixture that omits it gets
 * one top-level project row per project, synthesised by the mock, which is how
 * every fixture written before groups existed keeps working.
 *
 * The shape deliberately covers all three cases in one tree: a group with
 * children, a loose project interleaved *after* it, and an empty group — which is
 * the one that needs its placeholder to be a drop target.
 */
export function fixtureGroupedProjects(): TestFixture {
	const base = fixtureTwoProjectsManySessions();
	const [zulu, alpha] = base.projects ?? [];

	return {
		...base,
		sidebar: [
			{
				kind: 'group',
				rowId: PRO_GROUP_ID,
				name: 'Pro',
				children: [{ rowId: `row-${alpha.id}`, project: alpha }],
			},
			{ kind: 'project', rowId: `row-${zulu.id}`, project: zulu },
			{ kind: 'group', rowId: PERSO_GROUP_ID, name: 'Perso', children: [] },
		],
	};
}

/** Stable row ids for the group fixtures, so a test can address a group without
 *  reading it out of the DOM first. */
export const PRO_GROUP_ID = 'g0000001-0000-4000-8000-000000000001';
export const PERSO_GROUP_ID = 'g0000002-0000-4000-8000-000000000002';
