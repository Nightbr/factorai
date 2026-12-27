import type { PullRequest, PullRequests } from '@factorai/types';
import { expect, test } from '@playwright/test';
import { installMockBridge, type TestFixture } from '../smoke/fixtures';
import { around, panelDownTo, shot } from './capture';
import { HOME, IDS, world } from './world';

/**
 * The PR tab and Settings › Integrations (guide: integrations/pull-requests.md,
 * and the Forge platform part of github.md and gitlab.md), in billing-api, on
 * the branch the Graph page's session is fixing.
 */

const ROOT = `${HOME}/billing-api`;
const SESSION = `${IDS.billing.slice(0, 8)}-5e55-4000-8000-000000000001`;
const DOCS_SESSION = `${IDS.docs.slice(0, 8)}-5e55-4000-8000-000000000001`;
const BRANCH = 'fix/duplicate-invoices';
const HOUR = 3_600_000;

function pr(over: Partial<PullRequest> & Pick<PullRequest, 'number' | 'title'>): PullRequest {
	return {
		url: `https://github.com/ada/billing-api/pull/${over.number}`,
		state: 'open',
		isDraft: false,
		headRef: BRANCH,
		baseRef: 'main',
		additions: 53,
		deletions: 3,
		updatedAt: new Date(Date.now() - 0.4 * HOUR).toISOString(),
		reviewDecision: null,
		checks: [],
		rollup: 'none',
		...over,
	};
}

const run = (name: string, status: PullRequest['checks'][number]['status']) => ({
	name,
	status,
	url: `https://github.com/ada/billing-api/actions/runs/1/${name}`,
	startedAt: null,
	completedAt: null,
});

function fixture(): TestFixture {
	return {
		...world(),
		gitStatuses: {
			[ROOT]: {
				repoRoot: ROOT,
				branch: BRANCH,
				head: 'b7d3f0c4e9a1b7d3f0c4e9a1b7d3f0c4e9a1b7d3',
				changes: [],
				total: 0,
				truncated: false,
			},
		},
		pullRequests: {
			[ROOT]: {
				status: 'ready',
				branch: BRANCH,
				message: null,
				pullRequests: [
					pr({
						number: 214,
						title: 'fix: key invoices on the webhook event id',
						reviewDecision: 'reviewRequired',
						rollup: 'pending',
						checks: [
							run('lint', 'success'),
							run('typecheck', 'success'),
							run('integration (postgres)', 'pending'),
							run('unit', 'success'),
							run('preview deploy', 'neutral'),
						],
					}),
					pr({
						number: 198,
						title: 'fix: retry invoice webhooks idempotently',
						state: 'closed',
						updatedAt: new Date(Date.now() - 50 * HOUR).toISOString(),
					}),
				],
			},
		},
		ghStatus: {
			state: 'connected',
			binaryPath: '/usr/bin/gh',
			version: '2.63.0',
			hosts: [{ host: 'github.com', login: 'ada-lovelace', active: true, ok: true }],
		},
		glabStatus: {
			state: 'connected',
			binaryPath: '/usr/bin/glab',
			version: '1.140.0',
			hosts: [{ host: 'gitlab.com', login: 'ada-lovelace', active: true, ok: true }],
		},
	};
}

/** The same pull request after a review and a failed check. */
function reviewedFixture(): TestFixture {
	return {
		...fixture(),
		pullRequests: {
			[ROOT]: {
				status: 'ready',
				branch: BRANCH,
				message: null,
				pullRequests: [
					pr({
						number: 214,
						title: 'fix: key invoices on the webhook event id',
						reviewDecision: 'changesRequested',
						rollup: 'failure',
						checks: [
							run('lint', 'success'),
							run('typecheck', 'success'),
							run('integration (postgres)', 'failure'),
							run('unit', 'success'),
							run('preview deploy', 'neutral'),
						],
					}),
				],
			},
		},
	};
}

/** The session also opened one in the docs' repository, which a session there works
 *  on too. */
function linkedFixture(): TestFixture {
	const base = fixture();
	const [onBranch] = base.pullRequests?.[ROOT]?.pullRequests ?? [];
	if (!onBranch) throw new Error('the fixture has a pull request');
	const docs = pr({
		number: 31,
		title: 'docs: how webhook retries are billed',
		url: 'https://github.com/ada/docs-site/pull/31',
		headRef: 'docs/webhook-retries',
		additions: 18,
		deletions: 2,
		updatedAt: new Date(Date.now() - 0.1 * HOUR).toISOString(),
		rollup: 'success',
		checks: [run('build', 'success'), run('links', 'success')],
	});
	const now = Date.now();
	return {
		...base,
		pullRequests: {
			[ROOT]: {
				status: 'ready',
				branch: BRANCH,
				repositories: ['github.com/ada/billing-api'],
				message: null,
				pullRequests: [onBranch],
			},
		},
		forgePullRequests: [onBranch, docs],
		pullRequestLinks: {
			[SESSION]: [
				{ url: docs.url, source: 'transcript', linkedAt: now - 0.1 * HOUR },
				{ url: onBranch.url, source: 'transcript', linkedAt: now - 0.4 * HOUR },
			],
			[DOCS_SESSION]: [{ url: docs.url, source: 'hand', linkedAt: now - 0.2 * HOUR }],
		},
	};
}

/** The branch's pull request is the middle one of three, and the session is linked to
 *  that one only. */
function stackFixture(): TestFixture {
	const base = fixture();
	const passed = ['lint', 'typecheck', 'unit'].map((name) => run(name, 'success'));
	const ledger = pr({
		number: 212,
		title: 'feat: one ledger entry per delivery',
		headRef: 'feat/delivery-ledger',
		additions: 140,
		deletions: 22,
		rollup: 'success',
		checks: passed,
	});
	const middle = pr({
		number: 214,
		title: 'fix: key invoices on the webhook event id',
		baseRef: ledger.headRef,
		reviewDecision: 'reviewRequired',
		rollup: 'pending',
		checks: [run('integration (postgres)', 'pending'), ...passed],
	});
	const top = pr({
		number: 217,
		title: 'feat: show retried deliveries on the invoice',
		headRef: 'feat/retried-deliveries',
		baseRef: BRANCH,
		isDraft: true,
		rollup: 'failure',
		checks: [run('unit', 'failure')],
	});
	return {
		...base,
		pullRequests: {
			[ROOT]: { status: 'ready', branch: BRANCH, message: null, pullRequests: [middle] },
		},
		forgePullRequests: [ledger, middle, top],
		forgeStacks: [[top.url, middle.url, ledger.url]],
		pullRequestLinks: {
			[SESSION]: [{ url: middle.url, source: 'transcript', linkedAt: Date.now() - 0.4 * HOUR }],
		},
	};
}

/** A branch nobody has opened one from, and a URL to paste. */
function unlinkedFixture(): TestFixture {
	const base = fixture();
	const none = { status: 'ready' as const, branch: BRANCH, message: null, pullRequests: [] };
	return { ...base, pullRequests: { [ROOT]: none } };
}

/** The same checkout, its remote on GitLab: one open MR waiting on approval,
 *  its pipeline's jobs as checks. */
function gitLabFixture(): TestFixture {
	const base = fixture();
	const job = (name: string, status: PullRequest['checks'][number]['status']) => ({
		...run(name, status),
		url: `https://gitlab.com/ada/billing-api/-/jobs/${name}`,
	});
	return {
		...base,
		pullRequests: {
			[ROOT]: {
				status: 'ready',
				forge: 'gitLab',
				branch: BRANCH,
				message: null,
				pullRequests: [
					pr({
						number: 42,
						title: 'fix: key invoices on the webhook event id',
						url: 'https://gitlab.com/ada/billing-api/-/merge_requests/42',
						mergeStatus: 'needsApproval',
						rollup: 'failure',
						checks: [
							job('lint', 'failure'),
							job('unit', 'pending'),
							job('typecheck', 'success'),
							job('e2e: flaky', 'neutral'),
							job('deploy', 'neutral'),
						],
					}),
				],
			},
		},
	};
}

test('pull requests: the tab, one open and one closed', async ({ page }) => {
	await installMockBridge(page, fixture());
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Pull requests' }).click();
	await expect(page.getByTestId('pr-214')).toContainText('integration (postgres)');
	await shot(page, 'pull-requests-tab', await panelDownTo(page, page.getByTestId('pr-list')));
});

test('pull requests: a GitHub checkout, changes requested', async ({ page }) => {
	await installMockBridge(page, reviewedFixture());
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Pull requests' }).click();
	await expect(page.getByTestId('pr-214-review')).toContainText('Changes requested');
	await shot(page, 'github-pull-requests', await panelDownTo(page, page.getByTestId('pr-list')));
});

test('pull requests: Settings › Integrations, signed in', async ({ page }) => {
	await installMockBridge(page, fixture());
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByTestId('open-settings').click();
	await page.getByTestId('settings-nav-integrations').click();
	const modal = page.getByTestId('settings-modal');
	await expect(modal.getByTestId('settings-gh-state')).toHaveText(/connected/i);
	await expect(modal.getByTestId('settings-glab-state')).toHaveText(/connected/i);
	// Not connected, so it opened by itself. Its own page shows it.
	await modal.getByTestId('settings-linear-state').click();
	await expect(modal.getByTestId('settings-linear-key')).toBeHidden();
	await shot(page, 'pull-requests-integrations', await around([modal], 0));
});

test('pull requests: a GitLab checkout, its merge request', async ({ page }) => {
	await installMockBridge(page, gitLabFixture());
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Merge requests' }).click();
	await expect(page.getByTestId('pr-42-merge')).toBeVisible();
	await shot(page, 'gitlab-merge-requests', await panelDownTo(page, page.getByTestId('pr-list')));
});

test('pull requests: one the session opened in another repository', async ({ page }) => {
	await installMockBridge(page, linkedFixture());
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Pull requests' }).click();
	await expect(page.getByTestId('pr-31')).toContainText('docs-site');
	await shot(page, 'pull-requests-linked', await panelDownTo(page, page.getByTestId('pr-list')));
});

test('pull requests: a stack, one of it linked', async ({ page }) => {
	await installMockBridge(page, stackFixture());
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Pull requests' }).click();
	await expect(page.getByTestId('pr-214')).toContainText('Linked from the transcript');
	await shot(page, 'pull-requests-stack', await panelDownTo(page, page.getByTestId('pr-list')));
});

test('pull requests: the field that links one', async ({ page }) => {
	await installMockBridge(page, unlinkedFixture());
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Pull requests' }).click();
	await expect(page.getByTestId('pr-link')).toBeVisible();
	await shot(page, 'pull-requests-field', await panelDownTo(page, page.getByTestId('pr-view')));
});
