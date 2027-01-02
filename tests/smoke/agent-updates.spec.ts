import { expect, type Page, test } from '@playwright/test';
import {
	fixtureOneProjectOneSession,
	installMockBridge,
	openPanelFooter,
	type TestFixture,
} from './fixtures';

/**
 * A newer release of an agent (specs/05-features.md F30, ADR-0128): the list the
 * footer's badge opens, and the card in Settings → Agents.
 */
const CLAUDE = { installed: true, binaryPath: '/home/sam/.local/bin/claude', version: '2.1.0' };
const CODEX = { installed: true, binaryPath: '/opt/homebrew/bin/codex', version: '0.180.0' };

const claudeUpdate = {
	owner: 'native',
	command: 'claude update',
	state: 'available',
	latest: '2.3.0',
} as const;
const codexCurrent = {
	owner: 'homebrew',
	command: 'brew upgrade --cask codex',
	state: 'current',
	latest: null,
} as const;

function fixture(over: Partial<TestFixture> = {}): TestFixture {
	return {
		...fixtureOneProjectOneSession(),
		claudeCli: CLAUDE,
		codexCli: CODEX,
		agentUpdates: { claude: claudeUpdate, codex: codexCurrent },
		...over,
	};
}

/** What the bridge answers from now on. */
function answer(page: Page, over: Partial<TestFixture>) {
	return page.evaluate((next) => {
		const fx = window.__FACTORAI_TEST__;
		if (fx) Object.assign(fx, next);
	}, over);
}

test.describe('agent updates', () => {
	test('@smoke a newer agent is in a list that leads to its card', async ({ page, context }) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await installMockBridge(page, fixture());
		await page.goto('/');
		await openPanelFooter(page);

		const badge = page.getByTestId('update-list-trigger');
		await expect(badge).toHaveText('Agent update');
		await expect(badge).toHaveAttribute('title', 'Claude Code 2.1.0 → 2.3.0');
		await badge.click();

		const list = page.getByTestId('update-list');
		await expect(list.getByRole('listitem')).toHaveCount(1);
		await expect(list.getByTestId('update-row-claude')).toContainText('2.1.0 → 2.3.0');
		await list.getByRole('button', { name: 'View Claude Code' }).click();
		await expect(list).toHaveCount(0);

		// Settings has the keyboard, and not the badge that led there.
		await expect(page.getByTestId('settings-modal').locator(':focus')).toHaveCount(1);
		// Its card is open, and the one with nothing newer is not.
		const card = page.getByTestId('settings-agent-claude');
		await expect(card.getByText('Version 2.3.0 is available')).toBeVisible();
		await expect(card).toContainText("Installed with Claude Code's own installer.");
		await card.getByRole('button', { name: 'Copy the command' }).click();
		await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('claude update');

		const codex = page.getByTestId('settings-agent-codex');
		await expect(codex.getByText('brew upgrade --cask codex')).toBeHidden();
		await page.getByTestId('settings-agent-codex-toggle').click();
		await expect(codex.getByText('brew upgrade --cask codex')).toBeVisible();
		await expect(codex).toContainText('This is the latest version. Installed with Homebrew.');
	});

	test("@smoke factorai's own update is a row beside the agents'", async ({ page }) => {
		await installMockBridge(page, fixture({ updateReady: '0.62.0' }));
		await page.goto('/');
		await openPanelFooter(page);

		const badge = page.getByTestId('update-list-trigger');
		await expect(badge).toHaveText('Update ready');
		await badge.click();
		const row = page.getByTestId('update-row-app');
		await expect(row).toContainText('0.62.0');
		await expect(page.getByTestId('update-row-claude')).toBeVisible();

		await row.getByRole('button', { name: 'Restart' }).click();
		await expect
			.poll(() => page.evaluate(() => window.__FACTORAI_TEST_CALLS__?.map((c) => c.name) ?? []))
			.toContain('relaunch');
	});

	test('@smoke Check again finds what is new, and drops what was installed since', async ({
		page,
	}) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await openPanelFooter(page);
		await page.getByTestId('update-list-trigger').click();
		await expect(page.getByTestId('update-row-codex')).toHaveCount(0);

		await answer(page, {
			agentUpdates: {
				claude: claudeUpdate,
				codex: { ...codexCurrent, state: 'available', latest: '0.181.0' },
			},
		});
		await page.getByTestId('update-check-again').click();
		await expect(page.getByTestId('update-row-codex')).toContainText('0.180.0 → 0.181.0');
		await page.keyboard.press('Escape');

		// Claude Code updates itself. Opening the list looks at what is installed now.
		await answer(page, {
			claudeCli: { ...CLAUDE, version: '2.3.0' },
			agentUpdates: {
				claude: { ...claudeUpdate, state: 'current', latest: null },
				codex: { ...codexCurrent, state: 'available', latest: '0.181.0' },
			},
		});
		await page.getByTestId('update-list-trigger').click();
		await expect(page.getByTestId('update-row-claude')).toHaveCount(0);
		await expect(page.getByTestId('update-row-codex')).toBeVisible();
	});

	test('@smoke the list stays when its last row goes, and does not open by itself', async ({
		page,
	}) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await openPanelFooter(page);
		await expect(page.getByTestId('update-list-trigger')).toHaveText('Agent update');

		const upToDate = { ...claudeUpdate, state: 'current', latest: null } as const;
		await answer(page, {
			claudeCli: { ...CLAUDE, version: '2.3.0' },
			agentUpdates: { claude: upToDate, codex: codexCurrent },
		});
		await page.getByTestId('update-list-trigger').click();
		const list = page.getByTestId('update-list');
		await expect(list).toContainText('Nothing to update.');
		await page.keyboard.press('Escape');
		await expect(list).toHaveCount(0);

		await answer(page, {
			agentUpdates: { claude: { ...claudeUpdate, latest: '2.4.0' }, codex: codexCurrent },
		});
		await page.getByTestId('update-check').click();
		await expect(page.getByTestId('update-list-trigger')).toHaveText('Agent update');
		await expect(list).toHaveCount(0);
	});

	test('@smoke a saved override is checked for an update', async ({ page }) => {
		const path = '/opt/claude/bin/claude';
		await installMockBridge(
			page,
			fixture({
				claudeBinaries: { [path]: '2.2.0' },
				agentUpdates: {
					claude: { ...claudeUpdate, state: 'current', latest: null },
					codex: codexCurrent,
				},
			}),
		);
		await page.goto('/?settings=agents');
		await page.getByTestId('settings-agent-claude-toggle').click();
		const card = page.getByTestId('settings-agent-claude');
		await expect(card).toContainText('This is the latest version.');
		await answer(page, { agentUpdates: { claude: claudeUpdate, codex: codexCurrent } });
		await card.getByRole('textbox').fill(path);
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
		await openPanelFooter(page);
		await expect(page.getByTestId('update-list-trigger')).toHaveAttribute(
			'title',
			'Claude Code 2.2.0 → 2.3.0',
		);
	});

	test('@smoke no answer says nothing, and an unknown install says why', async ({ page }) => {
		await installMockBridge(
			page,
			fixture({
				agentUpdates: {
					claude: { ...claudeUpdate, state: 'unanswered', latest: null },
					codex: { owner: 'unknown', command: null, state: 'unchecked', latest: null },
				},
			}),
		);
		await page.goto('/?settings=agents');
		await page.getByTestId('settings-agent-claude-toggle').click();
		const claude = page.getByTestId('settings-agent-claude');
		await expect(claude.getByText('claude update')).toBeVisible();
		await expect(claude).not.toContainText('latest version');
		await page.getByTestId('settings-agent-codex-toggle').click();
		const codex = page.getByTestId('settings-agent-codex');
		await expect(codex).toContainText('cannot tell what installed this');
		await expect(codex.getByRole('button', { name: 'Copy the command' })).toHaveCount(0);
		await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);

		await page.keyboard.press('Escape');
		await openPanelFooter(page);
		await expect(page.getByTestId('update-check')).toBeVisible();
		await expect(page.getByTestId('update-list-trigger')).toHaveCount(0);
	});

	test('@smoke a WSL window does not check its agents', async ({ page }) => {
		await page.addInitScript(() => Object.assign(window, { __FACTORAI_DISTRO__: 'Debian' }));
		await installMockBridge(page, fixture());
		await page.goto('/?settings=agents');
		await page.getByTestId('settings-agent-claude-toggle').click();
		const card = page.getByTestId('settings-agent-claude');
		await expect(card.getByText(CLAUDE.binaryPath)).toBeVisible();
		await expect(card).not.toContainText('2.3.0');
	});
});
