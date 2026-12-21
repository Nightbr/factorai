import type { UnreadSession } from '@factorai/types';
import type { FailedExit, LiveTerminal } from '@store/terminalStore';

const priority = {
	permission: 0,
	question: 1,
	auth: 2,
	input: 2,
	error: 3,
	unread: 4,
	ready: 5,
};

export interface AttentionTarget {
	id: string;
	projectId: string;
	reason: keyof typeof priority;
	at: number;
	/** Absence means read-only. Only this PTY can be visited. */
	terminalId?: string;
	failure?: FailedExit;
	reply?: UnreadSession;
}

interface Sources {
	bySession: Readonly<Record<string, LiveTerminal>>;
	failures: Readonly<Record<string, FailedExit>>;
}

function liveReason(live: LiveTerminal, unread: boolean): AttentionTarget['reason'] | null {
	if (live.status === 'stopped') return null;
	if (live.attention) return live.attention;
	if (live.signal === 'action_required') return 'input';
	if (live.signal === 'error') return 'error';
	if (live.status !== 'waiting_input') return null;
	if (unread) return 'unread';
	// An explicit idle or done report is stronger than a readiness title.
	return live.signal ? null : 'ready';
}

/** F28 and F32 share this order, including sessions with no index row or tab.
 *  Work is proportional to live sessions and outstanding results. */
export function rankAttention(
	{ bySession, failures }: Sources,
	unread: readonly UnreadSession[],
	projects: readonly { id: string }[],
): AttentionTarget[] {
	const workspace = new Set(projects.map((p) => p.id));
	const replies = new Map(unread.map((row) => [row.sessionId, row]));
	const ids = new Set([...Object.keys(bySession), ...Object.keys(failures), ...replies.keys()]);
	const targets: AttentionTarget[] = [];
	for (const id of ids) {
		const live = bySession[id];
		const reply = replies.get(id);
		const failure = failures[id];
		const projectId = live?.projectId ?? failure?.projectId ?? reply?.projectId;
		if (!projectId || !workspace.has(projectId)) continue;
		if (live && live.status !== 'stopped') {
			const reason = liveReason(live, Boolean(reply));
			if (reason)
				targets.push({
					id,
					projectId,
					reason,
					terminalId: live.terminalId,
					at: reason === 'unread' ? (reply?.activityAt ?? 0) : (live.lastActivity ?? 0),
				});
		} else if (failure || reply) {
			targets.push({
				id,
				projectId,
				reason: failure ? 'error' : 'unread',
				failure,
				reply,
				at: failure?.at ?? reply?.activityAt ?? 0,
			});
		}
	}
	return targets.sort(
		(a, b) =>
			priority[a.reason] - priority[b.reason] ||
			b.at - a.at ||
			(a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
	);
}

export function nextAttention(targets: readonly AttentionTarget[], current?: string) {
	const index = targets.findIndex((t) => t.id === current);
	const next = targets[index + 1] ?? targets[0];
	return next?.id === current ? undefined : next;
}
