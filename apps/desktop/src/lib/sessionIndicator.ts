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

/** What goes on under a request, or null when the session is stopped on it. */
export function underRequest(mark: SessionIndicator): string | null {
	if (typeof mark === 'string') return null;
	if (mark.status === 'awaiting_process') return 'Background process running';
	// Codex asked and works on (ADR-0099).
	return mark.status === 'working' ? 'Still working' : null;
}

export function requestTitle(mark: Extract<SessionIndicator, object>): string {
	return [requestText[mark.attention], underRequest(mark)].filter(Boolean).join(' · ');
}
