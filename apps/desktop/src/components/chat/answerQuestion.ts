import type { QuestionInput } from '@factorai/types';
import type { Terminal } from '@xterm/xterm';
import {
	matchQuestion,
	readQuestion,
	showsAnswer,
	type QuestionSet,
	type QuestionScreen,
} from './questions';
import { pooledTerminal } from '@components/terminal/Terminal';
import { afterRedraw } from '@lib/chatTerminal';
import { cmd, terminalDelivery } from '@lib/tauri';
import { useTerminalStore } from '@store/terminalStore';

export interface ActiveQuestion {
	sessionId: string;
	terminalId: string;
	set: QuestionSet;
}

function visibleLines(term: Terminal) {
	const buf = term.buffer.active;
	return Array.from(
		{ length: term.rows },
		(_, i) => buf.getLine(buf.baseY + i)?.translateToString(true) ?? '',
	);
}

/** The question on the screen of a CLI that has not recorded it (ADR-0106).
 *  Only the colours say which tab of several is the current one. */
export function questionOn(term: Terminal) {
	const lines = visibleLines(term);
	const buf = term.buffer.active;
	let tab: number | null = null;
	for (let y = lines.length - 1; y >= 0; y--) {
		if (!/^\s*Ask\s{2}/.test(lines[y])) continue;
		const line = buf.getLine(buf.baseY + y);
		for (let x = 0; line && tab === null && x < term.cols; x++) {
			if (!line.getCell(x)?.isInverse()) continue;
			const before = line.translateToString(true, 0, x).trim();
			tab = before.split(/\s{2,}/).length - 1;
		}
		break;
	}
	return readQuestion(lines, tab);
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

export interface Answer {
	index: number;
	selected: number[];
	other: string;
}

/** One key at a time, each on the screen it was checked against. */
function keysFor(active: ActiveQuestion, answers: string[], index: number, signal: AbortSignal) {
	function current() {
		const state = activeScreen(active, answers);
		if (signal.aborted || !state || state.screen.index !== index) throw changed();
		return state;
	}
	async function press(input: QuestionInput, expected?: (screen: QuestionScreen) => boolean) {
		const { observed, term } = current();
		await cmd.chatQuestionInput(active.sessionId, observed, active.set.callId, input);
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
	return { current, press };
}

/** Look at the question before or after this one. It answers nothing (ADR-0108). */
export async function switchQuestion(
	active: ActiveQuestion,
	answers: string[],
	index: number,
	kind: 'previous' | 'next',
	signal: AbortSignal,
) {
	const { current, press } = keysFor(active, answers, index, signal);
	const { screen, term } = current();
	if (screen.typing) throw changed();
	await press({ kind });
	// The next question may be one that Chat has not read yet (ADR-0106).
	await afterRedraw(term, signal, () => activeScreen(active, answers)?.screen.index !== index);
}

export async function answerQuestion(
	active: ActiveQuestion,
	answers: string[],
	{ index, selected, other }: Answer,
	signal: AbortSignal,
) {
	const { set } = active;
	const { current, press } = keysFor(active, answers, index, signal);
	const q = set.questions[index];
	if (!q) {
		if (index !== set.questions.length || set.agent !== 'claude') throw changed();
		return press({ kind: 'choice', value: 1 });
	}
	const claude = set.agent === 'claude';
	const extra = q.options.length;
	const { checked, custom, typing } = current().screen;
	if (typing || !selected.length) throw changed();
	const kept = showsAnswer(custom, other);
	const pick = (i: number): QuestionInput => ({ kind: 'choice', value: i + 1 });
	async function clear() {
		// Claude Code removes one row of a wrapped answer at a time.
		for (let left = current().screen.custom.length; left > 0;) {
			await press({ kind: 'clear' }, (s) => s.custom.length < left);
			left = current().screen.custom.length;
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
	if (!claude && custom) {
		// Codex sends an old note along with whatever is chosen next. The first
		// key opens the note and the second removes it (ADR-0108).
		await press({ kind: 'clear' }, (s) => s.typing);
		await clear();
	}
	if (!q.multiSelect) {
		if (!other) return press(pick(selected[0]));
		if (claude && kept) return press(pick(extra));
	} else {
		for (let i = 0; i <= extra; i++) {
			const on = selected.includes(i);
			// New words for a custom answer are typed below.
			if (checked.includes(i) === on || (i === extra && on && !kept)) continue;
			await press(pick(i), (s) => s.checked.includes(i) === on);
		}
	}
	if (other && (!kept || !claude)) {
		if (!current().term.modes.bracketedPasteMode) throw changed();
		if (claude && !q.multiSelect && !custom) {
			if (current().screen.focus !== extra) await press(pick(extra), (s) => s.focus === extra);
		} else await moveTo(extra);
		if (current().screen.custom) await clear();
		if (current().screen.focus !== extra || current().screen.custom) throw changed();
		const typed = (s: QuestionScreen) => showsAnswer(s.custom, other);
		await press({ kind: 'text', value: other }, (s) => typed(s) && s.focus === extra);
		if (q.multiSelect) await press({ kind: 'confirm' }, (s) => s.focus === extra + 1 && typed(s));
	}
	if (q.multiSelect) {
		await moveTo(extra + 1);
		const { screen } = current();
		if (
			screen.focus !== extra + 1 ||
			screen.checked.length !== selected.length ||
			!selected.every((n) => screen.checked.includes(n))
		)
			throw changed();
	}
	if (other && !showsAnswer(current().screen.custom, other)) throw changed();
	return press({ kind: 'confirm' });
}
