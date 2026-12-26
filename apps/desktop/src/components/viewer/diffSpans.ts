/** A run of code in one colour. */
export interface CodeSpan {
	/** Where the run starts in the source. */
	at: number;
	text: string;
	className: string;
}

/**
 * Colour a unified diff, or the patch Codex hands `apply_patch`, by line
 * (specs/05-features.md F3).
 *
 * Monaco has no diff grammar, and the git hues already say added and removed
 * everywhere else in the app. The `+` and `-` stay in the text, so colour is
 * never the only sign. Joining every `text` gives the source back unchanged.
 */
export function diffSpans(source: string): CodeSpan[] {
	const lines = source.match(/[^\n]*\n|[^\n]+/g) ?? [];
	let end = 0;
	return lines.map((text, i) => {
		const at = end;
		end += text.length;
		return { at, text, className: lineClass(text, lines[i - 1], lines[i + 1]) };
	});
}

function lineClass(line: string, previous = '', next = ''): string {
	// Only the pair is a file header. A removed SQL comment is also `--- `.
	const header =
		(line.startsWith('--- ') && next.startsWith('+++ ')) ||
		(line.startsWith('+++ ') && previous.startsWith('--- '));
	if (header || /^(@@|diff |index |\*\*\* )/.test(line)) return 'text-muted-foreground';
	if (line.startsWith('+')) return 'text-git-added';
	if (line.startsWith('-')) return 'text-git-deleted';
	return 'text-secondary-foreground';
}
