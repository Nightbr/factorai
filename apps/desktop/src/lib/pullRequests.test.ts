import type { LinkedPullRequest, PullRequest, PullRequests } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import {
	cardMark,
	linkedPollInterval,
	listPullRequests,
	pollInterval,
	PR_POLL_MS,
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
	};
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

describe('tabMark', () => {
	it('is the checks of a PR while it is open', () => {
		expect(tabMark(pr({ rollup: 'failure' }))).toBe('failure');
		expect(tabMark(pr({ rollup: 'pending', isDraft: true }))).toBe('pending');
	});

	it('marks an open PR that has no checks', () => {
		expect(tabMark(pr({ rollup: 'none' }))).toBe('noChecks');
	});

	it('is how the PR ended once it is no longer open, whatever its checks said', () => {
		expect(tabMark(pr({ state: 'merged', rollup: 'failure' }))).toBe('merged');
		expect(tabMark(pr({ state: 'closed' }))).toBe('closed');
	});

	it('is nothing without a PR', () => {
		expect(tabMark(null)).toBeNull();
		expect(tabMark(undefined)).toBeNull();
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

	it('never asks about settled ones, or none', () => {
		const settled = [link(1, { state: 'merged' }), link(2, { state: 'closed' })];
		expect(linkedPollInterval(settled, true)).toBe(false);
		expect(linkedPollInterval([], true)).toBe(false);
		expect(linkedPollInterval(undefined, true)).toBe(false);
	});
});
