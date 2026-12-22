import type { AgentId, ChatRow } from '@factorai/types';

export interface Question {
	id?: string;
	header: string;
	question: string;
	options: { label: string; description: string }[];
	multiSelect: boolean;
}

export interface QuestionSet {
	agent: AgentId;
	callId: string;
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

// Show only the answers the CLI actually recorded. If the result shape
// changes, its original text is still available in the disclosure (F3).
export function recordedAnswers(set: QuestionSet, result: ChatRow): string[] {
	if (result.failed || result.truncated || result.callId !== set.callId) return [];
	if (set.agent === 'claude') {
		const pairs = [...result.text.matchAll(/"([^"\n]+)"="([^"\n]+)"/g)];
		return pairs.length === set.questions.length &&
			pairs.every((m, i) => m[1] === set.questions[i].question)
			? pairs.map((m) => m[2])
			: [];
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
		return answers;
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
	checked: number[];
	custom: string;
}

const flat = (s: string) => s.replace(/\s+/g, '');
const choice = /^(?:([❯›])\s*)?(\d+)\.\s+(?:\[([ ✔])\]\s+)?(.+)$/;

// Match only the current screen in the existing xterm, including its
// prompt-specific footer and every numbered option (ADR-0102). Do not
// search scrollback. Unknown and clipped layouts stay in Terminal.
export function matchQuestion(
	set: QuestionSet,
	screen: string[],
	answers: string[] = [],
): QuestionScreen | null {
	const claude = set.agent === 'claude';
	const lines = screen.map((l) => l.trim()).filter(Boolean);
	const header = claude ? /^Ask\s/ : /^Question \d+\/\d+ \(/;
	let start = lines.length - 1;
	while (start >= 0 && !header.test(lines[start])) start--;
	if (start < 0) return null;
	const title = lines[start];
	const body = lines.slice(start + 1);
	const footer = body.findIndex((l) =>
		claude
			? l.startsWith('↑/↓ to navigate')
			: l.startsWith('tab to add notes') || l.startsWith('tab or esc to clear notes'),
	);
	if (footer < 0) return null;
	const hint = body.splice(footer).join(' ');
	if (
		claude
			? !hint.endsWith('esc to cancel')
			: !/enter to submit (?:answer|all)(?: \| ←\/→ to navigate questions)?(?: \| esc to interrupt)?$/.test(
					hint,
				)
	)
		return null;
	const first = body.findIndex((l) => choice.test(l));
	if (first < 1) return null;
	if (
		claude &&
		set.questions.length > 1 &&
		body[first] === '❯ 1. Submit answers' &&
		body[first + 1] === '2. Cancel'
	) {
		if (
			!title.endsWith('Submit') ||
			answers.length !== set.questions.length ||
			set.questions.some((q, i) => !answers[i] || !q.header) ||
			flat(body.slice(0, first).join(' ')) !==
				flat(set.questions.map((q, i) => `${q.header}:${answers[i]}`).join(' '))
		)
			return null;
		return { index: set.questions.length, focus: 0, checked: [], custom: '' };
	}
	const index = set.questions.findIndex(
		(q) => flat(q.question) === flat(body.slice(0, first).join(' ')),
	);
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
	for (let i = first; i < body.length; i++) {
		const text = body[i];
		const item = choice.exec(text);
		if (!item) {
			if (claude && q.multiSelect && /^❯\s+(Submit|Next)$/.test(text)) focus = q.options.length + 1;
			if (!claude && text.startsWith('› ') && count === q.options.length + 1)
				custom = text.slice(2);
			continue;
		}
		const [, marker, n, check, label] = item;
		if (Number(n) !== count + 1 || q.multiSelect !== (check !== undefined)) return null;
		if (marker) {
			if (focus !== -1 || marker !== (claude ? '❯' : '›')) return null;
			focus = count;
		}
		if (check === '✔') checked.push(count);
		const option = q.options[count];
		if (option) {
			if (
				claude
					? label !== option.label
					: label !== option.label && !label.startsWith(`${option.label}  `)
			)
				return null;
		} else if (claude) {
			if (label !== 'Type something else') custom = label;
		} else if (!label.startsWith('None of the above')) return null;
		count++;
	}
	if (count !== q.options.length + 1 || focus === -1) return null;
	if (custom && focus < q.options.length) return null;
	if (claude && custom && !hint.includes(q.multiSelect ? 'enter to confirm' : 'enter to submit'))
		return null;
	if (!claude && hint.startsWith('tab or esc') && !custom) return null;
	return { index, focus, checked, custom };
}
