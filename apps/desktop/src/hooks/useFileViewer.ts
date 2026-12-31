import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';
import { isWithin, rebasePath } from '@lib/paths';
import { tabsFor, useViewerStore } from '@store/viewerStore';

/**
 * Which two revisions a diff compares (specs/05-features.md F13). The value
 * follows the Changes row's group, because a staged row has no side on disk.
 *
 * - `staged`   HEAD ↔ index
 * - `unstaged` index ↔ worktree
 * - `head`     HEAD ↔ worktree, used for conflicted rows
 *
 * A fourth form arrives with F18: `<parent>..<sha>`, a commit against its first
 * parent. Git's own range notation, with **both ends explicit** so nothing in the
 * renderer has to resolve `sha^`. The left side is empty for a root commit, whose
 * parent is the empty tree.
 */
export type DiffMode = 'staged' | 'unstaged' | 'head' | `${string}..${string}`;

const DIFF_MODES: DiffMode[] = ['staged', 'unstaged', 'head'];

/** A full SHA either side, and an empty left for a root commit. Strict on
 *  purpose: this validates a hand-edited URL, and a loose pattern would let
 *  `..` alone through as a diff of nothing against nothing. */
const COMMIT_RANGE = /^(?:[0-9a-f]{40})?\.\.[0-9a-f]{40}$/;

export function isDiffMode(value: unknown): value is DiffMode {
	if (typeof value !== 'string') return false;
	return DIFF_MODES.includes(value as DiffMode) || COMMIT_RANGE.test(value);
}

/** The two commits a range compares, or null when the mode isn't a range.
 *  A null `left` is the empty tree — a root commit's files are all additions. */
export function parseCommitRange(mode: DiffMode): { left: string | null; right: string } | null {
	if (!COMMIT_RANGE.test(mode)) return null;
	const [left, right] = mode.split('..');
	return { left: left || null, right };
}

/** A 1-based position, or null for "wherever the file starts".
 *
 *  1-based because that is what `foo.ts:42:7` means to everyone who writes one,
 *  and what Monaco's `setPosition` expects — no off-by-one lives in between. */
export interface ViewerPosition {
	line: number;
	col: number | null;
}

/** A line or column out of the URL. Rejects 0, negatives, fractions and
 *  anything non-numeric, so a hand-edited URL cannot reach Monaco with a
 *  position no file has. */
export function parsePosition(value: unknown): number | undefined {
	if (typeof value !== 'string' && typeof value !== 'number') return undefined;
	const n = Number(value);
	return Number.isInteger(n) && n >= 1 ? n : undefined;
}

/** How the viewer is opened. All optional: the tree passes none of it, the
 *  Changes tab passes `diff`, a terminal link (F19) passes a position.
 *
 *  `preview` is the tab this open makes (ADR-0037): a single click in the tree
 *  passes it, everything else lands a tab that stays. */
interface OpenOptions {
	diff?: DiffMode;
	line?: number;
	col?: number;
	preview?: boolean;
	/** Whether the pane takes keyboard focus (ADR-0048). **Default true**,
	 *  because a human opening a file is looking at it, and `Escape` and the
	 *  pane's other keys are only reachable from inside it.
	 *
	 *  **A machine open passes `false`**: the checkout re-seed on a subject
	 *  change (F21) and the agent's own `openFile` over the IDE bridge (F20) are
	 *  the two, and neither is a gesture anybody just made — taking the caret
	 *  out of the terminal for either is the ambush this app does not do. */
	focus?: boolean;
}

/**
 * What the viewer is showing, held in the URL as `?file=<absolute path>` and
 * optionally `&diff=<mode>` (F7, F13) or `&line=`/`&col=` (F19).
 *
 * The URL rather than a store so it survives reload and HMR, so browser-back
 * closes the viewer, and because the per-project tab system grows out of the
 * same place — `?file=` becomes a list of open paths. `validateSearch` lives on
 * the root route, so every route inherits all four params.
 */
export function useFileViewer(): {
	path: string | null;
	diff: DiffMode | null;
	position: ViewerPosition | null;
	open: (path: string, opts?: OpenOptions) => void;
	close: () => void;
	follow: (from: string, to: string) => void;
	closeUnder: (paths: readonly string[]) => void;
} {
	const search = useSearch({ strict: false }) as {
		file?: string;
		diff?: DiffMode;
		line?: number;
		col?: number;
	};
	const navigate = useNavigate();
	const router = useRouter();

	const open = useCallback(
		(path: string, opts?: OpenOptions) => {
			// Every field is spelled out, `undefined` included: opening a file from
			// the tree after a diff must drop the mode, and clicking a plain path
			// after a `foo.ts:42` link must drop the position. Inheriting either
			// would put the viewer somewhere nobody asked it to go.
			void navigate({
				to: '.',
				search: (prev) => ({
					...prev,
					file: path,
					diff: opts?.diff,
					line: opts?.line,
					col: opts?.col,
				}),
			});
			// **Every route into the viewer passes through here** — the tree, the
			// Changes list, a terminal link (F19), the IDE bridge (F20) — which is
			// why the strip of open files is written from this one place rather
			// than from each caller (ADR-0037). Read through `getState` because the
			// checkout the tabs belong to is the store's business, not the
			// caller's.
			useViewerStore.getState().openTab(path, { preview: opts?.preview, diff: opts?.diff ?? null });
			// **And the pane takes focus** (ADR-0048), asked for here for the same
			// reason the tab is written here: every route into the viewer passes
			// through this one call. The request is left in the store keyed by the
			// path, because the first open is what mounts the pane — there is
			// nothing to focus yet at this point in the frame.
			if (opts?.focus !== false) useViewerStore.getState().requestFocus(path);
		},
		[navigate],
	);

	const close = useCallback(() => {
		void navigate({
			to: '.',
			search: (prev) => ({
				...prev,
				file: undefined,
				diff: undefined,
				line: undefined,
				col: undefined,
			}),
		});
	}, [navigate]);

	/**
	 * Keep showing a file that was renamed, or that is under a folder that was
	 * (F12). The strip is moved first: `AppShell` gives a file with no tab a new
	 * preview tab.
	 *
	 * In place of the current entry, so that going back does not lead to a path
	 * with nothing at it. The diff goes for the reason `withMovedTabs` gives, and the
	 * position because it is a jump already made: the view of the new path would make
	 * it again, and take focus from the tree.
	 */
	const follow = useCallback(
		(from: string, to: string) => {
			useViewerStore.getState().movePaths(from, to);
			void navigate({
				to: '.',
				replace: true,
				search: (prev) =>
					prev.file && isWithin(prev.file, from)
						? {
								...prev,
								file: rebasePath(prev.file, from, to),
								diff: undefined,
								line: undefined,
								col: undefined,
							}
						: prev,
			});
		},
		[navigate],
	);

	/**
	 * Close the files that were deleted (F12), and show the next open one, or
	 * nothing, when the one in front was among them.
	 *
	 * In place of the current entry, for the reason `follow` gives, and without
	 * asking for focus: whoever deleted the file is in the tree.
	 */
	const closeUnder = useCallback(
		(paths: readonly string[]) => {
			const { file } = router.state.location.search as { file?: string };
			const store = useViewerStore.getState();
			let next = file ?? null;
			for (const path of paths) next = store.closeUnder(path, next);
			if (next === (file ?? null)) return;
			const { checkout } = store;
			const tab = tabsFor(useViewerStore.getState(), checkout).find((t) => t.path === next);
			void navigate({
				to: '.',
				replace: true,
				search: (prev) => ({
					...prev,
					file: next ?? undefined,
					diff: tab?.diff ?? undefined,
					line: undefined,
					col: undefined,
				}),
			});
		},
		[navigate, router],
	);

	const line = search.file ? parsePosition(search.line) : undefined;
	const col = parsePosition(search.col) ?? null;
	// **One object per position, not per render** (PERF-30). `Editor` keys its
	// create effect on it, so a fresh `{ line, col }` on every host render —
	// every frame of a panel drag — disposed and rebuilt Monaco for a file
	// opened at a line.
	const position = useMemo(() => (line ? { line, col } : null), [line, col]);

	return {
		path: search.file ?? null,
		// A `diff` with no `file` is meaningless — treat it as absent rather than
		// letting a hand-edited URL open a diff of nothing.
		diff: search.file && isDiffMode(search.diff) ? search.diff : null,
		// A column without a line is the same kind of nonsense, so the line is
		// what gates the whole position.
		position,
		open,
		close,
		follow,
		closeUnder,
	};
}
