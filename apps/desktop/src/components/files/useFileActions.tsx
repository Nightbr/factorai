import type { DirEntry } from '@factorai/types';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, type RefObject, useMemo, useRef, useState } from 'react';
import { RenameInUse } from '@components/files/FolderInUse';
import { useFileViewer } from '@hooks/useFileViewer';
import { type FolderUse, folderUses } from '@lib/folderUses';
import { basename, isWithin, parentPath, samePath } from '@lib/paths';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { editedPlaintextUnder, moveDrafts } from '@store/draftStore';
import { usePanelStore } from '@store/panelStore';
import { useSopsProfileStore } from '@store/sopsProfileStore';

export interface FileActions {
	/** Rename in place. Answers whether it happened, and rejects with the reason
	 *  when it was tried and refused. */
	rename: (entry: DirEntry, newName: string) => Promise<boolean>;
	/** The row to give focus to once it is drawn: a renamed row is a new one, and
	 *  focus would be left on nothing. */
	landing: RefObject<string | null>;
}

interface AskedRename {
	name: string;
	uses: FolderUse[];
	answer: (confirmed: boolean) => void;
}

/**
 * What the file tree can do to the files in it (F12, ADR-0126), and the question
 * it asks first.
 *
 * Called once, by `PanelBody`, and handed to the rows through their context: a
 * row must not hold a query observer or a dialog of its own (PERF-10).
 */
export function useFileActions(projectRoot: string | null): {
	actions: FileActions;
	dialog: ReactNode;
} {
	const queryClient = useQueryClient();
	const { follow } = useFileViewer();
	const [asked, setAsked] = useState<AskedRename | null>(null);
	const landing = useRef<string | null>(null);

	const actions = useMemo((): FileActions => {
		async function rename(entry: DirEntry, newName: string): Promise<boolean> {
			// The one text that cannot follow: it lives in the view, which closes (F27).
			const plaintext = editedPlaintextUnder(entry.path);
			if (plaintext) {
				throw new Error(
					`“${basename(plaintext)}” has decrypted edits. Encrypt or discard them first.`,
				);
			}
			if (entry.isDir) {
				const uses = await usesOf(entry.path, projectRoot, queryClient);
				if (uses.length > 0) {
					const confirmed = await new Promise<boolean>((answer) =>
						setAsked({ name: entry.name, uses, answer }),
					);
					setAsked(null);
					if (!confirmed) return false;
				}
			}
			const to = await cmd.renamePath(entry.path, newName);
			landing.current = to;
			if (to === entry.path) return true;
			// Nothing had this name, so whatever is cached under it is a file that
			// has gone.
			if (!samePath(entry.path, to)) forget(queryClient, to);
			// Before the viewer: the view of the new path reads its draft as it mounts.
			moveDrafts(entry.path, to);
			useSopsProfileStore.getState().movePaths(entry.path, to);
			usePanelStore.getState().movePaths(entry.path, to);
			follow(entry.path, to);
			void queryClient.invalidateQueries({ queryKey: ['git-status'] });
			void queryClient.invalidateQueries({ queryKey: ['git-worktrees'] });
			// Waited for, so that the field gives way to the new name and not to a
			// frame of the old one.
			await queryClient.invalidateQueries({ queryKey: queryKeys.dir(parentPath(to)) });
			return true;
		}
		return { rename, landing };
	}, [follow, projectRoot, queryClient]);

	return {
		actions,
		dialog: <RenameInUse request={asked} onAnswer={(confirmed) => asked?.answer(confirmed)} />,
	};
}

/** Drop every read of `path` and of what is under it. One that is on screen is
 *  read again: removing it would leave its view with nothing to refresh. */
function forget(queryClient: QueryClient, path: string): void {
	void queryClient.resetQueries({
		predicate: ({ queryKey: [kind, at] }) =>
			typeof kind === 'string' &&
			['dir', 'file', 'image', 'pdf', 'media'].includes(kind) &&
			typeof at === 'string' &&
			isWithin(at, path),
	});
}

/** Asked at the moment of the act rather than kept current: a poll can be thirty
 *  seconds behind a worktree an agent has just made. */
async function usesOf(
	folder: string,
	projectRoot: string | null,
	queryClient: QueryClient,
): Promise<FolderUse[]> {
	const [terminals, worktrees] = await Promise.all([
		cmd.terminalList(),
		projectRoot ? cmd.gitWorktrees(projectRoot) : [],
	]);
	const projects = new Set(terminals.filter((t) => t.sessionId).map((t) => t.projectId));
	const sessions = await Promise.all(
		[...projects].map((id) =>
			queryClient.fetchQuery({
				queryKey: queryKeys.sessions(id),
				queryFn: () => cmd.listSessions(id),
			}),
		),
	);
	return folderUses(folder, terminals, sessions.flat(), worktrees);
}
