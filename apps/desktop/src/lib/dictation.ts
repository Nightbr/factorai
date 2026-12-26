/** No space goes after one of these, nor before one of those. */
const OPENS = /[\s([{"'“‘«/@]$/;
const CLOSES = /^[\s.,;:!?)\]}"'”’»]/;

/**
 * `words` in place of the selection, spaced as if typed there (F35).
 *
 * `caret` is just after them, so a second dictation goes on from the first.
 */
export function insertWords(text: string, start: number, end: number, words: string) {
	const before = text.slice(0, start);
	const after = text.slice(end);
	const lead = !before || OPENS.test(before) || CLOSES.test(words) ? '' : ' ';
	const trail = !after || CLOSES.test(after) ? '' : ' ';
	const inserted = before + lead + words;
	return { text: inserted + trail + after, caret: inserted.length };
}

/** `m:ss`, for how long the microphone has been open. */
export function elapsed(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
