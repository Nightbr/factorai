import { expect, test } from '@playwright/test';
import { FOO_ID, fixtureWithChanges, installMockBridge, type TestFixture } from './fixtures';

// From the fixture rather than `@factorai/types`: the root workspace carries
// no dependency on it (see `fixtures.ts`).
type PullRequests = Required<TestFixture>['pullRequests'][string];
type PullRequest = PullRequests['pullRequests'][number];

/**
 * The panel's PR tab (specs/05-features.md F33).
 *
 * The mock bridge answers `forge_pull_requests` from the fixture; what `gh`
 * returns and how it is parsed is tested in Rust against a fake `gh`. What is
 * here is what only the panel decides: whether the tab exists, which PR opens
 * first, the order of the checks, and the way out of a `gh` that cannot answer.
 */

const PROJECT = `/#/projects/${FOO_ID}`;

function pr(overrides: Partial<PullRequest> & Pick<PullRequest, 'number' | 'title'>): PullRequest {
	return {
		url: `https://github.com/acme/foo/pull/${overrides.number}`,
		state: 'open',
		isDraft: false,
		headRef: 'main',
		baseRef: 'trunk',
		additions: 12,
		deletions: 3,
		updatedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
		reviewDecision: null,
		checks: [],
		rollup: 'none',
		...overrides,
	};
}

function withPullRequests(answer: PullRequests) {
	const base = fixtureWithChanges();
	const root = base.projects?.[0]?.realPath ?? '';
	return { ...base, pullRequests: { [root]: answer } };
}

async function openPanel(page: import('@playwright/test').Page) {
	await page.goto(PROJECT);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await expect(page.getByTestId('file-tree-panel')).toBeVisible();
}

test.describe('pull requests tab', () => {
	test('@smoke lists every PR on the branch, the open one first and expanded', async ({ page }) => {
		await installMockBridge(
			page,
			withPullRequests({
				status: 'ready',
				branch: 'main',
				message: null,
				pullRequests: [
					pr({
						number: 118,
						title: 'Read pull requests through gh',
						reviewDecision: 'changesRequested',
						rollup: 'failure',
						checks: [
							{ name: 'lint', status: 'success', url: null, startedAt: null, completedAt: null },
							{
								name: 'cargo test',
								status: 'failure',
								url: 'https://ci.example.com/7',
								startedAt: null,
								completedAt: null,
							},
						],
					}),
					pr({ number: 97, title: 'An older attempt', state: 'closed' }),
				],
			}),
		);
		await openPanel(page);

		const tab = page.getByRole('tab', { name: 'Pull requests' });
		// The tab's dot is the open PR's checks, whichever tab is in front.
		await expect(tab.getByTestId('pr-dot')).toHaveAttribute('data-mark', 'failure');
		await tab.click();
		await expect(tab).toHaveAttribute('title', 'Pull requests · A check failed');

		const first = page.getByTestId('pr-118');
		const second = page.getByTestId('pr-97');
		await expect(first.getByRole('button', { name: /#118/ })).toHaveAttribute(
			'aria-expanded',
			'true',
		);
		await expect(second.getByRole('button', { name: /#97/ })).toHaveAttribute(
			'aria-expanded',
			'false',
		);
		await expect(page.getByTestId('pr-118-review')).toHaveText(/changes requested/i);
		// Failures first: the order you act on them.
		await expect(first.getByRole('list', { name: 'Checks' }).getByRole('listitem')).toHaveText([
			'cargo test',
			'lint',
		]);
		await expect(first.getByRole('button', { name: 'Open in browser' })).toBeVisible();

		// Its checks are listed, so the title repeats them only once collapsed.
		await expect(first.getByTestId('pr-dot')).toHaveCount(0);
		await first.getByRole('button', { name: /#118/ }).click();
		await expect(first.getByTestId('pr-dot')).toHaveAttribute('data-mark', 'failure');
		await expect(second.getByTestId('pr-dot')).toHaveCount(0);
	});

	test('@smoke a merged PR marks the tab, and no title', async ({ page }) => {
		await installMockBridge(
			page,
			withPullRequests({
				status: 'ready',
				branch: 'main',
				message: null,
				pullRequests: [
					pr({ number: 120, title: 'Landed', state: 'merged', rollup: 'success' }),
					pr({ number: 97, title: 'An older attempt', state: 'closed', rollup: 'failure' }),
				],
			}),
		);
		await openPanel(page);

		const tab = page.getByRole('tab', { name: 'Pull requests' });
		await expect(tab.getByTestId('pr-dot')).toHaveAttribute('data-mark', 'merged');
		await expect(tab).toHaveAttribute('title', 'Pull requests · Merged');
		await expect(tab).toHaveAccessibleDescription('Merged');
		await tab.click();
		await expect(page.getByTestId('pr-120').getByLabel('Merged')).toBeVisible();
		await expect(page.getByTestId('pr-list').getByTestId('pr-dot')).toHaveCount(0);
	});

	test('@smoke no tab off a forge, and a signed-out gh leads to Settings', async ({ page }) => {
		// No answer for the checkout: the mock says `noForge`, and the strip
		// keeps its three tabs.
		await installMockBridge(page, fixtureWithChanges());
		await openPanel(page);
		await expect(page.getByRole('tablist', { name: 'Panel' }).getByRole('tab')).toHaveCount(3);

		await installMockBridge(
			page,
			withPullRequests({ status: 'signedOut', branch: 'main', pullRequests: [], message: null }),
		);
		await page.reload();
		await page.getByRole('tab', { name: 'Pull requests' }).click();
		await expect(page.getByTestId('pr-signed-out')).toBeVisible();
		await page.getByRole('button', { name: 'Open Settings › Integrations' }).click();
		await expect(page.getByTestId('settings-nav-integrations')).toHaveAttribute(
			'aria-current',
			'page',
		);
	});

	test('@smoke a GitLab checkout gets an MR tab, with merge status and !refs', async ({ page }) => {
		await installMockBridge(
			page,
			withPullRequests({
				status: 'ready',
				forge: 'gitLab',
				branch: 'main',
				message: null,
				pullRequests: [
					pr({
						number: 42,
						title: 'Stop billing twice on retry',
						url: 'https://gitlab.com/acme/foo/-/merge_requests/42',
						mergeStatus: 'needsApproval',
						rollup: 'pending',
						checks: [
							{ name: 'unit', status: 'pending', url: null, startedAt: null, completedAt: null },
						],
					}),
				],
			}),
		);
		await openPanel(page);

		const tab = page.getByRole('tab', { name: 'Merge requests' });
		await tab.click();
		await expect(tab).toHaveAttribute('title', 'Merge requests · Checks running');
		const first = page.getByTestId('pr-42');
		await expect(first).toContainText('!42');
		await expect(page.getByTestId('pr-42-merge')).toHaveText('Merge: Needs approval');
		await expect(page.getByRole('tab', { name: 'Pull requests' })).toHaveCount(0);
	});

	test('a stored PR tab on a checkout with none selects Files, and draws its body', async ({
		page,
	}) => {
		// The panel was left on the PR tab, and this checkout is not on GitHub.
		await page.addInitScript(() => {
			localStorage.setItem(
				'factorai.panel',
				JSON.stringify({ state: { tab: 'pr', open: false }, version: 3 }),
			);
		});
		await installMockBridge(
			page,
			withPullRequests({ status: 'noForge', branch: 'main', message: null, pullRequests: [] }),
		);
		await openPanel(page);

		const tabs = page.getByRole('tablist', { name: 'Panel' }).getByRole('tab');
		await expect(tabs).toHaveCount(3);
		await expect(page.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
		await expect(page.getByRole('tab', { name: 'Pull requests' })).toHaveCount(0);
	});
});
