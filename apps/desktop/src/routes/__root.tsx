import { UnreadProvider } from '@components/session/UnreadReply';
import { useQueryClient } from '@tanstack/react-query';
import { createRootRoute, Outlet, useParams, useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { QuitConfirm } from '@components/dialog/QuitConfirm';
import { AppShell } from '@components/layout/AppShell';
import { SettingsModal } from '@components/settings/SettingsModal';
import { FileViewerModal } from '@components/viewer/FileViewerModal';
import { type DiffMode, isDiffMode, parsePosition, useFileViewer } from '@hooks/useFileViewer';
import { useNativeContextMenu } from '@hooks/useNativeContextMenu';
import { useChatQueues } from '@hooks/useChatQueues';
import { useDictationEvents } from '@hooks/useDictationEvents';
import { useNotificationCenter } from '@hooks/useNotificationCenter';
import { useRoutineFires } from '@hooks/useRoutineFires';
import { useRoutinesChanged } from '@hooks/useRoutinesChanged';
import { useSessionNotifications } from '@hooks/useSessionNotifications';
import { useSessionsSync } from '@hooks/useSessionsSync';
import { useWatchedOpenFile } from '@hooks/useWatchedOpenFile';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { useViewerStore } from '@store/viewerStore';
import { toastNotice } from '@lib/errorToast';
import { settingsSectionOf, type SettingsSection } from '@lib/settingsDraft';
import { cmd, events, terminalDelivery } from '@lib/tauri';
import { useIndexerStore } from '@store/indexerStore';
import { useInstallAgentStore } from '@store/installAgentStore';
import { useShellStore } from '@store/shellStore';
import { rebindTerminal, restoreTerminalOutput } from '@components/terminal/Terminal';
import { ChatFileDragProvider } from '@components/chat/ChatFileDrag';
import { useDictationStore } from '@store/dictationStore';
import { useChatStore } from '@store/chatStore';
import { queryKeys } from '@lib/queryKeys';
import { useTerminalStore } from '@store/terminalStore';

function RootLayout() {
	const setProgress = useIndexerStore((s) => s.setProgress);
	const viewer = useFileViewer();
	const settings = useSettingsModal();
	const expanded = useViewerStore((s) => s.expanded);
	const setExpanded = useViewerStore((s) => s.setExpanded);
	const { sessionId } = useParams({ strict: false }) as { sessionId?: string };

	// The `ide:open-file` listener is registered once for the app's life, so it
	// reads `open` through a ref rather than capturing the first one — a
	// listener re-subscribed on every navigation would drop events in the gap.
	const viewerOpenRef = useRef<(path: string, line?: number) => void>(() => {});
	// **The agent's open does not take the caret** (ADR-0048). Every other route
	// into the viewer is a gesture a human just made, and focus follows it; this
	// one arrives over a socket while that human may be typing to the very agent
	// that sent it. The file lands, `Escape` closes it once they click it.
	viewerOpenRef.current = (path, line) => viewer.open(path, { line, focus: false });

	// The WebView's own menu is a browser's, and this is not a browser.
	useNativeContextMenu();

	// `sessions:changed` → refetch the session lists, app-wide. See the hook for
	// why this can't live on a route.
	useSessionsSync();

	// `routine:fire` → start the session a routine came due for (F22). Here for
	// the same reason: a routine fires for a project no route is showing.
	useRoutineFires();
	useRoutinesChanged();

	// Desktop notifications (F31). The centre first, so a click on a banner has
	// a listener before any source can send one; then the sessions, which are
	// the first source, here for the same reason again: the session a banner is
	// for is the one no route shows.
	useNotificationCenter();
	useSessionNotifications();

	// `file:changed` → re-read whatever the viewer has open (F7). Here rather
	// than in the viewer because this is where `?file=` lives, and the watch has
	// to be released when the viewer closes and the modal is gone.
	useWatchedOpenFile(viewer.path);
	useDictationEvents();
	useChatQueues();

	useEffect(() => {
		let unlisten: (() => void) | undefined;
		events
			.onIndexerProgress((p) => setProgress(p))
			.then((fn) => {
				unlisten = fn;
			});
		return () => unlisten?.();
	}, [setProgress]);

	// Adopt whatever Rust is already running. A renderer reload keeps every PTY
	// alive and throws this store away, so without this the tabs vanish off
	// processes that are still very much running — which is what the crash
	// screen's "reloading keeps your sessions alive" has been promising while
	// `terminal_list` had no caller on this side at all.
	useEffect(() => {
		const stopWatching = terminalDelivery.watchLive(cmd.terminalList, (live) => {
			restoreTerminalOutput(live);
			// **And the project footer's shells** (ADR-0032). One call, two
			// stores: the agents are keyed by session id and the shells by the
			// pane key Rust round-tripped, and neither can see the other's.
			// Without this half a live shell came back as a dead chip while its
			// PTY ran on unreachable, and clicking the chip spawned a second one
			// beside it.
			useShellStore.getState().adoptLive(live);
			useTerminalStore.getState().adoptLive(live);
			// An installer belongs to its dialog, which the reload closed: without
			// this it would run on with no way to see or stop it (ADR-0127).
			useInstallAgentStore.getState().adoptLive(live);
		});
		// What every shell chip is labelled (F23 as amended by F24). Asked once
		// and persisted, so on every launch but the first the chips already have
		// their name when they paint; this call is the refresh for a `$SHELL`
		// that changed since. Nothing to surface on failure: the persisted name
		// stands, and before there is one the strip's control stays disabled.
		void cmd
			.shellName()
			.then((name) => useShellStore.getState().setShellName(name))
			.catch((e) => console.error('shell_name failed', e));
		return stopWatching;
	}, []);

	// **Why am I a fresh renderer?** (F7, ADR-0059.) A web process that dies
	// takes the window's contents with it and leaves ours untouched, so Rust
	// reloads the view — and the reader, who did nothing but open a file, sees
	// the app throw away their scroll position for no stated reason. This is
	// where the reason arrives: a boot-time *ask*, because at the moment of the
	// crash there is no renderer to emit to, and after the reload an emit would
	// race this component registering its listeners.
	//
	// A toast that stays until it is closed, not one that leaves: the reader may
	// have been looking at another window when it happened.
	useEffect(() => {
		void cmd
			.webviewCrashNotice()
			.then((notice) => {
				if (notice) toastNotice('The window was reloaded', notice);
			})
			// A notice we could not fetch is not worth a notice of its own — the
			// app is up, which is the thing the reader can see for themselves.
			.catch(() => undefined);
	}, []);

	// **Tell the backend what is on screen** (F20). The IDE bridge answers two
	// questions that depend on it and Rust cannot see the UI: `getOpenEditors`
	// has to name real files, and an `openFile` for a session that is not in
	// front must mark its tab rather than take the window. Reported from here
	// because this is the one component that outlives every route and already
	// holds the viewer's state.
	useEffect(() => {
		void cmd
			.ideReportUi({ activeSession: sessionId ?? null, openFile: viewer.path })
			// Nothing to surface: a report that goes missing leaves the bridge with
			// a stale-but-honest picture, and it errs towards marking a tab rather
			// than opening over the wrong session.
			.catch(() => undefined);
	}, [sessionId, viewer.path]);

	// The agent asked to show a file. `frontmost` was decided in Rust, from
	// whether this session is in front *and* whether the agent asked to be
	// intrusive — obeyed rather than re-decided here, so the rule lives in one
	// place.
	//
	// **A request for a session you are not looking at does nothing, and the
	// agent is told so.** It briefly put an amber dot on that session's tab,
	// which was wrong twice over: amber is `--color-status-waiting`'s exact
	// value, so it was indistinguishable from "this session is waiting for you",
	// and that dot could sit beside the status badge already on the same tab.
	// Where such a request should land is an open question — probably a toast,
	// which is #25's to decide — so until then the bridge reports honestly
	// that nothing was shown rather than claiming a mark nobody can see.
	useEffect(() => {
		let unlisten: (() => void) | undefined;
		events
			.onIdeOpenFile((e) => {
				if (e.frontmost) viewerOpenRef.current(e.path, e.line ?? undefined);
			})
			.then((fn) => {
				unlisten = fn;
			});
		return () => unlisten?.();
	}, []);

	// Where each session's bridge stands (F20). App-wide for the same reason the
	// terminal listeners are: the session you are looking at is not the only one
	// whose header has to be right when you get back to it.
	useEffect(() => {
		let unlisten: (() => void) | undefined;
		events
			.onIdeStatus((e) => useTerminalStore.getState().setIdeStatus(e.sessionId, e.error))
			.then((fn) => {
				unlisten = fn;
			});
		return () => unlisten?.();
	}, []);

	// Which checkout each session's agent is working in (F21). App-wide for the
	// same reason as the status above: a signal that arrives for a session you
	// are not looking at still has to be right when you come back to it, and the
	// panel decides for itself whether the signal concerns the route it is on.
	useEffect(() => {
		let unlisten: (() => void) | undefined;
		events
			.onSessionWorktree((e) =>
				useTerminalStore.getState().setWorktree(e.sessionId, e.path, e.branch),
			)
			.then((fn) => {
				unlisten = fn;
			});
		return () => unlisten?.();
	}, []);

	// ...and then ask every bridge to say where it stands, because a reload
	// keeps them all alive while throwing this store away. **After the listener
	// above, in source order**, since the answers arrive as ordinary
	// `ide:status` events — which is the point: a change racing this call lands
	// in order behind it rather than having to be merged with it.
	useEffect(() => {
		// Nothing to surface: without it the header behaves as it did before this
		// existed, and the next real event corrects it.
		void cmd.ideResync().catch((e) => console.error('ide_resync failed', e));
	}, []);

	// App-wide terminal lifecycle: keep the running indicator accurate no
	// matter which route is mounted. `terminal:status` updates a live
	// terminal's status; `terminal:exit` drops it from the store.
	useEffect(() => {
		let cancelled = false;
		let unStatus: (() => void) | undefined;
		let unExit: (() => void) | undefined;
		events
			.onTerminalStatus((e) =>
				useTerminalStore
					.getState()
					.setStatus(e.id, e.status, e.attention, e.signal, e.lastActivity, e.promptReady),
			)
			.then((fn) => {
				if (cancelled) fn();
				else unStatus = fn;
			});
		events
			.onTerminalExit((e) => {
				useTerminalStore.getState().removeByTerminal(e.id, e);
				// **The two ways a shell dies, answered differently** (F23). One it
				// ended itself loses its chip; one factorai killed — the quit, in
				// practice — keeps it, dead, holding its cwd. Rust decides which,
				// because on the quit path this renderer may not outlive the event.
				const shells = useShellStore.getState();
				if (e.killed) shells.markDead(e.id);
				else shells.closeByTerminal(e.id);
			})
			.then((fn) => {
				if (cancelled) fn();
				else unExit = fn;
			});
		return () => {
			cancelled = true;
			unStatus?.();
			unExit?.();
		};
	}, []);

	// A tab keeps its view until it closes. Its draft belongs to the session
	// and survives closing and reopening the tab in this window (F3, F11).
	useEffect(
		() =>
			useTerminalStore.subscribe((state, previous) => {
				if (state.tabs.length >= previous.tabs.length) return;
				const remaining = new Set(state.tabs.map((t) => t.sessionId));
				useChatStore.setState(({ open }) => ({
					open: Object.fromEntries(Object.entries(open).filter(([id]) => remaining.has(id))),
				}));
			}),
		[],
	);

	// **A session took its agent's id** (F30, ADR-0062). One event, one rebind:
	// the pooled xterm, every store record, and — when it is the session on
	// screen — the URL, replaced rather than pushed so Back does not land on an
	// id that no longer names anything.
	const router = useRouter();
	const queryClient = useQueryClient();
	useEffect(() => {
		let un: (() => void) | undefined;
		events
			.onSessionAdopted((e) => {
				rebindTerminal(e.provisional, e.adopted);
				useChatStore.getState().rebind(e.provisional, e.adopted);
				useDictationStore.getState().rebind(e.provisional, e.adopted);
				useTerminalStore.getState().rebindSession(e.provisional, e.adopted);
				const here = router.state.location.pathname;
				if (here.endsWith(`/sessions/${e.provisional}`)) {
					void router.navigate({
						to: '/projects/$projectId/sessions/$sessionId',
						params: { projectId: e.projectId, sessionId: e.adopted },
						search: (prev) => prev,
						replace: true,
					});
				}
				void queryClient.invalidateQueries({ queryKey: queryKeys.sessions(e.projectId) });
			})
			.then((fn) => {
				un = fn;
			});
		return () => un?.();
	}, [router, queryClient]);

	return (
		<>
			<UnreadProvider>
				<ChatFileDragProvider>
					<AppShell>
						<Outlet />
					</AppShell>
				</ChatFileDragProvider>
			</UnreadProvider>
			{/* **The demoted modal** (ADR-0037). A file lands in `ViewerPane` now —
			    a column of its own, or a split under the tree. This is the expand
			    the pane's header asks for, so it renders only while expanded and
			    closing it puts the file back in the pane rather than closing it. */}
			<FileViewerModal
				path={expanded ? viewer.path : null}
				diff={viewer.diff}
				position={viewer.position}
				onClose={() => setExpanded(false)}
				onOpenPath={viewer.open}
			/>
			<SettingsModal
				section={settings.section}
				onSection={settings.open}
				onClose={settings.close}
			/>
			<QuitConfirm />
		</>
	);
}

export const rootRoute = createRootRoute({
	// `?file=` drives the file viewer (F7). Declared on the *root* because the
	// viewer is app-level, mounted here beside QuitConfirm: every route then
	// inherits the param, which is what lets `useFileViewer` update it without
	// knowing which route is mounted. See hooks/useFileViewer.ts.
	// `&diff=` turns the same viewer into a diff of that file (F13); the modes
	// are validated here so a hand-edited URL can't reach the editor.
	// `&line=` / `&col=` place the cursor (F19), 1-based, validated for the same
	// reason — Monaco should never be handed a position no file has.
	// `?settings=` opens the settings modal at one section (F11), here for the
	// same reasons `?file=` is: deep links, reload survival, back-closes.
	validateSearch: (
		search: Record<string, unknown>,
	): {
		file?: string;
		diff?: DiffMode;
		line?: number;
		col?: number;
		settings?: SettingsSection;
	} => ({
		file: typeof search.file === 'string' && search.file ? search.file : undefined,
		diff: isDiffMode(search.diff) ? search.diff : undefined,
		line: parsePosition(search.line),
		col: parsePosition(search.col),
		settings: settingsSectionOf(search.settings),
	}),
	// **`file` and `diff` survive a navigation** (F7). They are the viewer's
	// state, and the viewer is app-level: switching session, starting a new one
	// or opening the project's Routines tab all navigate to a route that never
	// asked about a file, and without this the param is dropped and the pane you
	// were reading in goes blank. The strip's own persistence could not save it
	// — `?file=` is the live answer, and nothing was putting it back.
	//
	// A middleware rather than a `search` prop on each of the ten links that
	// navigate: one of them is `useStartSession`, so the next link someone adds
	// would have to remember too.
	//
	// It fills a *missing* key only, which is what keeps the two ways out
	// working: `close()` spells `file: undefined`, so the key is present and not
	// refilled, and browser-back is a history pop that never runs middlewares at
	// all. `line`/`col` are deliberately not retained — a position is a one-shot
	// instruction to reveal something, not a property of the file being open.
	// **`file` and `diff` survive a navigation that never mentioned them**
	// (F7, ADR-0042).
	// Switching session, starting a new one, or going back to the project all
	// go through a `<Link>` that asks for a route and nothing else, and without
	// this the viewer's params are dropped and the pane you were reading in goes
	// blank. The strip's own persistence could not save it: `?file=` is the live
	// answer, and nothing was putting it back.
	//
	// A middleware rather than a `search` prop on each of the fifteen call sites
	// that navigate — one of them is `useStartSession`, so the next link someone
	// adds would have to remember too.
	//
	// **The strip is what says a close is a close.** A navigation and a close
	// look identical from here — both arrive with no `file` — so the discriminator
	// has to come from outside the URL, and `activeByCheckout` already is one:
	// `ViewerPane` drops the tab before it clears the param, so by the time this
	// runs a real close has left no record of the file and a navigation still
	// has one. `retainSearchParams` cannot be used for the same reason: it fills
	// a *missing* key, and `validateSearch` below spells every key out, so there
	// is never one missing.
	//
	// `line` and `col` are deliberately not carried: a position is a one-shot
	// instruction to reveal something, not a property of the file being open.
	search: {
		middlewares: [
			({ search, next }) => {
				const result = next(search);
				const file = search.file;
				if (result.file !== undefined || typeof file !== 'string' || !file) return result;
				const { checkout, activeByCheckout } = useViewerStore.getState();
				if (!checkout || activeByCheckout[checkout] !== file) return result;
				return { ...result, file, diff: search.diff };
			},
		],
	},
	component: RootLayout,
});
