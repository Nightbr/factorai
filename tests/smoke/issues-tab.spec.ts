import { type Page, expect, test } from '@playwright/test';
import {
	FOO_ID,
	ZULU_ID,
	fixtureWithChanges,
	installMockBridge,
	type TestFixture,
	zuluProject,
} from './fixtures';

type Issue = Required<TestFixture>['issues'][number];

/**
 * The panel's Issues tab (specs/05-features.md F34).
 *
 * The mock bridge answers from the fixture; what Linear returns and how a link
 * is kept is tested in Rust against a stub. What is here is what only the panel
 * decides: whether there is a tab, what the field offers, which card opens, what
 * is typed into the session, and the ways out of a tracker that cannot answer.
 */

const SESSION_ID = 'session-uuid-001';
const PROJECT = `/#/projects/${FOO_ID}`;
const SESSION = `${PROJECT}/sessions/${SESSION_ID}`;

function issue(key: string, title: string, overrides: Partial<Issue> = {}): Issue {
	return {
		tracker: 'linear',
		workspaceId: 'w-acme',
		id: `id-${key}`,
		key,
		title,
		url: `https://linear.app/acme/issue/${key}/x`,
		stateName: 'Todo',
		stateKind: 'unstarted',
		priority: null,
		labels: [],
		assignee: null,
		assignedToMe: false,
		excerpt: '',
		fetchedAt: Date.now() - 12 * 60_000,
		missing: false,
		...overrides,
	};
}

const RETRIES = issue('BIL-142', 'Retries are doubling invoices', {
	stateName: 'In Progress',
	stateKind: 'started',
	priority: 'High',
	assignee: 'ada',
	assignedToMe: true,
	excerpt: 'A webhook delivery that is retried writes a second invoice.',
});
const QUEUE = issue('BIL-96', 'Retry queue has no dead letter', {
	stateName: 'Done',
	stateKind: 'completed',
});
const FLAKY = issue('BIL-147', 'Checkout times out on CI', { assignedToMe: true });

function connected(extra: Partial<TestFixture> = {}): TestFixture {
	return {
		...fixtureWithChanges(),
		linearStatus: {
			state: 'connected',
			workspaceName: 'Acme',
			workspaceKey: 'acme',
			userName: 'Ada Lovelace',
			storage: 'keychain',
			message: null,
		},
		issues: [RETRIES, QUEUE, FLAKY],
		...extra,
	};
}

const GH_93 = issue('octo/billing#93', 'Retries are doubling invoices', {
	tracker: 'github',
	workspaceId: 'github.com',
	url: 'https://github.com/octo/billing/issues/93',
	stateName: 'Open',
	labels: ['bug', 'billing'],
	assignee: 'ada',
	assignedToMe: true,
});
const GH_OTHER = issue('octo/ledger#7', 'Rounding is off by a cent', {
	tracker: 'github',
	workspaceId: 'github.com',
	url: 'https://github.com/octo/ledger/issues/7',
	stateName: 'Closed',
	stateKind: 'completed',
});

/** Foo is on GitHub and zulu is not, and GitHub is the app's default. */
function onGitHub(extra: Partial<TestFixture> = {}): TestFixture {
	const base = fixtureWithChanges();
	return {
		...base,
		projects: [...(base.projects ?? []), zuluProject()],
		settings: { issuesDefaultTracker: 'github' },
		repositories: { [FOO_ID]: { tracker: 'github', path: 'octo/billing' } },
		issues: [GH_93, GH_OTHER, RETRIES],
		...extra,
	};
}

async function openIssues(page: Page, at = SESSION) {
	await page.goto(at);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByRole('tab', { name: 'Issues' }).click();
	await expect(page.getByTestId('issues-view')).toBeVisible();
}

test.describe('issues tab', () => {
	test('@smoke finds an issue, links it from the keyboard, and unlinks it', async ({ page }) => {
		await installMockBridge(page, connected());
		await openIssues(page);
		await expect(page.getByTestId('issues-view')).toContainText(
			'No issue is linked to this session.',
		);

		const field = page.getByRole('combobox', { name: 'Link an issue' });
		await field.click();
		await expect(page.getByTestId('issue-results').getByRole('option')).toHaveText([
			/BIL-142/,
			/BIL-147/,
		]);
		await field.fill('retr');
		await expect(page.getByText('Results')).toBeVisible();
		await expect(page.getByTestId('issue-results').getByRole('option')).toHaveText([
			/BIL-142/,
			/BIL-96/,
		]);
		await field.press('ArrowDown');
		await field.press('Enter');
		await expect(page.getByRole('option', { name: /BIL-96.*linked/ })).toBeVisible();
		// The focus stayed, so a second one is a pasted URL away.
		await field.fill(RETRIES.url);
		await page.getByRole('option', { name: /BIL-142/ }).click();
		await expect(page.getByRole('option', { name: /BIL-142.*linked/ })).toBeVisible();
		await field.press('Escape');
		await expect(field).toHaveValue('');

		// Open ones first, whichever was linked last, and that one unfolded.
		await expect(page.getByTestId('issue-list').getByRole('listitem')).toHaveCount(2);
		const card = page.getByTestId('issue-list').locator('> li').first();
		await expect(card).toContainText('In Progress·High·You');
		await expect(card).toContainText('writes a second invoice');
		await expect(card).toContainText('Linked by hand');
		await expect(
			page
				.getByTestId('issue-BIL-96')
				.getByRole('button', { name: /BIL-96/ })
				.first(),
		).toHaveAttribute('aria-expanded', 'false');

		await card.getByRole('button', { name: 'Unlink BIL-142' }).click();
		await expect(page.getByTestId('issue-BIL-142')).toHaveCount(0);
		// The one that is first now is the one unfolded.
		await expect(
			page
				.getByTestId('issue-BIL-96')
				.getByRole('button', { name: /BIL-96/ })
				.first(),
		).toHaveAttribute('aria-expanded', 'true');
	});

	test('@smoke an issue the session names is linked while the tab is in front', async ({
		page,
	}) => {
		await installMockBridge(page, connected());
		await openIssues(page);
		await expect(page.getByTestId('issues-view')).toContainText('No issue is linked');
		// The indexer read a line of the transcript, and says whether a key is new.
		const indexed = (key: string, source: 'branch' | 'prompt', issues: boolean) =>
			page.evaluate(
				(o) => {
					const fixture = window.__FACTORAI_TEST__;
					if (fixture) fixture.issueKeys = { [o.id]: [{ key: o.key, source: o.source }] };
					window.__FACTORAI_EMIT__?.('sessions:changed', {
						projectId: o.projectId,
						sessionIds: [o.id],
						issues: o.issues,
					});
				},
				{ key, source, issues, id: SESSION_ID, projectId: FOO_ID },
			);
		await indexed('BIL-142', 'branch', true);
		await expect(page.getByTestId('issue-BIL-142')).toContainText('Linked from the branch');
		// `UTF-8` in a branch: Linear has no such issue, and nothing is said.
		await indexed('UTF-8', 'branch', true);
		// Every line of a transcript sends this event. Without a new key it must not
		// reach Linear.
		await indexed('BIL-96', 'prompt', false);
		await page.waitForTimeout(300);
		await expect(page.getByTestId('issue-list').locator('> li')).toHaveCount(1);
		// Behind another window it waits too, and is asked on the way back.
		await page.evaluate(() => window.__FACTORAI_EMIT__?.('tauri://blur', null));
		await indexed('BIL-96', 'prompt', true);
		await page.waitForTimeout(300);
		await expect(page.getByTestId('issue-list').locator('> li')).toHaveCount(1);
		await page.evaluate(() => window.__FACTORAI_EMIT__?.('tauri://focus', null));
		await expect(page.getByTestId('issue-BIL-96')).toBeVisible();
	});

	test('@smoke Add to prompt types one line and does not send it', async ({ page }) => {
		const nasty = { ...RETRIES, title: 'Retries\r\nare doubling\u001b invoices' };
		await installMockBridge(
			page,
			connected({
				terminalSpawnId: 't-1',
				issues: [nasty],
				issueLinks: { [SESSION_ID]: [{ issueId: nasty.id, source: 'branch', linkedAt: 1 }] },
			}),
		);
		await openIssues(page);
		await expect(page.getByTestId('issue-BIL-142')).toContainText('Linked from the branch name');
		await page.getByRole('button', { name: 'Add to prompt' }).click();
		const typed = `BIL-142 Retries are doubling invoices ${RETRIES.url} `;
		const writes = () =>
			page.evaluate(() =>
				(window.__FACTORAI_TEST_CALLS__ ?? [])
					.filter((c) => c.name === 'terminal_write')
					.map((c) => String(c.args?.data))
					.join(''),
			);
		await expect.poll(writes).toContain(typed);
		expect(await writes()).not.toMatch(/[\r\n]/);

		// Its question takes single keys, and the digits of a key would answer it.
		// Claude reports a reason, Codex only a signal.
		const report = (over: { attention?: string; signal?: string }) =>
			page.evaluate(
				(o) =>
					window.__FACTORAI_EMIT__?.('terminal:status', {
						id: 't-1',
						status: 'waiting_input',
						attention: null,
						signal: null,
						lastActivity: Date.now(),
						...o,
					}),
				over,
			);
		const button = page.getByRole('button', { name: 'Add to prompt' });
		for (const over of [{ attention: 'permission' }, { signal: 'action_required' }]) {
			await report(over);
			await expect(button).toBeDisabled();
			await report({});
			await expect(button).toBeEnabled();
		}
		await page.evaluate(() =>
			window.__FACTORAI_EMIT__?.('terminal:exit', { id: 't-1', code: 0, killed: false }),
		);
		await expect(button).toBeDisabled();
	});

	test('@smoke the field says why a search failed, and keeps its text behind another window', async ({
		page,
	}) => {
		await installMockBridge(
			page,
			connected({ issueSearch: { state: 'keyUnavailable', message: 'The keychain is locked.' } }),
		);
		await openIssues(page);
		const field = page.getByRole('combobox', { name: 'Link an issue' });
		await field.fill('retr');
		await expect(page.getByRole('status').filter({ hasText: 'locked' })).toBeVisible();
		// What the browser does when the window loses the focus: the field is told,
		// and is still the active element.
		await field.evaluate((el) => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
		await expect(field).toHaveValue('retr');
		await field.press('Escape');
		await expect(page.getByText('Results')).toHaveCount(0);
		await field.click();
		await expect(page.getByText('Assigned to you')).toBeVisible();
	});

	test('@smoke a project page lists its sessions’ issues, each with its sessions', async ({
		page,
	}) => {
		await installMockBridge(
			page,
			connected({
				issueLinks: { [SESSION_ID]: [{ issueId: RETRIES.id, source: 'prompt', linkedAt: 1 }] },
			}),
		);
		await openIssues(page, PROJECT);
		// Nothing to link to without a session in front.
		await expect(page.getByTestId('issue-search')).toHaveCount(0);
		const card = page.getByTestId('issue-BIL-142');
		await expect(card).toContainText('1 session');
		await expect(card.getByRole('button', { name: 'Add to prompt' })).toHaveCount(0);
		await page.getByTestId('issue-sessions').getByRole('button').click();
		await expect(page).toHaveURL(new RegExp(`/sessions/${SESSION_ID}`));
		await expect(card).toContainText('Linked from your prompt');
	});

	test('@smoke offline it shows the last answer and its age, and with no key the way to one', async ({
		page,
	}) => {
		const links = { [SESSION_ID]: [{ issueId: RETRIES.id, source: 'hand' as const, linkedAt: 1 }] };
		await installMockBridge(
			page,
			connected({
				issueLinks: links,
				issueRefresh: { state: 'unreachable', message: 'Linear did not answer.' },
			}),
		);
		await openIssues(page);
		await expect(page.getByTestId('issues-problem')).toHaveText(
			'Linear did not answer. Showing what it said 12m ago.',
		);
		await expect(page.getByTestId('issue-BIL-142')).toBeVisible();

		// Chosen by hand with nothing connected, so there is a tab and nothing in it.
		await installMockBridge(page, {
			...fixtureWithChanges(),
			settings: { issuesDefaultTracker: 'linear' },
		});
		await page.reload();
		await page.getByRole('tab', { name: 'Issues' }).click();
		await expect(page.getByTestId('issues-not-connected')).toBeVisible();
		await page.getByRole('button', { name: 'Open Settings › Integrations' }).click();
		await expect(page.getByTestId('settings-nav-integrations')).toHaveAttribute(
			'aria-current',
			'page',
		);
	});

	test('@smoke on GitHub a number finds an issue, and its own reads as a number', async ({
		page,
	}) => {
		await installMockBridge(page, onGitHub());
		await openIssues(page);
		const field = page.getByRole('combobox', { name: 'Link an issue' });
		await expect(field).toHaveAttribute('placeholder', 'Link an issue: search, number or URL');
		await field.click();
		await expect(page.getByText('Open issues', { exact: true })).toBeVisible();
		await expect(page.getByTestId('issue-results').getByRole('option')).toHaveText([/^#93/]);
		await field.fill('93');
		await expect(page.getByText('Results')).toBeVisible();
		await field.press('Enter');
		await expect(page.getByRole('option', { name: /^#93 .*linked/ })).toBeVisible();
		// Another repository's, by its URL, says whose it is.
		await field.fill(GH_OTHER.url);
		await page.getByRole('option', { name: /octo\/ledger#7/ }).click();
		await field.press('Escape');

		const card = page.getByTestId('issue-list').locator('> li').first();
		await expect(card.getByRole('button', { name: /^Open #93/ })).toBeVisible();
		await expect(card).toContainText('Open·bug, billing·You');
		await expect(card.getByRole('button', { name: 'Open', exact: true })).toBeEnabled();
		await card.getByRole('button', { name: 'Unlink #93' }).click();
		await expect(page.getByTestId('issue-list').getByRole('listitem')).toHaveCount(1);
	});

	test('@smoke a default of GitHub skips a project hosted elsewhere, and a choice says why', async ({
		page,
	}) => {
		await installMockBridge(
			page,
			onGitHub({
				issueRefresh: { state: 'noRepository', message: 'This project has no remote on GitHub.' },
			}),
		);
		await page.goto(`/#/projects/${ZULU_ID}`);
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		await expect(page.getByRole('tab', { name: 'Files' })).toBeVisible();
		await expect(page.getByRole('tab', { name: 'Issues' })).toHaveCount(0);

		await page.getByTestId(`project-row-${ZULU_ID}`).click({ button: 'right' });
		await page.getByTestId(`project-tracker-${ZULU_ID}`).hover();
		await page.getByTestId(`project-tracker-github-${ZULU_ID}`).click();
		await page.getByRole('tab', { name: 'Issues' }).click();
		await expect(page.getByTestId('issues-problem')).toHaveText(
			'This project has no remote on GitHub.',
		);
		// Settings is no way out of that, and there is nothing to search.
		await expect(page.getByRole('button', { name: /Open Settings/ })).toHaveCount(0);
		await expect(page.getByTestId('issue-search')).toHaveCount(0);
	});

	test('@smoke on GitLab an issue links by number, and Settings can follow the remote', async ({
		page,
	}) => {
		const onGitLab = issue('team/sub/billing#93', 'Retries are doubling invoices', {
			tracker: 'gitlab',
			workspaceId: 'gitlab.com',
			url: 'https://gitlab.com/team/sub/billing/-/work_items/93',
			stateName: 'Open',
		});
		await installMockBridge(
			page,
			onGitHub({
				repositories: {
					[FOO_ID]: { tracker: 'gitlab', path: 'team/sub/billing' },
					[ZULU_ID]: { tracker: 'github', path: 'octo/billing' },
				},
				issues: [onGitLab, GH_93],
			}),
		);
		await page.goto(SESSION);
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		// GitHub is the default, and this project is on GitLab.
		await expect(page.getByRole('tab', { name: 'Issues' })).toHaveCount(0);

		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-integrations').click();
		await page.getByTestId('settings-default-tracker').click();
		await expect(page.getByRole('option')).toHaveText([
			'Linear',
			'GitHub',
			'GitLab',
			'By remote (GitHub or GitLab)',
			'None',
		]);
		await page.getByRole('option', { name: 'By remote' }).click();
		await page.getByTestId('settings-save').click();

		await page.getByRole('tab', { name: 'Issues' }).click();
		const field = page.getByRole('combobox', { name: 'Link an issue' });
		await field.fill('#93');
		await expect(page.getByText('Results')).toBeVisible();
		await field.press('Enter');
		await expect(page.getByRole('option', { name: /^#93 .*linked/ })).toBeVisible();
		await field.press('Escape');
		const card = page.getByTestId('issue-list').locator('> li').first();
		await expect(card.getByRole('button', { name: 'Unlink #93' })).toBeVisible();
		await expect(card.getByRole('button', { name: 'Open', exact: true })).toBeEnabled();

		// The other project's remote is on GitHub, so its issues are there.
		await page.goto(`/#/projects/${ZULU_ID}`);
		await expect(page.getByRole('tab', { name: 'Issues' })).toBeVisible();
		await page.getByTestId(`project-row-${ZULU_ID}`).click({ button: 'right' });
		await page.getByTestId(`project-tracker-${ZULU_ID}`).hover();
		await expect(page.getByTestId(`project-tracker-default-${ZULU_ID}`)).toContainText('By remote');
		await expect(page.getByTestId(`project-tracker-gitlab-${ZULU_ID}`)).toBeVisible();
	});

	test('@smoke a project can choose no tracker, and the app a default', async ({ page }) => {
		await installMockBridge(page, connected());
		await openIssues(page);
		const tabs = page.getByRole('tablist', { name: 'Panel' }).getByRole('tab');
		await expect(tabs).toHaveCount(4);

		const row = page.getByTestId(`project-row-${FOO_ID}`);
		const choose = async (what: string) => {
			await row.click({ button: 'right' });
			await page.getByTestId(`project-tracker-${FOO_ID}`).hover();
			await page.getByTestId(`project-tracker-${what}-${FOO_ID}`).click();
		};
		await choose('none');
		await expect(tabs).toHaveCount(3);
		// The tab that was in front is gone, so Files is, not an empty panel.
		await expect(page.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
		await choose('default');
		await expect(tabs).toHaveCount(4);

		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-integrations').click();
		const select = page.getByTestId('settings-default-tracker');
		await expect(select).toHaveText('Linear');
		await select.click();
		await page.getByRole('option', { name: 'None' }).click();
		await page.getByTestId('settings-save').click();
		await expect(tabs).toHaveCount(3);
	});

	test('@smoke five tabs fit the default panel, and the narrowest drops the name', async ({
		page,
	}) => {
		const base = connected();
		const root = base.projects?.[0]?.realPath ?? '';
		await installMockBridge(page, {
			...base,
			pullRequests: {
				[root]: { status: 'ready', branch: 'main', message: null, pullRequests: [] },
			},
		});
		await openIssues(page);
		const strip = page.getByRole('tablist', { name: 'Panel' });
		const fits = () => strip.evaluate((el) => el.scrollWidth <= el.clientWidth);
		for (const name of ['Files', 'Changes', 'Graph', 'Issues', 'Pull requests']) {
			await page.getByRole('tab', { name }).click();
			expect(await fits(), `${name} at the default width`).toBe(true);
			const drawn = name === 'Pull requests' ? 'PR' : name;
			await expect(page.getByRole('tab', { name }).getByText(drawn, { exact: true })).toBeVisible();
		}
		const handle = page.getByRole('separator', { name: 'Resize file tree' });
		const box = await handle.boundingBox();
		if (!box) throw new Error('no handle');
		await page.mouse.move(box.x + box.width / 2, box.y + 200);
		await page.mouse.down();
		await page.mouse.move(box.x + 200, box.y + 200, { steps: 5 });
		await page.mouse.up();
		for (const name of ['Files', 'Changes', 'Graph', 'Issues', 'Pull requests']) {
			await page.getByRole('tab', { name }).click();
			expect(await fits(), `${name} at the narrowest`).toBe(true);
		}
		await expect(page.getByRole('tab', { name: 'Issues' }).getByText('Issues')).toBeHidden();
	});
});
