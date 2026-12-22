import { expect, test } from '@playwright/test';
import { installMockBridge, type TestFixture } from '../smoke/fixtures';
import { around, panelDownTo, shot } from './capture';
import { HOME, IDS, world } from './world';

type Issue = Required<TestFixture>['issues'][number];

/** The Issues tab for each tracker, and Linear's card once connected (guide:
 *  integrations/issues.md, and the Issue tracker part of github.md, gitlab.md
 *  and linear.md), in billing-api. */

const SESSION = `${IDS.billing.slice(0, 8)}-5e55-4000-8000-000000000001`;
const ROOT = `${HOME}/billing-api`;
const BRANCH = 'fix/142-duplicate-invoices';
const MINUTE = 60_000;

function issue(key: string, title: string, over: Partial<Issue>): Issue {
	return {
		tracker: 'linear',
		workspaceId: 'w-acme',
		id: `id-${key}`,
		key,
		title,
		url: `https://linear.app/acme/issue/${key}`,
		stateName: 'Todo',
		stateKind: 'unstarted',
		priority: null,
		labels: [],
		assignee: null,
		assignedToMe: false,
		excerpt: '',
		fetchedAt: Date.now() - MINUTE,
		missing: false,
		...over,
	};
}

function fixture(): TestFixture {
	return {
		...world(),
		linearStatus: {
			state: 'connected',
			workspaceName: 'Acme',
			workspaceKey: 'acme',
			userName: 'Ada Lovelace',
			storage: 'keychain',
			message: null,
		},
		issues: [
			issue('BIL-142', 'Retried webhooks write a second invoice', {
				stateName: 'In Progress',
				stateKind: 'started',
				priority: 'High',
				assignee: 'ada',
				assignedToMe: true,
				excerpt:
					'A delivery the provider retries is handled twice, so the customer gets two invoices for one payment.',
			}),
			issue('BIL-96', 'Retry queue has no dead letter', {
				stateName: 'Done',
				stateKind: 'completed',
				assignee: 'grace',
			}),
		],
		issueLinks: {
			[SESSION]: [
				{ issueId: 'id-BIL-142', source: 'branch', linkedAt: Date.now() - 9 * MINUTE },
				{ issueId: 'id-BIL-96', source: 'agent', linkedAt: Date.now() - 4 * MINUTE },
			],
		},
	};
}

test('issues: the tab, two linked issues', async ({ page }) => {
	await installMockBridge(page, fixture());
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Issues' }).click();
	await expect(page.getByTestId('issue-BIL-142')).toContainText('Add to prompt');
	await shot(page, 'issues-tab', await panelDownTo(page, page.getByTestId('issue-list')));
});

/** The project's issues on a forge: the same two, one linked from the branch and
 *  one by the agent. */
function onForge(
	tracker: 'github' | 'gitlab',
	path: string,
	url: (number: number) => string,
): TestFixture {
	const key = (number: number) => `${path}#${number}`;
	const forgeIssue = (number: number, title: string, over: Partial<Issue>) =>
		issue(key(number), title, {
			tracker,
			workspaceId: `${tracker}.com`,
			url: url(number),
			stateName: 'Open',
			...over,
		});
	return {
		...world(),
		settings: { issuesDefaultTracker: tracker },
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
		// So that the forge's other tab, with its mark, is beside this one.
		pullRequests: {
			[ROOT]: {
				status: 'ready',
				forge: tracker === 'github' ? 'gitHub' : 'gitLab',
				branch: BRANCH,
				message: null,
				pullRequests: [],
			},
		},
		repositories: { [IDS.billing]: { tracker, path } },
		issues: [
			forgeIssue(142, 'Retried webhooks write a second invoice', {
				labels: ['bug', 'webhooks'],
				assignee: 'ada',
				assignedToMe: true,
				excerpt:
					'A delivery the provider retries is handled twice, so the customer gets two invoices for one payment.',
			}),
			forgeIssue(96, 'Retry queue has no dead letter', {
				stateName: 'Closed',
				stateKind: 'completed',
				assignee: 'grace',
			}),
		],
		issueLinks: {
			[SESSION]: [
				{ issueId: `id-${key(142)}`, source: 'branch', linkedAt: Date.now() - 9 * MINUTE },
				{ issueId: `id-${key(96)}`, source: 'agent', linkedAt: Date.now() - 4 * MINUTE },
			],
		},
	};
}

test('issues: the tab on GitHub', async ({ page }) => {
	await installMockBridge(
		page,
		onForge('github', 'octo/billing-api', (n) => `https://github.com/octo/billing-api/issues/${n}`),
	);
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Issues' }).click();
	await expect(page.getByTestId('issue-list')).toContainText('bug, webhooks');
	await expect(page.getByRole('tab', { name: 'Pull requests' })).toBeVisible();
	await shot(page, 'github-issues', await panelDownTo(page, page.getByTestId('issue-list')));
});

test('issues: the tab on GitLab', async ({ page }) => {
	await installMockBridge(
		page,
		onForge(
			'gitlab',
			'octo/billing-api',
			(n) => `https://gitlab.com/octo/billing-api/-/issues/${n}`,
		),
	);
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Issues' }).click();
	await expect(page.getByTestId('issue-list')).toContainText('bug, webhooks');
	await expect(page.getByRole('tab', { name: 'Merge requests' })).toBeVisible();
	await shot(page, 'gitlab-issues', await panelDownTo(page, page.getByTestId('issue-list')));
});

test("issues: Linear's search field, before anything is typed", async ({ page }) => {
	const base = fixture();
	await installMockBridge(page, {
		...base,
		issues: [
			...(base.issues ?? []),
			issue('BIL-151', 'Show the tax rate on every invoice line', {
				priority: 'Medium',
				assignee: 'ada',
				assignedToMe: true,
			}),
			issue('BIL-155', 'Export invoices as CSV', { assignee: 'ada', assignedToMe: true }),
		],
	});
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Issues' }).click();
	await page.getByTestId('issue-search').click();
	await expect(page.getByTestId('issue-option-BIL-155')).toBeVisible();
	await shot(page, 'linear-issues', await panelDownTo(page, page.getByTestId('issue-results')));
});

test('issues: Linear connected in Settings › Integrations', async ({ page }) => {
	const cli = (bin: string, version: string, host: string) => ({
		state: 'connected' as const,
		binaryPath: `/usr/bin/${bin}`,
		version,
		hosts: [{ host, login: 'ada-lovelace', active: true, ok: true }],
	});
	await installMockBridge(page, {
		...fixture(),
		ghStatus: cli('gh', '2.63.0', 'github.com'),
		glabStatus: cli('glab', '1.140.0', 'gitlab.com'),
	});
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByTestId('open-settings').click();
	await page.getByTestId('settings-nav-integrations').click();
	const modal = page.getByTestId('settings-modal');
	const linear = modal.getByTestId('settings-linear-state');
	await expect(linear).toHaveText('Connected');
	await linear.click();
	await expect(modal.getByTestId('settings-linear-disconnect')).toBeVisible();
	await modal.locator('#settings-default-tracker').scrollIntoViewIfNeeded();
	await shot(page, 'linear-connected', await around([modal], 0));
});
