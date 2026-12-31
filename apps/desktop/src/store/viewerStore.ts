import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { DiffMode } from '@hooks/useFileViewer';
import type { ViewerHost } from '@lib/viewerLayout';
import { isWithin, rebasePath } from '@lib/paths';
import { deferredLocalStorage } from '@lib/persistStorage';

/**
 * One open file in the viewer's strip (F7, ADR-0037).
 *
 * `diff` is on the tab rather than only in the URL so that switching away from
 * a diff and back returns to the diff: one path is one tab whichever way you
 * are reading it, and the mode belongs to the tab the way a scroll position
 * would.
 */
export interface ViewerTab {
	path: string;
	/** A preview tab is the one the next single click replaces — VSCode's
	 *  idiom, and the reason clicking through a tree does not leave forty tabs
	 *  behind. A double-click on the row or on the tab pins it. */
	preview: boolean;
	diff: DiffMode | null;
}

interface OpenOptions {
	preview?: boolean;
	diff?: DiffMode | null;
}

/**
 * `tabs` with `path` open.
 *
 * Pure so the one rule worth pinning can be tested without a store: a preview
 * open **replaces the existing preview tab in place** rather than appending, so
 * the strip does not grow while you browse, and the replacement keeps the
 * position the preview held.
 */
export function withOpenTab(tabs: ViewerTab[], path: string, opts: OpenOptions = {}): ViewerTab[] {
	const diff = opts.diff ?? null;
	const at = tabs.findIndex((t) => t.path === path);
	if (at >= 0) {
		const existing = tabs[at];
		// An explicit open pins a tab that was a preview; a preview open leaves a
		// pinned tab pinned. Reopening never demotes.
		const next: ViewerTab = { path, preview: existing.preview && opts.preview === true, diff };
		const copy = [...tabs];
		copy[at] = next;
		return copy;
	}
	const fresh: ViewerTab = { path, preview: opts.preview === true, diff };
	if (!opts.preview) return [...tabs, fresh];
	const previewAt = tabs.findIndex((t) => t.preview);
	if (previewAt === -1) return [...tabs, fresh];
	const copy = [...tabs];
	copy[previewAt] = fresh;
	return copy;
}

/** `tabs` without `path`. Returns the same array when nothing matched, so a
 *  close of something already closed doesn't churn subscribers. */
export function withoutTab(tabs: ViewerTab[], path: string): ViewerTab[] {
	const at = tabs.findIndex((t) => t.path === path);
	if (at === -1) return tabs;
	return [...tabs.slice(0, at), ...tabs.slice(at + 1)];
}

/** `tabs` with `path` pinned. */
export function withPinnedTab(tabs: ViewerTab[], path: string): ViewerTab[] {
	return tabs.map((t) => (t.path === path ? { ...t, preview: false } : t));
}

/**
 * `tabs` after `from` was renamed to `to`: the file itself, or every open file
 * under a renamed folder (F12).
 *
 * A moved diff becomes the file. Git still knows it by its old name, so the diff
 * of the new one would be an addition of everything. A tab that already had the
 * new name was showing a file that had gone, and gives way to the one that came.
 */
export function withMovedTabs(tabs: ViewerTab[], from: string, to: string): ViewerTab[] {
	if (!tabs.some((t) => isWithin(t.path, from))) return tabs;
	return tabs
		.filter((t) => isWithin(t.path, from) || !isWithin(t.path, to))
		.map((t) =>
			isWithin(t.path, from) ? { ...t, path: rebasePath(t.path, from, to), diff: null } : t,
		);
}

/**
 * What to show after closing `closed`.
 *
 * The tab that took the closed one's place, or the last one when the closed tab
 * was last — the same answer every editor gives, and the reason closing a run
 * of tabs from the right doesn't jump the selection to the far end. Null when
 * nothing is left, which closes the viewer.
 */
export function nextActivePath(
	tabs: ViewerTab[],
	closed: string,
	active: string | null,
): string | null {
	if (active !== closed) return active;
	const at = tabs.findIndex((t) => t.path === closed);
	if (at === -1) return active;
	const remaining = [...tabs.slice(0, at), ...tabs.slice(at + 1)];
	if (!remaining.length) return null;
	return remaining[Math.min(at, remaining.length - 1)].path;
}

/**
 * `tabs` without those at or under `path`, and what to show then: the first tab
 * kept after the one in front, or the last, as for a single close.
 */
export function withoutTabsUnder(
	tabs: ViewerTab[],
	path: string,
	active: string | null,
): { tabs: ViewerTab[]; active: string | null } {
	const goes = (file: string) => isWithin(file, path);
	const kept = tabs.filter((t) => !goes(t.path));
	if (active === null || !goes(active)) return { tabs: kept, active };
	const at = tabs.findIndex((t) => t.path === active);
	const next = tabs.slice(at + 1).find((t) => !goes(t.path)) ?? kept[kept.length - 1];
	return { tabs: kept, active: next?.path ?? null };
}

/** Which checkout the viewer is showing, as the two things that identify one:
 *  the project the route is on, and the checkout that project resolved to. */
export interface ViewerSubject {
	projectId: string | undefined;
	root: string;
}

/** What the pane should do when the subject in front changes. Not exported:
 *  every caller reads it off `viewerHandoff`'s return. */
type ViewerHandoff = { kind: 'keep' } | { kind: 'close' } | { kind: 'restore'; path: string };

/**
 * What the viewer shows when the subject in front changes (F7, F21, ADR-0043).
 *
 * `?file=` rides across a navigation (ADR-0042), which is right while the
 * subject holds and wrong the moment it does not: the strip is per checkout,
 * and a path from another project is not in this one's tree. Three answers,
 * first match wins:
 *
 * - **restore** — this checkout has a file of its own on record. It wins over
 *   everything, including a carried path, on a switch and on a cold launch with
 *   nothing in the URL.
 * - **close** — the project changed and what is showing is not inside the new
 *   checkout. That path belongs to the strip we just left; carrying it would
 *   show one project's file over another project's tree, and the adopt rule in
 *   `AppShell` would then write it into this checkout's strip.
 * - **close** — the checkout changed inside one project and what is showing
 *   belongs to another of its checkouts (ADR-0076). Carried across, the adopt
 *   rule would copy it into this checkout's strip, and a close in the checkout
 *   it came from would leave the copy behind. "Belongs" is the deepest known
 *   checkout holding the path, so a worktree nested in the project's folder is
 *   not mistaken for the folder.
 * - **keep** — anything else. That includes the two-step resolve of a session
 *   in a worktree — the project's folder first, the worktree once
 *   `gitWorktrees` answers — because a deep link there names a file the
 *   worktree owns, and a file outside every checkout, which no strip owns. A
 *   null `previous` is the first resolve of a run.
 */
export function viewerHandoff(args: {
	previous: ViewerSubject | null;
	next: ViewerSubject;
	/** The file in `?file=`, which has ridden here from wherever it was open. */
	showing: string | null;
	/** `activeByCheckout` for the checkout being switched to. */
	last: string | undefined;
	/** `isWithin` from `@lib/paths`, passed so this stays free of imports it
	 *  would otherwise share with the tree — and so a test can name its own. */
	within: (path: string, root: string) => boolean;
	/** The deepest known checkout of this project holding `path`, or null when
	 *  none does — `checkoutContaining`'s answer, passed for the same reason. */
	owner: (path: string) => string | null;
}): ViewerHandoff {
	const { previous, next, showing, last, within, owner } = args;
	// The first resolve of a run. A URL that already names a file wins — a deep
	// link, a terminal click and the IDE bridge all arrive that way, and must not
	// be overwritten by history.
	if (previous === null)
		return !showing && last ? { kind: 'restore', path: last } : { kind: 'keep' };
	// Same checkout: the effect re-ran because `?file=` moved, and this rule has
	// no opinion about that. Restoring here would reopen the viewer the instant
	// you closed it, which is what ADR-0042 guarded with a `Set` of checkouts.
	if (previous.root === next.root) return { kind: 'keep' };
	if (last && last !== showing) return { kind: 'restore', path: last };
	if (!showing) return { kind: 'keep' };
	if (previous.projectId === next.projectId) {
		const home = owner(showing);
		return home === null || home === next.root ? { kind: 'keep' } : { kind: 'close' };
	}
	return within(showing, next.root) ? { kind: 'keep' } : { kind: 'close' };
}

/** What the pane does about a pending focus request. Not exported: every
 *  caller reads it off `viewerFocusVerdict`'s return. */
type FocusVerdict = 'wait' | 'drop' | 'take';

/**
 * Whether the viewer's pane takes keyboard focus now (F7, ADR-0048).
 *
 * A human open asks for focus, and the ask outlives the render it was made in:
 * opening the first file is what *mounts* the pane, so at the moment the
 * request is made there is no element to focus. It is held as the path it was
 * made for and answered on the render that shows it — which is also what stops
 * a request nobody answered being collected by an unrelated mount, the way a
 * host switch across the width threshold remounts the pane with a file already
 * showing.
 *
 * - **wait** — no request, or not for what the pane is showing yet.
 * - **drop** — answered, but focus stays where it is: the expanded modal owns
 *   focus while it is open, and focus already inside the pane is a reader on
 *   the tab strip or in the editor whom a `.focus()` on the pane would move
 *   backwards.
 * - **take** — the pane focuses itself.
 */
export function viewerFocusVerdict(args: {
	request: string | null;
	/** `?file=`, the path the pane is rendering. */
	showing: string | null;
	expanded: boolean;
	focusInside: boolean;
}): FocusVerdict {
	const { request, showing, expanded, focusInside } = args;
	if (!request || request !== showing) return 'wait';
	if (expanded || focusInside) return 'drop';
	return 'take';
}

/** One player's position at the moment it handed over. */
interface MediaPlayback {
	/** Seconds into the file. */
	time: number;
	/** Whether it was running, so the player taking over can carry on rather
	 *  than leaving the reader to press play again after an expand. */
	playing: boolean;
}

interface ViewerState {
	/**
	 * The checkout the open files belong to (F21) — the store's actions read it
	 * rather than taking it, so every caller that opens a file (the tree, the
	 * Changes list, a terminal link, the IDE bridge) can stay ignorant of it.
	 *
	 * Keyed by checkout and not by project for the same reason
	 * `expandedByCheckout` is: the paths are absolute, and a project with two
	 * worktrees is two trees whose files only look the same.
	 */
	checkout: string | null;
	tabsByCheckout: Record<string, ViewerTab[]>;
	/** The last file shown per checkout, so a relaunch comes back to it. `?file=`
	 *  is the live answer and does not persist — this is what re-seeds it. */
	activeByCheckout: Record<string, string>;
	/** The shell row's measured width, for the host rule. Not persisted: it is a
	 *  measurement, and next launch's window may be another size. */
	shellWidth: number;
	/** Which host is showing. Held rather than derived on the fly because the
	 *  rule is sticky — see `resolveViewerHost`. */
	host: ViewerHost;
	/** The demoted modal (ADR-0037): an explicit expand, never where a file
	 *  lands. */
	expanded: boolean;
	/**
	 * The path an open asked the pane to take keyboard focus for (ADR-0048),
	 * cleared the moment the pane answers it.
	 *
	 * Here rather than passed down because the two ends are not in the same
	 * tree: `useFileViewer.open` is called from the tree, the Changes list, a
	 * terminal link and a markdown link, and the pane is mounted by whichever
	 * host the width rule chose. Not persisted — a one-shot signal restored on
	 * launch would open the app with focus on a file nobody just asked for.
	 */
	focusRequest: string | null;
	/**
	 * Where a media file's playback was when its player handed over, keyed by
	 * path (F7, ADR-0057).
	 *
	 * The pane and the expanded modal are **both mounted** while the modal is
	 * open, each rendering its own `FileView`. That is invisible for text and
	 * two decoders for media, so the player that is not on screen pauses and
	 * leaves its position here for the one that is.
	 *
	 * Not persisted, and cleared when the tab closes: it exists to make one
	 * expand seamless, not to remember where you were in a recording last
	 * Tuesday. F7 says playback remembers nothing between opens.
	 */
	playback: Record<string, MediaPlayback>;

	setCheckout: (checkout: string | null) => void;
	setShellWidth: (width: number) => void;
	setHost: (host: ViewerHost) => void;
	setExpanded: (expanded: boolean) => void;
	/** Hand playback over: where this player was, and whether it was running. */
	handOverPlayback: (path: string, at: MediaPlayback) => void;
	/** Ask the pane to take focus once it is showing `path`. */
	requestFocus: (path: string) => void;
	clearFocusRequest: () => void;
	openTab: (path: string, opts?: OpenOptions) => void;
	pinTab: (path: string) => void;
	/** Drops the tab and answers what should be shown instead — null to close
	 *  the viewer. The caller navigates, because `?file=` is the router's. */
	closeTab: (path: string, active: string | null) => string | null;
	/** Follow a rename, in every checkout's strip. The caller moves `?file=`. */
	movePaths: (from: string, to: string) => void;
	/** Close every tab at or under a path that was deleted, in every checkout's
	 *  strip. `active` is what the URL shows; answers with what it should. */
	closeUnder: (path: string, active: string | null) => string | null;
}

type PersistedViewerState = Pick<ViewerState, 'tabsByCheckout' | 'activeByCheckout'>;

export const useViewerStore = create<ViewerState>()(
	persist(
		(set, get) => ({
			checkout: null,
			tabsByCheckout: {},
			activeByCheckout: {},
			shellWidth: 0,
			host: 'column',
			expanded: false,
			playback: {},
			focusRequest: null,

			setCheckout: (checkout) => set((s) => (s.checkout === checkout ? s : { checkout })),
			setShellWidth: (width) =>
				set((s) => (s.shellWidth === width ? s : { shellWidth: Math.round(width) })),
			setHost: (host) => set((s) => (s.host === host ? s : { host })),
			setExpanded: (expanded) => set((s) => (s.expanded === expanded ? s : { expanded })),
			handOverPlayback: (path, at) => set((s) => ({ playback: { ...s.playback, [path]: at } })),
			requestFocus: (path) => set({ focusRequest: path }),
			clearFocusRequest: () => set((s) => (s.focusRequest === null ? s : { focusRequest: null })),

			openTab: (path, opts) =>
				set((s) => {
					if (!s.checkout) return s;
					const tabs = s.tabsByCheckout[s.checkout] ?? [];
					return {
						tabsByCheckout: { ...s.tabsByCheckout, [s.checkout]: withOpenTab(tabs, path, opts) },
						activeByCheckout: { ...s.activeByCheckout, [s.checkout]: path },
					};
				}),

			pinTab: (path) =>
				set((s) => {
					if (!s.checkout) return s;
					const tabs = s.tabsByCheckout[s.checkout] ?? [];
					return {
						tabsByCheckout: { ...s.tabsByCheckout, [s.checkout]: withPinnedTab(tabs, path) },
					};
				}),

			closeTab: (path, active) => {
				const s = get();
				if (!s.checkout) return active;
				const tabs = s.tabsByCheckout[s.checkout] ?? [];
				const next = nextActivePath(tabs, path, active);
				const remaining = withoutTab(tabs, path);
				// The handover position dies with the tab. It exists to carry one
				// expand across, and a file reopened later starts at the top (F7).
				const { [path]: _closed, ...playback } = s.playback;
				set({
					tabsByCheckout: { ...s.tabsByCheckout, [s.checkout]: remaining },
					activeByCheckout: nextEntry(s.activeByCheckout, s.checkout, next),
					playback,
				});
				return next;
			},

			movePaths: (from, to) =>
				set((s) => ({
					tabsByCheckout: Object.fromEntries(
						Object.entries(s.tabsByCheckout).map(([checkout, tabs]) => [
							checkout,
							withMovedTabs(tabs, from, to),
						]),
					),
					activeByCheckout: Object.fromEntries(
						Object.entries(s.activeByCheckout).map(([checkout, path]) => [
							checkout,
							rebasePath(path, from, to),
						]),
					),
					playback: Object.fromEntries(
						Object.entries(s.playback).map(([path, at]) => [rebasePath(path, from, to), at]),
					),
					focusRequest: s.focusRequest && rebasePath(s.focusRequest, from, to),
				})),

			closeUnder: (path, active) => {
				const s = get();
				const tabsByCheckout: ViewerState['tabsByCheckout'] = {};
				let { activeByCheckout } = s;
				for (const [checkout, tabs] of Object.entries(s.tabsByCheckout)) {
					const left = withoutTabsUnder(tabs, path, activeByCheckout[checkout] ?? null);
					tabsByCheckout[checkout] = left.tabs;
					activeByCheckout = nextEntry(activeByCheckout, checkout, left.active);
				}
				const shown = withoutTabsUnder(tabsFor(s, s.checkout), path, active).active;
				set({
					tabsByCheckout,
					activeByCheckout,
					playback: Object.fromEntries(
						Object.entries(s.playback).filter(([file]) => !isWithin(file, path)),
					),
				});
				return shown;
			},
		}),
		{
			name: 'factorai.viewer',
			// Deferred rather than written on every `set` (PERF-12) — see
			// `lib/persistStorage`.
			storage: deferredLocalStorage(),
			version: 1,
			// Only the open files round-trip. The measured width, the host and the
			// expanded modal all describe this window right now.
			partialize: (s): PersistedViewerState => ({
				tabsByCheckout: s.tabsByCheckout,
				activeByCheckout: s.activeByCheckout,
			}),
		},
	),
);

/** `map` with `checkout` set to `value`, or with the entry removed for a null —
 *  so a checkout whose last tab was closed doesn't keep a path that would
 *  reopen the viewer on the next launch. */
function nextEntry(
	map: Record<string, string>,
	checkout: string,
	value: string | null,
): Record<string, string> {
	if (value) return { ...map, [checkout]: value };
	const { [checkout]: _gone, ...rest } = map;
	return rest;
}

/** Stable empty list so selectors don't churn on a checkout with nothing open. */
const NO_TABS: ViewerTab[] = [];

export function tabsFor(state: ViewerState, checkout: string | null): ViewerTab[] {
	if (!checkout) return NO_TABS;
	return state.tabsByCheckout[checkout] ?? NO_TABS;
}
