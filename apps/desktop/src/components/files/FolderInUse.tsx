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

/** What each use loses, by what is about to happen to the folder. */
const LOSS = {
	rename: {
		session: 'and its agent will keep looking for the old path.',
		worktree: 'and git will lose track of it.',
	},
	delete: {
		session: 'and its agent will be left without a folder.',
		worktree: 'and any work in it that is not committed goes too.',
	},
} as const;

interface FolderUsesProps {
	uses: readonly FolderUse[];
	act: keyof typeof LOSS;
}

/** What uses the folder, and what each of them loses. A list because one folder
 *  can hold several, and the human decides on all of them. */
export function FolderUses({ uses, act }: FolderUsesProps) {
	return (
		<ul className="flex flex-col gap-1 text-sm" data-testid="folder-uses">
			{uses.map((use) => (
				<li key={use.id}>
					{use.kind === 'session' ? (
						<>
							The session <strong>{use.name}</strong> is running in it, {LOSS[act].session}
						</>
					) : (
						<>
							It holds the worktree <strong>{use.name}</strong>, {LOSS[act].worktree}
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
				<FolderUses uses={shown?.uses ?? []} act="rename" />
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
