import type { QuestionInput } from '@factorai/types';
import type { Terminal } from '@xterm/xterm';
import { matchQuestion, type QuestionSet, type QuestionScreen } from './questions';
import { pooledTerminal } from '@components/terminal/Terminal';
import { cmd, terminalDelivery } from '@lib/tauri';
import { useTerminalStore } from '@store/terminalStore';

export interface ActiveQuestion {
	sessionId: string;
	terminalId: string;
	set: QuestionSet;
}

export function visibleLines(term: Terminal) {
	const buf = term.buffer.active;
	return Array.from(
		{ length: term.rows },
		(_, i) => buf.getLine(buf.baseY + i)?.translateToString(true) ?? '',
	);
}

export function activeScreen({ sessionId, terminalId, set }: ActiveQuestion, answers: string[]) {
	const live = useTerminalStore.getState().bySession[sessionId];
	const entry = pooledTerminal(sessionId);
	const observed = terminalDelivery.parsed(terminalId);
	if (
		live?.terminalId !== terminalId ||
		entry?.terminalId() !== terminalId ||
		live.attention !== 'question' ||
		(live.status !== 'waiting_input' && live.status !== 'awaiting_process') ||
		!entry ||
		!observed
	)
		return null;
	const found = matchQuestion(set, visibleLines(entry.term), answers);
	return found && { screen: found, observed, term: entry.term };
}

const changed = () => new Error('The prompt changed. Continue in Terminal.');

// Wait for a matching redraw, never a fixed delay between keys. A timeout
// ends the gesture and cannot write anything else (ADR-0102).
export function afterRedraw(term: Terminal, signal: AbortSignal, ready: () => boolean) {
	return new Promise<void>((resolve, reject) => {
		const parsed = term.onWriteParsed(check);
		const timer = window.setTimeout(cancel, 2400);
		function finish() {
			clearTimeout(timer);
			parsed.dispose();
			signal.removeEventListener('abort', cancel);
		}
		function cancel() {
			finish();
			reject(changed());
		}
		function check() {
			if (signal.aborted) return cancel();
			if (ready()) {
				finish();
				resolve();
			}
		}
		signal.addEventListener('abort', cancel);
		check();
	});
}

export interface Answer {
	index: number;
	selected: number[];
	other: string;
}

export async function answerQuestion(
	active: ActiveQuestion,
	answers: string[],
	{ index, selected, other }: Answer,
	signal: AbortSignal,
) {
	const { set, sessionId } = active;
	function current() {
		const state = activeScreen(active, answers);
		if (signal.aborted || !state || state.screen.index !== index) throw changed();
		return state;
	}
	async function press(input: QuestionInput, expected?: (screen: QuestionScreen) => boolean) {
		const { observed, term } = current();
		await cmd.chatQuestionInput(sessionId, observed, set.callId, input);
		if (expected)
			await afterRedraw(term, signal, () => {
				const next = activeScreen(active, answers);
				return (
					!!next &&
					next.observed.through > observed.through &&
					next.screen.index === index &&
					expected(next.screen)
				);
			});
	}
	const q = set.questions[index];
	if (!q) {
		if (index !== set.questions.length || set.agent !== 'claude') throw changed();
		return press({ kind: 'choice', value: 1 });
	}
	const extra = q.options.length;
	const initial = current().screen;
	if (initial.custom || initial.checked.length || !selected.length) throw changed();
	if (!q.multiSelect && !other) return press({ kind: 'choice', value: selected[0] + 1 });
	const picks = selected.filter((i) => i < extra);
	if (q.multiSelect) {
		for (const value of picks) {
			await press({ kind: 'choice', value: value + 1 }, (s) => s.checked.includes(value));
		}
	}
	async function moveTo(target: number) {
		// Moving down off the last choice enters the CLI's submit row.
		// Refuse an unexpected cursor instead of cycling indefinitely.
		let pos = current().screen.focus;
		if (pos > target) throw changed();
		while (pos < target) {
			pos++;
			await press({ kind: 'down' }, (s) => s.focus === pos);
		}
	}
	if (other) {
		if (!current().term.modes.bracketedPasteMode) throw changed();
		if (set.agent === 'claude' && !q.multiSelect) {
			if (current().screen.focus !== extra)
				await press({ kind: 'choice', value: extra + 1 }, (s) => s.focus === extra);
		} else await moveTo(extra);
		if (current().screen.focus !== extra || current().screen.custom) throw changed();
		await press({ kind: 'text', value: other }, (s) => s.custom === other && s.focus === extra);
		if (q.multiSelect)
			await press({ kind: 'confirm' }, (s) => s.focus === extra + 1 && s.custom === other);
	}
	if (q.multiSelect) {
		await moveTo(extra + 1);
		const { checked, focus } = current().screen;
		if (
			focus !== extra + 1 ||
			checked.length !== selected.length ||
			!selected.every((n) => checked.includes(n))
		)
			throw changed();
	}
	if (current().screen.custom !== other) throw changed();
	return press({ kind: 'confirm' });
}
