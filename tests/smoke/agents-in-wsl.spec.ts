import { expect, type Page, test } from '@playwright/test';
import {
	fixtureOneProjectOneSession,
	installMockBridge,
	openPanelFooter,
	type TestFixture,
} from './fixtures';

/**
 * The agents of a distribution, from its own window (specs/05-features.md F30,
 * ADR-0098): installed, checked and updated in it, and said to be.
 *
 * With WebView2's user agent, as the real window has: it is Windows to every test
 * for the platform, and its agents are not.
 */
test.use({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' });

const CLAUDE = { installed: true, binaryPath: '/home/sam/.local/bin/claude', version: '2.1.0' };
const claudeUpdate = {
	owner: 'native',
	command: 'claude update',
	state: 'available',
	latest: '2.3.0',
	updater: 'ready',
} as const;

/** The window of Debian, with a project open unless it says otherwise. */
async function open(page: Page, path: string, over: TestFixture) {
	await page.addInitScript(() => Object.assign(window, { __FACTORAI_DISTRO__: 'Debian' }));
	await installMockBridge(page, { ...fixtureOneProjectOneSession(), ...over });
	await page.goto(path);
}

async function calls(page: Page, name: string) {
	const all = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
	return all.filter((c) => c.name === name);
}

async function emit(page: Page, event: string, payload: unknown) {
	await page.evaluate(([e, p]) => window.__FACTORAI_EMIT__?.(e as string, p), [event, payload]);
}

/** The installer or the updater ends. */
async function ends(page: Page, exit: { code: number | null; killed: boolean }) {
	await emit(page, 'terminal:exit', { id: 'mock-installer-id', ...exit });
}

/** What the distribution answers once Claude Code has its newer version. */
async function claudeIsUpdated(page: Page) {
	await page.evaluate(
		([cli, check]) => {
			const fx = window.__FACTORAI_TEST__;
			if (fx) Object.assign(fx, { claudeCli: cli, agentUpdates: { claude: check } });
		},
		[
			{ ...CLAUDE, version: '2.3.0' },
			{ ...claudeUpdate, state: 'current', latest: null },
		],
	);
}

test.describe('agents in a WSL window', () => {
	test('@smoke an agent is installed in the distribution', async ({ page }) => {
		await open(page, '/', { projects: [], sidebar: [] });
		const hint = page.getByTestId('first-run-no-agent');
		await expect(hint).toContainText('No agent found. Install one');
		await hint.getByRole('button', { name: 'Install Codex' }).click();

		const dialog = page.getByTestId('install-agent');
		await expect(dialog).toContainText('from chatgpt.com and runs it in Debian.');
		await expect(dialog).toContainText("change your shell's startup files");
		await expect(dialog).not.toContainText('this computer');
		await dialog.getByRole('button', { name: 'Install', exact: true }).click();
		await expect.poll(() => calls(page, 'install_agent')).toHaveLength(1);
		await expect(dialog).toContainText('Closing this window also stops it.');
		await ends(page, { code: null, killed: true });
		await expect(dialog).toContainText('Part of Codex can already be in Debian.');
	});

	test('@smoke a newer agent is the only thing the footer has to say', async ({ page }) => {
		await open(page, '/', {
			claudeCli: CLAUDE,
			updateReady: '0.62.0',
			agentUpdates: { claude: { ...claudeUpdate, state: 'current', latest: null } },
		});
		await openPanelFooter(page);
		await expect.poll(() => calls(page, 'check_agent_update')).not.toHaveLength(0);
		await expect(page.getByTestId('update-check')).toHaveCount(0);
		await expect(page.getByTestId('update-badge')).toHaveCount(0);
		await expect(page.getByTestId('update-list-trigger')).toHaveCount(0);
	});

	test('@smoke a newer agent is updated in the distribution', async ({ page }) => {
		await open(page, '/', { claudeCli: CLAUDE, agentUpdates: { claude: claudeUpdate } });
		await openPanelFooter(page);
		const badge = page.getByTestId('update-list-trigger');
		await expect(badge).toHaveText('Agent update');
		await badge.click();
		const list = page.getByTestId('update-list');
		await expect(list.getByRole('listitem')).toHaveCount(1);
		const before = (await calls(page, 'check_agent_update')).length;
		await list.getByRole('button', { name: 'Check again' }).click();
		await expect
			.poll(async () => (await calls(page, 'check_agent_update')).length)
			.toBeGreaterThan(before);

		await list.getByRole('button', { name: 'View Claude Code' }).click();
		const card = page.getByTestId('settings-agent-claude');
		await card.getByRole('button', { name: 'Update Claude Code' }).click();
		await expect.poll(() => calls(page, 'update_agent')).toHaveLength(1);
		await claudeIsUpdated(page);
		await ends(page, { code: 0, killed: false });
		const dialog = page.getByTestId('install-agent');
		await expect(dialog).toContainText('Version 2.3.0 is installed.');
		await dialog.getByRole('button', { name: 'Done' }).click();
		await page.keyboard.press('Escape');
		await expect(badge).toHaveCount(0);
	});

	/** Claude Code updates itself in the background. */
	test('@smoke an open list that empties does not offer to check for factorai', async ({
		page,
	}) => {
		await open(page, '/', { claudeCli: CLAUDE, agentUpdates: { claude: claudeUpdate } });
		await openPanelFooter(page);
		const badge = page.getByTestId('update-list-trigger');
		await expect(badge).toHaveText('Agent update');
		await claudeIsUpdated(page);
		await badge.click();
		await expect(page.getByTestId('update-list')).toContainText('Nothing to update.');
		await expect(badge).toHaveText('Agent update');
		await page.keyboard.press('Escape');
		await expect(badge).toHaveCount(0);
	});

	/** The backend ends its runs with the connection, and cannot say so any more. */
	test('@smoke a run ends with the connection, and leaves the way to it', async ({ page }) => {
		await open(page, '/#/?settings=agents', { claudeCli: CLAUDE });
		await page.getByRole('button', { name: 'Install Codex' }).click();
		const dialog = page.getByTestId('install-agent');
		await dialog.getByRole('button', { name: 'Install', exact: true }).click();
		await expect.poll(() => calls(page, 'install_agent')).toHaveLength(1);
		await emit(page, 'host:disconnected', 'WSL stopped.');
		await expect(dialog.getByRole('heading')).toHaveText('Codex was not installed');
		await dialog.getByRole('button', { name: 'Close' }).click();
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: 'Reconnect' }).click();
		await expect(page.getByRole('dialog')).toContainText('Reconnect to Debian?');
	});
});
