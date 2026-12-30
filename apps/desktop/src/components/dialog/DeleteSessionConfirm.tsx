import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@factorai/ui';
import { useDeleteSession } from '@hooks/useDeleteSession';
import { formatError } from '@lib/errors';
import { useTerminalStore } from '@store/terminalStore';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';

interface DeleteSessionConfirmProps {
	open: boolean;
	sessionId: string;
	projectId: string;
	title: string;
	/** Sub-agents that go with it, named before you commit. */
	subagentCount: number;
	onClose: () => void;
}

/**
 * The confirm shown before deleting a session, from its sidebar row and from its
 * tab (F2, ADR-0027).
 *
 * Always asks. This is the only action in the app that removes the user's own
 * work, and the menu item it starts from is one pixel of travel from the row
 * that merely opens the session.
 *
 * **Mount it somewhere that outlives the session's own tab.** The delete drops
 * the tab before the trash has answered, so a dialog living inside the tab would
 * unmount with it and take a refusal's reason along.
 */
export function DeleteSessionConfirm({
	open,
	sessionId,
	projectId,
	title,
	subagentCount,
	onClose,
}: DeleteSessionConfirmProps) {
	const deleteSession = useDeleteSession();
	const running = useTerminalStore((s) => s.bySession[sessionId] !== undefined);
	// In flight: the button says so and neither button can be pressed again. A
	// delete stops a PTY and then waits for it to actually exit, which is a
	// second or two on a busy agent — long enough for a second click.
	const [deleting, setDeleting] = useState(false);
	// **Shown in the dialog, which stays open.** The trash can legitimately
	// refuse — a store on a filesystem that has none — and the one thing the user
	// must not be left believing is that a delete which failed succeeded. A
	// closed dialog and an unchanged list says exactly that.
	const [error, setError] = useState<string | null>(null);

	function close() {
		setError(null);
		onClose();
	}

	async function confirmDelete() {
		setDeleting(true);
		setError(null);
		try {
			await deleteSession(sessionId, projectId);
			close();
		} catch (e) {
			setError(formatError(e));
		} finally {
			setDeleting(false);
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				// Not dismissible mid-flight: the PTY is being stopped and the
				// transcript moved, and a dialog that vanishes halfway leaves you
				// guessing which half happened.
				if (next || deleting) return;
				close();
			}}
		>
			<DialogContent data-testid="confirm-delete-session">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<AlertTriangle className="size-5 text-destructive" />
						Delete {title}?
					</DialogTitle>
					<DialogDescription>
						{running
							? 'This session is running. It will be stopped first, and its transcript moved to the trash — '
							: 'Its transcript moves to the trash — '}
						{/* Where it went, not "this cannot be undone": the sentence is
						    true, and a true sentence that names the way back is less
						    frightening than a warning that overstates the loss. */}
						you can restore it from there, and factorai will list the session again when you do.
						{subagentCount > 0 &&
							` ${subagentCount} sub-agent transcript${subagentCount === 1 ? '' : 's'} go with it.`}
					</DialogDescription>
				</DialogHeader>
				{error && (
					// The dialog stays open behind this. Nothing was deleted, and the
					// row is still in the list to try again from.
					<p
						data-testid="delete-session-error"
						className="rounded-sm bg-destructive/10 px-3 py-2 text-destructive text-sm"
					>
						{error}
					</p>
				)}
				<DialogFooter>
					<Button variant="outline" disabled={deleting} onClick={close}>
						Cancel
					</Button>
					<Button
						variant="destructive"
						disabled={deleting}
						data-testid="confirm-delete-session-yes"
						onClick={() => void confirmDelete()}
					>
						{deleting ? 'Deleting…' : running ? 'Stop & delete' : 'Delete'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
