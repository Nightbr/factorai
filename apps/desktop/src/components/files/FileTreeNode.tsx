import type { DirEntry } from '@factorai/types';
import { ChatTreeTrigger } from '@components/chat/ChatFileDrag';
import { ContextMenu } from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronRight, Link2 } from 'lucide-react';
import {
	type KeyboardEvent as ReactKeyboardEvent,
	memo,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from 'react';
import { FileIcon } from '@components/files/FileIcon';
import { useFileTreeContext } from '@components/files/fileTreeContext';
import { FileRowMenu } from '@components/files/FileRowMenu';
import { NameField } from '@components/files/NameField';
import { DECORATION_CLASSES } from '@hooks/useGitDecorations';
import { isMacOS } from '@lib/platform';
import { cmd } from '@lib/tauri';
import { queryKeys } from '@lib/queryKeys';
import { expandedFor, usePanelStore } from '@store/panelStore';

/** px of indent per level. Tight — the panel is narrow. */
const INDENT = 12;

/** Rows go stale as claude edits files; 15s plus refetch-on-focus keeps them
 *  honest without a watcher (specs/05-features.md F12). */
const DIR_STALE_MS = 15_000;

function errorText(e: unknown): string {
	// Tauri rejects with the serialised AppError: { kind, message }.
	if (e && typeof e === 'object' && 'message' in e) {
		return String((e as { message: unknown }).message);
	}
	return String(e);
}

interface FileTreeNodeProps {
	entry: DirEntry;
	depth: number;
	/** The rows rendered beside this one, in display order.
	 *
	 *  Only for shift-click, and it is why the range is limited to one
	 *  directory: the tree is recursive and each node fetches its own listing,
	 *  so there is no flat list of what is visible anywhere. Building one would
	 *  mean lifting every lazily-loaded listing out of its node. The parent
	 *  already holds this array, so siblings cost nothing; anything wider is its
	 *  own piece of work. */
	siblings?: readonly DirEntry[];
	/** Rendered after the name. **The root row's checkout mark and nothing else**
	 *  (F21) — a general slot on every row would invite status badges into a list
	 *  whose density is the point. */
	trailing?: ReactNode;
}

/** How long after a click a second one still means "pin this" (ADR-0037).
 *  The platform's own double-click interval is not readable from a webview, so
 *  this is the conventional 400ms rather than a guess at the user's setting. */
const DOUBLE_CLICK_MS = 400;

/**
 * One row of the tree, and its children when it is an expanded directory.
 *
 * **`memo`, and the props are what make it worth having** (PERF-10): `entry`
 * and `siblings` come straight out of a TanStack cache entry, so they keep
 * their identity across a poll that changed nothing, and `depth` is a number.
 * The rest — the checkout root, the project, the active session, the viewer and
 * the decorations — is one context off `PanelBody` rather than five query
 * observers per row.
 *
 * The root row passes `trailing`, which is fresh JSX each render, so that one
 * row re-renders with its parent. It is one row.
 *
 * **The inner function is named `FileTreeRow`, not `FileTreeNode`, and that
 * is the fix rather than a style choice** (PERF-30). A named function
 * expression binds its own name inside its body, so the recursive
 * `<FileTreeNode>` below used to resolve to the bare function and not to this
 * memo: every row under the root re-rendered with it, and a panel drag
 * re-rendered the whole visible tree once a frame.
 */
export const FileTreeNode = memo(function FileTreeRow({
	entry,
	depth,
	siblings,
	trailing,
}: FileTreeNodeProps) {
	const { root, activeSessionId, inChat, openViewer, decorations, actions } = useFileTreeContext();
	// Keyed on `root` — the checkout the tree is rooted at, not the project (F21).
	const expanded = usePanelStore((s) => expandedFor(s, root).has(entry.path));
	const selected = usePanelStore((s) => s.selectedPaths.has(entry.path));
	/** What is being created in this folder, which is a row above the others. */
	const creating = usePanelStore((s) => (s.creating?.parent === entry.path ? s.creating : null));
	const toggleExpanded = usePanelStore((s) => s.toggleExpanded);
	const select = usePanelStore((s) => s.select);
	const toggleSelected = usePanelStore((s) => s.toggleSelected);
	const selectRange = usePanelStore((s) => s.selectRange);
	/** When this row was last clicked, for the pin gesture above. */
	const lastClickAt = useRef(0);
	const decoration = decorations.get(entry.path);
	const [menuOpen, setMenuOpen] = useState(false);
	// The menu has closed by the time a copy resolves, so the acknowledgement
	// belongs on the row that was acted on — the transient tick the viewer's
	// copy-path button already uses. A copy that failed is a toast.
	const [done, setDone] = useState(false);

	// The checkout's own row is not a file in it, so nothing here renames it.
	const isRoot = entry.path === root;
	const [renaming, setRenaming] = useState(false);
	const row = useRef<HTMLButtonElement>(null);
	const hadField = useRef(false);
	const { landing } = actions;

	// Closing the field leaves focus on nothing, on this row after Escape and on
	// the new row a rename makes. Only then: a rename that ended with a click
	// elsewhere has given focus away.
	useEffect(() => {
		const closed = hadField.current && !renaming;
		hadField.current = renaming;
		const landed = landing.current === entry.path;
		if (landed) landing.current = null;
		if ((closed || landed) && document.activeElement === document.body) row.current?.focus();
	}, [renaming, landing, entry.path]);

	/** The row's own keys (F12). Not in the keymap, whose actions are the whole
	 *  window's (F28): these mean something only while a row has focus. */
	function handleKeyDown(event: ReactKeyboardEvent) {
		if (isRoot) return;
		if (event.key === 'F2') {
			event.preventDefault();
			setRenaming(true);
		} else if (isDeleteKey(event)) {
			event.preventDefault();
			void actions.remove(entry);
		}
	}

	function acknowledge() {
		setDone(true);
		setTimeout(() => setDone(false), 1400);
	}

	/** The chat this row can be dragged to, when one is open. */
	const chatSession = inChat && !entry.symlinkOutsideRoot ? activeSessionId : null;

	// A symlink pointing out of the project is shown but not walked.
	const canExpand = entry.isDir && !entry.symlinkOutsideRoot;

	const listing = useQuery({
		queryKey: queryKeys.dir(entry.path),
		queryFn: () => cmd.listDir(entry.path, root),
		enabled: canExpand && expanded,
		staleTime: DIR_STALE_MS,
		refetchOnWindowFocus: true,
	});

	function activate() {
		select(entry.path);
		if (canExpand) {
			toggleExpanded(root, entry.path);
		} else if (!entry.isDir) {
			// Single click opens the viewer (F7) — as a **preview** tab, which the
			// next single click replaces (ADR-0037). It is what stops clicking down
			// a directory leaving forty tabs behind, and it is why a second click
			// now has something to mean: it pins.
			//
			// **The pair is timed here rather than left to `dblclick`**, and the
			// reason is the first click: opening a file can widen the panel by
			// 130px (the split host's own width), so the row moves under the
			// pointer and the browser never pairs the two clicks into a
			// `dblclick`. Found in the dev app — the gesture worked on a tab,
			// where nothing moves, and silently did nothing on a tree row.
			const now = Date.now();
			const second = now - lastClickAt.current < DOUBLE_CLICK_MS;
			lastClickAt.current = now;
			openViewer(entry.path, { preview: !second });
		}
	}

	/**
	 * A click, which is three gestures depending on what is held (F20).
	 *
	 * **A modified click never opens or expands.** You are building a selection
	 * to hand to the agent, and having every ctrl-click throw a modal over the
	 * tree — or fetch a directory listing — would make the gesture unusable. A
	 * plain click is unchanged, so nothing anyone already does behaves
	 * differently.
	 */
	function handleClick(event: ReactMouseEvent) {
		// WebKit leaves focus where it was when a button is clicked, and the row's
		// keys need it here.
		row.current?.focus();
		if (event.metaKey || event.ctrlKey) {
			toggleSelected(entry.path);
			return;
		}
		if (event.shiftKey) {
			selectRange(rangeToAnchor());
			return;
		}
		activate();
	}

	/** The run of sibling paths between the anchor and this row, inclusive.
	 *
	 *  Falls back to selecting just this row when the anchor is somewhere else
	 *  in the tree — a range across directories has no defined order here, and
	 *  guessing one is worse than the honest smaller answer. */
	function rangeToAnchor(): string[] {
		const anchor = usePanelStore.getState().anchorPath;
		if (!anchor || !siblings) return [entry.path];
		const from = siblings.findIndex((s) => s.path === anchor);
		const to = siblings.findIndex((s) => s.path === entry.path);
		if (from === -1 || to === -1) return [entry.path];
		const [lo, hi] = from <= to ? [from, to] : [to, from];
		return siblings.slice(lo, hi + 1).map((s) => s.path);
	}

	const hint = entry.symlinkOutsideRoot
		? `${entry.path} — symlink outside the project, not expandable`
		: entry.path;

	const icon = entry.isDir ? (
		<ChevronRight
			className={`size-3.5 shrink-0 text-muted-foreground transition-all group-hover:text-primary ${
				expanded ? 'rotate-90' : ''
			} ${canExpand ? '' : 'opacity-30'}`}
		/>
	) : (
		<FileIcon fileName={entry.name} />
	);

	return (
		<li>
			<ContextMenu onOpenChange={setMenuOpen}>
				{renaming ? (
					// Outside the menu's trigger, so that a right-click in the field is the
					// field's own (F12).
					<NameField
						icon={icon}
						indent={depth * INDENT + 6}
						label={`Rename ${entry.name}`}
						value={entry.name}
						selectTo={entry.isDir ? undefined : stemLength(entry.name)}
						submit={(name) => actions.rename(entry, name)}
						onClose={() => setRenaming(false)}
						data-testid="rename-file"
					/>
				) : (
					<ChatTreeTrigger sessionId={chatSession} path={entry.path}>
						<button
							ref={row}
							type="button"
							aria-keyshortcuts={rowShortcuts(isRoot, chatSession !== null)}
							data-tree-row={entry.path}
							title={hint}
							aria-expanded={canExpand ? expanded : undefined}
							style={{ paddingLeft: depth * INDENT + 6 }}
							className={`group flex w-full items-center gap-1.5 py-[3px] pr-2 text-left text-sm transition-colors ${
								selected
									? 'bg-secondary text-foreground'
									: 'text-muted-foreground hover:bg-secondary/50'
							}`}
							onClick={handleClick}
							onKeyDown={handleKeyDown}
							// Right-clicking *inside* a selection acts on the whole of it, the
							// way every file manager does; right-clicking outside one
							// replaces it. Either way the menu acts on rows you can see are
							// selected.
							onContextMenu={() => {
								row.current?.focus();
								if (!usePanelStore.getState().selectedPaths.has(entry.path)) select(entry.path);
							}}
						>
							{icon}
							<span
								className={`min-w-0 flex-1 truncate ${
									decoration && !entry.isDir ? DECORATION_CLASSES[decoration] : ''
								} ${entry.ignored ? 'opacity-45' : ''}`}
							>
								{entry.name}
							</span>
							{/* The root row's checkout mark (F21) — nothing else passes this. It
							    sits after the name and before the row's own marks, so it reads
							    as part of what the row is called rather than as a status on it. */}
							{trailing}
							{entry.isSymlink && <Link2 className="size-3 shrink-0 text-muted-foreground/60" />}
							{done && (
								<Check data-testid="row-copied" className="size-3.5 shrink-0 text-primary" />
							)}
							{/* A directory says "there is something in here" with a dot rather than
							    a colour: at depth, a coloured folder name reads as a changed file. */}
							{decoration && entry.isDir && (
								<span
									aria-hidden="true"
									data-testid="git-dot"
									className={`size-1.5 shrink-0 rounded-full bg-current ${DECORATION_CLASSES[decoration]}`}
								/>
							)}
						</button>
					</ChatTreeTrigger>
				)}
				<FileRowMenu
					entry={entry}
					root={root}
					onOpen={entry.isDir ? undefined : () => openViewer(entry.path)}
					onNew={entry.isDir && !canExpand ? undefined : (kind) => actions.startNew(entry, kind)}
					onPaste={entry.isDir && !canExpand ? undefined : () => void actions.paste(entry)}
					onDuplicate={isRoot ? undefined : () => void actions.duplicate(entry)}
					onRename={isRoot ? undefined : () => setRenaming(true)}
					onDelete={isRoot ? undefined : () => void actions.remove(entry)}
					onDone={acknowledge}
					menuOpen={menuOpen}
					activeSessionId={activeSessionId}
					inChat={inChat}
				/>
			</ContextMenu>

			{canExpand && expanded && (
				<ul>
					{creating && (
						<li>
							<NameField
								icon={
									creating.kind === 'folder' ? (
										<ChevronRight className="size-3.5 shrink-0 text-muted-foreground opacity-30" />
									) : (
										<FileIcon fileName="" />
									)
								}
								indent={(depth + 1) * INDENT + 6}
								label={`Name of the new ${creating.kind}`}
								value=""
								cancelOnBlur
								submit={(name) => actions.create(creating, name)}
								onClose={() => actions.stopNew(creating)}
								data-testid="new-entry"
							/>
						</li>
					)}
					{listing.isPending && <Placeholder depth={depth + 1}>…</Placeholder>}
					{listing.isError && (
						<Placeholder depth={depth + 1} tone="error">
							{errorText(listing.error)}
						</Placeholder>
					)}
					{listing.data?.entries.length === 0 && !creating && (
						<Placeholder depth={depth + 1}>empty</Placeholder>
					)}
					{listing.data?.entries.map((child) => (
						<FileTreeNode
							key={child.path}
							entry={child}
							depth={depth + 1}
							siblings={listing.data.entries}
						/>
					))}
					{listing.data?.truncated && (
						<Placeholder depth={depth + 1}>
							… {listing.data.total - listing.data.entries.length} more entries
						</Placeholder>
					)}
				</ul>
			)}
		</li>
	);
});

/** How much of a file's name is its own, before the extension. All of a dotfile's
 *  and of a name without one. */
function stemLength(name: string): number {
	const dot = name.lastIndexOf('.');
	return dot > 0 ? dot : name.length;
}

/** `Cmd+Backspace` on macOS and `Delete` elsewhere, as in each one's file manager.
 *  No other modifier: `Shift+Delete` means "for good" on two of them. */
function isDeleteKey(event: ReactKeyboardEvent): boolean {
	if (event.shiftKey || event.altKey || event.ctrlKey) return false;
	return isMacOS()
		? event.metaKey && event.key === 'Backspace'
		: !event.metaKey && event.key === 'Delete';
}

/** What a screen reader says the row answers to. `Alt+Enter` attaches it to the
 *  chat, and is set by the trigger around the row, which this one replaces. */
function rowShortcuts(isRoot: boolean, attachable: boolean): string | undefined {
	const keys = [
		...(isRoot ? [] : ['F2', isMacOS() ? 'Meta+Backspace' : 'Delete']),
		...(attachable ? ['Alt+Enter'] : []),
	];
	return keys.length > 0 ? keys.join(' ') : undefined;
}

interface PlaceholderProps {
	depth: number;
	tone?: 'muted' | 'error';
	children: ReactNode;
}

/** Non-interactive row: loading, empty, truncated, or an unreadable directory. */
function Placeholder({ depth, tone = 'muted', children }: PlaceholderProps) {
	return (
		<li
			style={{ paddingLeft: depth * INDENT + 6 + 20 }}
			className={`py-[3px] pr-2 text-xs ${
				tone === 'error' ? 'text-destructive' : 'text-muted-foreground/60'
			}`}
		>
			{children}
		</li>
	);
}
