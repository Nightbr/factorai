import type { Issue, IssueStateKind, LinkedIssue } from '@factorai/types';

const SETTLED: readonly IssueStateKind[] = ['completed', 'canceled', 'duplicate'];

/** Open ones first, and otherwise as they came: latest link first (F34). */
export function openFirst(linked: readonly LinkedIssue[]): LinkedIssue[] {
	const settled = (l: LinkedIssue) =>
		Number(l.issue.missing || SETTLED.includes(l.issue.stateKind));
	return [...linked].sort((a, b) => settled(a) - settled(b));
}

/** Line breaks, control characters, and the invisible marks that reorder text.
 *  Unicode's own classes, so that no lint rule has to be told about ranges. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

/**
 * What **Add to prompt** types: key, title and URL on one line, and a space so
 * that you go on typing (F34).
 *
 * A title is text somebody else wrote. A line break in it would send the prompt,
 * and an escape sequence would drive the terminal, so neither survives.
 */
export function promptLine(issue: Pick<Issue, 'key' | 'title' | 'url'>): string {
	const line = [issue.key, issue.title, issue.url].join(' ');
	return `${line.replace(UNPRINTABLE, ' ').replace(/\s+/g, ' ').trim()} `;
}
