import type {
	CheckRollup,
	Forge,
	LinkedPullRequest,
	PullRequest,
	PullRequests,
} from '@factorai/types';

/** How often a PR that can still change is asked about (F33). A minute: CI
 *  moves in minutes, and each ask is a network round trip that counts against
 *  the account's API budget. */
export const PR_POLL_MS = 60_000;

/** What a PR's dot says: its checks while it is open, how it ended after. */
export type PullRequestMark = Exclude<CheckRollup, 'none'> | 'noChecks' | 'merged' | 'closed';

/** One card of the PR tab: a PR on the checkout's branch, one linked to the
 *  session in front, or both. */
export interface ListedPullRequest {
	/** What the card is, whatever its forge spells it as today. */
	url: string;
	forge: Forge;
	/** Null for a linked one that its forge did not describe. */
	pr: PullRequest | null;
	/** Null for one that is only on the branch. */
	link: LinkedPullRequest | null;
	/** The URL of every link that leads to it, which Unlink undoes together: two do
	 *  when its repository was renamed. */
	linkedBy: string[];
	/** Set when it is in a repository that is not one of the checkout's own. */
	elsewhere: string | null;
}

/** GitHub and GitLab both read a repository's name in any case. */
const same = (url: string) => url.toLowerCase();

/** The branch's PRs and the session's linked ones, each once: open first, then by
 *  last update, newest first, then the ones their forge did not describe. */
export function listPullRequests(
	onBranch: PullRequests | undefined,
	linked: LinkedPullRequest[],
): ListedPullRequest[] {
	const cards = new Map<string, ListedPullRequest>();
	for (const pr of onBranch?.pullRequests ?? []) {
		const forge = onBranch?.forge ?? 'gitHub';
		cards.set(same(pr.url), { url: pr.url, forge, pr, link: null, linkedBy: [], elsewhere: null });
	}
	const own = new Set(onBranch?.repositories.map((name) => name.toLowerCase()));
	for (const link of linked) {
		const url = link.pullRequest?.url ?? link.url;
		const here = cards.get(same(url));
		if (here?.link) {
			here.linkedBy.push(link.url);
			continue;
		}
		const isOwn = own.has(`${new URL(link.url).hostname}/${link.repository}`.toLowerCase());
		cards.set(same(url), {
			url,
			forge: link.forge,
			pr: here?.pr ?? link.pullRequest,
			link,
			linkedBy: [link.url],
			elsewhere: here || isOwn ? null : link.repository,
		});
	}
	const rank = ({ pr }: ListedPullRequest) => (pr ? (pr.state === 'open' ? 0 : 1) : 2);
	const updated = ({ pr }: ListedPullRequest) => (pr ? Date.parse(pr.updatedAt) : 0);
	return [...cards.values()].sort((a, b) => rank(a) - rank(b) || updated(b) - updated(a));
}

/** The dot on the PR tab: the first card's, the one you are most likely working
 *  on. Every PR has one, so a tab without a dot has no PR to describe. */
export function tabMark(first: PullRequest | null | undefined): PullRequestMark | null {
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

/**
 * The same for the PRs linked to the session in front, which are asked about
 * apart. Only while one of them is open or its forge did not answer, and with the
 * tab in front, while one could not be read: signing in is what changes that.
 */
export function linkedPollInterval(
	linked: LinkedPullRequest[] | undefined,
	tabInFront: boolean,
): number | false {
	const canChange = linked?.some(
		(link) =>
			link.pullRequest?.state === 'open' ||
			link.state === 'unreachable' ||
			(tabInFront && !link.pullRequest),
	);
	return canChange ? PR_POLL_MS : false;
}
