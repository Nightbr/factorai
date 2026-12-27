import type {
	CheckRollup,
	Forge,
	LinkedPullRequest,
	PullRequest,
	PullRequests,
	PullRequestStack,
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
	/** Every link that leads to it, which Unlink removes together: two do when its
	 *  repository was renamed. */
	links: LinkedPullRequest[];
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
		cards.set(same(pr.url), { url: pr.url, forge, pr, link: null, links: [], elsewhere: null });
	}
	const own = new Set(onBranch?.repositories.map((name) => name.toLowerCase()));
	for (const link of linked) {
		const url = link.pullRequest?.url ?? link.url;
		const here = cards.get(same(url));
		if (here?.link) {
			here.links.push(link);
			continue;
		}
		const isOwn = own.has(`${new URL(link.url).hostname}/${link.repository}`.toLowerCase());
		cards.set(same(url), {
			url,
			forge: link.forge,
			pr: here?.pr ?? link.pullRequest,
			link,
			links: [link],
			elsewhere: here || isOwn ? null : link.repository,
		});
	}
	const rank = ({ pr }: ListedPullRequest) => (pr ? (pr.state === 'open' ? 0 : 1) : 2);
	const updated = ({ pr }: ListedPullRequest) => (pr ? Date.parse(pr.updatedAt) : 0);
	return [...cards.values()].sort((a, b) => rank(a) - rank(b) || updated(b) - updated(a));
}

/** One PR of a stack, as the tree draws it. */
export interface StackRow {
	card: ListedPullRequest & { pr: PullRequest };
	/** One of the session's own: linked to it, or on the checkout's branch. */
	isOwn: boolean;
	/** How far right it is drawn: 0 for the line that the others fork from. */
	lane: number;
	/** What is drawn beside it of the forks. Lane 0 has the tree's own guide. */
	lines: StackLine[];
	/** For a fork, the number of the PR it sits on: the row below is another one. */
	onto: number | null;
}

/** The part of a fork's line that is in one row, on its way down to the PR that the
 *  fork sits on. */
export interface StackLine {
	lane: number;
	/** `mark`: the row's own icon. */
	from: 'top' | 'mark';
	to: 'mark' | 'bottom';
	/** The lane it turns to at the bottom, where the next row is the PR it sits on. */
	into: number | null;
}

/** PRs that sit on each other (F33, ADR-0118). */
export interface ListedStack {
	/** The branch that the bottom one merges into. */
	baseRef: string;
	forge: Forge;
	/** The top of the stack first. */
	rows: StackRow[];
	/** The one that is expanded until a human chooses. */
	openUrl: string;
}

/** One entry of the PR tab: a PR of its own, or a whole stack. */
export type PullRequestEntry =
	| { kind: 'card'; key: string; card: ListedPullRequest }
	| { kind: 'stack'; key: string; stack: ListedStack };

/** Branches that work is merged into, and that a release is cut from: the PR of one
 *  is not what every other PR sits on. */
const TRUNKS = new Set(['main', 'master', 'trunk', 'develop']);

/** `https://github.com/octo/billing/pull`, for any PR of one repository. */
const repositoryOf = (url: string) => same(url).replace(/\/\d+$/, '');

const isDescribed = (card: ListedPullRequest): card is StackRow['card'] => card.pr !== null;

/**
 * The cards of the tab with the ones that sit on each other drawn as one stack (F33,
 * ADR-0118): the forge's own stacks, which can hold PRs that are not the session's,
 * then what the branch names say of the rest. A stack takes the place of its first
 * card.
 */
export function stackPullRequests(
	cards: ListedPullRequest[],
	onBranch: PullRequests | undefined,
	linked: LinkedPullRequest[],
): PullRequestEntry[] {
	const own = new Map(cards.map((card) => [same(card.url), card]));
	const here = new Set(onBranch?.pullRequests.map((pr) => same(pr.url)));
	const stackOf = new Map<string, ListedStack>();
	const keep = (stack: Pick<ListedStack, 'baseRef' | 'rows'>) => {
		const mine = stack.rows.filter((row) => row.isOwn);
		const first = mine.find((row) => here.has(same(row.card.url))) ?? mine[0];
		if (!first) return;
		const listed = { ...stack, forge: first.card.forge, openUrl: first.card.url };
		for (const row of mine) stackOf.set(same(row.card.url), listed);
	};

	const known = [...(onBranch?.stacks ?? []), ...linked.flatMap((link) => link.stack ?? [])];
	for (const stack of known) {
		const isDrawn = stack.pullRequests.some((pr) => stackOf.has(same(pr.url)));
		if (!isDrawn) keep(forgeStack(stack, own));
	}
	const alone = cards.filter(isDescribed).filter((card) => !stackOf.has(same(card.url)));
	for (const stack of branchStacks(alone)) keep(stack);

	const drawn = new Set<ListedStack>();
	return cards.flatMap((card): PullRequestEntry[] => {
		const stack = stackOf.get(same(card.url));
		if (!stack) return [{ kind: 'card', key: same(card.url), card }];
		if (drawn.has(stack)) return [];
		drawn.add(stack);
		// The bottom one is the last to change: a stack grows at its top.
		return [{ kind: 'stack', key: `stack:${same(stack.rows.at(-1)?.card.url ?? '')}`, stack }];
	});
}

/** A stack as its forge gives it, which is a line. */
function forgeStack(
	{ baseRef, pullRequests }: PullRequestStack,
	own: Map<string, ListedPullRequest>,
): Pick<ListedStack, 'baseRef' | 'rows'> {
	const cards = pullRequests.map((pr) => own.get(same(pr.url)));
	const sibling = cards.find((card) => card !== undefined);
	const rows = pullRequests.map((pr, i): StackRow => {
		const card = cards[i] ?? {
			url: pr.url,
			forge: sibling?.forge ?? 'gitHub',
			link: null,
			links: [],
			elsewhere: sibling?.elsewhere ?? null,
		};
		return {
			card: { ...card, pr: cards[i]?.pr ?? pr },
			isOwn: cards[i] !== undefined,
			lane: 0,
			lines: [],
			onto: null,
		};
	});
	return { baseRef, rows };
}

/** What the branch names say: one sits on another when its base is the other's head,
 *  in one repository, while both are open. */
function branchStacks(cards: StackRow['card'][]): Pick<ListedStack, 'baseRef' | 'rows'>[] {
	const open = cards.filter(({ pr }) => pr.state === 'open');
	const byHead = new Map<string, StackRow['card']>();
	const headKey = (url: string, ref: string) => `${repositoryOf(url)}:${ref}`;
	for (const card of open) {
		const key = headKey(card.url, card.pr.headRef);
		if (!TRUNKS.has(card.pr.headRef) && !byHead.has(key)) byHead.set(key, card);
	}
	const onIt = new Map<StackRow['card'], StackRow['card'][]>();
	const bottoms: StackRow['card'][] = [];
	for (const card of open) {
		const below = byHead.get(headKey(card.url, card.pr.baseRef));
		if (!below) bottoms.push(card);
		else onIt.set(below, [...(onIt.get(below) ?? []), card]);
	}
	// Two that are based on each other have no bottom, and stay cards.
	return bottoms
		.filter((bottom) => onIt.has(bottom))
		.map((bottom) => ({ baseRef: bottom.pr.baseRef, rows: treeRows(bottom, onIt) }));
}

/** The PRs over `bottom` and itself, each above the one it sits on. The first PR on
 *  another continues its line, and every other one is a fork with a lane of its own. */
function treeRows(
	bottom: StackRow['card'],
	onIt: Map<StackRow['card'], StackRow['card'][]>,
): StackRow[] {
	const over = (card: StackRow['card'], lane: number, onto: number | null): StackRow[] => {
		const [line, ...forks] = onIt.get(card) ?? [];
		const rows = line ? over(line, lane, null) : [];
		forks.forEach((fork, i) => rows.push(...over(fork, lane + 1 + i, card.pr.number)));
		/** From its row down to this one, past whatever is between them. */
		const lineDown = (from: StackRow['card'], at: number, into: number | null) => {
			const between = rows.slice(rows.findIndex((row) => row.card === from));
			between.forEach((row, i) => {
				const isLast = i === between.length - 1;
				const start = i === 0 ? 'mark' : 'top';
				row.lines.push({ lane: at, from: start, to: 'bottom', into: isLast ? into : null });
			});
		};
		if (line && lane > 0) lineDown(line, lane, null);
		forks.forEach((fork, i) => lineDown(fork, lane + 1 + i, lane));
		const lines: StackLine[] =
			line && lane > 0 ? [{ lane, from: 'top', to: 'mark', into: null }] : [];
		return [...rows, { card, isOwn: true, lane, lines, onto }];
	};
	return over(bottom, 0, null);
}

/** What one PR's dot says of it, wherever it stands for the whole of it. */
export function prMark(pr: PullRequest): PullRequestMark {
	if (pr.state !== 'open') return pr.state;
	return pr.rollup === 'none' ? 'noChecks' : pr.rollup;
}

/** The worst first: what the tab says of a stack. */
const WORST: PullRequestMark[] = ['failure', 'pending', 'success', 'noChecks', 'merged', 'closed'];

/** The dot on the PR tab: the first entry's, the one you are most likely working on.
 *  A stack's is the worst of the session's own PRs in it. Every PR has one, so a tab
 *  without a dot has no PR to describe. */
export function tabMark(first: PullRequestEntry | undefined): PullRequestMark | null {
	if (!first) return null;
	if (first.kind === 'card') return first.card.pr && prMark(first.card.pr);
	const marks = first.stack.rows.filter((row) => row.isOwn).map((row) => prMark(row.card.pr));
	return WORST.find((mark) => marks.includes(mark)) ?? null;
}

/** How many of a stack's PRs are linked to the session, when only some are. When all
 *  are, or none, there is nothing to tell apart. */
export function linkedInStack({ rows }: ListedStack): number | null {
	const count = rows.filter((row) => row.card.link).length;
	return count > 0 && count < rows.length ? count : null;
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
 * tab in front, while one could not be read, since signing in is what changes that, or
 * while another PR of its stack is open.
 */
export function linkedPollInterval(
	linked: LinkedPullRequest[] | undefined,
	tabInFront: boolean,
): number | false {
	const canChange = linked?.some(
		(link) =>
			link.pullRequest?.state === 'open' ||
			link.state === 'unreachable' ||
			(tabInFront &&
				(!link.pullRequest || link.stack?.pullRequests.some((pr) => pr.state === 'open'))),
	);
	return canChange ? PR_POLL_MS : false;
}
