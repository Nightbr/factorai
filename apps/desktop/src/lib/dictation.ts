import type { SpeechModelId } from '@factorai/types';

/** What Settings says about each speech model (F35, ADR-0105). */
export const SPEECH_MODELS: Record<SpeechModelId, { name: string; about: string }> = {
	parakeet: {
		name: 'Parakeet v3',
		about:
			'25 European languages. Recommended: the fastest, and the most exact in them. By NVIDIA, CC BY 4.0.',
	},
	whisper: {
		name: 'Whisper large v3 turbo',
		about: 'About 100 languages. Slower: up to several seconds for each message. By OpenAI, MIT.',
	},
};

/** The codes Whisper takes as a hint. */
const WHISPER_LANGUAGES =
	'af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu ha haw he hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk ur uz vi yi yo yue zh'.split(
		' ',
	);

/** Whisper's languages by their English name, in that order. */
export function whisperLanguages(): { code: string; name: string }[] {
	const names = new Intl.DisplayNames('en', { type: 'language' });
	return WHISPER_LANGUAGES.map((code) => ({ code, name: names.of(code) ?? code })).sort((a, b) =>
		a.name.localeCompare(b.name, 'en'),
	);
}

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
