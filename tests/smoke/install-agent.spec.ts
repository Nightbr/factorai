import { expect, type Page, test } from '@playwright/test';
import { installMockBridge, type TestFixture } from './fixtures';

/**
 * Installing an agent that is not found (specs/05-features.md F30 § "Installing
 * an agent", ADR-0127): two doors, one dialog, from the command to the answer.
 *
 * The mock starts nothing. Each test says what the installer printed and how it
 * ended, with the two events Rust sends for any PTY.
 */
const CODEX = 'curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh';
const claude = { installed: true, binaryPath: '/usr/bin/claude', version: '2.1.4' };
const id = 'mock-installer-id';

async function emit(page: Page, event: string, payload: unknown) {
	await page.evaluate(([e, p]) => window.__FACTORAI_EMIT__?.(e as string, p), [event, payload]);
}

/** The installer prints `text`, then ends. */
async function ends(page: Page, text: string, exit: { code: number | null; killed?: boolean }) {
	await emit(page, 'terminal:data', { id, bytesB64: Buffer.from(text).toString('base64') });
	await emit(page, 'terminal:exit', { id, killed: false, ...exit });
}

/** What the next probe finds, as if the installer had put it there. */
async function putCodexOnDisk(page: Page) {
	await page.evaluate(() => {
		const fx = window.__FACTORAI_TEST__;
		if (fx)
			fx.codexCli = { installed: true, binaryPath: '/h/.local/bin/codex', version: '0.160.0' };
	});
}

async function calls(page: Page, name: string) {
	const all = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
	return all.filter((c) => c.name === name);
}

/** Settings → Agents with Claude found and Codex not, and its dialog open. */
async function openFromSettings(page: Page, fixture: TestFixture = {}) {
	await installMockBridge(page, { claudeCli: claude, ...fixture });
	await page.goto('/#/?settings=agents');
	await page.getByRole('button', { name: 'Install Codex' }).click();
	return page.getByTestId('install-agent');
}

async function start(page: Page, fixture: TestFixture = {}) {
	const dialog = await openFromSettings(page, fixture);
	await dialog.getByRole('button', { name: 'Install', exact: true }).click();
	await expect.poll(() => calls(page, 'install_agent')).toHaveLength(1);
	return dialog;
}

test.describe('installing an agent', () => {
	test('@smoke nothing runs before the command is confirmed', async ({ page }) => {
		const dialog = await openFromSettings(page);
		await expect(dialog.getByRole('heading', { name: 'Install Codex?' })).toBeVisible();
		await expect(dialog).toContainText('chatgpt.com');
		await expect(dialog.getByTestId('install-agent-command')).toHaveText(CODEX);

		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toHaveCount(0);
		expect(await calls(page, 'install_agent')).toHaveLength(0);
		// The dialog was over Settings, and Settings is still there.
		await expect(page.getByTestId('settings-modal')).toBeVisible();
	});

	test('@smoke only an agent that is not found can be installed', async ({ page }) => {
		await installMockBridge(page, { claudeCli: claude });
		await page.goto('/#/?settings=agents');
		await expect(page.getByTestId('settings-agent-codex-badge')).toHaveText('Not detected');
		await expect(page.getByRole('button', { name: 'Install Codex' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Install Claude Code' })).toHaveCount(0);
	});

	test('@smoke the output streams, and the agent is there without a restart', async ({ page }) => {
		const dialog = await start(page);
		await emit(page, 'terminal:data', {
			id,
			bytesB64: Buffer.from('==> Downloading Codex').toString('base64'),
		});
		await expect(dialog.getByTestId('install-agent-output')).toContainText('Downloading Codex');

		await putCodexOnDisk(page);
		await ends(page, '\r\n==> Done', { code: 0 });
		await expect(dialog.getByRole('heading', { name: 'Codex is installed' })).toBeVisible();
		await expect(dialog).toContainText('codex 0.160.0');

		await dialog.getByRole('button', { name: 'Done' }).click();
		await expect(page.getByTestId('settings-agent-codex-badge')).toHaveText('Active');
		await expect(page.getByRole('button', { name: 'Install Codex' })).toHaveCount(0);
	});

	test('@smoke a run cannot be dismissed, and Cancel stops it', async ({ page }) => {
		const dialog = await start(page);
		await page.keyboard.press('Escape');
		await page.mouse.click(5, 5);
		await expect(dialog.getByRole('heading', { name: 'Installing Codex…' })).toBeVisible();

		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog.getByRole('button', { name: 'Cancelling…' })).toBeDisabled();
		expect((await calls(page, 'terminal_kill'))[0]?.args).toEqual({ id });
		await emit(page, 'terminal:exit', { id, code: null, killed: true });
		await expect(dialog.getByRole('heading', { name: 'Installation cancelled' })).toBeVisible();

		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
	});

	test('@smoke a failure keeps its output and the command, and can be retried', async ({
		page,
	}) => {
		const dialog = await start(page);
		await ends(page, 'curl: (6) Could not resolve host: chatgpt.com', { code: 6 });
		await expect(dialog.getByRole('heading', { name: 'Codex was not installed' })).toBeVisible();
		await expect(dialog.getByTestId('install-agent-output')).toContainText('Could not resolve');
		await expect(dialog.getByTestId('install-agent-command')).toHaveText(CODEX);
		await expect(dialog.getByRole('button', { name: 'Copy the command' })).toBeVisible();

		await dialog.getByRole('button', { name: 'Try again' }).click();
		await expect.poll(() => calls(page, 'install_agent')).toHaveLength(2);
		await expect(dialog.getByTestId('install-agent-output')).not.toContainText('Could not resolve');
		await putCodexOnDisk(page);
		await ends(page, 'Done', { code: 0 });
		await expect(dialog.getByRole('heading', { name: 'Codex is installed' })).toBeVisible();
	});

	test('@smoke an installer that cannot start says so', async ({ page }) => {
		const dialog = await start(page, { installFails: { kind: 'Process', message: 'no bash' } });
		await expect(dialog.getByRole('heading', { name: 'Codex was not installed' })).toBeVisible();
		await expect(dialog.getByTestId('install-agent-output')).toContainText('no bash');
	});

	test('@smoke a clean finish without the agent points at the path', async ({ page }) => {
		const dialog = await start(page);
		await ends(page, 'Done', { code: 0 });
		await expect(dialog.getByRole('heading', { name: 'Codex was not found' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Set its path' }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page).toHaveURL(/settings=agents/);
		await expect(page.getByTestId('settings-agent-codex-badge')).toHaveText('Not detected');
	});

	test('@smoke an override rules an install out until it is cleared', async ({ page }) => {
		await installMockBridge(page, {
			claudeCli: claude,
			settings: { codexBinaryPath: '/nowhere/codex' },
		});
		await page.goto('/#/?settings=agents');
		const card = page.getByTestId('settings-agent-codex');
		await expect(card).toContainText('Clear it and save to install Codex from here.');
		await expect(page.getByRole('button', { name: 'Install Codex' })).toHaveCount(0);

		await page.getByTestId('settings-codex-binary').fill('');
		await page.getByTestId('settings-save').click();
		await page.goto('/#/?settings=agents');
		await expect(page.getByRole('button', { name: 'Install Codex' })).toBeVisible();
	});

	test('@smoke the first-run hero installs either agent', async ({ page }) => {
		await installMockBridge(page, { projects: [], sidebar: [] });
		await page.goto('/');
		const hint = page.getByTestId('first-run-no-agent');
		await expect(hint.getByRole('button', { name: 'Install Codex' })).toBeVisible();
		await hint.getByRole('button', { name: 'Install Claude Code' }).click();
		const dialog = page.getByTestId('install-agent');
		await expect(dialog.getByTestId('install-agent-command')).toHaveText(
			'curl -fsSL https://claude.ai/install.sh | bash',
		);
		await dialog.getByRole('button', { name: 'Install', exact: true }).click();
		await expect.poll(() => calls(page, 'install_agent')).toHaveLength(1);
		await page.evaluate((found) => {
			if (window.__FACTORAI_TEST__) window.__FACTORAI_TEST__.claudeCli = found;
		}, claude);
		await ends(page, 'Done', { code: 0 });
		await dialog.getByRole('button', { name: 'Done' }).click();
		await expect(hint).toHaveCount(0);
	});

	test('@smoke a WSL window offers no install', async ({ page }) => {
		await page.addInitScript(() => Object.assign(window, { __FACTORAI_DISTRO__: 'Debian' }));
		await installMockBridge(page, { projects: [], sidebar: [] });
		await page.goto('/');
		const hint = page.getByTestId('first-run-no-agent');
		await expect(hint).toContainText('Install Claude Code or Codex, or set its path in');
		await expect(hint.getByRole('button')).toHaveText(['Settings → Agents']);
		await hint.getByRole('button').click();
		await expect(page.getByTestId('settings-agent-codex-badge')).toHaveText('Not detected');
		await expect(page.getByRole('button', { name: 'Install Codex' })).toHaveCount(0);
		expect(await calls(page, 'agent_installer')).toHaveLength(0);
	});

	/** A reload throws the dialog away and leaves the installer running. */
	test('@smoke a reload finds a running installer again', async ({ page }) => {
		await installMockBridge(page, {
			claudeCli: claude,
			liveTerminals: [
				{
					id,
					sessionId: null,
					projectId: '',
					status: 'working',
					attention: null,
					signal: null,
					promptReady: false,
					lastActivity: 0,
					kind: 'installer',
					clientKey: 'install:codex',
					cwd: '/h',
					agent: null,
					modes: [],
				},
			],
		});
		await page.goto('/');
		const dialog = page.getByTestId('install-agent');
		await expect(dialog.getByRole('heading', { name: 'Installing Codex…' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect.poll(() => calls(page, 'terminal_kill')).toHaveLength(1);
		expect(await calls(page, 'install_agent')).toHaveLength(0);
		await emit(page, 'terminal:exit', { id, code: null, killed: true });
		await expect(dialog.getByRole('heading', { name: 'Installation cancelled' })).toBeVisible();
	});
});
