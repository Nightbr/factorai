import type { ChatQueue } from '@factorai/types';
import { create } from 'zustand';

interface ChatQueueState {
	/** What Rust last said of each session's queue (F3, ADR-0116). One with no
	 *  cards stays, so that a slower first read cannot bring it back. */
	queues: Record<string, ChatQueue>;
	folded: Record<string, boolean>;
	apply: (queue: ChatQueue) => void;
	load: (queues: ChatQueue[]) => void;
	fold: (sessionId: string, folded: boolean) => void;
}

/** A copy of rows Rust owns. Nothing here is written but by its events. */
export const useChatQueueStore = create<ChatQueueState>((set) => ({
	queues: {},
	folded: {},
	apply: (queue) => set((s) => ({ queues: { ...s.queues, [queue.sessionId]: queue } })),
	load: (queues) =>
		set((s) => ({
			queues: { ...Object.fromEntries(queues.map((q) => [q.sessionId, q])), ...s.queues },
		})),
	fold: (sessionId, folded) => set((s) => ({ folded: { ...s.folded, [sessionId]: folded } })),
}));

/** How many messages wait in a session, for the question asked on closing it. */
export function useQueuedCount(sessionId: string | null | undefined) {
	return useChatQueueStore((s) => (sessionId && s.queues[sessionId]?.cards.length) || 0);
}
