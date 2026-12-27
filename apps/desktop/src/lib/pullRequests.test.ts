import type {
	LinkedPullRequest,
	PullRequest,
	PullRequests,
	PullRequestStack,
} from '@factorai/types';
import { describe, expect, it } from 'vitest';
import {
	cardMark,
	linkedInStack,
	linkedPollInterval,
	listPullRequests,
	type ListedStack,
	pollInterval,
	PR_POLL_MS,
	stackPullRequests,
	tabMark,
} from './pullRequests';

function pr(overrides: Partial<PullRequest> = {}): PullRequest {
	return {
		number: 1,
		title: 'A change',
		url: 'https://github.com/acme/foo/pull/1',
		state: 'open',
		isDraft: false,
		headRef: 'fix/a',
		baseRef: 'main',
		additions: 1,
		deletions: 1,
		updatedAt: '2026-12-22T10:00:00Z',
		reviewDecision: null,
		mergeStatus: null,
		checks: [],
		rollup: 'success',
		...overrides,
	};
}

function answer(pullRequests: PullRequest[], status: PullRequests['status'] = 'ready') {
	return {
		status,
		forge: 'gitHub',
		branch: 'fix/a',
		repositories: ['github.com/acme/foo'],
		message: null,
		pullRequests,
		stacks: [],
	} as PullRequests;
}

/** A link to `repository`'s PR, and the PR itself unless it could not be read. */
function link(
	number: number,
	overrides: Partial<PullRequest> | null = {},
	repository = 'acme/foo',
): LinkedPullRequest {
	const url = `https://github.com/${repository}/pull/${number}`;
	return {
		url,
		forge: 'gitHub',
		repository,
		number,
		source: 'transcript',
		linkedAt: number,
		state: overrides ? 'ready' : 'missing',
		message: overrides ? null : 'gh can see no such pull request.',
		pullRequest: overrides && pr({ number, url, ...overrides }),
		stack: null,
	};
}

/** #1 on `main`, #2 on #1 and so on, each on the branch `b1`, `b2`. */
const on = (below: number | string, number: number, overrides: Partial<PullRequest> = {}) =>
	pr({
		number,
		url: `https://github.com/acme/foo/pull/${number}`,
		headRef: `b${number}`,
		baseRef: typeof below === 'number' ? `b${below}` : below,
		...overrides,
	});

/** A forge's own stack, from the top down. */
const forgeStack = (...pullRequests: PullRequest[]): PullRequestStack => ({
	baseRef: 'main',
	pullRequests,
});

function linkTo(it: PullRequest, stack: PullRequestStack | null = null): LinkedPullRequest {
	return { ...link(it.number), url: it.url, pullRequest: it, stack };
}

/** The entries of the tab: a number for a card, and its rows for a stack. */
function entries(onBranch: PullRequests | undefined, linked: LinkedPullRequest[]) {
	return stackPullRequests(listPullRequests(onBranch, linked), onBranch, linked);
}
const drawn = (onBranch: PullRequests | undefined, linked: LinkedPullRequest[]) =>
	entries(onBranch, linked).map((entry) =>
		entry.kind === 'card'
			? (entry.card.pr?.number ?? entry.card.link?.number)
			: entry.stack.rows.map((row) => row.card.pr.number),
	);
function onlyStack(onBranch: PullRequests | undefined, linked: LinkedPullRequest[]): ListedStack {
	const [first, ...rest] = entries(onBranch, linked);
	if (first?.kind !== 'stack' || rest.length > 0) throw new Error('not one stack');
	return first.stack;
}

describe('listPullRequests', () => {
	const at = (day: number) => ({ updatedAt: `2026-12-${day}T10:00:00Z` });
	const listed = (onBranch: PullRequests | undefined, linked: LinkedPullRequest[]) =>
		listPullRequests(onBranch, linked).map((card) => card.pr?.number ?? card.link?.number);

	it('is one list, open first, then by last update, then what could not be read', () => {
		const onBranch = answer([pr({ number: 1, ...at(10) }), pr({ state: 'merged', ...at(22) })]);
		const [open, merged] = onBranch.pullRequests;
		if (merged) Object.assign(merged, { number: 2, url: 'https://github.com/acme/foo/pull/2' });
		expect(open?.number).toBe(1);
		const linked = [link(5, null), link(3, at(20)), link(4, { state: 'closed', ...at(23) })];
		expect(listed(onBranch, linked)).toEqual([3, 1, 4, 2, 5]);
	});

	it('has one card for a PR that is both, whatever the case of its URL', () => {
		const linked = { ...link(1), url: 'https://github.com/Acme/Foo/pull/1' };
		const cards = listPullRequests(answer([pr()]), [
			{ ...linked, pullRequest: null, state: 'unreachable' },
		]);
		expect(cards).toHaveLength(1);
		expect(cards[0]?.pr?.title).toBe('A change');
		expect(cards[0]?.link?.source).toBe('transcript');
	});

	it('has one card for two links that lead to one PR', () => {
		const renamed = link(1, {}, 'acme/old-name');
		const moved = { ...renamed, pullRequest: link(1).pullRequest };
		expect(listed(undefined, [link(1), moved])).toEqual([1]);
		const [card] = listPullRequests(undefined, [link(1), moved]);
		expect(card?.links.map((l) => l.url)).toEqual([link(1).url, moved.url]);
	});

	it("names the repository of a PR that is not in one of the checkout's", () => {
		const elsewhere = (onBranch: PullRequests | undefined, linked: LinkedPullRequest) =>
			listPullRequests(onBranch, [linked]).map((card) => card.elsewhere);
		expect(elsewhere(answer([]), link(1, {}, 'Acme/Foo'))).toEqual([null]);
		expect(elsewhere(answer([]), link(1, {}, 'acme/web'))).toEqual(['acme/web']);
		expect(elsewhere(undefined, link(1))).toEqual(['acme/foo']);
		// The same name on another host is another repository.
		const url = 'https://github.corp:8443/acme/foo/pull/1';
		const onCorp = { ...link(1, null), url };
		expect(elsewhere(answer([]), onCorp)).toEqual(['acme/foo']);
		const corp = { ...answer([]), repositories: ['github.corp/acme/foo'] };
		expect(elsewhere(corp, onCorp)).toEqual([null]);
		// And a checkout with no branch is still of its repositories.
		expect(elsewhere({ ...answer([], 'detached'), forge: null }, link(1))).toEqual([null]);
		// A fork's parent, which `gh` was asked about.
		expect(
			elsewhere(answer([pr({ url: link(1, {}, 'up/foo').url })]), link(1, {}, 'up/foo')),
		).toEqual([null]);
	});
});

describe('stackPullRequests', () => {
	it("draws the forge's stack whole, once, whichever of it is the session's", () => {
		const [one, two, three] = [on('main', 1), on(1, 2), on(2, 3)];
		const stack = forgeStack(three, two, one);
		expect(drawn(undefined, [linkTo(two, stack)])).toEqual([[3, 2, 1]]);
		expect(drawn(undefined, [linkTo(two, stack), linkTo(one, stack)])).toEqual([[3, 2, 1]]);
		expect(drawn({ ...answer([one]), stacks: [stack] }, [linkTo(three, stack)])).toEqual([
			[3, 2, 1],
		]);
		const { baseRef, rows } = onlyStack(undefined, [linkTo(two, stack)]);
		expect(baseRef).toBe('main');
		expect(rows.map((row) => row.isOwn)).toEqual([false, true, false]);
	});

	it("names the repository of a whole stack that is not the checkout's", () => {
		const it = linkTo(on(1, 2), forgeStack(on(1, 2), on('main', 1)));
		const elsewhere = (onBranch: PullRequests) =>
			onlyStack(onBranch, [it]).rows.map((row) => row.card.elsewhere);
		expect(elsewhere(answer([]))).toEqual([null, null]);
		const other = { ...answer([]), repositories: ['github.com/acme/web'] };
		expect(elsewhere(other)).toEqual(['acme/foo', 'acme/foo']);
	});

	it('reads one from branch names when the forge gives none', () => {
		const linked = [on('main', 1), on(1, 2), on(2, 3)].map((it) => linkTo(it));
		expect(drawn(undefined, linked)).toEqual([[3, 2, 1]]);
		expect(drawn(answer([on(1, 2)]), [linkTo(on('main', 1))])).toEqual([[2, 1]]);
	});

	it('shows the branch it sits on when the PR below is not known', () => {
		expect(onlyStack(undefined, [linkTo(on(1, 2)), linkTo(on(2, 3))]).baseRef).toBe('b1');
		expect(drawn(undefined, [linkTo(on(2, 3))])).toEqual([3]);
	});

	it('joins only open ones, of one repository', () => {
		const one = linkTo(on('main', 1));
		expect(
			drawn(undefined, [linkTo(on('main', 1, { state: 'merged' })), linkTo(on(1, 2))]),
		).toEqual([2, 1]);
		expect(drawn(undefined, [one, linkTo(on(1, 2, { state: 'closed' }))])).toEqual([1, 2]);
		const url = 'https://github.com/acme/web/pull/2';
		expect(drawn(undefined, [one, linkTo(on(1, 2, { url }))])).toHaveLength(2);
	});

	it('does not put every PR on the one that releases main', () => {
		const release = linkTo(on('production', 1, { headRef: 'main' }));
		expect(drawn(undefined, [release, linkTo(on('main', 2)), linkTo(on('main', 3))])).toHaveLength(
			3,
		);
	});

	it('leaves two that are based on each other as they are', () => {
		const linked = [on(2, 1), on(1, 2)].map((it) => linkTo(it));
		expect(drawn(undefined, linked)).toEqual([1, 2]);
	});

	it('takes the place of its first card, beside the others', () => {
		const at = (day: number) => ({ updatedAt: `2026-12-${day}T10:00:00Z` });
		const linked = [on('main', 1, at(10)), on(1, 2, at(22)), on('main', 9, at(21))];
		const unread = link(7, null);
		expect(drawn(undefined, [...linked.map((it) => linkTo(it)), unread])).toEqual([[2, 1], 9, 7]);
	});

	it('draws a second PR on the same one as a fork, down to the one it sits on', () => {
		const linked = [on('main', 1), on(1, 2), on(1, 3), on(3, 4)].map((it, i) =>
			linkTo({ ...it, updatedAt: `2026-12-${20 - i}T10:00:00Z` }),
		);
		const { rows } = onlyStack(undefined, linked);
		expect(rows.map((row) => [row.card.pr.number, row.lane, row.onto])).toEqual([
			[2, 0, null],
			[4, 1, null],
			[3, 1, 1],
			[1, 0, null],
		]);
		expect(rows.map((row) => row.lines)).toEqual([
			[],
			[{ lane: 1, from: 'mark', to: 'bottom', into: null }],
			[
				{ lane: 1, from: 'top', to: 'mark', into: null },
				{ lane: 1, from: 'mark', to: 'bottom', into: 0 },
			],
			[],
		]);
	});

	it("passes one fork's line by the next one", () => {
		const linked = [on('main', 1), on(1, 2), on(1, 3), on(1, 4)].map((it) => linkTo(it));
		const { rows } = onlyStack(undefined, linked);
		expect(rows.map((row) => row.lane)).toEqual([0, 1, 2, 0]);
		expect(rows[2]?.lines).toEqual([
			{ lane: 1, from: 'top', to: 'bottom', into: 0 },
			{ lane: 2, from: 'mark', to: 'bottom', into: 0 },
		]);
	});

	it("opens the PR on the checkout's branch, or else the top one of the session's", () => {
		const [one, two, three] = [on('main', 1), on(1, 2), on(2, 3)];
		const stack = forgeStack(three, two, one);
		const links = [linkTo(two, stack), linkTo(one, stack)];
		expect(onlyStack({ ...answer([one]), stacks: [stack] }, links).openUrl).toBe(one.url);
		expect(onlyStack(undefined, links).openUrl).toBe(two.url);
	});
});

describe('linkedInStack', () => {
	it('counts the linked ones only when some are and some are not', () => {
		const [one, two] = [on('main', 1), on(1, 2)];
		const stack = forgeStack(two, one);
		expect(linkedInStack(onlyStack(undefined, [linkTo(one, stack)]))).toBe(1);
		expect(
			linkedInStack(
				onlyStack(
					undefined,
					[one, two].map((it) => linkTo(it)),
				),
			),
		).toBeNull();
		expect(linkedInStack(onlyStack({ ...answer([one]), stacks: [stack] }, []))).toBeNull();
	});
});

describe('tabMark', () => {
	const mark = (first: Partial<PullRequest>) => tabMark(entries(answer([pr(first)]), [])[0]);

	it('is the checks of a PR while it is open', () => {
		expect(mark({ rollup: 'failure' })).toBe('failure');
		expect(mark({ rollup: 'pending', isDraft: true })).toBe('pending');
	});

	it('marks an open PR that has no checks', () => {
		expect(mark({ rollup: 'none' })).toBe('noChecks');
	});

	it('is how the PR ended once it is no longer open, whatever its checks said', () => {
		expect(mark({ state: 'merged', rollup: 'failure' })).toBe('merged');
		expect(mark({ state: 'closed' })).toBe('closed');
	});

	it('is nothing without a PR', () => {
		expect(tabMark(undefined)).toBeNull();
		expect(tabMark(entries(undefined, [link(1, null)])[0])).toBeNull();
	});

	it("is the worst of the session's own PRs in a stack", () => {
		const one = on('main', 1, { rollup: 'failure' });
		const two = on(1, 2, { rollup: 'pending' });
		const three = on(2, 3, { rollup: 'success' });
		const stack = forgeStack(three, two, one);
		const of = (...own: PullRequest[]) =>
			tabMark(
				entries(
					undefined,
					own.map((it) => linkTo(it, stack)),
				)[0],
			);
		expect(of(three, two, one)).toBe('failure');
		expect(of(three, two)).toBe('pending');
		expect(of(three)).toBe('success');
	});

	it('forgets the merged ones of a stack until all of its own are', () => {
		const merged = on('main', 1, { state: 'merged' });
		const open = on(1, 2);
		const stack = forgeStack(open, merged);
		const of = (...own: PullRequest[]) =>
			tabMark(
				entries(
					undefined,
					own.map((it) => linkTo(it, stack)),
				)[0],
			);
		expect(of(open, merged)).toBe('success');
		expect(of(merged)).toBe('merged');
	});
});

describe('cardMark', () => {
	it('is the checks of a collapsed open PR', () => {
		expect(cardMark(pr({ rollup: 'failure' }), false)).toBe('failure');
	});

	it('is nothing where the checks are listed, are history, or do not exist', () => {
		expect(cardMark(pr(), true)).toBeNull();
		expect(cardMark(pr({ state: 'merged' }), false)).toBeNull();
		expect(cardMark(pr({ state: 'closed' }), false)).toBeNull();
		expect(cardMark(pr({ rollup: 'none' }), false)).toBeNull();
	});
});

describe('pollInterval', () => {
	it('always asks with the PR tab in front of a forge checkout', () => {
		expect(pollInterval(answer([pr({ state: 'merged' })]), true)).toBe(PR_POLL_MS);
		expect(pollInterval(answer([], 'signedOut'), true)).toBe(PR_POLL_MS);
	});

	it('asks behind another tab only while the dot can still change', () => {
		expect(pollInterval(answer([pr()]), false)).toBe(PR_POLL_MS);
		expect(pollInterval(answer([]), false)).toBe(PR_POLL_MS);
		expect(pollInterval(answer([], 'unreachable'), false)).toBe(PR_POLL_MS);
		expect(pollInterval(answer([pr({ state: 'merged' })]), false)).toBe(false);
		expect(pollInterval(answer([pr({ state: 'closed' })]), false)).toBe(false);
		expect(pollInterval(answer([], 'signedOut'), false)).toBe(false);
		expect(pollInterval(answer([], 'cliMissing'), false)).toBe(false);
	});

	it('never asks where there is no forge, or no answer yet', () => {
		expect(pollInterval(answer([], 'noForge'), true)).toBe(false);
		expect(pollInterval(answer([], 'detached'), true)).toBe(false);
		expect(pollInterval(undefined, true)).toBe(false);
	});
});

describe('linkedPollInterval', () => {
	it('asks while a linked PR is open or its forge did not answer', () => {
		const offline = { ...link(2, null), state: 'unreachable' as const };
		for (const linked of [[link(1), link(2, { state: 'merged' })], [offline]]) {
			expect(linkedPollInterval(linked, false)).toBe(PR_POLL_MS);
			expect(linkedPollInterval(linked, true)).toBe(PR_POLL_MS);
		}
	});

	it('asks about one that could not be read only with the tab in front', () => {
		expect(linkedPollInterval([link(1, null)], true)).toBe(PR_POLL_MS);
		expect(linkedPollInterval([link(1, null)], false)).toBe(false);
	});

	it('asks about a settled one while the rest of its stack is open and in front', () => {
		const merged = on('main', 1, { state: 'merged' });
		const linked = [linkTo(merged, forgeStack(on(1, 2), merged))];
		expect(linkedPollInterval(linked, true)).toBe(PR_POLL_MS);
		expect(linkedPollInterval(linked, false)).toBe(false);
	});

	it('never asks about settled ones, or none', () => {
		const settled = [link(1, { state: 'merged' }), link(2, { state: 'closed' })];
		expect(linkedPollInterval(settled, true)).toBe(false);
		expect(linkedPollInterval([], true)).toBe(false);
		expect(linkedPollInterval(undefined, true)).toBe(false);
	});
});
