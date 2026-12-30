import type { AgentId, ChatRow } from '@factorai/types';

interface Question {
	id?: string;
	header: string;
	question: string;
	options: { label: string; description: string }[];
	multiSelect: boolean;
}

export interface QuestionSet {
	agent: AgentId;
	/** Null while the CLI has not recorded the question (ADR-0106). */
	callId: string | null;
	questions: Question[];
}

function line(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0 && !/[\n\r]/.test(value);
}

function question(input: unknown): Question | null {
	if (
		!input ||
		typeof input !== 'object' ||
		!('question' in input) ||
		!line(input.question) ||
		!('options' in input) ||
		!Array.isArray(input.options) ||
		input.options.length < 1 ||
		input.options.length > 8
	)
		return null;
	const options: Question['options'] = [];
	for (const item of input.options as unknown[]) {
		if (!item || typeof item !== 'object' || !('label' in item) || !line(item.label)) return null;
		if (options.some((o) => o.label === item.label)) return null;
		options.push({
			label: item.label,
			description:
				'description' in item && typeof item.description === 'string' ? item.description : '',
		});
	}
	return {
		id: 'id' in input && line(input.id) ? input.id : undefined,
		header: 'header' in input && line(input.header) ? input.header : '',
		question: input.question,
		multiSelect: 'multiSelect' in input && input.multiSelect === true,
		options,
	};
}

// Show only the answers the CLI actually recorded, with an empty one for a
// question that was skipped (ADR-0108). If the result shape
// changes, its original text is still available in the disclosure (F3).
export function recordedAnswers(set: QuestionSet, result: ChatRow): string[] {
	if (result.failed || result.truncated || result.callId !== set.callId) return [];
	if (set.agent === 'claude') {
		const pairs = [...result.text.matchAll(/"([^"\n]+)"="([^"\n]+)"/g)];
		const given = new Map(pairs.map((m) => [m[1], m[2]]));
		const answers = set.questions.map((q) => given.get(q.question) ?? '');
		return pairs.length > 0 && answers.filter(Boolean).length === pairs.length ? answers : [];
	}
	try {
		const value: unknown = JSON.parse(result.text);
		if (
			!value ||
			typeof value !== 'object' ||
			!('answers' in value) ||
			!value.answers ||
			typeof value.answers !== 'object'
		)
			return [];
		const entries = new Map<string, unknown>(Object.entries(value.answers));
		const answers: string[] = [];
		for (const q of set.questions) {
			const item = q.id && entries.get(q.id);
			if (
				!item ||
				typeof item !== 'object' ||
				!('answers' in item) ||
				!Array.isArray(item.answers) ||
				!item.answers.every(line)
			)
				return [];
			const values: string[] = item.answers;
			answers.push(values.map((v) => v.replace(/^user_note: /, '')).join(', '));
		}
		return answers.some(Boolean) ? answers : [];
	} catch {
		return [];
	}
}

// The transcript provides all labels and descriptions. Never interpret a
// question embedded in prose, a patch or output from another tool (F3).
export function questionsFor(row: ChatRow, agent: AgentId | null): QuestionSet | null {
	if (
		!agent ||
		row.kind !== 'call' ||
		!row.callId ||
		row.truncated ||
		row.name !== (agent === 'claude' ? 'AskUserQuestion' : 'request_user_input')
	)
		return null;
	try {
		const input: unknown = JSON.parse(row.text);
		if (
			!input ||
			typeof input !== 'object' ||
			!('questions' in input) ||
			!Array.isArray(input.questions) ||
			!input.questions.length ||
			input.questions.length > 6
		)
			return null;
		const questions: Question[] = [];
		for (const value of input.questions) {
			const q = question(value);
			if (
				!q ||
				(agent === 'codex' && q.multiSelect) ||
				questions.some((item) => item.question === q.question)
			)
				return null;
			questions.push(q);
		}
		return { agent, callId: row.callId, questions };
	} catch {
		return null;
	}
}

export interface QuestionScreen {
	index: number;
	focus: number;
	/** The choices the CLI marks as given. A custom answer is the last one. */
	checked: number[];
	/** A custom answer, with a line break where the CLI wraps it. */
	custom: string;
	/** Keys go into a custom answer, arrows included. */
	typing: boolean;
	/** Codex counts these. Claude Code lists them on its review screen. */
	unanswered: number;
}

const flat = (s: string) => s.replace(/\s+/g, '');
const choice = /^(?:([❯›])\s*)?(\d+)\.\s+(?:\[([ ✔])\]\s+)?(.+)$/;
const OTHER = 'Type something else';
const GIVEN = /\s*✔$/;
export const NOT_ANSWERED = 'Not answered';

/** Whether a custom answer on the screen is exactly these words. A row can end
 *  at a space, which is not drawn, or in the middle of a long word. */
export function showsAnswer(custom: string, words: string) {
	let at = 0;
	for (const row of custom.split('\n')) {
		while (/\s/.test(words.charAt(at))) at++;
		if (!words.startsWith(row, at)) return false;
		at += row.length;
	}
	return at === words.length;
}

/** An answer in the words of the review screen. Claude Code lists several
 *  choices with commas, and quotes one that has a comma or a quote itself. */
export function answerText(q: Question, selected: number[], other: string) {
	const words = selected.map((i) => q.options[i]?.label ?? other);
	return (q.multiSelect ? words.map((w) => (/, |"/.test(w) ? JSON.stringify(w) : w)) : words).join(
		', ',
	);
}

// Claude Code drops hints from the left of its footer in a narrow pane.
const hints = {
	claude:
		/^(?:↑\/↓ to navigate|←\/→ to switch|space to toggle|enter to (?:select|submit|confirm)) ·/,
	codex: /^tab (?:to add notes|or esc to clear notes)/,
};

/** The prompt at the bottom of the screen: its title, what is asked, the lines
 *  from the first choice on, and its key hints. */
function promptOn(screen: string[], claude: boolean) {
	const lines = screen.filter((l) => l.trim());
	const header = claude ? /^Ask(?: ·|\s{2})/ : /^Question \d+\/\d+ \(/;
	let start = lines.length - 1;
	while (start >= 0 && !header.test(lines[start].trim())) start--;
	if (start < 0) return null;
	const body = lines.slice(start + 1);
	const hint = claude ? hints.claude : hints.codex;
	let footer = body.length - 1;
	while (footer >= 0 && !hint.test(body[footer].trim())) footer--;
	while (footer > 0 && hint.test(body[footer - 1].trim())) footer--;
	if (footer < 0) return null;
	const foot = body
		.splice(footer)
		.map((l) => l.trim())
		.join(' ');
	const first = body.findIndex((l) => choice.test(l.trim()));
	if (first < 1) return null;
	const column = body[first].search(/\d/);
	return {
		title: lines[start].trim(),
		// Claude Code draws a bar beside a long question.
		asked: body
			.slice(0, first)
			.map((l) => l.trim().replace(/^│\s*/, ''))
			.join(' '),
		rows: body.slice(first).map((l) => {
			const text = l.trim();
			const item = choice.exec(text);
			// A description can wrap onto a line that starts like a choice.
			return { text, item: item && (item[1] || l.search(/\d/) <= column) ? item : null };
		}),
		hint: foot,
	};
}

// Match only the current screen in the existing xterm, including its
// prompt-specific footer and every numbered option (ADR-0103). Do not
// search scrollback. Unknown and clipped layouts stay in Terminal.
export function matchQuestion(
	set: QuestionSet,
	screen: string[],
	answers: string[] = [],
): QuestionScreen | null {
	const claude = set.agent === 'claude';
	const prompt = promptOn(screen, claude);
	if (!prompt) return null;
	const { title, asked, rows, hint } = prompt;
	if (
		claude
			? !hint.endsWith('esc to cancel')
			: !/enter to submit (?:answer|all)(?: \| ←\/→ to navigate questions)?(?: \| esc to interrupt)?$/.test(
					hint,
				)
	)
		return null;
	if (
		claude &&
		set.questions.length > 1 &&
		rows[0].text === '❯ 1. Submit answers' &&
		rows[1]?.text === '2. Cancel'
	) {
		if (
			!title.endsWith('Submit') ||
			set.questions.some((q) => !q.header) ||
			flat(asked) !==
				flat(set.questions.map((q, i) => `${q.header}:${answers[i] || NOT_ANSWERED}`).join(' '))
		)
			return null;
		return {
			index: set.questions.length,
			focus: 0,
			checked: [],
			custom: '',
			typing: false,
			unanswered: 0,
		};
	}
	const index = set.questions.findIndex((q) => flat(q.question) === flat(asked));
	const q = set.questions[index];
	if (
		!q ||
		(claude && q.header && !title.includes(q.header)) ||
		(!claude && !title.startsWith(`Question ${index + 1}/${set.questions.length} (`))
	)
		return null;
	const checked: number[] = [];
	let focus = -1,
		custom = '',
		count = 0;
	const button =
		claude && q.multiSelect && /^(❯\s+)?(?:Submit|Next)$/.exec(rows.at(-1)?.text ?? '');
	if (button) rows.pop();
	if (button && button[1]) focus = q.options.length + 1;
	for (const { text, item } of rows) {
		// Codex draws its note below the choices, between two rules.
		const below = !claude && count === q.options.length + 1;
		if (!item || below) {
			if (custom && !/^─+$/.test(text)) custom += `\n${text}`;
			else if (below && text.startsWith('› ')) custom = text.slice(2);
			continue;
		}
		const [, marker, n, check, shown] = item;
		if (Number(n) !== count + 1 || q.multiSelect !== (check !== undefined)) return null;
		if (marker) {
			if (focus !== -1 || marker !== (claude ? '❯' : '›')) return null;
			focus = count;
		}
		const option = q.options[count];
		const given = claude && shown !== option?.label && GIVEN.test(shown);
		const label = given ? shown.replace(GIVEN, '') : shown;
		if (given || check === '✔') checked.push(count);
		if (option) {
			if (
				claude
					? label !== option.label
					: label !== option.label && !label.startsWith(`${option.label}  `)
			)
				return null;
		} else if (claude) {
			if (label !== OTHER) custom = label;
		} else if (!label.startsWith('None of the above')) return null;
		count++;
	}
	if (count !== q.options.length + 1 || focus === -1) return null;
	const typing = claude
		? hint.includes(q.multiSelect ? 'enter to confirm' : 'enter to submit')
		: hint.startsWith('tab or esc') && !hint.includes('←/→');
	// Codex can hold a note on a listed choice. Chat never makes one.
	if (custom && focus < q.options.length && (typing || !claude)) return null;
	// Only an answer already given can leave its own words on the last choice.
	if (claude && custom && !typing && !q.multiSelect && !checked.length) return null;
	if (!claude && hint.startsWith('tab or esc') && !custom) return null;
	if (!claude && custom) checked.push(q.options.length);
	const unanswered = claude ? 0 : Number(/\((\d+) unanswered/.exec(title)?.[1] ?? 0);
	return { index, focus, checked, custom, typing, unanswered };
}

interface ReadQuestion {
	index: number;
	headers: string[];
	question: Question;
}

/** The question Claude Code shows, for when it has not recorded the call yet
 *  (ADR-0106). `tab` is the highlighted one, or null when there is no row of
 *  them. Take a complete, untouched prompt or nothing. */
export function readQuestion(screen: string[], tab: number | null): ReadQuestion | null {
	const prompt = promptOn(screen, true);
	if (!prompt?.hint.endsWith('esc to cancel')) return null;
	const single = /^Ask · (.+)$/.exec(prompt.title);
	const tabs = single ? [single[1]] : prompt.title.split(/\s{2,}/).slice(1);
	if (!single && tabs.pop() !== 'Submit') return null;
	const headers = tabs.map((t) => t.replace(GIVEN, ''));
	const index = single ? 0 : tab;
	if (index === null || !headers[index] || headers.length > 6) return null;
	const items: { label: string; description: string }[] = [];
	let multiSelect: boolean | null = null;
	for (const { text, item } of prompt.rows) {
		const last = items.at(-1);
		if (item) {
			const [, , n, check, label] = item;
			multiSelect ??= check !== undefined;
			if (Number(n) !== items.length + 1 || multiSelect !== (check !== undefined)) return null;
			items.push({ label: label.replace(GIVEN, ''), description: '' });
		} else if (last) last.description = `${last.description} ${text}`.trim();
	}
	// Its own last choice is what tells a question from an approval.
	if (items.pop()?.label !== OTHER) return null;
	const found = question({
		header: headers[index],
		question: prompt.asked,
		options: items,
		multiSelect,
	});
	return found && { index, headers, question: found };
}

/** Claude Code shows one question of a set at a time. Keep those already read,
 *  and the same object while nothing is new. */
export function collectQuestion(set: QuestionSet | null, read: ReadQuestion): QuestionSet {
	const { index, headers, question: found } = read;
	const known = set?.questions ?? [];
	const same = known.length === headers.length && known.every((q, i) => q.header === headers[i]);
	const before = same ? known[index] : null;
	if (set && before && JSON.stringify(before) === JSON.stringify(found)) return set;
	const add = !!before && !before.question;
	return {
		agent: 'claude',
		callId: null,
		questions: headers.map((header, i) => {
			if (i === index) return found;
			return add ? known[i] : { header, question: '', options: [], multiSelect: false };
		}),
	};
}
