import type { AgentId, ChatQueue, QueuedCard, TerminalAttention } from '@factorai/types';
import type { LiveTerminal } from '@store/terminalStore';
import { isChatImage } from './chatImages';
import { basename } from './paths';
import { isBuiltIn } from './builtInCommands';

/** `held`: its terminal is gone or was replaced, so only a human starts it
 *  again. `paused`: the last turn was cut (F3, ADR-0116). */
type QueueMode = 'running' | 'paused' | 'held';

export function queueMode(queue: ChatQueue, live: LiveTerminal | undefined): QueueMode {
	if (!live || live.status === 'stopped' || queue.terminalId !== live.terminalId) return 'held';
	return queue.paused ? 'paused' : 'running';
}

/** The card the queue sends by itself at the next ready prompt. A failed one
 *  at the front keeps its place, so nothing goes past it. */
export function nextCard(
	queue: ChatQueue | undefined,
	live: LiveTerminal | undefined,
): QueuedCard | null {
	if (!queue || queueMode(queue, live) !== 'running') return null;
	const [head] = queue.cards;
	return head?.state === 'waiting' ? head : null;
}

/** Whether a new message has to wait behind the queue, at a ready prompt too. */
export function queueComesFirst(queue: ChatQueue | undefined, live: LiveTerminal | undefined) {
	return Boolean(nextCard(queue, live) || queue?.cards.some((card) => card.state === 'sending'));
}

/** Whether a card just failed at the front, which stops the queue at a prompt
 *  whose turn ended without a word (F31). */
export function queueStuck(before: ChatQueue | undefined, now: ChatQueue) {
	const [head] = now.cards;
	return (
		head?.state === 'failed' &&
		Boolean(before?.cards.some((card) => card.id === head.id && card.state === 'sending'))
	);
}

/** Whether the prompt is there and only input left in Terminal closes it. Rust
 *  calls every one of these ready but for that (ADR-0116). */
export function holdsInput(live: LiveTerminal) {
	const atPrompt = live.status === 'waiting_input' || live.status === 'awaiting_process';
	const { signal } = live;
	return (
		atPrompt &&
		!live.promptReady &&
		!live.attention &&
		(signal === 'idle' || signal === 'done' || signal === 'error')
	);
}

const WAITS: Record<TerminalAttention, string> = {
	permission: 'Waits for your answer to the permission',
	question: 'Waits for your answer to the question',
	auth: 'Waits for the sign-in',
	input: 'Waits for your answer',
};

/** The words of the tray's header: its state, and what it waits for. */
export function queueHeader(queue: ChatQueue, live: LiveTerminal | undefined) {
	const count = queue.cards.length;
	const mode = queueMode(queue, live);
	if (mode === 'held') {
		const stopped = !live || live.status === 'stopped';
		return { label: stopped ? 'Held · session stopped' : 'Held · restarted', why: `${count} held` };
	}
	if (mode === 'paused') return { label: `Paused · ${queue.paused}`, why: `${count} held` };
	const label = `Queued · ${count}`;
	if (live?.attention) return { label, why: WAITS[live.attention], asks: true };
	if (live?.signal === 'action_required') return { label, why: WAITS.input, asks: true };
	if (queue.cards[0]?.state === 'failed') return { label, why: 'Waits for the first message' };
	if (live && holdsInput(live))
		return { label, why: 'Waits for the unsent input in Terminal', asks: true };
	if (live && !live.promptReady && live.status !== 'working')
		return { label, why: 'Waits for the prompt in Terminal' };
	return { label, why: count > 1 ? 'One per turn, in order' : '' };
}

/** What a card holds besides its text, a word or two each. */
export function cardChips(card: QueuedCard, agent: AgentId | null) {
	const chips: string[] = [];
	const [call] = /^[/$][\w:-]+(?=\s|$)/.exec(card.text.trimStart()) ?? [];
	if (call && !isBuiltIn(call, agent)) chips.push('skill');
	const images = card.mentions.filter(isChatImage);
	const files = card.mentions.filter((item) => !isChatImage(item));
	if (files.length)
		chips.push(files.length === 1 ? basename(files[0].path) : `${files.length} files`);
	if (images.length) chips.push(images.length === 1 ? '1 image' : `${images.length} images`);
	return chips;
}

/** A card on one line. One with no text is named by what it carries. */
export function cardText(card: QueuedCard) {
	return (
		card.text.replace(/\s+/g, ' ').trim() || card.mentions.map((m) => basename(m.path)).join(', ')
	);
}
