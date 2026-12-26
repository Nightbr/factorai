import { describe, expect, it } from 'vitest';
import { elapsed, insertWords, whisperLanguages } from './dictation';

describe('insertWords', () => {
	/** `|` marks the caret, or both ends of a selection. */
	function dictate(field: string, words: string) {
		const [before = '', middle = '', rest] = field.split('|');
		const text = before + middle + (rest ?? '');
		const start = before.length;
		const at = rest === undefined ? start : start + middle.length;
		const { text: next, caret } = insertWords(text, start, at, words);
		return `${next.slice(0, caret)}|${next.slice(caret)}`;
	}

	it('fills an empty field as it is', () => {
		expect(dictate('|', 'Run the tests.')).toBe('Run the tests.|');
	});

	it('spaces words from what is around them, and only once', () => {
		expect(dictate('Fix it.|', 'Run the tests.')).toBe('Fix it. Run the tests.|');
		expect(dictate('Fix it. |', 'Run the tests.')).toBe('Fix it. Run the tests.|');
		expect(dictate('Fix it.\n|', 'Run the tests.')).toBe('Fix it.\nRun the tests.|');
		expect(dictate('Fix |the bug', 'quickly')).toBe('Fix quickly| the bug');
		expect(dictate('|the bug', 'Fix')).toBe('Fix| the bug');
	});

	it('leaves punctuation where it belongs', () => {
		expect(dictate('Rename it (|)', 'the helper')).toBe('Rename it (the helper|)');
		expect(dictate('Rename it|.', 'now')).toBe('Rename it now|.');
		expect(dictate('Rename it|', ', please')).toBe('Rename it, please|');
	});

	it('replaces a selection', () => {
		expect(dictate('Run |all| tests', 'the billing')).toBe('Run the billing| tests');
	});
});

it('shows how long the microphone has been open', () => {
	expect([-5, 0, 7_900, 60_000, 299_999].map(elapsed)).toEqual([
		'0:00',
		'0:00',
		'0:07',
		'1:00',
		'4:59',
	]);
});

describe('whisperLanguages', () => {
	it('names every language, once, in the order of the names', () => {
		const names = whisperLanguages().map(({ name }) => name);
		expect(names).toContain('Japanese');
		expect(new Set(names).size).toBe(names.length);
		expect(names.filter((name) => /^[a-z]{2,3}$/.test(name))).toEqual([]);
		expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')));
	});
});
