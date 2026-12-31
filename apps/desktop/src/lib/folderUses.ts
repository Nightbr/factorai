import type { GitWorktree, SessionSummary, TerminalStatusDto } from '@factorai/types';
import { basename, isWithin } from '@lib/paths';

/** Something that stops working when a folder moves or goes (F12). */
export interface FolderUse {
	kind: 'session' | 'worktree';
	/** Two sessions can have one title. */
	id: string;
	name: string;
}

/**
 * What is using any of `folders`: the running sessions that work in it, and the linked
 * worktrees it holds.
 *
 * A session counts by where it was started and by where it last was, since an
 * agent can move into a folder after its start (F21). The main checkout is not a
 * use: the tree is rooted in it, so it is never under one of its rows.
 */
export function folderUses(
	folders: readonly string[],
	terminals: readonly TerminalStatusDto[],
	sessions: readonly SessionSummary[],
	worktrees: readonly GitWorktree[],
): FolderUse[] {
	const inside = (path: string | null | undefined) =>
		Boolean(path && folders.some((folder) => isWithin(path, folder)));
	const running = terminals.flatMap((terminal): FolderUse[] => {
		if (!terminal.sessionId || terminal.status === 'stopped') return [];
		const session = sessions.find((s) => s.id === terminal.sessionId);
		if (!inside(terminal.cwd) && !inside(session?.lastCwd)) return [];
		const name = session?.title.trim() || 'New session';
		return [{ kind: 'session', id: terminal.id, name }];
	});
	const linked = worktrees
		.filter((w) => !w.isMain && w.exists && inside(w.path))
		.map((w): FolderUse => ({ kind: 'worktree', id: w.path, name: w.name ?? basename(w.path) }));
	return [...running, ...linked];
}
