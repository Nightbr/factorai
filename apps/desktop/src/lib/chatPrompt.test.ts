import type { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';
import { promptHasText, promptIsEmpty } from './chatPrompt';

const RULE = '─'.repeat(40);
/** A screen with the cursor on one of its rows. */
function screen(rows: string[], cursorY: number, cursorX: number) {
	const getLine = (y: number) =>
		rows[y] === undefined ? undefined : { translateToString: () => rows[y].trimEnd() };
	return { buffer: { active: { baseY: 0, cursorY, cursorX, getLine } } } as unknown as Terminal;
}

describe('text already in the prompt (F3, ADR-0112)', () => {
	it('finds the message Claude Code puts back after an early interruption', () => {
		// Recorded from 2.1.358: Escape before any output, then after some.
		expect(promptHasText(screen([RULE, '❯ Run FIXTURE. ', RULE], 1, 14))).toBe(true);
		expect(promptHasText(screen(['❯ Run FIXTURE.', '', RULE, '❯  ', RULE], 3, 2))).toBe(false);
	});

	it('finds one of several lines, and not the last message sent', () => {
		const lines = [RULE, '❯ First line', '', '  last line', RULE];
		expect(promptHasText(screen(lines, 3, 11))).toBe(true);
		expect(promptHasText(screen(['› Sent before', '', 'Working'], 2, 3))).toBe(false);
		expect(promptHasText(screen(['❯ Sent before', RULE, '  odd', RULE], 2, 3))).toBe(false);
	});

	it('takes a placeholder, or a screen it does not know, as empty', () => {
		expect(promptHasText(screen(['› Ask Codex to do anything'], 0, 2))).toBe(false);
		expect(promptHasText(screen(['$ ls'], 0, 4))).toBe(false);
		expect(promptHasText(screen([], 0, 0))).toBe(false);
	});

	it('knows an empty prompt from what a command opened over it', () => {
		// Recorded from Claude Code 2.1.358 and Codex 0.180.0.
		expect(promptIsEmpty(screen([RULE, '❯ ', RULE], 1, 2))).toBe(true);
		expect(promptIsEmpty(screen([RULE, '› Ask Codex to do anything', RULE], 1, 2))).toBe(true);
		const picker = ['    3. Fable   Fable 5.2', '  ❯ 4. Sonnet ✔', '    5. Haiku'];
		expect(promptIsEmpty(screen(picker, 1, 2))).toBe(false);
		const codex = ['  Select Model and Effort', '', '', '› 1. fixture (current)', '', '  enter'];
		expect(promptIsEmpty(screen(codex, 5, 132))).toBe(false);
		expect(promptIsEmpty(screen(codex, 3, 2))).toBe(false);
		expect(promptIsEmpty(screen(['  Resume session', '', '  esc to close'], 2, 0))).toBe(false);
		expect(promptIsEmpty(screen([RULE, '❯ Half a line', RULE], 1, 13))).toBe(false);
	});
});
