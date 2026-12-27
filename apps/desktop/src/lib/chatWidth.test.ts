import { describe, expect, it } from 'vitest';
import { CHAT_WIDTHS, chatWidthOf, otherChatWidth } from './chatWidth';

describe('chatWidthOf', () => {
	it('keeps the two widths', () => {
		expect(chatWidthOf('boxed')).toBe('boxed');
		expect(chatWidthOf('expanded')).toBe('expanded');
	});

	it('reads anything else as boxed, so Chat does not change for preferences saved without it', () => {
		for (const value of [undefined, null, '', 'wide', 'EXPANDED', 1, {}]) {
			expect(chatWidthOf(value)).toBe('boxed');
		}
	});
});

describe('otherChatWidth', () => {
	it('moves between the two', () => {
		expect(otherChatWidth('boxed')).toBe('expanded');
		expect(otherChatWidth('expanded')).toBe('boxed');
	});
});

describe('CHAT_WIDTHS', () => {
	it('offers boxed first, the default', () => {
		expect(CHAT_WIDTHS.map((w) => w.id)).toEqual(['boxed', 'expanded']);
	});
});
