import type { CheckRollup, PullRequest, PullRequests } from '@factorai/types';

/** How often a PR that can still change is asked about (F33). A minute: CI
 *  moves in minutes, and each ask is a network round trip that counts against
 *  the account's API budget. */
export const PR_POLL_MS = 60_000;

/** What a PR's dot says: its checks while it is open, how it ended after. */
export type PullRequestMark = Exclude<CheckRollup, 'none'> | 'noChecks' | 'merged' | 'closed';

/** The dot on the PR tab: the first PR's, the one you are most likely working
 *  on. Every PR has one, so a tab without a dot is a branch without a PR. */
export function tabMark(prs: PullRequests | undefined): PullRequestMark | null {
	const first = prs?.pullRequests[0];
	if (!first) return null;
	if (first.state !== 'open') return first.state;
	return first.rollup === 'none' ? 'noChecks' : first.rollup;
}

/** The dot beside a card's title: only the checks of an open PR whose card is
 *  collapsed. Expanded, the checks are listed under it; merged or closed, they
 *  are history. */
export function cardMark(pr: PullRequest, expanded: boolean): PullRequestMark | null {
	if (expanded || pr.state !== 'open' || pr.rollup === 'none') return null;
	return pr.rollup;
}

/** Every answer that comes from a forge's remote. `detached` is not one: Rust
 *  answers it before it looks at the remote, so it says nothing about the host. */
export function isForgeStatus(status: PullRequests['status']): boolean {
	return status !== 'noForge' && status !== 'noRepository' && status !== 'detached';
}

/**
 * How long until the forge is asked again, or `false` for not at all.
 *
 * With the PR tab in front, always. With another tab in front, only while the
 * tab's dot can still change: the first PR is open, the branch has none yet, or
 * the forge did not answer. A merged or closed PR is settled, and a CLI that is
 * missing or signed out is not fixed by asking.
 */
export function pollInterval(data: PullRequests | undefined, tabInFront: boolean): number | false {
	if (!data || !isForgeStatus(data.status)) return false;
	if (tabInFront || data.status === 'unreachable') return PR_POLL_MS;
	if (data.status !== 'ready') return false;
	const first = data.pullRequests[0];
	return !first || first.state === 'open' ? PR_POLL_MS : false;
}
