import { legacyDiffInline } from '@store/diffInlineHandover';
import { clampViewerWidth, DEFAULT_VIEWER_WIDTH } from '@lib/viewerLayout';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isWithin, rebasePath } from '@lib/paths';
import { deferredLocalStorage } from '@lib/persistStorage';

/** Narrower than this and file names are unreadable; wider and the terminal
 *  loses more columns than the tree is worth.
 *
 *  **The floor is what the header needs**, since a header that cannot fit its own
 *  tabs means the floor is wrong. At 256 that is five tab icons, a three-character
 *  count on Changes, and the three buttons Files has (collapse, refresh, close),
 *  with about 10px to spare. The tabs' names are not part of it: they are drawn
 *  only when all of them fit (Q18). A stored width below this is re-clamped on the
 *  next launch, so no migration is needed. */
export const MIN_PANEL_WIDTH = 256;
export const MAX_PANEL_WIDTH = 600;
export const DEFAULT_PANEL_WIDTH = 288;

/** What the panel is worth when it holds the tree *and* the viewer under it
 *  (ADR-0037). A second remembered width rather than one shared with the column
 *  layout: 288px is a good tree and a bad split, and 420 is the other way
 *  round. */
const DEFAULT_SPLIT_PANEL_WIDTH = 420;

/** Pure so the drag maths can be unit-tested without a pointer.
 *
 *  **The ceiling is an argument now.** `MAX_PANEL_WIDTH`'s fixed 600 was chosen
 *  when the panel only ever held a tree; with the viewer inside it the ceiling
 *  has to be the shell minus everything that is not the panel, or a laptop
 *  window ends up with a wide panel and a 300px session (ADR-0037,
 *  `lib/viewerLayout.ts`). Called with no ceiling it behaves exactly as it did.
 *
 *  A ceiling under the floor loses to the floor: a shell too narrow for both is
 *  a shell where the panel is already at its minimum, and returning something
 *  below `MIN_PANEL_WIDTH` would give the panel a header it cannot lay out. */
export function clampPanelWidth(width: number, max: number = MAX_PANEL_WIDTH): number {
	if (!Number.isFinite(width)) return DEFAULT_PANEL_WIDTH;
	const ceiling = Number.isFinite(max) ? max : MAX_PANEL_WIDTH;
	return Math.max(MIN_PANEL_WIDTH, Math.min(ceiling, Math.round(width)));
}

/** Shorter than this and the commit detail can't show a subject and one file
 *  row; taller and the graph it belongs to stops being a graph. */
export const MIN_DETAIL_HEIGHT = 96;
export const MAX_DETAIL_HEIGHT = 600;

/**
 * **Raised from 200 on 2026-08-18, with the pane's tabs** (F18). At 200 the
 * chrome — subject, body, author, parents, the Changes heading — could fill the
 * pane on its own, so clicking a commit showed everything about it except the
 * thing you clicked for. Tabs fixed the cause; this fixes the symptom, and the
 * two are worth keeping separate because a 280px pane full of prose would still
 * have been wrong.
 *
 * 280 is about eight file rows once the ~54px of header and tab strip are taken
 * out. Deliberately not more: the graph above it is the reason the pane exists.
 */
export const DEFAULT_DETAIL_HEIGHT = 280;

/** What `DEFAULT_DETAIL_HEIGHT` used to be, kept only for the v1→v2 migration
 *  below. Do not use it for anything else. */
const LEGACY_DEFAULT_DETAIL_HEIGHT = 200;

export function clampDetailHeight(height: number): number {
	if (!Number.isFinite(height)) return DEFAULT_DETAIL_HEIGHT;
	return Math.min(MAX_DETAIL_HEIGHT, Math.max(MIN_DETAIL_HEIGHT, Math.round(height)));
}

/** The viewer's height when it is split under the tree (ADR-0037). Shorter than
 *  the floor and Monaco shows four lines and its own chrome; taller than the
 *  ceiling and the tree it is meant to be browsed from is gone. The shape is
 *  the graph's detail pane above — the values are not, because that pane docks
 *  under a graph and this one docks under a tree you keep clicking. */
export const MIN_VIEWER_HEIGHT = 140;
export const MAX_VIEWER_HEIGHT = 900;
export const DEFAULT_VIEWER_HEIGHT = 340;

export function clampViewerHeight(height: number): number {
	if (!Number.isFinite(height)) return DEFAULT_VIEWER_HEIGHT;
	return Math.min(MAX_VIEWER_HEIGHT, Math.max(MIN_VIEWER_HEIGHT, Math.round(height)));
}

/** Shorter than this and the shell is a two-line window that scrolls its own
 *  prompt off; taller and the agent it sits under stops being readable. */
export const MIN_SHELL_HEIGHT = 96;
export const MAX_SHELL_HEIGHT = 800;

/** About sixteen rows plus the 30px strip — enough for a test summary or a
 *  `git status` without dragging, which is what the footer is for (F23).
 *
 *  **One value for every session, not one per session.** A height you dragged is
 *  layout (ADR-0013), and a per-session map would be a persisted record keyed by
 *  ids that outlive the sessions in it — the thing `expandedByProject` refuses
 *  to persist for the same reason. */
export const DEFAULT_SHELL_HEIGHT = 260;

export function clampShellHeight(height: number): number {
	if (!Number.isFinite(height)) return DEFAULT_SHELL_HEIGHT;
	return Math.min(MAX_SHELL_HEIGHT, Math.max(MIN_SHELL_HEIGHT, Math.round(height)));
}

/**
 * `current` plus every path in `paths`.
 *
 * Pure, like the clamps above, so the one property that matters can be pinned
 * without a store: revealing a path (F19) expands a whole ancestor chain of
 * which most entries are usually open already, and `toggleExpanded` would close
 * exactly those. Returns `current` untouched for an empty list so a no-op
 * reveal doesn't churn a new Set through every subscriber.
 */
export function withExpanded(
	current: ReadonlySet<string> | undefined,
	paths: string[],
): Set<string> {
	const next = new Set(current ?? []);
	for (const path of paths) next.add(path);
	return next;
}

/** The panel's tabs (F12, F13, F18, F33, F34). Hardcoded rather than a registry —
 *  see 07-open-questions.md Q18, amended when the graph took a third slot and
 *  again when pull requests took a fourth and issues a fifth. `pr` is shown only
 *  on a forge's checkout and `issues` only for a project with a tracker; either
 *  one stored elsewhere draws the Files tab rather than nothing. */
export type PanelTab = 'files' | 'changes' | 'graph' | 'issues' | 'pr';

/** A file or folder that has no name yet, and so is not on disk (F12). */
export interface NewEntry {
	kind: 'file' | 'folder';
	/** The folder it will be in. */
	parent: string;
	/** The row it was asked from, which takes focus back when it is given up. */
	from: string;
}

interface PanelState {
	/** Is the file tree panel showing? Persisted. */
	open: boolean;
	/** Which tab is showing. Persisted app-wide rather than per project: a tab
	 *  choice is a habit, not a fact about a project. Not changed
	 *  programmatically — a strip that moves under you while you type into the
	 *  terminal below it is worse than no strip (Q18).
	 *
	 *  **One exception, added with F19**: revealing a directory you just clicked
	 *  in the terminal switches to `files`. The rule above is about a surface
	 *  moving *while you type*; this is the direct answer to a click you just
	 *  made, and taking you to a tree that isn't showing would be no answer at
	 *  all. `useRevealInTree` is the only caller allowed to do it. */
	tab: PanelTab;
	/** Panel width in px. Persisted. */
	width: number;
	/** Expanded directory paths, **keyed by the checkout the tree is rooted at**
	 *  (F21) — not by the project id, which this used to be.
	 *
	 *  The map holds *absolute* paths, so a project with more than one worktree
	 *  would seed one tree with paths belonging to another, every one of them
	 *  missing. The project id stops being an identity the moment the panel's root
	 *  can move without the route changing, and the checkout path is what the
	 *  paths inside are actually relative to.
	 *
	 *  Deliberately NOT persisted: a path that existed last session may be gone,
	 *  and restoring a half-open tree of stale paths is worse than starting
	 *  collapsed. */
	expandedByCheckout: Record<string, Set<string>>;
	/** Selected rows, for highlight and for what "add to agent context" acts on (F20).
	 *
	 *  A set rather than one path since multi-select landed. Not persisted, like
	 *  `expandedByCheckout` and for the same reason: it names paths that may not
	 *  exist next launch, and a restored selection nobody made is worse than
	 *  none. */
	selectedPaths: ReadonlySet<string>;
	/** The checkout those rows are in. Not persisted, like them. */
	shownRoot: string | null;
	/** What is being named in the tree, if anything. Not persisted. */
	creating: NewEntry | null;
	/** The row a shift-click measures its range from — the last one selected
	 *  outright or toggled. Null when nothing has been clicked yet. */
	anchorPath: string | null;
	/** Height of the commit detail docked under the graph, in px. Persisted: it
	 *  is a preference about how much history you want to see at once, and it
	 *  survives a reload the same way `width` does (F18). */
	detailHeight: number;
	/** Height of the shell split under a session's terminal, in px (F23).
	 *  Persisted, and **one value for every session** — see
	 *  `DEFAULT_SHELL_HEIGHT`. */
	shellHeight: number;
	/** The panel's width while the viewer is split under the tree (ADR-0037).
	 *  Separate from `width` so each layout restores what you dragged *it* to. */
	splitWidth: number;
	/** The viewer's own column width, when the shell is wide enough for one
	 *  (ADR-0037). Its ceiling is the shell's, so the setter takes one. */
	viewerWidth: number;
	/** Height of the viewer split under the tree, in px (ADR-0037). */
	viewerHeight: number;

	toggle: () => void;
	setOpen: (open: boolean) => void;
	setTab: (tab: PanelTab) => void;
	/** `max` is the shell-relative ceiling (ADR-0037); omitted, the historical
	 *  `MAX_PANEL_WIDTH` applies. */
	setWidth: (width: number, max?: number) => void;
	setSplitWidth: (width: number, max?: number) => void;
	setViewerWidth: (width: number, max: number) => void;
	setViewerHeight: (height: number) => void;
	setDetailHeight: (height: number) => void;
	setShellHeight: (height: number) => void;
	toggleExpanded: (checkout: string, path: string) => void;
	/** Follow a rename: what is expanded and what is selected (F12). */
	movePaths: (from: string, to: string) => void;
	/** The tree shows this checkout now. A selection is of rows on screen, so one made
	 *  in another checkout goes: the actions on it can delete. So does a name being
	 *  typed there. */
	showRoot: (root: string) => void;
	/** Open the row a new file or folder is named in, and the folder around it. */
	startCreating: (checkout: string, creating: NewEntry) => void;
	stopCreating: () => void;
	/** Forget a path that was deleted, and what was under it. */
	dropPaths: (path: string) => void;
	/** Expand all of these, idempotently. Revealing a path needs this rather
	 *  than `toggleExpanded`: most of the ancestors are usually open already,
	 *  and toggling would close exactly the ones you needed. */
	expandAll: (checkout: string, paths: string[]) => void;
	/** Expand the root once, the first time this checkout's tree is shown. A
	 *  checkout with an existing (even empty) entry has been seeded already, so a
	 *  deliberate collapse-all is not undone on the next render. */
	seedRoot: (checkout: string) => void;
	collapseAll: (checkout: string) => void;
	/** Select exactly this row, dropping any other, and make it the anchor. The
	 *  plain-click case. */
	select: (path: string | null) => void;
	/** Add or remove one row, and make it the anchor. Ctrl/Cmd-click. */
	toggleSelected: (path: string) => void;
	/** Select exactly these, leaving the anchor where it is. Shift-click hands
	 *  in the run it worked out; the store does not know the tree's shape. */
	selectRange: (paths: string[]) => void;
}

/** Exactly what `partialize` writes, and therefore what `migrate` is handed and
 *  must hand back. Named so the two cannot drift: a field added to one and not
 *  the other is a migration that silently drops a preference. */
type PersistedPanelState = Pick<
	PanelState,
	| 'open'
	| 'width'
	| 'tab'
	| 'detailHeight'
	| 'shellHeight'
	| 'splitWidth'
	| 'viewerWidth'
	| 'viewerHeight'
>;

/** `factorai.panel` as v2 wrote it. Only the v2→v3 migration below sees this
 *  shape, and it exists so the field it drops can be named rather than cast. */
type PanelStateV2 = PersistedPanelState & { diffInline?: boolean };

export const usePanelStore = create<PanelState>()(
	persist(
		(set, get) => ({
			open: false,
			tab: 'files',
			width: DEFAULT_PANEL_WIDTH,
			expandedByCheckout: {},
			selectedPaths: new Set<string>(),
			shownRoot: null,
			creating: null,
			anchorPath: null,
			detailHeight: DEFAULT_DETAIL_HEIGHT,
			shellHeight: DEFAULT_SHELL_HEIGHT,
			splitWidth: DEFAULT_SPLIT_PANEL_WIDTH,
			viewerWidth: DEFAULT_VIEWER_WIDTH,
			viewerHeight: DEFAULT_VIEWER_HEIGHT,

			toggle: () => set((s) => ({ open: !s.open })),
			setOpen: (open) => set({ open }),
			setTab: (tab) => set({ tab }),
			setWidth: (width, max) => set({ width: clampPanelWidth(width, max) }),
			setSplitWidth: (width, max) => set({ splitWidth: clampPanelWidth(width, max) }),
			setViewerWidth: (width, max) => set({ viewerWidth: clampViewerWidth(width, max) }),
			setViewerHeight: (height) => set({ viewerHeight: clampViewerHeight(height) }),
			setDetailHeight: (height) => set({ detailHeight: clampDetailHeight(height) }),
			setShellHeight: (height) => set({ shellHeight: clampShellHeight(height) }),

			toggleExpanded: (checkout, path) =>
				set((s) => {
					const next = new Set(s.expandedByCheckout[checkout] ?? []);
					if (!next.delete(path)) next.add(path);
					return { expandedByCheckout: { ...s.expandedByCheckout, [checkout]: next } };
				}),

			expandAll: (checkout, paths) =>
				set((s) => {
					if (!paths.length) return s;
					return {
						expandedByCheckout: {
							...s.expandedByCheckout,
							[checkout]: withExpanded(s.expandedByCheckout[checkout], paths),
						},
					};
				}),

			seedRoot: (checkout) =>
				set((s) =>
					s.expandedByCheckout[checkout]
						? s
						: {
								expandedByCheckout: {
									...s.expandedByCheckout,
									[checkout]: new Set([checkout]),
								},
							},
				),

			collapseAll: (checkout) =>
				set((s) => ({
					expandedByCheckout: { ...s.expandedByCheckout, [checkout]: new Set<string>() },
				})),

			select: (path) =>
				set({ selectedPaths: path ? new Set([path]) : new Set<string>(), anchorPath: path }),

			toggleSelected: (path) =>
				set((s) => {
					const next = new Set(s.selectedPaths);
					if (!next.delete(path)) next.add(path);
					// The anchor moves even when the click *removed* the row: a shift
					// range afterwards should measure from where you last acted, which
					// is here either way.
					return { selectedPaths: next, anchorPath: path };
				}),

			movePaths: (from, to) =>
				set((s) => {
					const moved = (paths: ReadonlySet<string>) =>
						new Set([...paths].map((path) => rebasePath(path, from, to)));
					return {
						expandedByCheckout: Object.fromEntries(
							Object.entries(s.expandedByCheckout).map(([checkout, paths]) => [
								checkout,
								moved(paths),
							]),
						),
						selectedPaths: moved(s.selectedPaths),
						anchorPath: s.anchorPath && rebasePath(s.anchorPath, from, to),
					};
				}),

			showRoot: (root) =>
				set((s) => {
					if (s.shownRoot === root) return s;
					const before = s.shownRoot;
					// A reveal selects before a closed panel opens on the new checkout.
					const kept = [...s.selectedPaths].filter(
						(path) => isWithin(path, root) && !(before && isWithin(path, before)),
					);
					return {
						shownRoot: root,
						selectedPaths: new Set(kept),
						anchorPath: kept[0] ?? null,
						creating: null,
					};
				}),
			startCreating: (checkout, creating) => {
				get().expandAll(checkout, [creating.parent]);
				set({ creating });
			},
			stopCreating: () => set({ creating: null }),

			dropPaths: (path) =>
				set((s) => {
					const left = (paths: ReadonlySet<string>) =>
						new Set([...paths].filter((p) => !isWithin(p, path)));
					return {
						expandedByCheckout: Object.fromEntries(
							Object.entries(s.expandedByCheckout).map(([checkout, paths]) => [
								checkout,
								left(paths),
							]),
						),
						selectedPaths: left(s.selectedPaths),
						anchorPath: s.anchorPath && isWithin(s.anchorPath, path) ? null : s.anchorPath,
					};
				}),

			selectRange: (paths) => set({ selectedPaths: new Set(paths) }),
		}),
		{
			name: 'factorai.panel',
			// Deferred rather than written on every `set` (PERF-12) — see
			// `lib/persistStorage`.
			storage: deferredLocalStorage(),
			version: 3,
			/**
			 * v1 → v2: `DEFAULT_DETAIL_HEIGHT` went 200 → 280.
			 *
			 * A raised default reaches nobody on its own — this value has persisted
			 * since F18 shipped, so every existing install would have kept the 200
			 * the change exists to get away from, and the fix would have looked like
			 * it did nothing.
			 *
			 * **Only a height that is exactly the old default moves.** Any other
			 * number is one somebody dragged to, and overwriting a deliberate choice
			 * to deliver a new default is the worse failure of the two — it is also
			 * unrecoverable, since nothing records what they had.
			 *
			 * v2 → v3: `diffInline` leaves for `prefsStore` (F11, ADR-0013). It is a
			 * preference, not layout — nobody drags a diff mode — and it was parked
			 * here for want of anywhere better. **Dropping the key is all this
			 * does**; carrying the value across is `diffInlineHandover`'s job,
			 * because the store that needs it is the other one and it has to read it
			 * before this migration rewrites the entry.
			 */
			migrate: (persisted, version) => {
				const state = persisted as PanelStateV2 | undefined;
				if (!state) return state;
				let next = state;
				if (version < 2 && next.detailHeight === LEGACY_DEFAULT_DETAIL_HEIGHT) {
					next = { ...next, detailHeight: DEFAULT_DETAIL_HEIGHT };
				}
				if (version < 3 && 'diffInline' in next) {
					// Read before this line runs, at module scope, by both stores.
					legacyDiffInline();
					const { diffInline: _gone, ...rest } = next;
					next = rest;
				}
				return next;
			},
			// Only the preferences round-trip to storage. Sets aren't
			// JSON-serialisable anyway, and see `expandedByCheckout` above.
			partialize: (s): PersistedPanelState => ({
				open: s.open,
				width: s.width,
				tab: s.tab,
				detailHeight: s.detailHeight,
				shellHeight: s.shellHeight,
				splitWidth: s.splitWidth,
				viewerWidth: s.viewerWidth,
				viewerHeight: s.viewerHeight,
			}),
		},
	),
);

/** Expanded paths for a checkout — stable empty set so selectors don't churn. */
const EMPTY: ReadonlySet<string> = new Set();

export function expandedFor(state: PanelState, checkout: string | undefined): ReadonlySet<string> {
	if (!checkout) return EMPTY;
	return state.expandedByCheckout[checkout] ?? EMPTY;
}
