import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@factorai/ui';
import { AlertTriangle } from 'lucide-react';
import { FolderUses } from '@components/files/FolderInUse';
import { useLatched } from '@hooks/useLatched';
import type { FolderUse } from '@lib/folderUses';
import { basename, relativeToRoot } from '@lib/paths';

/** How many names a list in the dialog holds before it counts the rest. */
const NAMED = 5;

export interface DeleteRequest {
	/** What goes, without anything that is inside something else in it. */
	paths: readonly string[];
	/** Files with edits that are not on disk, so not in the trash either. */
	unsaved: readonly string[];
	uses: readonly FolderUse[];
}

interface ConfirmDeleteProps {
	/** The delete that waits for an answer, or null when none does. */
	request: DeleteRequest | null;
	/** The checkout, which the names are relative to: two folders can each have an
	 *  `index.ts`. */
	root: string | null;
	deleting: boolean;
	onAnswer: (confirmed: boolean) => void;
	/** Focus, once the dialog has gone: the row it would go back to may have too. */
	onClosed: (event: Event) => void;
}

/** Asked before every delete from the file tree (F12, ADR-0126). */
export function ConfirmDelete({ request, root, deleting, onAnswer, onClosed }: ConfirmDeleteProps) {
	const { paths = [], unsaved = [], uses = [] } = useLatched(request) ?? {};
	const several = paths.length > 1;
	return (
		<Dialog
			open={request !== null}
			// Not dismissible while the files move: it would leave you guessing how
			// many had gone.
			onOpenChange={(open) => !open && !deleting && onAnswer(false)}
		>
			<DialogContent data-testid="confirm-delete-files" onCloseAutoFocus={onClosed}>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<AlertTriangle className="size-5 shrink-0 text-destructive" />
						<span className="min-w-0 break-words">
							Delete {several ? `${paths.length} items` : basename(paths[0] ?? '')}?
						</span>
					</DialogTitle>
					<DialogDescription>
						{several ? 'They move' : 'It moves'} to the trash, and you can restore{' '}
						{several ? 'them' : 'it'} from there.
					</DialogDescription>
				</DialogHeader>
				{several && <Names paths={paths} root={root} />}
				{unsaved.length > 0 && (
					<div className="flex flex-col gap-1 text-sm" data-testid="delete-unsaved">
						<p>Unsaved edits are lost, because the trash does not hold them:</p>
						<Names paths={unsaved} root={root} />
					</div>
				)}
				{uses.length > 0 && <FolderUses uses={uses} act="delete" />}
				<DialogFooter>
					<Button variant="outline" disabled={deleting} onClick={() => onAnswer(false)}>
						Cancel
					</Button>
					<Button variant="destructive" disabled={deleting} onClick={() => onAnswer(true)}>
						{deleting ? 'Deleting…' : 'Delete'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function Names({ paths, root }: { paths: readonly string[]; root: string | null }) {
	const more = paths.length - NAMED;
	return (
		<ul className="flex flex-col gap-1 text-sm">
			{paths.slice(0, NAMED).map((path) => (
				<li key={path} title={path} className="truncate font-mono text-xs">
					{root ? relativeToRoot(path, root) : path}
				</li>
			))}
			{more > 0 && <li className="text-muted-foreground">and {more} more</li>}
		</ul>
	);
}
