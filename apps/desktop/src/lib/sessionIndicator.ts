import type { TerminalAttention, TerminalStatus } from '@factorai/types';

/** F10 display only. Close, restart and quit always use execution. */
export type SessionIndicator =
	| TerminalStatus
	| { status: TerminalStatus; attention: TerminalAttention };

export function indicator(live?: {
	status: TerminalStatus;
	attention?: TerminalAttention | null;
}): SessionIndicator {
	if (live?.attention) return { status: live.status, attention: live.attention };
	return live?.status ?? 'stopped';
}

export const requestText: Record<TerminalAttention, string> = {
	permission: 'Permission needed',
	question: 'Question to answer',
	auth: 'Sign-in needed',
	input: 'Input needed',
};

export function requestTitle(mark: Extract<SessionIndicator, object>): string {
	const text = requestText[mark.attention];
	return mark.status === 'awaiting_process' ? text + ' · Background process running' : text;
}
