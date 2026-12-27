import type { ChatQueue, QueuedMention } from '@factorai/types';

/** The part of a test fixture the queue lives in. */
interface QueueFixture {
	chatQueues?: ChatQueue[];
	agentSessions?: Record<string, string>;
	liveTerminals?: { id: string; sessionId: string | null }[];
}

let cards = 0;

/** `services::chat_queue` for the browser lane: the same rules over a fixture,
 *  and the same whole-queue event after each change (ADR-0112). */
export function mockChatQueue(
	name: string,
	args: Record<string, unknown>,
	fx: QueueFixture | undefined,
	emit: (queue: ChatQueue) => void,
): ChatQueue[] | undefined {
	const queues = fx ? (fx.chatQueues ??= []) : [];
	if (name === 'chat_queues') return structuredClone(queues);
	const refuse = () => {
		throw { kind: 'InvalidInput', message: 'The queue changed.' };
	};
	const terminal = String(args.id ?? '');
	const session =
		(args.sessionId as string | undefined) ??
		fx?.agentSessions?.[terminal] ??
		fx?.liveTerminals?.find((t) => t.id === terminal)?.sessionId;
	const cardId = args.cardId as string | undefined;
	let queue = queues.find((q) =>
		cardId ? q.cards.some((c) => c.id === cardId) : q.sessionId === session,
	);
	if (!queue && name === 'queue_chat' && session) {
		queue = { sessionId: session, terminalId: terminal, paused: null, cards: [] };
		queues.push(queue);
	}
	if (!queue) return refuse();
	const card = queue.cards.find((c) => c.id === cardId);
	const waiting = queue.cards.filter((c) => c.state === 'sending');
	switch (name) {
		case 'queue_chat':
			queue.cards.push({
				id: `card-${++cards}`,
				text: String(args.text),
				mentions: args.mentions as QueuedMention[],
				state: 'waiting',
				error: null,
			});
			break;
		case 'claim_queued_chat': {
			const runs = !queue.paused && queue.terminalId === terminal;
			const next = queue.cards[0] === card && card?.state === 'waiting';
			if (!card || waiting.length || !(args.byHand || (runs && next))) return refuse();
			Object.assign(card, { state: 'sending', error: null });
			break;
		}
		case 'settle_queued_chat':
			if (card && args.error) Object.assign(card, { state: 'failed', error: args.error });
			else queue.cards = queue.cards.filter((c) => c !== card);
			break;
		case 'resume_chat_queue':
			Object.assign(queue, { terminalId: terminal, paused: null });
			break;
		case 'delete_queued_chat':
			queue.cards = queue.cards.filter((c) => c !== card);
			break;
		case 'clear_chat_queue':
			queue.cards = waiting;
	}
	if (!queue.cards.length) {
		Object.assign(queue, { terminalId: null, paused: null });
		queues.splice(queues.indexOf(queue), 1);
	}
	emit(structuredClone(queue));
	return undefined;
}
