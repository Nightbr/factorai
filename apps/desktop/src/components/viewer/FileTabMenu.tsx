import { ContextMenuContent, ContextMenuItem } from '@factorai/ui';
import { Clipboard, ExternalLink, FolderOpen } from 'lucide-react';
import { revealLabel } from '@lib/platform';
import { toastFailure } from '@lib/errorToast';
import { openOutside, revealFile } from '@lib/openOutside';
import { copyText } from '@lib/tauri';

interface FileTabMenuProps {
	path: string;
	/** The copy worked, so the tab can show it: the menu has closed by then. */
	onCopied: () => void;
}

/**
 * The right-click menu on a viewer tab (specs/05-features.md F7).
 *
 * **File actions only.** It is how the split pane reaches the file manager
 * without expanding first — the pane header stays Expand and nothing else —
 * and the tab is already the control that says *which* file. Pinning and
 * closing keep their gestures on the tab itself.
 *
 * The labels match the tree's menu (F12) word for word, so the two menus read
 * as one.
 */
export function FileTabMenu({ path, onCopied }: FileTabMenuProps) {
	return (
		<ContextMenuContent className="w-56">
			<ContextMenuItem onSelect={() => revealFile(path)}>
				<FolderOpen /> {revealLabel()}
			</ContextMenuItem>
			<ContextMenuItem onSelect={() => openOutside(path)}>
				<ExternalLink /> Open in default app
			</ContextMenuItem>
			<ContextMenuItem
				onSelect={() =>
					void copyText(path).then(onCopied, (err: unknown) =>
						toastFailure('Could not copy the path', err),
					)
				}
			>
				<Clipboard /> Copy path
			</ContextMenuItem>
		</ContextMenuContent>
	);
}
