import type { ChatImageBatch, Mention } from '@factorai/types';
import type { Terminal } from '@xterm/xterm';
import { afterRedraw } from './chatTerminal';
import { cmd, terminalDelivery } from './tauri';

export interface ChatAttachment extends Mention {
	/** Only native file selection can grant this exception to checkout scope (ADR-0104). */
	externalImage?: boolean;
}

export function isChatImage(item: ChatAttachment) {
	return !item.lineStart && !item.lineEnd && /\.(png|jpe?g|webp)$/i.test(item.path);
}

export interface ImageTarget {
	term: Terminal;
	signal: AbortSignal;
	isReady: () => boolean;
}

// Match only the current input line, never an old turn or a tool's output.
// Image numbers can continue across turns, so count the markers in this one.
function showsImages(term: Terminal, count: number) {
	const buf = term.buffer.active;
	const line =
		buf
			.getLine(buf.baseY + buf.cursorY)
			?.translateToString(true)
			.trim() ?? '';
	return (
		/^[❯›]\s*(?:\[Image #\d+\]\s*)+$/.test(line) && line.split('[Image #').length === count + 1
	);
}

export async function sendImages(
	sessionId: string,
	terminalId: string,
	draft: { text: string; mentions: ChatAttachment[] },
	target: ImageTarget,
) {
	const { term, signal, isReady } = target;
	const images = draft.mentions.filter(isChatImage).map(({ path, externalImage }) => ({
		path,
		external: !!externalImage,
	}));
	const mentions = draft.mentions.filter((item) => !isChatImage(item));
	const turn: Omit<ChatImageBatch, 'staged'> = { images, text: draft.text, mentions };
	for (let staged = 0; staged <= images.length; staged++) {
		const observed = terminalDelivery.parsed(terminalId);
		if (
			!observed ||
			signal.aborted ||
			!isReady() ||
			!term.modes.bracketedPasteMode ||
			(staged > 0 && !showsImages(term, staged))
		)
			throw new Error('The image prompt changed. Check Terminal.');
		await cmd.chatImageInput(sessionId, observed, { ...turn, staged });
		if (staged === images.length) return;
		await afterRedraw(
			term,
			signal,
			() => {
				const next = terminalDelivery.parsed(terminalId);
				return (
					!!next &&
					next.epoch === observed.epoch &&
					next.through > observed.through &&
					showsImages(term, staged + 1)
				);
			},
			6000,
		);
	}
}
