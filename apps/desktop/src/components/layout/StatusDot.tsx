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

/**
 * Small coloured dot for a session's PTY status.
 *
 * **Still by default.** The pulse is opt-in because the app now shows this dot
 * in several places at once — sidebar projects, sidebar sessions, tabs — and a
 * dozen things breathing at their own rate is a christmas tree, not a signal.
 * It earns the animation in the session header, where there is exactly one and
 * it describes what you are looking at.
 */
export function StatusDot({
	status,
	className,
	pulse = false,
	background = false,
}: {
	status: SessionIndicator;
	className?: string;
	pulse?: boolean;
	/** The session is running with **no tab** — a routine's, until somebody
	 *  opens it (F22).
	 *
	 *  A modifier on `working`, not a fourth status: where a session runs is
	 *  orthogonal to what it is doing, and `waiting_input` keeps its amber
	 *  wherever it runs, because "your move" is true either way. */
	background?: boolean;
}) {
	if (typeof status !== 'string') {
		const title = requestTitle(status);
		return (
			<span
				role="img"
				aria-label={title}
				title={title}
				className={cn(
					'inline-block size-2 shrink-0 rotate-45 rounded-[1px] bg-status-waiting',
					className,
				)}
			/>
		);
	}
	const inBackground = background && status === 'working';
	return (
		<span
			title={inBackground ? 'Working in the background — no tab open' : LABEL[status]}
			// `cn` (tailwind-merge), not string concatenation: a caller passing
			// `size-1.5` has to actually beat the `size-2` below, and two classes of
			// equal specificity are resolved by stylesheet order, not by which one
			// the caller wrote last.
			className={cn(
				'inline-block size-2 shrink-0 rounded-full',
				inBackground ? 'bg-status-background' : COLOR[status],
				pulse && status === 'working' && 'animate-running-pulse',
				className,
			)}
		/>
	);
}
