import type { TerminalId } from '@factorai/types';
import { pooledTerminal } from '@components/terminal/Terminal';
import { useChatQueueStore } from '@store/chatQueueStore';
import { useTerminalStore } from '@store/terminalStore';
import type { ImageTarget } from './chatImages';
import { promptIsEmpty, writeMessage } from './chatPrompt';
import { nextCard } from './chatQueue';
import { afterRedraw } from './chatTerminal';
import { toastFailure } from './errorToast';
import { reasonOf } from './errors';
import { cmd } from './tauri';

/** How long a prompt must have been ready before the queue uses it. The CLI
 *  draws its prompt after it reports it, and a message a human just submitted
 *  in Terminal starts its turn a moment after the Enter. */
const STEADY_MS = 600;
/** How long a delivered message has to start its turn. A slash command can
 *  start none, and the next card must not wait for one for ever. */
const TURN_MS = 3000;

const sessions = () => useTerminalStore.getState().bySession;
const queues = () => useChatQueueStore.getState().queues;
const sessionOf = (terminal: TerminalId) =>
	Object.keys(sessions()).find((id) => sessions()[id].terminalId === terminal);

/** Where a message to this session is written, or null when its terminal
 *  cannot take a paste. */
export function chatTarget(sessionId: string, signal: AbortSignal): ImageTarget | null {
	const terminal = sessions()[sessionId]?.terminalId;
	const entry = pooledTerminal(sessionId);
	if (!entry?.term.modes.bracketedPasteMode || entry.terminalId() !== terminal) return null;
	return {
		term: entry.term,
		signal,
		isReady: () => {
			const id = sessionOf(terminal);
			return Boolean(id && sessions()[id].promptReady && pooledTerminal(id) === entry);
		},
	};
}

/** Whether the terminal's prompt stops being ready within `TURN_MS`. */
function turnStart(terminal: TerminalId) {
	let stop = () => {};
	const started = new Promise<boolean>((resolve) => {
		const off = useTerminalStore.subscribe(() => {
			const id = sessionOf(terminal);
			if (!id || !sessions()[id].promptReady) resolve(true);
		});
		stop = () => {
			off();
			resolve(false);
		};
	});
	return {
		stop,
		async wait() {
			const timer = setTimeout(stop, TURN_MS);
			const turn = await started;
			clearTimeout(timer);
			stop();
			return turn;
		},
	};
}

/** Terminals with a card on its way, or one whose turn has yet to start. */
const busy = new Map<TerminalId, Promise<void>>();
/** Terminals whose last card started no turn. A command such as `/model` opens
 *  a dialog there, and neither CLI reports it (ADR-0112). */
const quiet = new Set<TerminalId>();
let check = () => {};
let ended = (_sessionId: string) => {};

/** Hear of a queue whose last message started no turn, so that no status will
 *  say the session is waiting again (F31). */
export function onQueueEnd(listener: (sessionId: string) => void) {
	ended = listener;
	return () => {
		if (ended === listener) ended = () => {};
	};
}

/**
 * Deliver one card (F3, ADR-0112). Rust gives it to the first that asks, so two
 * triggers for one prompt send one. Whatever stops the delivery stays on the
 * card with its reason, and only a human sends it again.
 */
export async function deliverCard(sessionId: string, cardId: string, byHand: boolean) {
	const terminal = sessions()[sessionId]?.terminalId;
	if (!terminal) return;
	while (busy.has(terminal)) {
		if (!byHand) return;
		await busy.get(terminal);
		// The turn it waited for has started, so this card is still in line.
		const id = sessionOf(terminal);
		if (!id || !sessions()[id].promptReady) return;
	}
	const delivery = deliver(terminal, cardId, byHand).then((claimed) => {
		busy.delete(terminal);
		// Refused, the queue asks again on its next change, which is on its way.
		if (claimed) check();
	});
	busy.set(terminal, delivery);
	await delivery;
}

async function deliver(terminal: TerminalId, cardId: string, byHand: boolean) {
	try {
		await cmd.claimQueuedChat(terminal, cardId, byHand);
	} catch (error) {
		if (byHand) toastFailure('Could not send the message', error);
		return false;
	}
	const turn = turnStart(terminal);
	let failure: string | null = null;
	try {
		// Codex can take its own id at any time (ADR-0062).
		const id = sessionOf(terminal);
		const card = id && queues()[id]?.cards.find((c) => c.id === cardId);
		if (!card) throw new Error('The session changed. Check Terminal.');
		const target = chatTarget(id, new AbortController().signal);
		if (!target) throw new Error('Safe paste is unavailable. Check Terminal before sending.');
		if (quiet.has(terminal))
			await afterRedraw(target.term, target.signal, () => promptIsEmpty(target.term)).catch(() => {
				throw new Error('The prompt is not on screen. Close what is open in Terminal, then retry.');
			});
		await writeMessage(id, terminal, card, target);
	} catch (error) {
		failure = reasonOf(error);
	}
	try {
		await cmd.settleQueuedChat(cardId, failure);
	} catch (error) {
		toastFailure('Could not update the queue', error);
	}
	if (failure !== null) turn.stop();
	else if (!(await turn.wait())) {
		quiet.add(terminal);
		const id = sessionOf(terminal);
		if (id && !byHand && !queues()[id]?.cards.length) ended(id);
	}
	return true;
}

/** Send each session's next card at its next ready prompt, whether or not
 *  anything shows the session. One watcher for the window. */
export function watchQueues() {
	const steady = new Map<TerminalId, ReturnType<typeof setTimeout>>();
	const due = (sessionId: string) => {
		const live = sessions()[sessionId];
		if (!live?.promptReady || busy.has(live.terminalId)) return null;
		return nextCard(queues()[sessionId], live);
	};
	check = () => {
		const ready = new Set<TerminalId>();
		for (const terminal of quiet) {
			const id = sessionOf(terminal);
			if (!id || sessions()[id].status === 'working') quiet.delete(terminal);
		}
		for (const sessionId of Object.keys(queues())) {
			if (!due(sessionId)) continue;
			const terminal = sessions()[sessionId].terminalId;
			ready.add(terminal);
			if (steady.has(terminal)) continue;
			const send = () => {
				steady.delete(terminal);
				const id = sessionOf(terminal);
				const card = id && due(id);
				if (card) void deliverCard(id, card.id, false);
			};
			steady.set(terminal, setTimeout(send, STEADY_MS));
		}
		for (const [terminal, timer] of steady) {
			if (ready.has(terminal)) continue;
			clearTimeout(timer);
			steady.delete(terminal);
		}
	};
	const watch = () => check();
	const offs = [useChatQueueStore.subscribe(watch), useTerminalStore.subscribe(watch)];
	check();
	return () => {
		for (const off of offs) off();
		for (const timer of steady.values()) clearTimeout(timer);
		check = () => {};
	};
}
