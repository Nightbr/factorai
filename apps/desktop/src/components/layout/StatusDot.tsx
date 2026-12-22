import { useUnreadSessions } from '@components/session/UnreadReply';
import { requestTitle, requestText, type SessionIndicator } from '@lib/sessionIndicator';
import type { TerminalAttention, TerminalStatus } from '@factorai/types';
import { cn } from '@factorai/ui';
import { Activity } from 'lucide-react';

/** Each mark sets its text colour and draws itself in `currentColor`, so the
 * unread ring inherits it (DESIGN.md § Status Dot). */
const COLOR: Record<TerminalStatus, string> = {
	working: 'bg-current text-status-working',
	waiting_input: 'bg-current text-status-waiting',
	awaiting_process: 'text-status-awaiting',
	stopped: 'bg-current text-status-stopped',
	// **Hollow, not filled** (DESIGN.md § Status Dot, F30): a live PTY whose
	// agent has said nothing factorai can read. `stopped`'s grey because it is
	// the same "nothing to act on" weight; a ring because the one fact it
	// carries is the opposite of stopped — something is running.
	unknown: 'border border-current bg-transparent text-status-unknown',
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
		// The outer line box is the title's (`text-sm`), so centring both in a row
		// puts them on one baseline. Centring a 12px line box does not: it rides
		// high beside 14px text (DESIGN.md § Buttons).
		<span className="shrink-0 text-sm" title={requestTitle(status)}>
			<span className="text-status-waiting text-xs leading-none">
				{full ? requestText[status.attention] : SHORT[status.attention]}
			</span>
		</span>
	);
}

function appearance(status: SessionIndicator | undefined, background: boolean) {
	if (!status) return { label: undefined, shape: 'rounded-full bg-current text-foreground' };
	if (typeof status === 'object') {
		return {
			label: requestTitle(status),
			shape: 'rotate-45 rounded-[1px] bg-current text-status-waiting',
		};
	}
	if (background && status === 'working') {
		return {
			label: 'Working in the background — no tab open',
			shape: 'rounded-full bg-current text-status-background',
		};
	}
	return { label: LABEL[status], shape: cn('rounded-full', COLOR[status]) };
}

/** The centre reports execution or a request. A steady outer ring in
 * the same colour marks a reply not yet seen (F10, DESIGN.md § Status Dot). */
export function StatusDot({
	status,
	sessionId,
	className,
	background = false,
	badge = false,
}: {
	status?: SessionIndicator;
	/** Omitted on aggregate project badges. */
	sessionId?: string;
	className?: string;
	background?: boolean;
	/** Over the top-right corner of a project avatar (F1, F16). */
	badge?: boolean;
}) {
	const unread = useUnreadSessions();
	const unseen = sessionId !== undefined && unread.has(sessionId);
	if (!status && !unseen) return null;
	const awaiting = status === 'awaiting_process';
	const { label, shape } = appearance(status, background);
	const title = unseen ? [label, 'Unread reply'].filter(Boolean).join(' · ') : label;
	return (
		<span
			role="img"
			aria-label={title}
			title={title}
			data-unread={unseen || undefined}
			className={cn(
				'relative inline-block size-2 shrink-0',
				shape,
				badge && 'absolute ring-card',
				badge &&
					(awaiting
						? '-top-1 -right-1 size-2.5 bg-card ring-1'
						: '-translate-y-[45%] top-0 right-0 size-1.5 translate-x-1/2 ring-2'),
				className,
			)}
		>
			{/* Keep the 6px or 8px slot stable as execution changes (F10, ADR-0088). */}
			{awaiting && (
				<Activity
					aria-hidden
					strokeWidth={badge ? 3 : 2.75}
					className={cn('absolute top-1/2 left-1/2 -translate-1/2', badge ? 'size-2.5' : 'size-3')}
				/>
			)}
			{unseen && (
				<span
					aria-hidden
					className={cn(
						'pointer-events-none absolute rounded-full border border-current',
						awaiting ? 'top-1/2 left-1/2 -translate-1/2' : '-inset-[3px]',
						awaiting && (badge ? 'size-3.5' : 'size-4'),
					)}
				/>
			)}
		</span>
	);
}
