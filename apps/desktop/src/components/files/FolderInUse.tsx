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
import { useLatched } from '@hooks/useLatched';
import type { FolderUse } from '@lib/folderUses';

/** What uses the folder, and what each of them loses. A list because one folder
 *  can hold several, and the human decides on all of them. */
function FolderUses({ uses }: { uses: readonly FolderUse[] }) {
	return (
		<ul className="flex flex-col gap-1 text-sm" data-testid="folder-uses">
			{uses.map((use) => (
				<li key={`${use.kind}:${use.name}`}>
					{use.kind === 'session' ? (
						<>
							The session <strong>{use.name}</strong> is running in it, and its agent will keep
							looking for the old path.
						</>
					) : (
						<>
							It holds the worktree <strong>{use.name}</strong>, and git will lose track of it.
						</>
					)}
				</li>
			))}
		</ul>
	);
}

interface RenameInUseProps {
	/** The rename that waits for an answer, or null when none does. */
	request: { name: string; uses: readonly FolderUse[] } | null;
	onAnswer: (confirmed: boolean) => void;
}

/** Asked before renaming a folder something is using (F12). It warns and does
 *  not refuse: the human can know that the session is done with it. */
export function RenameInUse({ request, onAnswer }: RenameInUseProps) {
	const shown = useLatched(request);
	return (
		<Dialog open={request !== null} onOpenChange={(open) => !open && onAnswer(false)}>
			<DialogContent data-testid="confirm-rename-in-use">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<AlertTriangle className="size-5 text-destructive" />
						Rename {shown?.name}?
					</DialogTitle>
					<DialogDescription>This folder is in use.</DialogDescription>
				</DialogHeader>
				<FolderUses uses={shown?.uses ?? []} />
				<DialogFooter>
					<Button variant="outline" onClick={() => onAnswer(false)}>
						Cancel
					</Button>
					<Button variant="destructive" onClick={() => onAnswer(true)}>
						Rename anyway
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
