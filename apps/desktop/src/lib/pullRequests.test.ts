import type { PullRequest, PullRequests } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { cardMark, pollInterval, PR_POLL_MS, tabMark } from './pullRequests';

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
	return { status, forge: 'gitHub', branch: 'fix/a', message: null, pullRequests } as PullRequests;
}

describe('tabMark', () => {
	it('is the checks of the first PR while it is open', () => {
		expect(tabMark(answer([pr({ rollup: 'failure' }), pr({ state: 'merged' })]))).toBe('failure');
		expect(tabMark(answer([pr({ rollup: 'pending', isDraft: true })]))).toBe('pending');
	});

	it('marks an open PR that has no checks', () => {
		expect(tabMark(answer([pr({ rollup: 'none' })]))).toBe('noChecks');
	});

	it('is how the PR ended once it is no longer open, whatever its checks said', () => {
		expect(tabMark(answer([pr({ state: 'merged', rollup: 'failure' })]))).toBe('merged');
		expect(tabMark(answer([pr({ state: 'closed' })]))).toBe('closed');
	});

	it('is nothing without a PR', () => {
		expect(tabMark(answer([]))).toBeNull();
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
