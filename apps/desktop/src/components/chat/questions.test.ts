import type { ChatRow } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import {
	answerText,
	collectQuestion,
	matchQuestion,
	questionsFor,
	readQuestion,
	recordedAnswers,
	showsAnswer,
	type QuestionSet,
} from './questions';

const q = {
	header: 'Coverage',
	question: 'Which test first?',
	multiSelect: false,
	options: [
		{ label: 'Concurrent', description: 'Use two workers.' },
		{ label: 'Restart', description: 'Replay.' },
	],
};
const claude: QuestionSet = { agent: 'claude', callId: 'ask', questions: [q] };
const call: ChatRow = {
	key: '2',
	kind: 'call',
	text: JSON.stringify({ questions: [q] }),
	name: 'AskUserQuestion',
	callId: 'ask',
	truncated: false,
	timestamp: null,
	failed: false,
};
const screen = [
	'Ask · Coverage',
	'Which test first?',
	'❯ 1. Concurrent',
	'Use two workers.',
	'2. Restart',
	'Replay.',
	'3. Type something else',
	'↑/↓ to navigate · enter to select · esc to cancel',
];

describe('live Chat questions (ADR-0103)', () => {
	it('shows recorded answers in question order and leaves missing results alone', () => {
		const result: ChatRow = {
			...call,
			kind: 'result',
			text: 'The user answered: "Which test first?"="Restart".',
		};
		expect(recordedAnswers(claude, result)).toEqual(['Restart']);
		expect(recordedAnswers(claude, { ...result, failed: true })).toEqual([]);
		const set: QuestionSet = {
			...claude,
			agent: 'codex',
			questions: [
				{ ...q, id: 'case' },
				{ ...q, id: 'store', question: 'Which store?' },
			],
		};
		const text = JSON.stringify({
			answers: { store: { answers: ['user_note: Redis'] }, case: { answers: ['Concurrent'] } },
		});
		expect(recordedAnswers(set, { ...result, text })).toEqual(['Concurrent', 'Redis']);
		expect(recordedAnswers(set, { ...result, text: '{"answers":{}}' })).toEqual([]);
	});

	it('accepts structured input only from the matching agent and question tool', () => {
		expect(questionsFor(call, 'claude')).toEqual(claude);
		expect(questionsFor(call, 'codex')).toBeNull();
		for (const patch of [
			{ truncated: true },
			{ callId: null },
			{ kind: 'assistant' as const },
			{ name: 'Write' },
			{ text: '{' },
			{ text: '{"questions":[]}' },
			{ text: '{"questions":[{"question":"Q","options":[1]}]}' },
			{ text: JSON.stringify({ questions: [q, q] }) },
		])
			expect(questionsFor({ ...call, ...patch }, 'claude')).toBeNull();
	});
	it('checks the question, every option, cursor and footer', () => {
		expect(matchQuestion(claude, screen)).toMatchObject({
			index: 0,
			focus: 0,
			checked: [],
			custom: '',
		});
		for (const [before, after] of [
			['Coverage', 'Planning'],
			['Which test first?', 'Allow edits?'],
			['Concurrent', 'Grant permission'],
			['Restart', 'Never'],
			['2.', '3.'],
			['❯', ''],
			['3. Type something else', '3. Always allow'],
			['esc to cancel', 'broken'],
		])
			expect(
				matchQuestion(
					claude,
					screen.map((s) => s.replace(before, after)),
				),
			).toBeNull();
		expect(matchQuestion(claude, [...screen, 'Allow edits?'])).toBeNull();
	});
	it('tracks the actual multi-select state and verifies the review answers', () => {
		const set: QuestionSet = {
			...claude,
			questions: [
				{ ...q, multiSelect: true },
				{ ...q, header: 'Store', question: 'Where?' },
			],
		};
		const lines = [
			'Ask  Coverage  Store  Submit',
			'Which test first?',
			'1. [✔] Concurrent',
			'2. [ ] Restart',
			'3. [ ] Type something else',
			'❯    Next',
			'↑/↓ to navigate · enter to confirm · esc to cancel',
		];
		expect(matchQuestion(set, lines)).toMatchObject({
			index: 0,
			focus: 3,
			checked: [0],
			custom: '',
		});
		const review = [
			'Ask  Coverage ✔ Store ✔ Submit',
			'Coverage: Concurrent',
			'Store: Redis',
			'❯ 1. Submit answers',
			'2. Cancel',
			screen[7],
		];
		expect(matchQuestion(set, review)).toBeNull();
		expect(matchQuestion(set, review, ['Restart', 'Redis'])).toBeNull();
		expect(matchQuestion(set, review, ['Concurrent', 'Redis'])?.index).toBe(2);
	});
	it('recognizes a numbered Codex answer and separately verifies custom notes', () => {
		const set: QuestionSet = { ...claude, agent: 'codex' };
		const lines = [
			'Question 1/1 (1 unanswered)',
			'Which test first?',
			'1. Concurrent  Use two workers.',
			'2. Restart     Replay.',
			'› 3. None of the above  Optionally, add details in notes (tab)',
		];
		expect(
			matchQuestion(set, [...lines, 'tab to add notes | enter to submit answer | esc to interrupt'])
				?.focus,
		).toBe(2);
		expect(
			matchQuestion(set, [
				...lines,
				'› Timeout after commit',
				'tab or esc to clear notes | enter to submit answer',
			])?.custom,
		).toBe('Timeout after commit');
		expect(
			matchQuestion(set, [...lines, 'tab or esc to clear notes | enter to submit answer']),
		).toBeNull();
	});
});

// Screens Claude Code 2.1.358 drew in a real PTY, 58 columns wide.
const gutter = [
	'  Ask  Autonomy   Order book   Submit',
	'  │ How does a hired boat get its work, and who decides',
	'  │ which order it takes when several are open at once?',
	'  ❯ 1. You hand it an order (Recommended)',
	'       In port each order has a button. The boat sails',
	'       2. alone, then waits for the next one.',
	'    2. Fully autonomous',
	'       Ask the crew. It picks its own orders.',
	'    3. Type something else',
	'  ←/→ to switch · enter to select · esc to cancel',
];
const autonomy = {
	id: undefined,
	header: 'Autonomy',
	question:
		'How does a hired boat get its work, and who decides which order it takes when several are open at once?',
	multiSelect: false,
	options: [
		{
			label: 'You hand it an order (Recommended)',
			description:
				'In port each order has a button. The boat sails 2. alone, then waits for the next one.',
		},
		{ label: 'Fully autonomous', description: 'Ask the crew. It picks its own orders.' },
	],
};
const upgrades = [
	'  Ask  Autonomy ✔   Order book   Submit',
	'  Which upgrades?',
	'  ❯ 1. [ ] Bigger book',
	'           One more order per hull.',
	'    2. [ ] Clerk',
	'    3. [ ] Type something else',
	'       Next',
	'  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel',
];

describe('a question the CLI shows and has not recorded (ADR-0106)', () => {
	it('matches a recorded question behind a gutter, in a narrow pane', () => {
		const set: QuestionSet = {
			...claude,
			questions: [autonomy, { ...q, header: 'Order book', question: 'Which upgrades?' }],
		};
		expect(matchQuestion(set, gutter)).toMatchObject({
			index: 0,
			focus: 0,
			checked: [],
			custom: '',
		});
	});

	it('reads the question, its choices and its place from the screen', () => {
		expect(readQuestion(gutter, 0)).toEqual({
			index: 0,
			headers: ['Autonomy', 'Order book'],
			question: autonomy,
		});
		const second = readQuestion(upgrades, 1);
		expect(second?.index).toBe(1);
		expect(second?.headers).toEqual(['Autonomy', 'Order book']);
		expect(second?.question).toMatchObject({
			header: 'Order book',
			question: 'Which upgrades?',
			multiSelect: true,
			options: [
				{ label: 'Bigger book', description: 'One more order per hull.' },
				{ label: 'Clerk', description: '' },
			],
		});
		expect(readQuestion(screen, null)).toMatchObject({ index: 0, headers: ['Coverage'] });
	});

	it('refuses anything that is not a whole question', () => {
		expect(readQuestion(gutter, null)).toBeNull();
		expect(readQuestion(gutter, 2)).toBeNull();
		for (const cut of [0, 1, 3, 6, 8, 9])
			expect(
				readQuestion(
					gutter.filter((_, i) => i !== cut && (cut !== 1 || i !== 2)),
					0,
				),
			).toBeNull();
		expect(readQuestion([...gutter, 'Allow edits?'], 0)).toBeNull();
		for (const approval of [
			['Do you want to create permission.txt?', '❯ 1. Yes', '2. Yes, allow all edits', '3. No'],
			['Ask · Write', 'Do you want to create permission.txt?', '❯ 1. Yes', '2. No'],
		])
			expect(
				readQuestion([...approval, '↑/↓ to navigate · enter to select · esc to cancel'], null),
			).toBeNull();
	});

	it('collects the questions as they are shown and checks the review against them', () => {
		const read = (lines: string[], tab: number) => {
			const found = readQuestion(lines, tab);
			if (!found) throw new Error('unreadable');
			return found;
		};
		const one = collectQuestion(null, read(gutter, 0));
		expect(one.callId).toBeNull();
		expect(matchQuestion(one, gutter)?.index).toBe(0);
		expect(matchQuestion(one, upgrades)).toBeNull();
		expect(collectQuestion(one, read(gutter, 0))).toBe(one);
		const two = collectQuestion(one, read(upgrades, 1));
		expect(matchQuestion(two, upgrades)?.index).toBe(1);
		const review = [
			'  Ask  Autonomy ✔   Order book ✔   Submit',
			'  Autonomy:    Fully autonomous',
			'  Order book:  Bigger book, Clerk',
			'  ❯ 1. Submit answers',
			'    2. Cancel',
			'  ←/→ to switch · enter to select · esc to cancel',
		];
		expect(matchQuestion(two, review, ['Fully autonomous', 'Bigger book, Clerk'])?.index).toBe(2);
		expect(matchQuestion(two, review, ['Fully autonomous'])).toBeNull();
		// Another question in the same place is another prompt, not an edit of this one.
		const other = read(
			gutter.map((l) => l.replace('Fully autonomous', 'Never')),
			0,
		);
		const fresh = collectQuestion(two, other);
		expect(fresh.questions.filter((item) => item.question)).toEqual([other.question]);
	});
});

// Screens Claude Code 2.1.358 and Codex 0.180.0 drew after an arrow key.
describe('going back to an answered question (ADR-0108)', () => {
	const set: QuestionSet = {
		...claude,
		questions: [q, { ...q, header: 'Store', question: 'Where?', multiSelect: true }],
	};
	const back = (rows: string[], footer = 'enter to select') => [
		'  Ask  Coverage ✔   Store   Submit',
		'  Which test first?',
		...rows,
		`  ↑/↓ to navigate · ←/→ to switch · ${footer} · esc to cancel`,
	];

	it('reads the choice that was given, and one that was typed', () => {
		const listed = back(['    1. Concurrent', '  ❯ 2. Restart ✔', '    3. Type something else']);
		expect(matchQuestion(set, listed)).toMatchObject({ focus: 1, checked: [1], custom: '' });
		const typed = back(['  ❯ 1. Concurrent', '    2. Restart', '    3. My own way ✔']);
		expect(matchQuestion(set, typed)).toMatchObject({
			checked: [2],
			custom: 'My own way',
			typing: false,
		});
		// The words stay on the screen after another choice replaces them.
		const kept = back(['  ❯ 1. Concurrent ✔', '    2. Restart', '    3. My own way']);
		expect(matchQuestion(set, kept)).toMatchObject({ checked: [0], custom: 'My own way' });
		const open = back(
			['    1. Concurrent', '    2. Restart', '  ❯ 3. My own way  ✔'],
			'enter to submit',
		);
		expect(matchQuestion(set, open)).toMatchObject({ custom: 'My own way', typing: true });
		const many = [
			'  Ask  Coverage   Store ✔   Submit',
			'  Where?',
			'  ❯ 1. [ ] Concurrent',
			'    2. [✔] Restart',
			'    3. [✔] A shelf',
			'       Next',
			'  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel',
		];
		expect(matchQuestion(set, many)).toMatchObject({ checked: [1, 2], custom: 'A shelf' });
	});

	it('does not take unknown words on the last choice for an answer', () => {
		const rows = ['  ❯ 1. Concurrent', '    2. Restart', '    3. Always allow'];
		expect(matchQuestion(set, back(rows))).toBeNull();
	});

	it('knows an answered question for the one it already read', () => {
		const first = back(['  ❯ 1. Concurrent', '    2. Restart', '    3. Type something else']);
		const found = readQuestion(first, 0);
		if (!found) throw new Error('unreadable');
		const read = collectQuestion(null, found);
		const again = readQuestion(
			first.map((l) => l.replace('Restart', 'Restart ✔')),
			0,
		);
		if (!again) throw new Error('unreadable');
		expect(collectQuestion(read, again)).toBe(read);
	});

	it('matches a review with a skipped question only as not answered', () => {
		const review = [
			'  Ask  Coverage   Store ✔   Submit',
			'  Coverage:  Not answered',
			'  Store:     Restart',
			'  ❯ 1. Submit answers',
			'    2. Cancel',
			'  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel',
		];
		expect(matchQuestion(set, review, ['', 'Restart'])?.index).toBe(2);
		expect(matchQuestion(set, review, ['Concurrent', 'Restart'])).toBeNull();
		const result: ChatRow = { ...call, kind: 'result', text: 'Answered: "Where?"="Restart".' };
		expect(recordedAnswers(set, result)).toEqual(['', 'Restart']);
		expect(recordedAnswers(set, { ...result, text: '"Another?"="Restart"' })).toEqual([]);
	});

	it('counts what Codex still wants, and tells a kept note from an open one', () => {
		const codex: QuestionSet = {
			...set,
			agent: 'codex',
			questions: set.questions.map((item) => ({ ...item, multiSelect: false })),
		};
		const lines = [
			'  Question 1/2 (2 unanswered)',
			'  Which test first?',
			'    1. Concurrent         Use two workers.',
			'    2. Restart            Replay.',
			'  › 3. None of the above  Optionally, add details in notes (tab)',
			'  › My notes',
		];
		const kept = matchQuestion(codex, [
			...lines,
			'  tab or esc to clear notes | enter to submit answer | ←/→ to navigate questions',
		]);
		expect(kept).toMatchObject({
			checked: [2],
			custom: 'My notes',
			typing: false,
			unanswered: 2,
		});
		const open = matchQuestion(codex, [
			...lines,
			'  tab or esc to clear notes | enter to submit answer',
		]);
		expect(open?.typing).toBe(true);
	});
});

// Screens Claude Code 2.1.358 and Codex 0.180.0 drew in a real PTY, 60 columns wide.
describe('a custom answer longer than one row of the terminal', () => {
	const long = 'Create dedicated small issues and dedicated small PR for each new feature';
	const url = 'see https://example.com/a/very/long/path/that/does/not/fit/in/one/row ok';
	const set: QuestionSet = { ...claude, questions: [q, { ...q, header: 'Store', question: 'W?' }] };
	const one = (cursor: string, rows: string[], footer: string) => [
		'  Ask  Coverage ✔   Store   Submit',
		'  Which test first?',
		`  ${cursor} 1. Concurrent`,
		'       Use two workers.',
		'    2. Restart',
		...rows,
		`  ${footer} · esc to cancel`,
	];

	it('reads every row while Claude Code has it open and after it was given', () => {
		const open = one(
			' ',
			[
				'  ❯ 3. Create dedicated small issues and dedicated small',
				'       PR for each new feature',
			],
			'enter to submit · ctrl+g to edit in Vim',
		);
		const typed = matchQuestion(set, open);
		expect(typed).toMatchObject({ focus: 2, checked: [], typing: true });
		expect(showsAnswer(typed?.custom ?? '', long)).toBe(true);
		// The mark of a given answer ends its first row, and can cut a word there.
		const given = matchQuestion(
			set,
			one(
				'❯',
				[
					'    3. see https://example.com/a/very/long/path/that/doe ✔',
					'       s/not/fit/in/one/row ok',
				],
				'←/→ to switch · enter to select',
			),
		);
		expect(given).toMatchObject({ focus: 0, checked: [2], typing: false });
		expect(showsAnswer(given?.custom ?? '', url)).toBe(true);
	});

	it('keeps the submit row of a multiple choice out of the words', () => {
		const many: QuestionSet = {
			...set,
			questions: set.questions.map((item) => ({ ...item, multiSelect: true })),
		};
		const rows = (cursor: string, button: string) => [
			'  Ask  Coverage ✔   Store   Submit',
			'  Which test first?',
			'    1. [ ] Concurrent',
			'    2. [ ] Restart',
			`  ${cursor} 3. [✔] Create dedicated small issues and dedicated`,
			'           small PR for each new',
			'           feature',
			`  ${button}    Next`,
			'  ↑/↓ to navigate · enter to confirm · esc to cancel',
		];
		for (const [cursor, button, focus] of [
			['❯', ' ', 2],
			[' ', '❯', 3],
		] as const) {
			const found = matchQuestion(many, rows(cursor, button));
			expect(found).toMatchObject({ focus, checked: [2] });
			expect(showsAnswer(found?.custom ?? '', long)).toBe(true);
		}
		expect(matchQuestion(many, rows('❯', '❯'))).toBeNull();
	});

	it('reads a Codex note between its rules, whatever its rows look like', () => {
		const note = '1. Ship every part on its own, then review each one with 2. care';
		const found = matchQuestion({ ...claude, agent: 'codex' }, [
			'  Question 1/1 (1 unanswered)',
			'  Which test first?',
			'    1. Concurrent         Use two workers.',
			'    2. Restart            Replay.',
			'  › 3. None of the above  Optionally, add details in',
			'                          notes (tab)',
			'  ────────────────────────────────────────────────────────',
			'  › 1. Ship every part on its own, then review each one with',
			'    2. care',
			'  ────────────────────────────────────────────────────────',
			'  tab or esc to clear notes | enter to submit answer',
		]);
		expect(found).toMatchObject({ focus: 2, checked: [2], typing: true });
		expect(showsAnswer(found?.custom ?? '', note)).toBe(true);
	});

	it('knows the quotes of a review with several choices, and that one choice has none', () => {
		const parts = { ...q, options: [{ label: 'One issue, two PRs', description: '' }] };
		const note = 'a, "b" c';
		const review: QuestionSet = {
			...claude,
			questions: [
				{ ...parts, multiSelect: true },
				{ ...parts, header: 'Store', question: 'Where?' },
			],
		};
		const answers = review.questions.map((item, i) => answerText(item, i ? [1] : [0, 1], note));
		expect(answers).toEqual(['"One issue, two PRs", "a, \\"b\\" c"', note]);
		const lines = [
			'  Ask  Coverage ✔   Store ✔   Submit',
			'  Coverage:  "One issue, two PRs", "a, \\"b\\" c"',
			'  Store:     a, "b" c',
			'  ❯ 1. Submit answers',
			'    2. Cancel',
			'  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel',
		];
		expect(matchQuestion(review, lines, answers)?.index).toBe(2);
		expect(answerText({ ...parts, multiSelect: true }, [1], 'a,b; c')).toBe('a,b; c');
	});

	it('takes only the same words, with a space or nothing where a row ends', () => {
		expect(showsAnswer('small\nPR', 'small PR')).toBe(true);
		expect(showsAnswer('sma\nll PR', 'small PR')).toBe(true);
		expect(showsAnswer('small PR', 'smallPR')).toBe(false);
		expect(showsAnswer('small\nPR', 'small PR now')).toBe(false);
		expect(showsAnswer('small\nPR now', 'small PR')).toBe(false);
		expect(showsAnswer('small', 'small PR')).toBe(false);
		expect(showsAnswer('', 'small')).toBe(false);
	});
});
