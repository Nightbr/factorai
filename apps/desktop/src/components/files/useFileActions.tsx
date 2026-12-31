import type { DirEntry, DirListing } from '@factorai/types';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { actedOn } from '@components/files/actedOn';
import { ConfirmDelete, type DeleteRequest } from '@components/files/ConfirmDelete';
import { RenameInUse } from '@components/files/FolderInUse';
import { focusRow } from '@components/files/focusRow';
import { useFileViewer } from '@hooks/useFileViewer';
import { toastFailure } from '@lib/errorToast';
import { type FolderUse, folderUses } from '@lib/folderUses';
import { basename, isWithin, parentPath, samePath } from '@lib/paths';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { dropDrafts, editedPlaintextUnder, moveDrafts, unsavedUnder } from '@store/draftStore';
import { type NewEntry, usePanelStore } from '@store/panelStore';
import { useSopsProfileStore } from '@store/sopsProfileStore';

export interface FileActions {
	/** Rename in place. Answers whether it happened, and rejects with the reason
	 *  when it was tried and refused. */
	rename: (entry: DirEntry, newName: string) => Promise<boolean>;
	/** Open the row a new file or folder is named in: inside a folder, beside a
	 *  file. Nothing is written until the name is. */
	startNew: (entry: DirEntry, kind: NewEntry['kind']) => void;
	stopNew: (creating: NewEntry) => void;
	/** Answers true, or rejects with why the name was refused. */
	create: (creating: NewEntry, name: string) => Promise<boolean>;
	/** Copy each thing this row stands for beside itself (`actedOn`). */
	duplicate: (entry: DirEntry) => Promise<void>;
	/** Copy the files on the system clipboard into this folder, or beside this file. */
	paste: (entry: DirEntry) => Promise<void>;
	/** Move what this row stands for to the trash, after asking (`actedOn`). */
	remove: (entry: DirEntry) => Promise<void>;
	/** The row to give focus to once it is drawn: a renamed row is a new one, and
	 *  focus would be left on nothing. */
	landing: RefObject<string | null>;
}

interface AskedRename {
	name: string;
	uses: FolderUse[];
	answer: (confirmed: boolean) => void;
}

interface AskedDelete extends DeleteRequest {
	answer: (confirmed: boolean) => void;
}

/**
 * What the file tree can do to the files in it (F12, ADR-0126), and the question
 * it asks first.
 *
 * Called once, by `PanelBody`, and handed to the rows through their context: a
 * row must not hold a query observer or a dialog of its own (PERF-10).
 */
export function useFileActions(
	projectRoot: string | null,
	root: string | null,
): {
	actions: FileActions;
	dialog: ReactNode;
} {
	const queryClient = useQueryClient();
	const { open, follow, closeUnder } = useFileViewer();
	const [asked, setAsked] = useState<AskedRename | null>(null);
	const landing = useRef<string | null>(null);
	const [askedDelete, setAskedDelete] = useState<AskedDelete | null>(null);
	const [deleting, setDeleting] = useState(false);
	/** The row that has focus once the dialog has gone: the one it was about, or
	 *  the folder that one was in. */
	const returnTo = useRef<string | null>(null);

	// A panel that closes takes the field with it, and must not bring it back.
	useEffect(() => () => usePanelStore.getState().stopCreating(), []);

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
				const uses = await usesOf([entry.path], projectRoot, queryClient);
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
			// Waited for, so that the field gives way to the new name and not to a
			// frame of the old one.
			await reread(queryClient, [parentPath(to)]);
			return true;
		}

		async function duplicate(entry: DirEntry): Promise<void> {
			const paths = actedOn(entry, root);
			const { selectedPaths } = usePanelStore.getState();
			const copies: string[] = [];
			const failures: unknown[] = [];
			for (const path of paths) {
				try {
					copies.push(await cmd.duplicatePath(path));
				} catch (err) {
					failures.push(err);
				}
			}
			await land(entry, copies, selectedPaths);
			if (failures.length > 0) {
				toastFailure(`Could not duplicate ${whatFailed(paths, failures.length)}`, failures[0]);
			}
		}

		async function paste(entry: DirEntry): Promise<void> {
			if (root === null) return;
			const into = folderOf(entry);
			const { selectedPaths } = usePanelStore.getState();
			let copies: string[] = [];
			try {
				const paths = await cmd.clipboardFiles();
				// It had some when the menu opened. The person said no to macOS, or
				// copied something else since.
				if (paths.length === 0) throw new Error('The clipboard gave no files.');
				const { pasted, failed } = await cmd.pasteFiles(paths, into);
				copies = pasted;
				if (failed.length > 0) {
					toastFailure(`Could not paste ${whatFailed(paths, failed.length)}`, failed[0].reason);
				}
			} catch (err) {
				toastFailure('Could not paste', err);
			}
			if (copies.length > 0) usePanelStore.getState().expandAll(root, [into]);
			await land(entry, copies, selectedPaths);
		}

		/** Show the copies an action on `entry` made: selected, the first with focus.
		 *
		 *  A copy can take a while, and what was selected since is not taken away.
		 *  `before` is the selection the action started with, and showing another
		 *  checkout replaces it too. */
		async function land(entry: DirEntry, copies: string[], before: ReadonlySet<string>) {
			if (copies.length === 0) {
				if (document.activeElement === document.body) focusRow(entry.path);
				return;
			}
			const undisturbed = () => usePanelStore.getState().selectedPaths === before;
			for (const copy of copies) forget(queryClient, copy);
			if (undisturbed()) landing.current = copies[0];
			await reread(queryClient, copies.map(parentPath));
			if (landing.current === copies[0] && isLeftOut(queryClient, copies[0])) {
				landing.current = null;
			}
			if (undisturbed()) usePanelStore.getState().selectRange(copies);
		}

		async function remove(entry: DirEntry): Promise<void> {
			const paths = actedOn(entry, root);
			if (paths.length === 0) return;
			const total = paths.length;
			const failure =
				total === 1 ? `Could not delete ${basename(paths[0])}` : 'Could not delete everything';
			returnTo.current = entry.path;
			try {
				// A file on its own has nothing working in it.
				const file = !entry.isDir && total === 1;
				const uses = file ? [] : await usesOf(paths, projectRoot, queryClient);
				const confirmed = await new Promise<boolean>((answer) =>
					setAskedDelete({ paths, unsaved: unsavedUnder(paths), uses, answer }),
				);
				if (!confirmed) return;
				setDeleting(true);
				const { trashed, failed } = await cmd.trashPaths(paths);
				for (const path of trashed) {
					dropDrafts(path);
					usePanelStore.getState().dropPaths(path);
				}
				closeUnder(trashed);
				const above = trashed.find((path) => isWithin(entry.path, path));
				if (above) returnTo.current = parentPath(above);
				await reread(queryClient, paths.map(parentPath));
				for (const path of trashed) forget(queryClient, path);
				if (failed.length > 0) {
					const count = total > 1 ? `${failed.length} of ${total} items stayed. ` : '';
					toastFailure(failure, `${count}${failed[0].reason}`);
				}
			} catch (err) {
				toastFailure(failure, err);
			} finally {
				setDeleting(false);
				setAskedDelete(null);
			}
		}

		function startNew(entry: DirEntry, kind: NewEntry['kind']) {
			if (root === null) return;
			const parent = folderOf(entry);
			landing.current = null;
			usePanelStore.getState().startCreating(root, { parent, kind, from: entry.path });
		}

		function stopNew(creating: NewEntry) {
			const { from } = creating;
			// Another may have been opened while this one was being made.
			if (usePanelStore.getState().creating === creating) usePanelStore.getState().stopCreating();
			// After the click that ended it has given focus to what was clicked, if
			// one did, and after a row that was made has taken it.
			requestAnimationFrame(() => {
				if (landing.current === null && document.activeElement === document.body) focusRow(from);
			});
		}

		async function create({ parent, kind }: NewEntry, name: string): Promise<boolean> {
			const path = await cmd.createPath(parent, name, kind === 'folder');
			// A file that had this name and has gone may still be cached.
			forget(queryClient, path);
			// Before the listing, which is what draws the row that reads it.
			landing.current = path;
			await reread(queryClient, [parent]);
			// A listing stops at a number of entries, and this one may be past it.
			if (!isListed(queryClient, path)) landing.current = null;
			if (usePanelStore.getState().shownRoot !== root) return true;
			usePanelStore.getState().select(path);
			// A tab that stays: making a file is not browsing (ADR-0037). At its first
			// line, which is the editor with the caret in it: nobody makes a file to
			// look at it.
			if (kind === 'file') open(path, { line: 1 });
			return true;
		}
		return { rename, startNew, stopNew, create, duplicate, paste, remove, landing };
	}, [open, follow, closeUnder, projectRoot, root, queryClient]);

	/** The dialog has no trigger for Radix to give focus back to. */
	function landAfterDelete(event: Event) {
		if (returnTo.current === null) return;
		event.preventDefault();
		focusRow(returnTo.current);
		returnTo.current = null;
	}

	return {
		actions,
		dialog: (
			<>
				<RenameInUse request={asked} onAnswer={(confirmed) => asked?.answer(confirmed)} />
				<ConfirmDelete
					request={askedDelete}
					root={root}
					deleting={deleting}
					onAnswer={(confirmed) => askedDelete?.answer(confirmed)}
					onClosed={landAfterDelete}
				/>
			</>
		),
	};
}

/** Is there a row for this path in the folder it is in, as last read? */
function isListed(queryClient: QueryClient, path: string): boolean {
	const listing = queryClient.getQueryData<DirListing>(queryKeys.dir(parentPath(path)));
	return listing?.entries.some((entry) => entry.path === path) ?? false;
}

/** Was the folder of this path read again, and has no row for it? One that has just
 *  been opened is read when it is drawn, so nothing is known of it yet. */
function isLeftOut(queryClient: QueryClient, path: string): boolean {
	const read = queryClient.getQueryState(queryKeys.dir(parentPath(path)));
	return read?.fetchStatus === 'idle' && !read.isInvalidated && !isListed(queryClient, path);
}

/** Where something made from this row goes: inside a folder, beside a file. */
function folderOf(entry: DirEntry): string {
	return entry.isDir ? entry.path : parentPath(entry.path);
}

/** The one it was about, or how many of them. */
function whatFailed(paths: string[], failures: number): string {
	return paths.length === 1 ? basename(paths[0]) : `${failures} of ${paths.length} items`;
}

/** Read these folders again, and what git says of the checkout. Settles once the
 *  folders are read: the rows are what the person is waiting for. */
async function reread(queryClient: QueryClient, folders: string[]): Promise<void> {
	void queryClient.invalidateQueries({ queryKey: ['git-status'] });
	void queryClient.invalidateQueries({ queryKey: ['git-worktrees'] });
	await Promise.all(
		[...new Set(folders)].map((dir) =>
			queryClient.invalidateQueries({ queryKey: queryKeys.dir(dir) }),
		),
	);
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
	folders: readonly string[],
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
	return folderUses(folders, terminals, sessions.flat(), worktrees);
}
