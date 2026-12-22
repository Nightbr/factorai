import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

/** Whether a terminal shows the end of a reply (F10, ADR-0083).
 *
 *  The transcript holds markdown and the terminal holds what the agent's TUI
 *  made of it, so neither text contains the other. Both are reduced to letters
 *  and digits, which drops every marker, border and quote bar the two agents
 *  draw differently. `tests/fixtures/painted-reply/` has what each one paints. */
export type ReplyEnding = {
	/** The last 80 letters and digits of the reply. */
	tail: string;
	/** The same without the numbers of ordered lists. Claude Code numbers a
	 *  nested list with letters, then with roman numerals. */
	unnumbered: string;
	/** The last block or table cell long enough to stand on its own. */
	last: string;
	/** Link targets, longest first. An agent may show, repeat or omit them. */
	targets: string[];
};

/** Below this, a match could be a word in the CLI chrome. */
const MIN_RUN = 12;
const TAIL = 80;

const parser = unified().use(remarkParse).use(remarkGfm);
type Root = ReturnType<typeof parser.parse>;
type Node = Root | Root['children'][number];

/** Without whitespace, table borders and the quote bar: a wrapped URL is whole. */
function squash(text: string): string {
	return text.replace(/[\s\u2500-\u259f]/gu, '');
}

/** Claude Code paints `&amp;` as typed and Codex decodes it. A ticked task is
 *  `[x]` in one and a glyph in the other. Neither may count as letters. */
function words(text: string): string {
	return squash(text)
		.replace(/&#?\w+;|\[x\]/giu, '')
		.replace(/[^\p{L}\p{N}]/gu, '');
}

/** A reply such as a lone check mark has no words, so it stands for itself. */
function key(text: string): string {
	return words(text) || squash(text);
}

function without(targets: string[], text: string): string {
	return targets.reduce((rest, target) => rest.replaceAll(target, ''), squash(text));
}

export function replyEnding(markdown: string): ReplyEnding {
	const runs: { text: string; ordinal?: boolean }[] = [];
	const found = new Set<string>();
	const inline = (node: Node): string => {
		if ('url' in node) found.add(squash(node.url));
		if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? '';
		if ('value' in node) return node.value;
		return 'children' in node ? node.children.map(inline).join('') : '';
	};
	const visit = (node: Node) => {
		if (
			node.type === 'paragraph' ||
			node.type === 'heading' ||
			node.type === 'tableCell' ||
			!('children' in node)
		) {
			runs.push({ text: inline(node) });
			return;
		}
		node.children.forEach((child, i) => {
			if (node.type === 'list' && node.ordered)
				runs.push({ text: String((node.start ?? 1) + i), ordinal: true });
			visit(child);
		});
	};
	visit(parser.parse(markdown));

	const join = (parts: typeof runs) => parts.map((run) => run.text).join('');
	// The longest first, or `/pull/1` would leave the 2 of `/pull/12` behind.
	let targets = [...found].filter(Boolean).sort((a, b) => b.length - a.length);
	// A reply that is only a URL has nothing else to be found by.
	if (!without(targets, join(runs))) targets = [];
	const tailOf = (parts: typeof runs) => key(without(targets, join(parts))).slice(-TAIL);
	const long = runs
		.map((run) => words(without(targets, run.text)))
		.filter((run) => run.length >= MIN_RUN);
	return {
		tail: tailOf(runs),
		unnumbered: tailOf(runs.filter((run) => !run.ordinal)),
		last: (long.at(-1) ?? '').slice(-TAIL),
		targets,
	};
}

export function showsEnding(rows: string[], ending: ReplyEnding): boolean {
	const { tail, unnumbered, last, targets } = ending;
	if (!tail) return false;
	if (tail.length >= MIN_RUN) {
		const grid = words(without(targets, rows.join('')));
		if (grid.includes(tail) || (last !== '' && grid.includes(last))) return true;
		if (unnumbered === tail || unnumbered.length < MIN_RUN) return false;
		const plain = rows.map((row) =>
			row.replace(/^(\s*[•⏺●]?\s*)(?:\d+|[a-z]{1,2}|[ivxlc]+)\.\s/u, '$1'),
		);
		return words(without(targets, plain.join(''))).includes(unnumbered);
	}
	// A short answer like "No" has to be all there is on its rows. More than
	// one row, because a link's target can wrap.
	return rows.some((first, start) => {
		// A reply opens with its bullet or its text. Any other mark is a prompt,
		// a tool's result or a box.
		if (!/^\s*[•⏺●#\-\p{L}\p{N}]/u.test(first)) return false;
		let text = '';
		for (const row of rows.slice(start, start + 6)) {
			// What the human typed is not the reply.
			if (/^\s*[❯›>]/u.test(row)) return false;
			text += row;
			if (key(without(targets, text).replace(/^[•⏺●]/u, '')) === tail) return true;
		}
		return false;
	});
}
