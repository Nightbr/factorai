import { useUnreadSessions } from '@components/session/UnreadReply';
import { requestTitle, requestText, type SessionIndicator } from '@lib/sessionIndicator';
import type { TerminalAttention, TerminalStatus } from '@factorai/types';
import { cn } from '@factorai/ui';

const COLOR: Record<TerminalStatus, string> = {
	working: 'bg-status-working',
	waiting_input: 'bg-status-waiting',
	// **A hollow amber ring** (DESIGN.md § Status Dot, ADR-0077): the agent
	// ended its turn but will wake itself when its background script exits.
	// Amber's hue because it is about to be your move; hollow because it is
	// not yet.
	awaiting_process: 'border border-status-awaiting bg-transparent',
	stopped: 'bg-status-stopped',
	// **Hollow, not filled** (DESIGN.md § Status Dot, F30): a live PTY whose
	// agent has said nothing factorai can read. `stopped`'s grey because it is
	// the same "nothing to act on" weight; a ring because the one fact it
	// carries is the opposite of stopped — something is running.
	unknown: 'border border-status-unknown bg-transparent',
};

const LABEL: Record<TerminalStatus, string> = {
	working: 'Working',
	waiting_input: 'Waiting for input',
	awaiting_process: 'Waiting on a background process',
	stopped: 'Stopped',
	unknown: 'Live, status unknown',
};

const SHORT: Record<TerminalAttention, string> = {
	permission: 'Permission',
	question: 'Question',
	auth: 'Sign-in',
	input: 'Input',
};

export function RequestLabel({
	status,
	full = false,
}: {
	status: SessionIndicator;
	full?: boolean;
}) {
	if (typeof status === 'string') return null;
	return (
		<span className="shrink-0 text-status-waiting text-xs" title={requestTitle(status)}>
			{full ? requestText[status.attention] : SHORT[status.attention]}
		</span>
	);
}

function appearance(status: SessionIndicator | undefined, background: boolean) {
	if (!status) return { label: undefined, shape: 'rounded-full bg-foreground' };
	if (typeof status === 'object') {
		return { label: requestTitle(status), shape: 'rotate-45 rounded-[1px] bg-status-waiting' };
	}
	if (background && status === 'working') {
		return {
			label: 'Working in the background — no tab open',
			shape: 'rounded-full bg-status-background',
		};
	}
	return { label: LABEL[status], shape: cn('rounded-full', COLOR[status]) };
}

/** The centre reports execution or a request. Only the outer ring moves
 * until the current reply has been seen (F10, DESIGN.md § Status Dot). */
export function StatusDot({
	status,
	sessionId,
	className,
	background = false,
}: {
	status?: SessionIndicator;
	/** Omitted on aggregate project badges. */
	sessionId?: string;
	className?: string;
	background?: boolean;
}) {
	const unread = useUnreadSessions();
	const unseen = sessionId !== undefined && unread.has(sessionId);
	if (!status && !unseen) return null;
	const { label, shape } = appearance(status, background);
	const title = unseen ? [label, 'Unread reply'].filter(Boolean).join(' · ') : label;
	return (
		<span
			role="img"
			aria-label={title}
			title={title}
			data-unread={unseen || undefined}
			className={cn('relative inline-block size-2 shrink-0', shape, className)}
		>
			{unseen && (
				<span
					aria-hidden
					className="pointer-events-none absolute -inset-[3px] rounded-full border border-foreground/85 motion-safe:animate-unread-pulse"
				/>
			)}
		</span>
	);
}
