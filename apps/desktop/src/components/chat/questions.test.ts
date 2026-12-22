import type { ChatRow } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { matchQuestion, questionsFor, recordedAnswers, type QuestionSet } from './questions';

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

describe('live Chat questions (ADR-0102)', () => {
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
		expect(matchQuestion(claude, screen)).toEqual({ index: 0, focus: 0, checked: [], custom: '' });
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
		expect(matchQuestion(set, lines)).toEqual({ index: 0, focus: 3, checked: [0], custom: '' });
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
