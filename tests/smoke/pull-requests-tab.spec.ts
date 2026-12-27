import type { PullRequest, PullRequests } from '@factorai/types';
import { type Page, expect, test } from '@playwright/test';
import { FOO_ID, ZULU_ID, fixtureWithChanges, installMockBridge, zuluProject } from './fixtures';

/**
 * The panel's PR tab (specs/05-features.md F33).
 *
 * The mock bridge answers `forge_pull_requests` from the fixture; what `gh`
 * returns and how it is parsed is tested in Rust against a fake `gh`. What is
 * here is what only the panel decides: whether the tab exists, which PR opens
 * first, the order of the checks, the way out of a `gh` that cannot answer, and how
 * the ones linked to a session join the branch's.
 */

const PROJECT = `/#/projects/${FOO_ID}`;
const SESSION_ID = 'session-uuid-001';
const SESSION = `${PROJECT}/sessions/${SESSION_ID}`;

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

async function openPanel(page: Page, at = PROJECT) {
	await page.goto(at);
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

/** The branch has none, on a checkout of `acme/foo`. */
const NONE_ON_BRANCH: PullRequests = {
	status: 'ready',
	branch: 'main',
	repositories: ['github.com/acme/foo'],
	message: null,
	pullRequests: [],
};

const RETRY = pr({ number: 42, title: 'Bill once per delivery', rollup: 'pending' });
const WEB = pr({
	number: 9,
	title: 'Show the retried delivery',
	url: 'https://github.com/acme/web/pull/9',
	state: 'merged',
	updatedAt: new Date(Date.now() - 3_600_000).toISOString(),
});

test.describe('pull requests linked to a session', () => {
	test('@smoke a pasted URL links a PR, and a wrong one says why', async ({ page }) => {
		await installMockBridge(page, {
			...withPullRequests(NONE_ON_BRANCH),
			forgePullRequests: [RETRY],
		});
		await openPanel(page, SESSION);
		const tab = page.getByRole('tab', { name: 'Pull requests' });
		await tab.click();
		await expect(tab.getByTestId('pr-dot')).toHaveCount(0);

		const field = page.getByRole('textbox', { name: 'Link a pull request' });
		await expect(page.getByTestId('pr-view')).toContainText('No pull request has main as its head');
		await field.fill('https://github.com/acme/foo/issues/42');
		await field.press('Enter');
		await expect(page.getByTestId('pr-view')).toContainText('not the URL of a pull request');
		await expect(field).toHaveValue('https://github.com/acme/foo/issues/42');
		// What it said was about the last URL.
		await field.fill(`${RETRY.url}/files`);
		await expect(page.getByTestId('pr-view')).not.toContainText('not the URL of a pull request');
		await field.press('Enter');

		const card = page.getByTestId('pr-42');
		await expect(card).toContainText('Linked by hand');
		await expect(card.getByRole('button', { name: /#42/ }).first()).toContainText(RETRY.title);
		await expect(card).toContainText('Linked sessions');
		await expect(card.getByTestId('pr-sessions')).toHaveText('Refactor the auth middleware');
		await expect(tab.getByTestId('pr-dot')).toHaveAttribute('data-mark', 'pending');
		// Any PR in the tab hides the field, and Unlink brings it back.
		await expect(field).toHaveCount(0);
		await expect(page.getByTestId('pr-view')).toBeFocused();
		await card.getByRole('button', { name: 'Unlink #42' }).click();
		await expect(card).toHaveCount(0);
		await expect(field).toBeVisible();
	});

	test('@smoke the branch and the linked ones are one list', async ({ page }) => {
		const onBranch = pr({
			number: 40,
			title: 'An open one on the branch',
			updatedAt: new Date(Date.now() - 9 * 3_600_000).toISOString(),
		});
		const base = withPullRequests({ ...NONE_ON_BRANCH, pullRequests: [onBranch] });
		const zulu = zuluProject();
		const [here] = base.sessionsByProject?.[FOO_ID] ?? [];
		if (!here) throw new Error('the fixture has a session');
		const there = { ...here, id: 'zulu-1', projectId: ZULU_ID, title: 'Draw the delivery' };
		await installMockBridge(page, {
			...base,
			projects: [...(base.projects ?? []), zulu],
			sessionsByProject: { ...base.sessionsByProject, [ZULU_ID]: [there] },
			forgePullRequests: [onBranch, RETRY, WEB],
			pullRequestLinks: {
				[SESSION_ID]: [
					{ url: WEB.url, source: 'transcript', linkedAt: 3 },
					{ url: RETRY.url, source: 'agent', linkedAt: 2 },
					{ url: onBranch.url, source: 'transcript', linkedAt: 1 },
				],
				'zulu-1': [{ url: WEB.url, source: 'hand', linkedAt: 4 }],
			},
		});
		await openPanel(page, SESSION);
		await page.getByRole('tab', { name: 'Pull requests' }).click();

		// Open first, then by last update, and each once.
		const cards = page.getByTestId('pr-list').locator('> li');
		await expect(cards).toHaveCount(3);
		await expect(cards.nth(0)).toContainText(RETRY.title);
		await expect(cards.nth(1)).toContainText(onBranch.title);
		await expect(cards.nth(2)).toContainText('acme/web#9');
		await expect(page.getByTestId('pr-link')).toHaveCount(0);
		await expect(cards.nth(0)).toContainText('Linked by the agent');

		// With another PR in the tab there is no field, so Undo is the way back.
		await page.getByRole('button', { name: 'Unlink #42' }).click();
		await expect(cards).toHaveCount(2);
		await expect(page.getByTestId('pr-view')).toContainText('Unlinked #42');
		await page.getByRole('button', { name: 'Undo, link #42 again' }).click();
		await expect(cards).toHaveCount(3);
		await expect(cards.nth(0)).toContainText('Linked by the agent');
		await expect(page.getByTestId('pr-view')).not.toContainText('Unlinked');
		// Until the session is left.
		await page.getByRole('button', { name: 'Unlink #42' }).click();

		// The sessions of a PR are its own, in whichever project.
		const web = page.getByTestId('pr-9');
		await web
			.getByRole('button', { name: /acme\/web#9/ })
			.first()
			.click();
		await expect(web).toContainText('Linked from the transcript');
		const sessions = web.getByTestId('pr-sessions').getByRole('listitem');
		await expect(sessions).toHaveText(['Draw the deliveryzulu', 'Refactor the auth middleware']);
		await sessions.first().getByRole('button').click();
		await expect(page).toHaveURL(new RegExp(`${ZULU_ID}/sessions/zulu-1`));
		await expect(web).toBeVisible();
		await expect(page.getByTestId('pr-view')).not.toContainText('Unlinked');
	});

	test('a session with a linked PR has the tab off a forge, and keeps one it cannot read', async ({
		page,
	}) => {
		const mr = 'https://gitlab.corp.example/team/svc/-/merge_requests/7';
		const message = 'glab is not signed in to gitlab.corp.example.';
		await installMockBridge(page, {
			...fixtureWithChanges(),
			pullRequestLinks: {
				[SESSION_ID]: [{ url: mr, source: 'transcript', linkedAt: 1, state: 'signedOut', message }],
			},
		});
		await openPanel(page, SESSION);
		// Drawn as the forge of its first one, with nothing to say in a dot.
		const tab = page.getByRole('tab', { name: 'Merge requests' });
		await expect(tab.getByTestId('pr-dot')).toHaveCount(0);
		await tab.click();
		const card = page.getByTestId('pr-7');
		await expect(card).toContainText('team/svc!7');
		await expect(card).toContainText(message);
		await expect(card.getByRole('button', { name: 'Open in browser' })).toBeVisible();

		// It was the tab's only reason to be there, and so is taking it back.
		await card.getByRole('button', { name: 'Unlink team/svc!7' }).click();
		await expect(card).toHaveCount(0);
		await expect(tab).toHaveAttribute('aria-selected', 'true');
		const undo = page.getByRole('button', { name: 'Undo, link team/svc!7 again' });
		await undo.click();
		await expect(card).toContainText('Linked from the transcript');
		await expect(undo).toHaveCount(0);
		await card.getByRole('button', { name: 'Unlink team/svc!7' }).click();
		await expect(undo).toBeVisible();

		// A project page has no session, so nothing linked and no tab either.
		await page.goto(PROJECT);
		await expect(page.getByRole('tablist', { name: 'Panel' }).getByRole('tab')).toHaveCount(3);
	});

	test('a slow forge holds up neither an unlink nor the focus', async ({ page }) => {
		await installMockBridge(page, {
			...withPullRequests(NONE_ON_BRANCH),
			forgePullRequests: [RETRY, WEB],
			forgeDelayMs: 3_000,
			pullRequestLinks: {
				[SESSION_ID]: [
					{ url: RETRY.url, source: 'agent', linkedAt: 2 },
					{ url: WEB.url, source: 'agent', linkedAt: 1 },
				],
			},
		});
		await openPanel(page, SESSION);
		await page.getByRole('tab', { name: 'Pull requests' }).click();
		const cards = page.getByTestId('pr-list').locator('> li');
		await expect(cards).toHaveCount(2);
		// Before the forge has answered about the one that stays.
		await page.getByRole('button', { name: 'Unlink #42' }).click();
		await expect(cards).toHaveCount(1, { timeout: 1_000 });
		await page.getByRole('button', { name: 'Unlink acme/web#9' }).click();

		// Someone who has gone on to something else by the time it is linked stays there.
		const field = page.getByTestId('pr-link');
		await field.fill(RETRY.url);
		await field.press('Enter');
		const elsewhere = page.getByTestId('open-settings');
		await elsewhere.focus();
		await expect(page.getByTestId('pr-42')).toBeVisible({ timeout: 10_000 });
		await expect(field).toHaveCount(0);
		await expect(elsewhere).toBeFocused();
	});

	test('the switch in Settings hides the linked ones too', async ({ page }) => {
		await installMockBridge(page, {
			...withPullRequests(NONE_ON_BRANCH),
			forgePullRequests: [RETRY],
			pullRequestLinks: { [SESSION_ID]: [{ url: RETRY.url, source: 'agent', linkedAt: 1 }] },
		});
		await openPanel(page, SESSION);
		const tabs = page.getByRole('tablist', { name: 'Panel' }).getByRole('tab');
		await expect(tabs).toHaveCount(4);
		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-integrations').click();
		await page.getByTestId('settings-show-prs').click();
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(tabs).toHaveCount(3);
	});

	test('a PR the session just opened shows without a poll', async ({ page }) => {
		await installMockBridge(page, {
			...withPullRequests(NONE_ON_BRANCH),
			forgePullRequests: [RETRY],
		});
		await openPanel(page, SESSION);
		await page.getByRole('tab', { name: 'Pull requests' }).click();
		await expect(page.getByTestId('pr-link')).toBeVisible();
		await page.evaluate(
			({ sessionId, projectId, url }) => {
				const fixture = window.__FACTORAI_TEST__;
				if (fixture) {
					fixture.pullRequestLinks = {
						[sessionId]: [{ url, source: 'transcript', linkedAt: 1 }],
					};
				}
				window.__FACTORAI_EMIT__?.('sessions:changed', {
					projectId,
					sessionIds: [sessionId],
					issues: false,
					pullRequests: true,
				});
			},
			{ sessionId: SESSION_ID, projectId: FOO_ID, url: RETRY.url },
		);
		await expect(page.getByTestId('pr-42')).toContainText('Linked from the transcript');
	});
});

/** #256 on #248 on #238 on `trunk`, as the forge has them. */
const BOTTOM = pr({ number: 238, title: 'Move the footer', headRef: 'feat/footer' });
const MIDDLE = pr({
	number: 248,
	title: 'Show usage per agent',
	headRef: 'feat/usage',
	baseRef: 'feat/footer',
	rollup: 'success',
});
const TOP = pr({
	number: 256,
	title: 'Keep the history of usage',
	headRef: 'feat/history',
	baseRef: 'feat/usage',
	rollup: 'failure',
});
const STACK = {
	forgePullRequests: [BOTTOM, MIDDLE, TOP],
	forgeStacks: [[TOP.url, MIDDLE.url, BOTTOM.url]],
};
const linkedByAgent = (...prs: PullRequest[]) => ({
	[SESSION_ID]: prs.map(({ url }, i) => ({ url, source: 'agent' as const, linkedAt: i })),
});

test.describe('stacks of pull requests', () => {
	test('@smoke a stack is one tree, and one click links the rest of it', async ({ page }) => {
		await installMockBridge(page, {
			...withPullRequests(NONE_ON_BRANCH),
			...STACK,
			pullRequestLinks: linkedByAgent(MIDDLE),
		});
		await openPanel(page, SESSION);
		const tab = page.getByRole('tab', { name: 'Pull requests' });
		// #256 failed, and it is not this session's.
		await expect(tab.getByTestId('pr-dot')).toHaveAttribute('data-mark', 'success');
		await tab.click();

		await expect(page.getByTestId('pr-list').locator('> li')).toHaveCount(1);
		const stack = page.getByTestId('pr-stack');
		const header = stack.getByRole('button', { name: /Stack of 3/ });
		await expect(header).toContainText('1 linked');
		await expect(header).toContainText('trunk');
		const rows = stack.getByRole('list', { name: 'Pull requests of the stack' }).locator('> li');
		await expect(rows).toHaveCount(3);
		await expect(rows.nth(0)).toContainText('#256');
		await expect(rows.nth(1)).toContainText('#248');
		await expect(rows.nth(2)).toContainText('#238');

		// The linked one is marked and expanded, and names its own branch only.
		const [top, middle, bottom] = [256, 248, 238].map((n) => page.getByTestId(`pr-${n}`));
		if (!top || !middle || !bottom) throw new Error('three rows');
		const marks = stack.getByRole('img', { name: 'Linked to this session' });
		await expect(marks).toHaveCount(1);
		await expect(middle.getByRole('img', { name: 'Linked to this session' })).toBeVisible();
		await expect(middle.getByText('feat/usage', { exact: true })).toBeVisible();
		await expect(top.getByTestId('pr-dot')).toHaveAttribute('data-mark', 'failure');

		await top.getByRole('button', { name: /#256/ }).click();
		await expect(top).toContainText('Not linked to this session');
		await top.getByRole('button', { name: 'Link #256 to this session' }).click();
		await expect(top).toContainText('Linked by hand');
		await expect(header).toContainText('2 linked');
		await expect(tab.getByTestId('pr-dot')).toHaveAttribute('data-mark', 'failure');
		// What was open stays open, and the focus is not lost with the button.
		await expect(middle.getByText('Linked by the agent')).toBeVisible();
		await expect(page.getByTestId('pr-view')).toBeFocused();

		// With all of them linked there is nothing to tell apart.
		await bottom.getByRole('button', { name: /#238/ }).click();
		await bottom.getByRole('button', { name: 'Link #238 to this session' }).click();
		await expect(bottom).toContainText('Linked by hand');
		await expect(header).not.toContainText('linked');
		await expect(marks).toHaveCount(0);
	});

	test('@smoke a folded stack has one dot per PR', async ({ page }) => {
		await installMockBridge(page, {
			...withPullRequests({ ...NONE_ON_BRANCH, pullRequests: [TOP] }),
			...STACK,
			forgePullRequests: [{ ...BOTTOM, state: 'merged' }, MIDDLE, TOP],
		});
		// A project page has no session, so there is nothing to link to.
		await openPanel(page);
		await page.getByRole('tab', { name: 'Pull requests' }).click();
		const stack = page.getByTestId('pr-stack');
		await expect(page.getByTestId('pr-256')).toContainText('feat/history');
		const bottom = page.getByTestId('pr-238');
		await bottom.getByRole('button', { name: /#238/ }).click();
		await expect(bottom.getByRole('button', { name: 'Open in browser' })).toBeVisible();
		await expect(stack).not.toContainText('linked to this session');

		const header = stack.getByRole('button', { name: /Stack of 3/ });
		await header.click();
		await expect(header).toHaveAttribute('aria-expanded', 'false');
		await expect(page.getByTestId('pr-256')).toBeHidden();
		const dots = header.getByTestId('pr-dot');
		await expect(dots).toHaveCount(3);
		await expect(dots.nth(0)).toHaveAccessibleName('#256 · A check failed');
		await expect(dots.nth(1)).toHaveAccessibleName('#248 · Checks passed');
		await expect(dots.nth(2)).toHaveAccessibleName('#238 · Merged');
	});

	test('linked PRs that sit on each other are a stack without the forge', async ({ page }) => {
		const earlier = new Date(Date.now() - 9 * 3_600_000).toISOString();
		const fork = pr({
			number: 257,
			title: 'Export usage',
			headRef: 'feat/export',
			baseRef: 'feat/usage',
			updatedAt: earlier,
		});
		const alone = { ...RETRY, updatedAt: new Date().toISOString() };
		await installMockBridge(page, {
			...withPullRequests(NONE_ON_BRANCH),
			forgePullRequests: [MIDDLE, TOP, fork, alone],
			pullRequestLinks: linkedByAgent(MIDDLE, TOP, fork, alone),
		});
		await openPanel(page, SESSION);
		await page.getByRole('tab', { name: 'Pull requests' }).click();
		// The first in the list is a PR of its own, so the stack is folded.
		const list = page.getByTestId('pr-list').locator('> li');
		await expect(list).toHaveCount(2);
		await expect(list.nth(0)).toContainText(RETRY.title);
		const header = page.getByRole('button', { name: /Stack of 3/ });
		await expect(header).toHaveAttribute('aria-expanded', 'false');
		await header.click();
		// #238 is not known here, so the stack says which branch it sits on.
		await expect(header).toContainText('feat/footer');
		const row = page.getByTestId('pr-257');
		await row.getByRole('button', { name: /#257/ }).click();
		await expect(row).toContainText('#248 ← feat/export');
	});

	test('a link the forge refuses says why on the row', async ({ page }) => {
		await installMockBridge(page, {
			...withPullRequests(NONE_ON_BRANCH),
			...STACK,
			pullRequestLinks: linkedByAgent(MIDDLE),
		});
		await openPanel(page, SESSION);
		await page.getByRole('tab', { name: 'Pull requests' }).click();
		const top = page.getByTestId('pr-256');
		await top.getByRole('button', { name: /#256/ }).click();
		// It is gone by the time the human clicks.
		await page.evaluate(() => {
			const fixture = window.__FACTORAI_TEST__;
			if (fixture) fixture.forgePullRequests = [];
		});
		await top.getByRole('button', { name: 'Link #256 to this session' }).click();
		await expect(top.getByRole('status')).toHaveText(/can see no pull request/);
	});
});
