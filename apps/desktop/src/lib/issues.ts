import type { Issue, IssueStateKind, LinkedIssue, Tracker, TrackerChoice } from '@factorai/types';

export const TRACKER_NAME: Record<TrackerChoice, string> = {
	linear: 'Linear',
	github: 'GitHub',
	gitlab: 'GitLab',
	remote: 'By remote',
	none: 'None',
};

/** What the texts of the tab call things, per tracker (F34). */
export const TRACKER_TERMS: Record<
	Tracker,
	{ placeholder: string; suggested: string; gone: string }
> = {
	linear: {
		placeholder: 'Link an issue: search, key or URL',
		suggested: 'Assigned to you',
		gone: 'Linear no longer has this issue, or your key cannot see it.',
	},
	github: {
		placeholder: 'Link an issue: search, number or URL',
		suggested: 'Open issues',
		gone: 'GitHub no longer has this issue, or your account cannot see it.',
	},
	gitlab: {
		placeholder: 'Link an issue: search, number or URL',
		suggested: 'Open issues',
		gone: 'GitLab no longer has this issue, or your account cannot see it.',
	},
};

/** An issue's key as it reads in a project: `#93` in its own repository, and
 *  `octo/billing#93` for another's. */
export function shownKey(issue: Pick<Issue, 'key'>, repository: string | null): string {
	const [path, number] = issue.key.split('#');
	const own = number !== undefined && path?.toLowerCase() === repository?.toLowerCase();
	return own ? `#${number}` : issue.key;
}

/** Whether **Open** may hand this URL to the system: on the tracker's own host, and
 *  https, or http for a self-managed GitLab that has nothing else. The shell scope that opens a link also accepts absolute paths. */
export function opens(issue: Pick<Issue, 'tracker' | 'workspaceId' | 'url'>): boolean {
	const host = issue.tracker === 'linear' ? 'linear.app' : issue.workspaceId;
	try {
		const url = new URL(issue.url);
		const web = url.protocol === 'https:' || (url.protocol === 'http:' && host !== 'gitlab.com');
		return url.hostname === host && (issue.tracker === 'gitlab' ? web : url.protocol === 'https:');
	} catch {
		return false;
	}
}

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
