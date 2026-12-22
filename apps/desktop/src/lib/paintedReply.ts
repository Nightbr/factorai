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
	/** The last block or table cell long enough to stand on its own. */
	last: string;
	/** Painted link targets, `(https://…)`. An agent may show or omit them. */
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

export function replyEnding(markdown: string): ReplyEnding {
	const runs: string[] = [];
	const targets = new Set<string>();
	const inline = (node: Node): string => {
		if ('url' in node) targets.add(`(${squash(node.url)})`);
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
			runs.push(inline(node));
			return;
		}
		node.children.forEach((child, i) => {
			// Both agents paint the number of an ordered item.
			if (node.type === 'list' && node.ordered) runs.push(String((node.start ?? 1) + i));
			visit(child);
		});
	};
	visit(parser.parse(markdown));
	return {
		tail: key(runs.join('')).slice(-TAIL),
		last: (
			runs
				.map(words)
				.filter((run) => run.length >= MIN_RUN)
				.at(-1) ?? ''
		).slice(-TAIL),
		targets: [...targets],
	};
}

export function showsEnding(rows: string[], { tail, last, targets }: ReplyEnding): boolean {
	if (!tail) return false;
	const untargeted = (text: string) =>
		targets.reduce((rest, target) => rest.replaceAll(target, ''), squash(text));
	if (tail.length >= MIN_RUN) {
		const grid = words(untargeted(rows.join('')));
		return grid.includes(tail) || (last !== '' && grid.includes(last));
	}
	// A short answer like "No" has to be all there is on its rows. More than
	// one row, because a link's target can wrap.
	return rows.some((first, start) => {
		if (!first.trim()) return false;
		let text = '';
		for (const row of rows.slice(start, start + 6)) {
			// What the human typed is not the reply.
			if (/^\s*[❯›>]/u.test(row)) return false;
			text += row;
			if (key(untargeted(text).replace(/^[•⏺●]/u, '')) === tail) return true;
		}
		return false;
	});
}
