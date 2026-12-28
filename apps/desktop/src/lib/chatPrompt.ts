import type { ChatMention } from '@factorai/types';
import type { Terminal } from '@xterm/xterm';
import { type ImageTarget, isChatImage, sendImages } from './chatImages';
import { afterRedraw } from './chatTerminal';
import { cmd } from './tauri';

const RULE = /^\s*─{3}/;

/**
 * Whether the CLI's own prompt already holds text. Claude Code puts a message
 * back there when it is interrupted before any output, and one from Chat would
 * be added to it (ADR-0116). No key was typed, so Rust cannot tell.
 *
 * Only a prompt mark with the cursor past it counts. A screen this does not
 * recognise says nothing.
 */
export function promptHasText(term: Pick<Terminal, 'buffer'>) {
	const buf = term.buffer.active;
	const row = buf.baseY + buf.cursorY;
	const text = (y: number) => buf.getLine(y)?.translateToString(true) ?? '';
	let gap = false;
	for (let y = row; y >= Math.max(0, row - 50); y--) {
		const mark = text(y).search(/^\s*[❯›]/) < 0 ? -1 : text(y).search(/[❯›]/);
		if (mark >= 0) {
			// The mark and one space, then the text.
			if (y === row) return buf.cursorX > mark + 2;
			// Past a blank line, only the box around the prompt says that this is
			// still the prompt and not the last message sent.
			return !gap || RULE.test(text(y - 1));
		}
		if (RULE.test(text(y))) return false;
		if (!text(y).trim()) gap = true;
	}
	return false;
}

/**
 * Whether the CLI's own prompt is on screen with nothing in it. The model picker
 * and its like also mark a row, but not in the first column under a rule, with
 * the cursor just past the mark (ADR-0116).
 */
export function promptIsEmpty(term: Pick<Terminal, 'buffer'>) {
	const buf = term.buffer.active;
	const row = buf.baseY + buf.cursorY;
	const text = (y: number) => buf.getLine(y)?.translateToString(true) ?? '';
	return buf.cursorX === 2 && /^[❯›](\s|$)/.test(text(row)) && RULE.test(text(row - 1));
}

/** Write one message at a ready prompt: a draft, or a queued card (F3). */
export async function writeMessage(
	sessionId: string,
	terminalId: string,
	message: { text: string; mentions: ChatMention[] },
	target?: ImageTarget,
) {
	if (target)
		await afterRedraw(target.term, target.signal, () => !promptHasText(target.term)).catch(() => {
			throw new Error('The prompt in Terminal already has text. Press Ctrl+C there to clear it.');
		});
	if (!message.mentions.some(isChatImage))
		return cmd.sendChat(terminalId, sessionId, message.text, message.mentions);
	if (!target) throw new Error('Check the image prompt in Terminal.');
	await sendImages(sessionId, terminalId, message, target);
}
