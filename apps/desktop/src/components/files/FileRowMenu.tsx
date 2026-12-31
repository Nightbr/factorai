import type { DirEntry } from '@factorai/types';
import {
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuShortcut,
} from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import {
	Clipboard,
	ClipboardPaste,
	Copy,
	CopyPlus,
	ExternalLink,
	FilePlus,
	FileText,
	FolderOpen,
	FolderPlus,
	Link,
	Pencil,
	Route,
	Sparkles,
	Trash2,
} from 'lucide-react';
import { useRef } from 'react';
import { actedOn } from '@components/files/actedOn';
import { iconKeyFor } from '@lib/fileIcon';
import { relativeToRoot } from '@lib/paths';
import { isMacOS, revealLabel } from '@lib/platform';
import { queryKeys } from '@lib/queryKeys';
import { toastFailure } from '@lib/errorToast';
import { openOutside, revealFile } from '@lib/openOutside';
import { cmd, copyImageFile, copyText } from '@lib/tauri';
import { useChatStore } from '@store/chatStore';
import { type NewEntry, usePanelStore } from '@store/panelStore';

/** What the add-to-Claude row says, which depends on how much it would send.
 *  Naming the count is the difference between a menu item you trust and one you
 *  try once to find out what it does. */
function addLabel(entry: DirEntry, inChat: boolean): string {
	const target = inChat ? 'chat draft' : 'agent context';
	const selected = usePanelStore.getState().selectedPaths;
	if (selected.has(entry.path) && selected.size > 1) {
		return `Add ${selected.size} items to ${target}`;
	}
	return entry.isDir ? `Add folder to ${target}` : `Add to ${target}`;
}

/** The row's verb, with how many it is about when that is not one. */
function several(verb: string, { length }: readonly string[]): string {
	return length > 1 ? `${verb} ${length} items` : verb;
}

interface FileRowMenuProps {
	entry: DirEntry;
	/** Project root — the base "Copy relative path" measures against. */
	root: string;
	/** Open in the viewer. Undefined for a directory, which has nothing to show. */
	onOpen?: () => void;
	/** Name something new, in this folder or beside this file. Undefined for a folder
	 *  that is a link out of the project. */
	onNew?: (kind: NewEntry['kind']) => void;
	/** Copy the clipboard's files into this folder or beside this file. Undefined
	 *  where `onNew` is. */
	onPaste?: () => void;
	/** Turn the row's name into a field. Undefined for the checkout's own row. */
	onRename?: () => void;
	/** Copy it beside itself. Undefined for the checkout's own row. */
	onDuplicate?: () => void;
	/** Ask about moving it to the trash. Undefined for the checkout's own row. */
	onDelete?: () => void;
	/** An action with nothing else to show for it worked, so the row can: the menu
	 *  has closed by then. Named for the outcome rather than for copying, since
	 *  "Add to agent context" reports through it too. One that failed is a toast. */
	onDone: () => void;
	/** True while this row's menu is open — gates the `read_file` below. */
	menuOpen: boolean;
	/** The session in front, or null when the human is not in one. Decides
	 *  whether "Add to agent context" can do anything (F20). */
	activeSessionId: string | null;
	inChat: boolean;
}

/**
 * The right-click menu on a file tree row (specs/05-features.md F12).
 *
 * F12 gives the row **no hover actions** on purpose — at 288px a permanent
 * control is a permanent accident — and this is how the other things you want
 * to do with a file exist anyway, costing nothing until you ask.
 *
 * **Two ways to open, and they are different rows.** `Open` is the viewer (F7),
 * which is also what a single click does; `Open in default app` is
 * `plugin-shell`'s `open`, which is what the viewer's own header offers. They
 * are named separately rather than collapsed into one ambiguous `Open`.
 *
 * **A directory gets the same menu, not a second one.** Paths are meaningful
 * for a directory; its contents aren't, and neither is the viewer. Those rows
 * disable rather than disappearing, so the menu keeps one shape.
 */
export function FileRowMenu({
	entry,
	root,
	onOpen,
	onNew,
	onPaste,
	onDuplicate,
	onRename,
	onDelete,
	onDone,
	menuOpen,
	activeSessionId,
	inChat,
}: FileRowMenuProps) {
	const isImage = !entry.isDir && iconKeyFor(entry.name) === 'image';
	const readable = menuOpen && !entry.isDir && !isImage;

	// Shares the viewer's cache entry (same key, same cap), so right-clicking a
	// file you already opened costs nothing and vice versa. Read on open rather
	// than on click because the answer decides whether the row is *offered*:
	// `isBinary` and `truncated` are what stop a null byte or half a file
	// reaching the clipboard.
	const fileQ = useQuery({
		queryKey: queryKeys.file(entry.path, false),
		queryFn: () => cmd.readFile(entry.path),
		enabled: readable,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});

	const file = fileQ.data;
	/** What was chosen gives focus to a field or to another row. */
	const leavesFocus = useRef(false);
	const copyableText = Boolean(file && !file.isBinary && !file.truncated);
	const canCopyContents = isImage || copyableText;

	async function run(failure: string, action: () => Promise<void>) {
		try {
			await action();
			onDone();
		} catch (err) {
			// A clipboard write can be refused by the platform. Unsaid, you would
			// paste stale content somewhere else and not know why.
			toastFailure(failure, err);
		}
	}

	return (
		<ContextMenuContent
			className="min-w-56 whitespace-nowrap"
			onCloseAutoFocus={(event) => {
				// Radix gives focus back to the row, which would take it from there.
				if (leavesFocus.current) event.preventDefault();
				leavesFocus.current = false;
			}}
		>
			{/* **Hands these to the agent as `@path` mentions** (F20). Acts on the
			    whole selection when this row is part of one, which is what the
			    right-click already established — so ctrl-clicking five files and
			    right-clicking any of them sends all five.

			    Disabled with no session in front rather than hidden: the row is
			    what tells you the gesture exists, and a menu that changes shape
			    depending on where you were last is harder to learn than one that
			    greys out. The reason is a tooltip, so the row keeps its one line,
			    and the pointer has to reach a disabled row for it to show. */}
			<ContextMenuItem
				className="data-[disabled]:pointer-events-auto"
				title={activeSessionId ? undefined : 'No session open'}
				disabled={!activeSessionId || (inChat && entry.symlinkOutsideRoot)}
				onSelect={() => {
					if (!activeSessionId) return;
					const selected = usePanelStore.getState().selectedPaths;
					const paths = selected.has(entry.path) ? [...selected] : [entry.path];
					if (inChat) {
						void run('Could not attach to chat', async () =>
							useChatStore.getState().attach(
								activeSessionId,
								paths.map((path) => ({ path })),
							),
						);
						return;
					}
					void run('Could not add it to the agent context', () =>
						cmd.ideMention(
							activeSessionId,
							paths.map((path) => ({ path })),
						),
					);
				}}
			>
				<Sparkles />
				{addLabel(entry, inChat)}
			</ContextMenuItem>
			<ContextMenuSeparator />
			<ContextMenuItem disabled={!onOpen} onSelect={() => onOpen?.()}>
				<FileText /> Open
			</ContextMenuItem>
			<ContextMenuItem onSelect={() => openOutside(entry.path)}>
				<ExternalLink /> Open in default app
			</ContextMenuItem>
			{/* Folders too: revealing one selects it in its parent, which is the
			    same answer to *where does this live* (F7, ADR-0033). Nothing marks
			    the row: the file manager coming forward is the success. */}
			<ContextMenuItem onSelect={() => revealFile(entry.path)}>
				<FolderOpen /> {revealLabel()}
			</ContextMenuItem>
			<ContextMenuSeparator />
			{/* The files themselves, for a file manager or an email. The rows under it
			    copy text. The checkout's own folder counts here: copying it out
			    changes nothing in it. */}
			<ContextMenuItem
				onSelect={() =>
					void run('Could not copy to the clipboard', () =>
						cmd.copyFiles(actedOn(entry, root, true)),
					)
				}
			>
				<Copy /> {several('Copy', actedOn(entry, root, true))}
			</ContextMenuItem>
			<PasteItem
				onPaste={
					onPaste &&
					(() => {
						leavesFocus.current = true;
						onPaste();
					})
				}
			/>
			<ContextMenuItem
				disabled={!canCopyContents}
				onSelect={() =>
					void run(isImage ? 'Could not copy the image' : 'Could not copy the contents', () =>
						isImage ? copyImageFile(entry.path) : copyText(file?.contents ?? ''),
					)
				}
			>
				<Clipboard /> {contentsLabel(entry, isImage, file?.isBinary, file?.truncated)}
			</ContextMenuItem>
			<ContextMenuItem
				onSelect={() => void run('Could not copy the path', () => copyText(entry.path))}
			>
				<Route /> Copy absolute path
			</ContextMenuItem>
			<ContextMenuItem
				onSelect={() =>
					void run('Could not copy the path', () => copyText(relativeToRoot(entry.path, root)))
				}
			>
				<Link /> Copy relative path
			</ContextMenuItem>
			<ContextMenuSeparator />
			<ContextMenuItem
				disabled={!onNew}
				onSelect={() => {
					leavesFocus.current = true;
					onNew?.('file');
				}}
			>
				<FilePlus /> New file…
			</ContextMenuItem>
			<ContextMenuItem
				disabled={!onNew}
				onSelect={() => {
					leavesFocus.current = true;
					onNew?.('folder');
				}}
			>
				<FolderPlus /> New folder…
			</ContextMenuItem>
			<ContextMenuSeparator />
			<ContextMenuItem
				disabled={!onDuplicate}
				onSelect={() => {
					// The copy's row takes it.
					leavesFocus.current = true;
					onDuplicate?.();
				}}
			>
				<CopyPlus /> {several('Duplicate', actedOn(entry, root))}
			</ContextMenuItem>
			{/* One row whatever the selection holds: a name belongs to one file. */}
			<ContextMenuItem
				disabled={!onRename}
				onSelect={() => {
					leavesFocus.current = true;
					onRename?.();
				}}
			>
				<Pencil /> Rename…
				<ContextMenuShortcut>F2</ContextMenuShortcut>
			</ContextMenuItem>
			<ContextMenuItem variant="destructive" disabled={!onDelete} onSelect={() => onDelete?.()}>
				<Trash2 /> {several('Delete', actedOn(entry, root))}
				<ContextMenuShortcut>{isMacOS() ? '⌘⌫' : 'Del'}</ContextMenuShortcut>
			</ContextMenuItem>
		</ContextMenuContent>
	);
}

/**
 * Why the contents row is off, in the row itself (F12). A disabled control with no
 * reason reads as a broken one. This one is about the file you clicked, and short
 * enough to be read without waiting for a tooltip.
 */
function contentsLabel(
	entry: DirEntry,
	isImage: boolean,
	isBinary: boolean | undefined,
	truncated: boolean | undefined,
): string {
	if (entry.isDir) return 'Copy contents (directory)';
	if (isImage) return 'Copy image';
	if (isBinary) return 'Copy contents (binary)';
	if (truncated) return 'Copy contents (too large)';
	return 'Copy contents';
}

/**
 * A component of its own so that it is there only while a menu is open. The key is
 * the same for every row, and a row holding its query would be drawn again each
 * time another row's menu opened (PERF-10).
 */
function PasteItem({ onPaste }: { onPaste?: () => void }) {
	// Asked each time: whatever was copied last was copied somewhere else.
	const { data, isSuccess, isFetching } = useQuery({
		queryKey: queryKeys.clipboardOffer(),
		queryFn: () => cmd.clipboardOffer(),
		enabled: Boolean(onPaste),
		staleTime: 0,
		gcTime: 0,
		retry: false,
	});
	const offer = isSuccess && !isFetching ? data : undefined;
	return (
		<ContextMenuItem disabled={!onPaste || offer !== 'files'} onSelect={onPaste}>
			<ClipboardPaste /> {offer === 'unreachable' ? 'Paste (not readable in WSL)' : 'Paste'}
		</ContextMenuItem>
	);
}
