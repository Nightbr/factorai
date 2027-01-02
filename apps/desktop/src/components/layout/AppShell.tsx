import { WslConnection } from '@components/layout/WindowsHost';
import { distro } from '@lib/wsl';
import { Toaster } from '@factorai/ui';
import { CommandPalette } from '@components/palette/CommandPalette';
import { useMatches } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { ImportProjects } from '@components/dialog/ImportProjects';
import { InstallAgent } from '@components/dialog/InstallAgent';
import { FileTreePanel } from '@components/files/FileTreePanel';
import { ShellDock } from '@components/terminal/ShellDock';
import { ViewerPane } from '@components/viewer/ViewerPane';
import { useActiveCheckout } from '@hooks/useActiveCheckout';
import { useFileViewer } from '@hooks/useFileViewer';
import { useGlobalShortcuts } from '@hooks/useGlobalShortcuts';
import { useUpdaterRuntime } from '@hooks/useUpdater';
import { useWebviewZoom } from '@hooks/useWebviewZoom';
import { checkoutContaining } from '@hooks/useWorktrees';
import { isWithin } from '@lib/paths';
import { isMacOS } from '@lib/platform';
import {
	clampViewerWidth,
	maxViewerWidth,
	resolveViewerHost,
	type ViewerHost,
} from '@lib/viewerLayout';
import { useAddProjectStore } from '@store/addProjectStore';
import { usePanelStore } from '@store/panelStore';
import {
	clampSidebarWidth,
	effectiveSidebarWidth,
	SIDEBAR_RAIL_WIDTH,
	useSidebarStore,
} from '@store/sidebarStore';
import { tabsFor, type ViewerSubject, useViewerStore, viewerHandoff } from '@store/viewerStore';
import { PanelResizer } from './PanelResizer';
import { RestartConfirm } from './RestartConfirm';
import { Sidebar } from './Sidebar';
import { SurfaceBoundary } from './SurfaceBoundary';
import { TopBar } from './TopBar';

interface AppShellProps {
	children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
	// The app-level bindings, registered once for the app's life (F28). Here
	// rather than in a route, for the same reason the file panel is: a route
	// change must not unregister a shortcut.
	useGlobalShortcuts();
	// **The updater itself, mounted exactly once** (F14, ADR-0050). It used to
	// belong to whichever component showed the badge, which meant two of them —
	// the sidebar footer's and its copy in the rail's overflow menu — and a third
	// arriving with the About section (F29). Here it is the app's, for the app's
	// lifetime, which is what "on launch, then every 6 hours" always described.
	useUpdaterRuntime();
	useWebviewZoom();

	const storedSidebarWidth = useSidebarStore((s) => s.width);
	const sidebarCollapsed = useSidebarStore((s) => s.collapsed);
	const setSidebarWidth = useSidebarStore((s) => s.setWidth);
	// **What the layout is told**, which is the rail's 48 while collapsed (F1,
	// ADR-0038). Every rule below asks how much room the sidebar is taking, and
	// a collapsed sidebar answering 256 makes the shell believe it has less than
	// it has — the viewer's column would then refuse to appear at a width where
	// it now fits. Same shape as `effectivePanelWidth` two lines down.
	const sidebarWidth = effectiveSidebarWidth(storedSidebarWidth, sidebarCollapsed);
	const panelOpen = usePanelStore((s) => s.open);
	const panelWidth = usePanelStore((s) => s.width);
	const viewerWidth = usePanelStore((s) => s.viewerWidth);
	const setViewerWidth = usePanelStore((s) => s.setViewerWidth);
	const viewer = useFileViewer();
	// The page on screen, which is the leaf match and not the location: a
	// navigation moves the location first, while the outlet still holds the old
	// page, and a box cleared on that would crash on the old page once more.
	const page = useMatches({ select: (matches) => matches[matches.length - 1]?.pathname });

	const shellWidth = useViewerStore((s) => s.shellWidth);
	const setShellWidth = useViewerStore((s) => s.setShellWidth);
	const host = useViewerStore((s) => s.host);
	const setHost = useViewerStore((s) => s.setHost);
	const setCheckout = useViewerStore((s) => s.setCheckout);

	// **Which checkout the open files belong to** (F21, ADR-0037). Set from here
	// rather than from the panel because the panel can be closed, and a file
	// opened from a terminal link with no panel showing still belongs to a tree.
	const { projectId, root, projectRoot, worktrees } = useActiveCheckout();
	useEffect(() => {
		setCheckout(root ?? null);
	}, [root, setCheckout]);

	// The shell row measures itself, because the host rule is about the room
	// there actually is (ADR-0037) — the window's own size says nothing once the
	// sidebar has been dragged to 480.
	const row = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = row.current;
		if (!el) return;
		setShellWidth(el.getBoundingClientRect().width);
		const observer = new ResizeObserver(([entry]) => setShellWidth(entry.contentRect.width));
		observer.observe(el);
		return () => observer.disconnect();
	}, [setShellWidth]);

	// A closed panel is not a 288px panel: with the tree hidden the column has
	// that much more room, and the rule has to see it.
	const effectivePanelWidth = panelOpen ? panelWidth : 0;
	const nextHost: ViewerHost = resolveViewerHost({
		shellWidth,
		sidebarWidth,
		columnPanelWidth: effectivePanelWidth,
		current: host,
	});
	useEffect(() => {
		setHost(nextHost);
	}, [nextHost, setHost]);

	// **The URL and the strip, kept agreed for the checkout in front**
	// (ADR-0037). Two rules in one effect because they are two halves of the
	// same invariant and they fight if they run apart — on a checkout change the
	// second has to win before the first sees a path belonging to the checkout
	// we just left (ADR-0042).
	//
	// **What the pane shows when the subject changes** is `viewerHandoff`, which
	// is where that rule is written and tested: restore this checkout's own last
	// file, close a file carried in from another project, or leave what is
	// showing alone (ADR-0043). `?file=` survives a navigation — the root route's
	// retain middleware, ADR-0042 — but a project switch is not a navigation
	// inside one subject.
	//
	// **The strip always holds the file that is showing.** `?file=` can arrive
	// without passing through `open()` — a reload restores it from the URL, and
	// a deep link starts the app with it — and the checkout it belongs to is not
	// known until the route resolves, so an `openTab` at that moment would have
	// had nowhere to put it. Both cases end with a file in the viewer and no tab
	// for it, which reads as a strip that has lost track of what you are looking
	// at. Found in the dev app, after a reload (ADR-0037). A preview tab,
	// because nothing about restoring a URL says the file was pinned.
	const seen = useRef<ViewerSubject | null>(null);
	// Read through a ref rather than depended on: `gitWorktrees` hands back a
	// fresh array on every refetch, and the handoff only needs whatever list is
	// current at the moment the checkout changes.
	const checkouts = useRef({ projectRoot, worktrees });
	checkouts.current = { projectRoot, worktrees };
	// The four fields of `viewer` this effect reads are pulled out first, and
	// they — not `viewer` — are what it depends on: the object is a fresh one
	// on every viewer-store change, so depending on it would re-seed the strip
	// on changes that have nothing to do with the subject. `open` and `close`
	// are `useCallback`s, stable across those renders.
	const { path: viewerPath, diff: viewerDiff, open: openViewer, close: closeViewer } = viewer;
	useEffect(() => {
		if (!root) return;
		const state = useViewerStore.getState();
		// `setCheckout` above runs first, so this only holds on the render the
		// route resolved on — and re-seeding against the old checkout's tabs is
		// exactly what it is here to prevent.
		if (state.checkout !== root) return;

		const previous = seen.current;
		const next: ViewerSubject = { projectId, root };
		seen.current = next;

		const handoff = viewerHandoff({
			previous,
			next,
			showing: viewerPath,
			last: state.activeByCheckout[root],
			within: isWithin,
			// Which of this project's checkouts a path belongs to (ADR-0076). Before
			// `gitWorktrees` answers the list is empty and the project's folder is
			// the only checkout known, which is the first step of the resolve.
			owner: (path) => {
				const { projectRoot: home, worktrees: known } = checkouts.current;
				return (
					checkoutContaining(known, path)?.path ?? (home && isWithin(path, home) ? home : null)
				);
			},
		});
		if (handoff.kind === 'close') {
			closeViewer();
			return;
		}
		if (handoff.kind === 'restore') {
			const tab = tabsFor(state, root).find((t) => t.path === handoff.path);
			// Restored **as it was left**, preview included: reopening it as a
			// pinned tab would silently promote it, and the next click in the tree
			// would then append beside it instead of replacing it.
			//
			// **And without taking focus** (ADR-0048). Nobody opened this file —
			// bringing a session in a linked worktree to the front is what re-seeds
			// the pane, and yanking the caret out of that session's terminal for a
			// file the reader did not ask for is the ambush the focus rule exists
			// inside.
			openViewer(handoff.path, {
				diff: tab?.diff ?? undefined,
				preview: tab?.preview,
				focus: false,
			});
			return;
		}

		if (!viewerPath) return;
		if (tabsFor(state, root).some((t) => t.path === viewerPath)) return;
		state.openTab(viewerPath, { preview: true, diff: viewerDiff });
	}, [projectId, root, viewerPath, viewerDiff, openViewer, closeViewer]);

	// **The stored width is clamped on every render, not only on drag.** A width
	// dragged wide in a big window, or restored from a previous launch, would
	// otherwise be applied verbatim in a smaller one and take the columns out of
	// the session — which is the floor the whole rule exists to protect
	// (ADR-0037). At the threshold this resolves to exactly `MIN_VIEWER_WIDTH`.
	const appliedViewerWidth = clampViewerWidth(
		viewerWidth,
		maxViewerWidth(shellWidth, sidebarWidth, effectivePanelWidth),
	);

	// **A closed panel leaves only one host.** The split lives inside the panel,
	// so with the panel collapsed a `split` answer would render the viewer
	// nowhere at all — a file opened from a terminal link with no tree showing
	// would look like a broken link, which is the failure ADR-0037 names.
	const showColumn = viewer.path !== null && (host === 'column' || !panelOpen);

	return (
		// The border is what gives the app a defined silhouette against the
		// desktop: sides and bottom only, since the titlebar already caps the top
		// and a border there would just double its edge. `overflow-hidden` keeps
		// the children (the sidebar's own border, its lighter background) inside
		// it.
		//
		// The bottom corners are rounded on macOS only, where the OS clips the
		// window to its own radius and the curve we carve lands on pixels it has
		// already discarded. Linux clips nothing: `border-radius` there takes a
		// bite out of the shell and whatever paints behind it fills the gap, so
		// the corner comes out as a wedge of background sitting over the arc the
		// WM draws on its frame — worse than no curve at all. Making the window
		// transparent does fix the geometry, and was tried; it exposes the
		// compositor's drop shadow through the notch instead, which is a smudge
		// where the wedge was. Square, with the border running unbroken into the
		// corner, is the least-bad shape there. See Q21.
		<div
			className={`flex h-screen flex-col overflow-hidden border-border border-x border-b bg-background text-foreground ${
				isMacOS() ? 'rounded-b-xl' : ''
			}`}
		>
			<TopBar />
			{distro && <WslConnection />}
			<div ref={row} className="flex min-h-0 flex-1">
				<aside
					data-testid="sidebar"
					style={{ width: sidebarCollapsed ? SIDEBAR_RAIL_WIDTH : storedSidebarWidth }}
					className="flex shrink-0 flex-col border-r border-border bg-card"
				>
					{/* The rail is 48px, which holds a button and not a box. */}
					<SurfaceBoundary name="The sidebar" compact={sidebarCollapsed}>
						<Sidebar />
					</SurfaceBoundary>
				</aside>
				{/* Mirror of the file panel's handle: this one is on the sidebar's
				    right edge, so dragging right widens it.

				    **Not rendered while collapsed** (F1, ADR-0038). The rail is a
				    fixed width, and a handle that resizes nothing is a handle that
				    lies. There is no drag-to-collapse either: the clamp keeps its
				    180px floor, because a width and a collapse are different
				    questions. */}
				{!sidebarCollapsed && (
					<PanelResizer
						size={storedSidebarWidth}
						onSize={setSidebarWidth}
						edge="right"
						label="Resize sidebar"
						clamp={clampSidebarWidth}
					/>
				)}
				{/* The route above, the project's shell footer below (F23, ADR-0032).
				    Inside this column and not spanning the window, so the file panel
				    keeps its full height and the footer is the width of the thing it
				    belongs to. The dock renders nothing where the route has no
				    project. */}
				<section className="flex min-w-0 flex-1 flex-col overflow-hidden">
					<div className="min-h-0 flex-1 overflow-hidden">
						<SurfaceBoundary name="This page" resetKey={page}>
							{children}
						</SurfaceBoundary>
					</div>
					<ShellDock />
				</section>
				{/* **The viewer's own column** (ADR-0037), between the session and the
				    tree. Only where the shell can hold four columns — under that
				    width the same pane is rendered by `FileTreePanel`, split under the
				    tree — and only with a file open, so nothing open gives the
				    session the width back. */}
				{showColumn && (
					<>
						<PanelResizer
							size={appliedViewerWidth}
							onSize={(width) =>
								setViewerWidth(width, maxViewerWidth(shellWidth, sidebarWidth, effectivePanelWidth))
							}
							edge="left"
							label="Resize file viewer"
							clamp={(width) =>
								clampViewerWidth(
									width,
									maxViewerWidth(shellWidth, sidebarWidth, effectivePanelWidth),
								)
							}
						/>
						<aside
							data-testid="viewer-column"
							style={{ width: appliedViewerWidth }}
							className="flex shrink-0 flex-col overflow-hidden border-l border-border"
						>
							<SurfaceBoundary name="The viewer" resetKey={`${viewer.path}:${viewer.diff ?? ''}`}>
								<ViewerPane />
							</SurfaceBoundary>
						</aside>
					</>
				)}
				{/* Renders nothing when collapsed; follows the route's project. */}
				<FileTreePanel />
			</div>
			{/* Portalled, so it stacks over whatever asked for it — including the
			    settings modal, when About is the door (F29). */}
			<RestartConfirm />
			<InstallAgent />
			<ImportDialog />
			{/* The one place a toast appears (ADR-0065). Here rather than at the
			    root so it is only ever mounted with the app around it. */}
			<CommandPalette />
			{/* Clear of the footers along the bottom edge, 36px (`h-9`) and a gap: a
			    failed update check answers from beside the control that asked (F14).
			    Sonner reads the second one below 600px, which zoom reaches. */}
			<Toaster offset={{ bottom: 44 }} mobileOffset={{ bottom: 44 }} />
		</div>
	);
}

/** The import dialog, mounted once for every door onto it (F1): the sidebar's
 *  header menu, and the first-run hero. Not in the sidebar, which the collapsed
 *  rail replaces wholesale. */
function ImportDialog() {
	const open = useAddProjectStore((s) => s.importOpen);
	const agent = useAddProjectStore((s) => s.importAgent);
	const openImport = useAddProjectStore((s) => s.openImport);
	const closeImport = useAddProjectStore((s) => s.closeImport);
	return (
		<ImportProjects
			open={open}
			agent={agent}
			onOpenChange={(next) => (next ? openImport(agent) : closeImport())}
		/>
	);
}
