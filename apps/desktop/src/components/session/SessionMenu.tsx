import type { SessionSummary } from '@factorai/types';
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from '@factorai/ui';
import { useSetSessionPinned } from '@hooks/useSetSessionPinned';
import { Pin, PinOff, Route, Trash2, X } from 'lucide-react';

interface SessionMenuProps {
	sessionId: string;
	projectId: string;
	/** The index row, or undefined for a session that has none yet: spawned but
	 *  never messaged (ADR-0008), or its transcript is gone. */
	session: SessionSummary | undefined;
	onCopyPath: () => void;
	/** Opens the confirm. The menu never deletes by itself. */
	onDelete: () => void;
	/** Close the tab. Only the strip passes it: a sidebar row has nothing to
	 *  close, so there the item is absent. */
	onClose?: () => void;
}

/**
 * What right-clicking a session offers, on its sidebar row (F2) and on its tab
 * (F16).
 *
 * **One menu, two frames**, the way `ProjectMenu` is: the same session in two
 * places must not offer two different things. The tab adds `Close session`, the
 * one act that belongs to a tab and not to a session.
 *
 * Clicking is still what opens a session, so this stays the menu of things the
 * row or the tab cannot do by itself. Anything beyond those would be a decoy
 * around the only entry here that cannot be undone from inside the app, which is
 * why the destructive one sits below a separator.
 *
 * **Without an index row the first two and the last are off, not absent.** All
 * three act on a transcript the index knows, and the menu keeps one shape. Only a
 * tab can be in that state; the sidebar's pending rows have no menu.
 */
export function SessionMenu({
	sessionId,
	projectId,
	session,
	onCopyPath,
	onDelete,
	onClose,
}: SessionMenuProps) {
	const setPinned = useSetSessionPinned();
	const pinned = session?.pinned ?? false;

	return (
		// No `w-56` here, unlike the project row's. That width exists to stop a
		// menu of eight items of different lengths ragging; a few short items in a
		// 224px box just read as a mis-sized menu.
		<ContextMenuContent>
			{/* First, because it is the only reversible thing here you would reach for
			    twice. */}
			<ContextMenuItem
				disabled={!session}
				data-testid={`pin-session-${sessionId}`}
				onSelect={() => void setPinned(sessionId, projectId, !pinned)}
			>
				{pinned ? <PinOff /> : <Pin />}
				{pinned ? 'Unpin session' : 'Pin session'}
			</ContextMenuItem>
			{/* The transcript file, not the session id. It is what you hand to another
			    agent, to `jq`, or to a bug report, and finding it by hand means
			    knowing how Claude encodes a project path into a directory name. */}
			<ContextMenuItem
				disabled={!session}
				data-testid={`copy-session-path-${sessionId}`}
				onSelect={onCopyPath}
			>
				<Route />
				Copy transcript path
			</ContextMenuItem>
			{onClose && (
				<ContextMenuItem data-testid={`close-session-${sessionId}`} onSelect={onClose}>
					<X />
					Close session
				</ContextMenuItem>
			)}
			<ContextMenuSeparator />
			<ContextMenuItem
				variant="destructive"
				disabled={!session}
				data-testid={`delete-session-${sessionId}`}
				onSelect={onDelete}
			>
				<Trash2 />
				Delete session
			</ContextMenuItem>
		</ContextMenuContent>
	);
}
