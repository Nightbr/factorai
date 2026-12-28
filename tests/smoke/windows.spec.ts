import { expect, test, type Page } from '@playwright/test';
import { FOO_ID, fixtureOneProjectOneSession, installMockBridge } from './fixtures';

test.use({
	colorScheme: 'dark',
	userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
});

test.beforeEach(async ({ page }) => {
	// Match the emulated WebView2 user agent even on macOS, where the hotkey
	// library would otherwise resolve Mod to Command (F28).
	await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }));
});

function calls(page: Page, command: string) {
	return page.evaluate(
		(name) => window.__FACTORAI_TEST_CALLS__?.filter((c) => c.name === name),
		command,
	);
}

for (const host of ['Windows', 'WSL']) {
	test(`@smoke Ctrl+, opens settings with CLI paths for ${host}`, async ({ page }) => {
		const windows = host === 'Windows';
		if (!windows) {
			await page.addInitScript(() => Object.assign(window, { __FACTORAI_DISTRO__: 'Debian' }));
		}
		await installMockBridge(page, { projects: [] });
		await page.goto('/');
		await expect(page.getByTestId('open-settings')).toBeVisible();
		await page.keyboard.press('Control+Comma');
		await page.getByTestId('settings-agent-claude-toggle').click();
		await expect(page.getByTestId('settings-claude-binary')).toHaveAttribute(
			'placeholder',
			windows ? 'C:\\Tools\\claude.exe' : '/path/to/claude',
		);
		await page.getByTestId('settings-nav-integrations').click();
		await expect(page.getByTestId('settings-integration-linear')).toContainText(
			windows ? 'Windows Credential Manager' : 'Linux keyring',
		);
		const field = page.getByTestId('settings-gh-binary');
		await expect(field).toHaveAttribute(
			'placeholder',
			windows ? 'C:\\Tools\\gh.exe' : '/path/to/gh',
		);
		const value = windows ? 'C:\\Program Files\\GitHub CLI\\gh.exe' : '/usr/bin/gh';
		await field.fill(value);
		await field.blur();
		await expect(page.getByTestId('settings-integration-github')).toContainText(
			'Found, but it reported no version',
		);
		await page.getByTestId('settings-save').click();
		await expect
			.poll(() => calls(page, 'set_setting'))
			.toContainEqual({
				name: 'set_setting',
				args: { key: 'ghBinaryPath', value },
			});
	});
}

test('@smoke Windows connects and disconnects Linear without a private file', async ({ page }) => {
	await installMockBridge(page, { projects: [] });
	await page.goto('/');
	await page.getByTestId('open-settings').click();
	await page.getByTestId('settings-nav-integrations').click();
	const card = page.getByTestId('settings-integration-linear');
	await expect(card).toContainText('Windows Credential Manager');
	await expect(card).not.toContainText('private file');
	const key = card.getByTestId('settings-linear-key');
	await key.fill('lin_api_made_up');
	await key.press('Enter');
	await expect(card.getByTestId('settings-linear-state')).toHaveText(/^connected$/i);
	await expect(card.getByTestId('settings-linear-unencrypted')).toHaveCount(0);
	await card.getByTestId('settings-linear-disconnect').click();
	await expect(key).toHaveValue('');
});

test('@smoke Windows Ctrl+K offers Ctrl+Q and routes Add a project through WSL confirmation', async ({
	page,
}) => {
	await installMockBridge(page, {
		projects: [],
		folderPick: '\\\\wsl.localhost\\Ubuntu\\home\\sam\\harbor',
	});
	await page.goto('/');
	await expect(page.getByTestId('sidebar-search')).toContainText('Ctrl+K');
	await page.keyboard.press('Control+k');
	const input = page.getByTestId('palette-input');
	await input.fill('quit');
	await expect(page.getByTestId('palette-action-quit')).toContainText('Ctrl+Q');
	await input.fill('add a project');
	await expect(page.getByTestId('palette-action-addProject')).toHaveAttribute(
		'data-selected',
		'true',
	);
	await input.press('Enter');
	await expect(page.getByRole('dialog')).toContainText('/home/sam/harbor');
	expect(await calls(page, 'open_wsl_host')).toEqual([]);
	expect(await calls(page, 'add_project')).toEqual([]);
});

test('@smoke Windows discovers WSL on request and launches only the selected host', async ({
	page,
}) => {
	await installMockBridge(page, {
		projects: [],
		wslHosts: ['Debian', 'Ubuntu-24.04'],
		folderPick: 'C:\\Dev\\harbor',
	});
	await page.goto('/');
	await page.getByTestId('empty-add-project').click();
	await expect(page.getByText('C:\\Dev\\harbor', { exact: true })).toBeVisible();
	await page
		.getByTestId('sidebar')
		.getByRole('link', { name: 'harbor' })
		.click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Reveal in File Explorer' }).click();
	await expect
		.poll(() => calls(page, 'reveal_in_file_manager'))
		.toEqual([{ name: 'reveal_in_file_manager', args: { path: 'C:\\Dev\\harbor' } }]);
	expect(await calls(page, 'list_wsl_hosts')).toEqual([]);
	await page.getByRole('button', { name: 'Windows' }).click();
	const ubuntu = page.getByRole('menuitem', { name: 'Ubuntu-24.04' });
	await expect(ubuntu).toBeVisible();
	expect(await calls(page, 'open_wsl_host')).toEqual([]);
	await ubuntu.press('Enter');
	await expect
		.poll(() => calls(page, 'open_wsl_host'))
		.toEqual([{ name: 'open_wsl_host', args: { distro: 'Ubuntu-24.04', project: null } }]);
});

test('@smoke adding a WSL folder waits for confirmation and never adds a Windows share', async ({
	page,
}) => {
	await installMockBridge(page, {
		projects: [],
		folderPick: '\\\\wsl.localhost\\Ubuntu\\home\\sam\\harbor',
	});
	await page.goto('/');
	await page.getByTestId('empty-add-project').click();
	await expect(page.getByRole('dialog')).toContainText('/home/sam/harbor');
	await page.getByRole('button', { name: 'Cancel' }).click();
	expect(await calls(page, 'open_wsl_host')).toEqual([]);
	await page.getByTestId('empty-add-project').click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await page.getByRole('button', { name: 'Open in WSL' }).click();
	await expect
		.poll(() => calls(page, 'open_wsl_host'))
		.toEqual([{ name: 'open_wsl_host', args: { distro: 'Ubuntu', project: '/home/sam/harbor' } }]);
	expect(await calls(page, 'add_project')).toEqual([]);
});

test('@smoke a distribution opens its project once and waits for explicit reconnect on loss', async ({
	page,
}) => {
	await page.addInitScript(() => {
		Object.assign(window, {
			__FACTORAI_DISTRO__: 'Ubuntu',
			__FACTORAI_PROJECT__: '/home/sam/harbor',
		});
		localStorage.setItem(
			'factorai.sidebar',
			JSON.stringify({ state: { collapsed: true }, version: 2 }),
		);
	});
	await installMockBridge(page, { projects: [] });
	await page.goto('/');
	await expect(page.getByText('WSL · Ubuntu')).toBeVisible();
	await expect(page.getByText('/home/sam/harbor', { exact: true })).toBeVisible();
	expect(await calls(page, 'add_project')).toHaveLength(1);
	await expect(page.getByTestId('sidebar').getByRole('link', { name: 'harbor' })).toBeVisible();
	await page.evaluate(() =>
		window.__FACTORAI_EMIT__?.('host:disconnected', 'The distribution stopped.'),
	);
	await expect(page.getByText('WSL disconnected')).toBeVisible();
	await page.getByRole('button', { name: 'Reconnect' }).click();
	expect(await calls(page, 'reconnect_host')).toEqual([]);
	await page.getByRole('button', { name: 'Reconnect and reload' }).click();
	await expect.poll(() => calls(page, 'reconnect_host')).toHaveLength(1);
	await page.reload();
	await expect(page.getByText('WSL · Ubuntu')).toBeVisible();
	await expect.poll(() => calls(page, 'host_error')).not.toHaveLength(0);
	expect(await calls(page, 'add_project')).toEqual([]);
});

test('@smoke a failed WSL startup shows the connection error without adding a project', async ({
	page,
}) => {
	await page.addInitScript(() => {
		Object.assign(window, {
			__FACTORAI_DISTRO__: 'Debian',
			__FACTORAI_PROJECT__: '/home/sam/code',
		});
	});
	await installMockBridge(page, { projects: [], hostError: 'Could not start Debian.' });
	await page.goto('/');
	await expect(page.getByRole('alert')).toContainText('Could not start Debian.');
	expect(await calls(page, 'add_project')).toEqual([]);
	expect(await calls(page, 'reconnect_host')).toEqual([]);
});

test('@smoke WSL reconnect only acknowledges output for the new window', async ({ page }) => {
	await page.addInitScript(() => Object.assign(window, { __FACTORAI_DISTRO__: 'Debian' }));
	const id = 'wsl-pty';
	const sessionId = 'session-uuid-001';
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		liveTerminals: [
			{
				id,
				sessionId,
				projectId: FOO_ID,
				kind: 'agent',
				agent: 'claude',
				status: 'working',
				clientKey: null,
				attention: null,
				signal: null,
				promptReady: false,
				lastActivity: Date.now(),
				cwd: '/home/alice/code/foo',
				modes: [],
			},
		],
	});
	await page.goto(`/#/projects/${FOO_ID}/sessions/${sessionId}`);
	const screen = page.locator('.xterm:visible .xterm-rows');
	async function epoch() {
		await expect(screen).toBeVisible();
		await expect.poll(() => calls(page, 'terminal_output_resume')).toHaveLength(1);
		return (await calls(page, 'terminal_output_resume'))?.[0].args?.epoch;
	}
	const first = await epoch();
	expect(first).toBeTruthy();
	await page.evaluate(
		({ id, first }) => {
			window.__FACTORAI_EMIT__?.('terminal:data', {
				id,
				epoch: first,
				through: 3,
				bytesB64: btoa('old'),
			});
			window.__FACTORAI_EMIT__?.('host:disconnected', 'WSL stopped.');
		},
		{ id, first },
	);
	await expect(screen).toContainText('old');
	await page.getByRole('button', { name: 'Reconnect' }).click();
	await page.getByRole('button', { name: 'Reconnect and reload' }).click();
	await expect.poll(() => calls(page, 'reconnect_host')).toHaveLength(1);
	expect(await calls(page, 'terminal_output_ack')).toEqual([]);
	await page.reload();
	const next = await epoch();
	expect(next).not.toBe(first);
	await page.evaluate(
		({ id, first, next }) => {
			for (const [source, text] of [
				[first, 'old'],
				[next, 'new'],
			]) {
				window.__FACTORAI_EMIT__?.('terminal:data', {
					id,
					epoch: source,
					through: 3,
					bytesB64: btoa(String(text)),
				});
			}
		},
		{ id, first, next },
	);
	await expect(screen).toContainText('new');
	await expect(screen).not.toContainText('old');
	await expect
		.poll(() => calls(page, 'terminal_output_ack'))
		.toEqual([{ name: 'terminal_output_ack', args: { acks: [{ id, epoch: next, through: 3 }] } }]);
});

test('@smoke the distro picker refuses a drive and accepts its own UNC folder', async ({
	page,
}) => {
	await page.addInitScript(() => Object.assign(window, { __FACTORAI_DISTRO__: 'Debian' }));
	await installMockBridge(page, { projects: [], folderPick: 'C:\\Dev\\repo' });
	await page.goto('/');
	await page.getByTestId('empty-add-project').click();
	await expect(page.getByTestId('add-project-error')).toContainText('Debian');
	expect(await calls(page, 'add_project')).toEqual([]);
	await page.evaluate(() => {
		if (window.__FACTORAI_TEST__)
			window.__FACTORAI_TEST__.folderPick = '\\\\wsl$\\Debian\\home\\sam\\repo';
	});
	await page.getByTestId('empty-add-project').click();
	await expect(page.getByText('/home/sam/repo', { exact: true })).toBeVisible();
	expect(await calls(page, 'add_project')).toEqual([
		{ name: 'add_project', args: { path: '/home/sam/repo' } },
	]);
});

test('@smoke missing WSL session counts still require quit confirmation', async ({ page }) => {
	await page.addInitScript(() => Object.assign(window, { __FACTORAI_DISTRO__: 'Debian' }));
	await installMockBridge(page, { projects: [] });
	await page.goto('/');
	await expect(page.getByTestId('empty-add-project')).toBeVisible();
	const quit = () =>
		page.evaluate(() =>
			window.__FACTORAI_EMIT__?.('app:quit-requested', { liveCount: null, workingCount: null }),
		);
	await quit();
	await expect(page.getByRole('dialog')).toContainText('WSL did not report session status');
	await page.getByRole('button', { name: 'Cancel' }).click();
	expect(await calls(page, 'app_quit_confirmed')).toEqual([]);
	await quit();
	await page.getByRole('button', { name: 'Quit & kill sessions' }).click();
	await expect.poll(() => calls(page, 'app_quit_confirmed')).toHaveLength(1);
});
