import type { DirEntry } from '@factorai/types';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import {
	ChevronsDownUp,
	CircleDot,
	FileDiff,
	Files,
	FolderGit2,
	GitGraph,
	GitPullRequest,
	type LucideIcon,
	RefreshCw,
	X,
} from 'lucide-react';
import {
	type ComponentType,
	type ReactNode,
	type Ref,
	type SVGProps,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { flushSync } from 'react-dom';
import IconGitHub from '~icons/simple-icons/github';
import IconGitLab from '~icons/simple-icons/gitlab';
import IconLinear from '~icons/simple-icons/linear';
import { IconButton } from '@factorai/ui';
import { ChangesView } from '@components/files/ChangesView';
import { PR_MARK, PullRequestDot, PullRequestsView } from '@components/forge/PullRequestsView';
import { FileTreeNode } from '@components/files/FileTreeNode';
import { useChatStore } from '@store/chatStore';
import { FileTreeProvider } from '@components/files/fileTreeContext';
import { GraphView } from '@components/graph/GraphView';
import { IssuesView } from '@components/issues/IssuesView';
import { useActiveCheckout } from '@hooks/useActiveCheckout';
import { useGitDecorations } from '@hooks/useGitDecorations';
import { useGitStatus } from '@hooks/useGitStatus';
import { useIssueTracker } from '@hooks/useIssueTracker';
import { useRefreshIssues } from '@hooks/useLinkedIssues';
import { usePullRequests } from '@hooks/usePullRequests';
import { forgeTerms } from '@lib/forgeTerms';
import { tabMark } from '@lib/pullRequests';
import { queryKeys } from '@lib/queryKeys';
import { checkoutLabel } from '@hooks/useWorktrees';
import { useActiveProject } from '@hooks/useActiveProject';
import { PanelEmpty as Empty } from '@components/layout/PanelEmpty';
import { PanelFooter } from '@components/layout/PanelFooter';
import { PanelResizer } from '@components/layout/PanelResizer';
import { SurfaceBoundary } from '@components/layout/SurfaceBoundary';
import { ViewerPane } from '@components/viewer/ViewerPane';
import { useFileViewer } from '@hooks/useFileViewer';
import { maxPanelWidth } from '@lib/viewerLayout';
import {
	clampPanelWidth,
	clampViewerHeight,
	type PanelTab,
	usePanelStore,
} from '@store/panelStore';
import { effectiveSidebarWidth, useSidebarStore } from '@store/sidebarStore';
import { useViewerStore } from '@store/viewerStore';

/**
 * Right-hand file tree for the active project (specs/05-features.md F12).
 *
 * Lives in the app shell rather than a route so it survives navigating from a
 * project's session list into a session — the tree is most useful next to a
 * running terminal. Which project it shows follows the route.
 */
export function FileTreePanel() {
	const open = usePanelStore((s) => s.open);
	const width = usePanelStore((s) => s.width);
	const setWidth = usePanelStore((s) => s.setWidth);
	const splitWidth = usePanelStore((s) => s.splitWidth);
	const viewerHeight = usePanelStore((s) => s.viewerHeight);
	const setViewerHeight = usePanelStore((s) => s.setViewerHeight);
	const setSplitWidth = usePanelStore((s) => s.setSplitWidth);
	const viewerWidth = usePanelStore((s) => s.viewerWidth);
	const shellWidth = useViewerStore((s) => s.shellWidth);
	const host = useViewerStore((s) => s.host);
	// **The rail's 48, not the stored width, once the sidebar is collapsed**
	// (F1, ADR-0038). A collapsed sidebar still reporting 256 gives this panel a
	// ceiling 208px tighter than the room it actually has.
	const sidebarWidth = useSidebarStore((s) => effectiveSidebarWidth(s.width, s.collapsed));
	const viewer = useFileViewer();
	const { projectId } = useActiveProject();

	if (!open) return null;

	// **The split's own width** (ADR-0037). A panel holding the tree *and* the
	// viewer wants more than one holding a tree, and each layout restores what
	// you dragged it to rather than sharing one number that is wrong for one of
	// them.
	const split = host === 'split' && viewer.path !== null;
	const ceiling = maxPanelWidth({
		shellWidth,
		sidebarWidth,
		viewerWidth,
		host,
		viewerOpen: viewer.path !== null,
	});
	// Clamped on every render, not only on drag: a width dragged in a wider
	// window — or restored from a previous launch — must not be applied verbatim
	// in a smaller one and take the session under its floor (ADR-0037).
	const size = clampPanelWidth(split ? splitWidth : width, ceiling);
	const setSize = (next: number) =>
		split ? setSplitWidth(next, ceiling) : setWidth(next, ceiling);

	return (
		<>
			<PanelResizer
				size={size}
				onSize={setSize}
				edge="left"
				label="Resize file tree"
				clamp={(next) => clampPanelWidth(next, ceiling)}
			/>
			<aside
				data-testid="file-tree-panel"
				style={{ width: size }}
				// `select-none`: dragging the resizer sweeps the cursor across these
				// rows, and double-click-to-open would otherwise select the filename.
				className="flex shrink-0 select-none flex-col overflow-hidden border-l border-border bg-card"
			>
				{/* Everything above the footer, clipped as one: the viewer keeps the
				    height it was dragged to in a taller window, and what does not fit
				    must not push the footer out of this one (F12). */}
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
					{/* Takes the height that is left, whatever it holds: an empty Graph is
					    three lines tall. Never less than its tab strip's 36px. */}
					<div className="flex min-h-9 flex-1 flex-col">
						<SurfaceBoundary name="The file panel" resetKey={projectId}>
							<PanelBody />
						</SurfaceBoundary>
					</div>
					{/* **The narrow-window host** (ADR-0037): the same `ViewerPane` the
					    shell renders in a column of its own, docked under the tree when
					    four columns will not fit. The mechanism is the graph's detail
					    pane — a `PanelResizer` on the top edge and a clamped height. */}
					{split && (
						<>
							<PanelResizer
								size={viewerHeight}
								onSize={setViewerHeight}
								edge="top"
								label="Resize file viewer"
								clamp={clampViewerHeight}
							/>
							<div
								data-testid="viewer-split"
								style={{ height: viewerHeight }}
								className="flex shrink-0 flex-col overflow-hidden"
							>
								<SurfaceBoundary name="The viewer" resetKey={`${viewer.path}:${viewer.diff ?? ''}`}>
									<ViewerPane />
								</SurfaceBoundary>
							</div>
						</>
					)}
				</div>
				{/* Outside both boundaries: a tab that crashed is a reason to want the
				    updater, not to lose it (F17). It has one of its own. */}
				<PanelFooter />
			</aside>
		</>
	);
}

function PanelBody() {
	const { project } = useActiveProject();
	// **The checkout, not the project folder** (F21): the tree roots where the
	// agent is working, and every cache below keys on that path rather than on the
	// project id, which no longer identifies one tree.
	const { projectId, root, worktree, isLinked, isLoading } = useActiveCheckout();
	const storedTab = usePanelStore((s) => s.tab);
	const { cards, forge, hasTab, settling } = usePullRequests();
	// A stored `pr` with no PR tab draws Files rather than an empty panel, and
	// comes back by itself on the next checkout or session that has one (F33).
	// While the answer is still on its way it holds, so a checkout switch does
	// not flash Files for a `gh` or `glab` round trip.
	const holdPr = storedTab === 'pr' && settling;
	const showPrTab = hasTab || holdPr;
	const prMark = tabMark(cards[0]?.pr);
	const terms = forgeTerms(forge);
	// The same for a stored `issues` in a project with no tracker (F34).
	const tracker = useIssueTracker();
	const showIssuesTab =
		Boolean(tracker?.tracker) ||
		(storedTab === 'issues' && tracker === undefined && Boolean(projectId));
	const refreshIssues = useRefreshIssues();
	const hidden = (storedTab === 'pr' && !showPrTab) || (storedTab === 'issues' && !showIssuesTab);
	const tab = hidden ? 'files' : storedTab;
	const names = [
		'Files',
		'Changes',
		'Graph',
		...(showIssuesTab ? ['Issues'] : []),
		...(showPrTab ? [terms.short] : []),
	];
	const { headerRef, rulerRef, named } = useNamesFit();
	const setOpen = usePanelStore((s) => s.setOpen);
	const collapseAll = usePanelStore((s) => s.collapseAll);
	const seedRoot = usePanelStore((s) => s.seedRoot);

	// **Everything the rows share, resolved once here** (PERF-10). Each of these
	// used to be called by every `FileTreeNode`, which put five query observers
	// and a per-row ancestor walk behind a directory that can hold two thousand
	// entries. See `fileTreeContext.ts`.
	const { sessionId: activeSessionId } = useParams({ strict: false }) as { sessionId?: string };
	const { open: openViewer } = useFileViewer();
	const decorations = useGitDecorations();
	const inChat = useChatStore((s) => Boolean(activeSessionId && s.open[activeSessionId]));
	const treeContext = useMemo(
		() =>
			root && projectId
				? {
						root,
						projectId,
						activeSessionId: activeSessionId ?? null,
						inChat,
						openViewer,
						decorations,
					}
				: null,
		[root, projectId, activeSessionId, inChat, openViewer, decorations],
	);

	useEffect(() => {
		if (root) seedRoot(root);
	}, [root, seedRoot]);

	const bodyName: Record<PanelTab, string> = {
		files: 'The file tree',
		changes: 'Changes',
		graph: 'The graph',
		issues: 'Issues',
		pr: terms.items,
	};

	return (
		<>
			<header
				ref={headerRef}
				className="@container relative flex h-9 shrink-0 items-center gap-1 border-b border-border px-2"
			>
				<TabRuler ref={rulerRef} names={names} pr={showPrTab} />
				{/* Hardcoded — not a registry (Q18). Icons, and every tab's name or
				    none (Q18, amended 2026-12-22): selecting a tab never moves the
				    others. Appended rather than reordered, so muscle memory keeps its
				    positions. */}
				<div className="flex min-w-0 flex-1 items-center gap-0.5" role="tablist" aria-label="Panel">
					{/* `active` comes from the resolved tab, not the stored one, so
					    the tab drawn selected is always the body shown. */}
					<TabButton
						tab="files"
						label="Files"
						icon={Files}
						active={tab === 'files'}
						named={named}
					/>
					<ChangesTab active={tab === 'changes'} named={named} />
					<TabButton
						tab="graph"
						label="Graph"
						icon={GitGraph}
						active={tab === 'graph'}
						named={named}
					/>
					{/* Only for a project with a tracker (F34): Linear's mark for Linear,
					    and an issue's for a forge, whose own mark is the PR tab's.
					    No count and no dot: a link is not something to act on. */}
					{showIssuesTab && (
						<TabButton
							tab="issues"
							label="Issues"
							icon={tracker?.tracker === 'linear' ? IconLinear : CircleDot}
							active={tab === 'issues'}
							named={named}
						/>
					)}
					{/* Only on a GitHub or GitLab checkout, or for a session with a
					    linked pull request (F33), drawn as that forge:
					    its mark, and "PR" or "MR" as the drawn name rather than the
					    label, which is as wide as three of the others. A generic mark while the
					    first answer is on its way. */}
					{showPrTab && (
						<TabButton
							tab="pr"
							label={terms.items}
							shortLabel={terms.short}
							icon={
								forge === 'gitLab' ? IconGitLab : forge === 'gitHub' ? IconGitHub : GitPullRequest
							}
							active={tab === 'pr'}
							named={named}
							detail={prMark ? PR_MARK[prMark].label : undefined}
							describedBy={prMark ? 'panel-pr-mark' : undefined}
							badge={
								prMark && (
									<>
										<PullRequestDot mark={prMark} />
										<span id="panel-pr-mark" className="sr-only">
											{PR_MARK[prMark].label}
										</span>
									</>
								)
							}
						/>
					)}
				</div>
				{tab === 'files' && (
					<>
						<IconButton
							aria-label="Collapse all"
							title="Collapse all"
							disabled={!projectId}
							onClick={() => root && collapseAll(root)}
						>
							<ChevronsDownUp />
						</IconButton>
						<RefreshButton label="Refresh tree" queryKey={['dir']} />
					</>
				)}
				{tab === 'graph' && (
					// The graph polls at 30s, not the Changes tab's 3s, so an explicit
					// refresh is the answer for a commit that just landed while you were
					// looking at it (F18).
					<RefreshButton label="Refresh graph" queryKey={['git-graph']} />
				)}
				{tab === 'issues' && (
					<RefreshButton
						label="Refresh issues"
						queryKey={queryKeys.issues()}
						onRefresh={refreshIssues}
					/>
				)}
				{tab === 'pr' && (
					<RefreshButton label="Refresh pull requests" queryKey={['pull-requests']} />
				)}
				<IconButton
					aria-label="Close file tree"
					title="Close file tree"
					onClick={() => setOpen(false)}
				>
					<X />
				</IconButton>
			</header>

			{/* The graph owns its own scrolling and docks a detail pane at the
			    bottom, so it sits outside the shared scroll wrapper rather than
			    inside it — a pane docked to the bottom of a scroll container scrolls
			    away with the content. */}
			{/* Under the tab strip rather than round it, so a tab that will not draw is
			    one you can leave (F17). */}
			<SurfaceBoundary
				name={bodyName[tab]}
				// Issues and linked pull requests are a session's, and two sessions can
				// share a checkout.
				resetKey={`${tab}:${root ?? ''}:${tab === 'issues' || tab === 'pr' ? activeSessionId : ''}`}
			>
				{tab === 'graph' ? (
					<GraphView />
				) : (
					/* `pr-2` is the scrollbar gutter: with a long tree or a big change
					   set, rows would otherwise run under the scrollbar. */
					<div className="min-h-0 flex-1 overflow-auto py-1 pr-2">
						{tab === 'changes' && <ChangesView />}
						{tab === 'issues' && <IssuesView />}
						{tab === 'pr' && <PullRequestsView />}
						{tab === 'files' && (
							<>
								{!projectId && <Empty>Select a project to browse its files.</Empty>}
								{projectId && isLoading && <Empty>Loading…</Empty>}
								{projectId && !isLoading && !root && (
									<Empty>Project folder not found on disk.</Empty>
								)}
								{projectId && root && treeContext && (
									<FileTreeProvider value={treeContext}>
										<ul>
											<FileTreeNode
												entry={rootEntry(root, project?.displayName ?? root)}
												depth={0}
												// **Which checkout this tree is** (F21), beside the root
												// folder's name — moved here from the panel header on user
												// feedback: that row already holds three tabs and two icons
												// at 288px, and a fourth thing in it is a fourth thing
												// competing for the same width.
												//
												// The cost, accepted: the Changes and Graph tabs have no root
												// row, so they carry no mark. The session header names the
												// checkout too, and it is visible from all three — a mark can
												// only appear when a session is in front, since a project
												// route always resolves to the project's own checkout.
												trailing={
													isLinked && worktree ? (
														<span
															data-testid="panel-checkout"
															title={`Showing the worktree ${worktree.path}`}
															className="flex shrink-0 items-center gap-1 text-muted-foreground/70 text-xs"
														>
															<FolderGit2 className="size-3 shrink-0" aria-hidden />
															{checkoutLabel(worktree)}
														</span>
													) : undefined
												}
											/>
										</ul>
									</FileTreeProvider>
								)}
							</>
						)}
					</div>
				)}
			</SurfaceBoundary>
		</>
	);
}

/**
 * A refresh affordance that spins while the data it refetches is in flight.
 *
 * The panel's two refresh buttons used to invalidate and look identical
 * afterwards, so on a repository large enough for the walk to take a moment the
 * only feedback was rows changing — or not, if nothing had. `useIsFetching` on
 * the same key the click invalidates is what makes the spin *report* rather than
 * merely reassure: it turns for exactly as long as there is work.
 *
 * **It stops on a rotation boundary**, via `animationiteration` rather than a
 * timer. A refetch that resolves in 20ms would otherwise flash a spinner for one
 * frame and stop the icon at whatever angle it reached, which reads as a glitch;
 * letting the current turn finish means the shortest possible refresh is one
 * clean rotation and a long one is a whole number of them. 600ms is that turn —
 * fast enough to look like a response to the click, slow enough to be a rotation
 * and not a blur.
 *
 * The spin is deliberately **not** behind `motion-safe:`, which would be the
 * house instinct: with the animation suppressed no `animationiteration` ever
 * fires, so the state that the event clears would latch on forever. A spinner is
 * also the essential-feedback case rather than decoration, and moves
 * only while the refresh is in progress.
 */
function RefreshButton({
	label,
	queryKey,
	onRefresh,
}: {
	label: string;
	queryKey: readonly unknown[];
	/** Asks in place of invalidating `queryKey`, which still says when to stop. */
	onRefresh?: () => void;
}) {
	const queryClient = useQueryClient();
	const fetching = useIsFetching({ queryKey }) > 0;
	const [spinning, setSpinning] = useState(false);

	return (
		<IconButton
			aria-label={label}
			title={label}
			aria-busy={spinning}
			onClick={() => {
				setSpinning(true);
				if (onRefresh) onRefresh();
				else void queryClient.invalidateQueries({ queryKey });
			}}
		>
			{/* The handler is re-attached every render, so it closes over the current
			    `fetching` — no ref needed to read it from inside the animation. */}
			<RefreshCw
				className={spinning ? 'animate-spin [animation-duration:600ms]' : undefined}
				onAnimationIteration={() => {
					if (!fetching) setSpinning(false);
				}}
			/>
		</IconButton>
	);
}

/**
 * Whether every tab's name fits beside its icon (Q18, F12): the header is
 * measured against `TabRuler`, and the answer is the same whichever tab is open.
 *
 * Measured rather than a breakpoint, because the font is the system's: the same
 * five names differ by tens of pixels between one machine and the next. Neither
 * width depends on the answer, so it cannot flip back and forth.
 */
function useNamesFit() {
	const headerRef = useRef<HTMLElement>(null);
	const rulerRef = useRef<HTMLDivElement>(null);
	const [named, setNamed] = useState(false);

	useLayoutEffect(() => {
		const header = headerRef.current;
		const ruler = rulerRef.current;
		if (!header || !ruler) return;
		const measure = () => setNamed(ruler.offsetWidth <= header.clientWidth);
		measure();
		// Flushed, because React would otherwise draw the answer a frame after the
		// width that changed it, with the names over the buttons in between.
		const observer = new ResizeObserver(() => flushSync(measure));
		observer.observe(header);
		observer.observe(ruler);
		return () => observer.disconnect();
	}, []);

	return { headerRef, rulerRef, named };
}

/**
 * The header at its widest, drawn invisibly: every name, a three-character
 * count, the PR tab's dot, and the three buttons Files has. Its boxes repeat the
 * header's and `TabButton`'s classes, so a change there is a change here.
 *
 * The words come from CSS, so nothing on the page reads them twice.
 */
function TabRuler({ ref, names, pr }: { ref: Ref<HTMLDivElement>; names: string[]; pr: boolean }) {
	const word = 'before:content-[attr(data-word)]';
	return (
		<div className="pointer-events-none invisible absolute inset-0 overflow-hidden" aria-hidden>
			<div
				ref={ref}
				data-testid="panel-tab-ruler"
				className="flex w-max items-center gap-1 px-2 whitespace-nowrap"
			>
				<div className="flex items-center gap-0.5">
					{names.map((name, i) => (
						<div key={name} className="flex items-center gap-1 px-1.5 font-medium text-sm">
							<span className="size-4 shrink-0" />
							<span data-word={name} className={word} />
							{name === 'Changes' && (
								<span data-word="99+" className={`text-xs tabular-nums ${word}`} />
							)}
							{pr && i === names.length - 1 && <span className="size-1.5 shrink-0" />}
						</div>
					))}
				</div>
				<span className="size-4.5 shrink-0" />
				<span className="size-4.5 shrink-0" />
				<span className="size-4.5 shrink-0" />
			</div>
		</div>
	);
}

/**
 * One panel tab: an icon, and its name beside it when there is room for every
 * tab's (Q18). The name is the `aria-label` and the tooltip either way, so a
 * screen reader and a hover say "Changes" whether or not the word is drawn.
 */
function TabButton({
	tab,
	label,
	shortLabel,
	icon: Icon,
	badge,
	active,
	detail,
	describedBy,
	named,
}: {
	tab: PanelTab;
	label: string;
	/** The name drawn beside the icon, when the full one is too wide. */
	shortLabel?: string;
	icon: LucideIcon | ComponentType<SVGProps<SVGSVGElement>>;
	badge?: ReactNode;
	/** Whether this is the tab whose body is shown: the resolved tab, which a
	 *  stored `pr` on a checkout without one is not. */
	active: boolean;
	/** Added to the tooltip after the name, on one line. */
	detail?: string;
	/** The element that says what `badge` shows, for a screen reader. */
	describedBy?: string;
	/** Whether the names are drawn, the same for every tab (`useNamesFit`). */
	named: boolean;
}) {
	const setTab = usePanelStore((s) => s.setTab);

	// The padding gives way first: at the panel's narrowest, five icons with a
	// three-character count do not fit beside Files' buttons without it.
	return (
		<button
			type="button"
			role="tab"
			aria-selected={active}
			aria-label={label}
			aria-describedby={describedBy}
			title={detail ? `${label} · ${detail}` : label}
			className={`flex h-7 shrink-0 items-center gap-1 rounded px-1 font-medium text-sm transition-colors @min-[16.5rem]:px-1.5 ${
				active ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
			}`}
			onClick={() => setTab(tab)}
		>
			<Icon className="size-4 shrink-0" aria-hidden />
			{named && <span>{shortLabel ?? label}</span>}
			{badge}
		</button>
	);
}

/**
 * The Changes tab, with how many changes the checkout has beside its icon
 * whichever tab is open, so a glance at the header says whether there is
 * anything to review. Reads the status the tree's decorations already poll, so
 * it costs no query.
 *
 * The number is `GitStatus.total`: rows, as the Changes groups count them, so a
 * partly-staged file counts once per group. The tooltip and a screen reader get
 * it as words, through `aria-describedby` rather than the accessible name — the
 * name stays "Changes", which is what every test and assistive tool finds the
 * tab by.
 */
function ChangesTab({ active, named }: { active: boolean; named: boolean }) {
	const { status } = useGitStatus();
	const total = status?.total ?? 0;
	const words = total === 0 ? undefined : `${total} ${total === 1 ? 'change' : 'changes'}`;
	return (
		<TabButton
			tab="changes"
			label="Changes"
			named={named}
			active={active}
			icon={FileDiff}
			detail={words}
			describedBy={words ? 'panel-changes-count' : undefined}
			badge={
				words && (
					<>
						<span
							data-testid="changes-count"
							aria-hidden
							className="text-muted-foreground text-xs tabular-nums"
						>
							{total > 99 ? '99+' : total}
						</span>
						<span id="panel-changes-count" className="sr-only">
							{words}
						</span>
					</>
				)
			}
		/>
	);
}

/** The project directory as a tree node, so the root row behaves like any
 *  other directory (chevron, expand, refetch). */
function rootEntry(root: string, name: string): DirEntry {
	return {
		name,
		path: root,
		isDir: true,
		isSymlink: false,
		symlinkOutsideRoot: false,
		size: 0,
		modifiedAt: null,
		// The project root itself is never dimmed, whatever git thinks of it.
		ignored: false,
	};
}
