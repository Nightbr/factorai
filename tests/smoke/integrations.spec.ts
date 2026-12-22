import { expect, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge } from './fixtures';

/**
 * Settings › Integrations (specs/05-features.md F11, F33, F34; ADR-0082,
 * ADR-0094).
 *
 * The forge test is for the one thing only a browser can see: **Sign in types
 * the command into a footer shell and does not run it.** What `gh auth status`
 * means is Rust's and is tested there against a fake `gh`; the draft diffing
 * of the override is `settingsDraft.test.ts`.
 */
test.describe('integrations', () => {
	test('@smoke a signed-out gh offers a terminal with the sign-in typed, not run', async ({
		page,
	}) => {
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			ghStatus: {
				state: 'signedOut',
				binaryPath: '/usr/bin/gh',
				version: '2.63.0',
				hosts: [{ host: 'github.com', login: 'octo-user', active: true, ok: false }],
			},
			glabStatus: {
				state: 'connected',
				binaryPath: '/usr/bin/glab',
				version: '1.140.0',
				hosts: [{ host: 'gitlab.com', login: 'octo-user', active: true, ok: true }],
			},
		});
		await page.goto('/');
		await page.locator('aside').getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();

		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-integrations').click();
		const modal = page.getByTestId('settings-modal');
		await expect(modal.getByTestId('settings-gh-state')).toHaveText(/not signed in/i);
		await expect(modal.getByTestId('settings-gh-hosts')).toContainText('octo-user');
		// Each service once, folded to its header like an agent's card. GitHub opens
		// by itself because it needs you; a connected glab stays folded.
		const connections = modal.getByTestId('settings-integrations-connections');
		await expect(connections.getByRole('heading', { level: 4 })).toHaveText([
			/^GitHub Pull requests, issues/,
			/^GitLab Merge requests, issues/,
			/^Linear Issues/,
		]);
		await expect(modal.getByTestId('settings-integration-github-toggle')).toHaveAttribute(
			'aria-expanded',
			'true',
		);
		await expect(modal.getByTestId('settings-integration-gitlab-toggle')).toHaveAttribute(
			'aria-expanded',
			'false',
		);
		await expect(modal.getByTestId('settings-glab-state')).toHaveText(/connected/i);

		await modal.getByTestId('settings-gh-sign-in').click();

		// The modal gets out of the way so the shell it opened can take Enter.
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
		await expect(page.getByTestId('shell-pane')).toHaveCount(1);
		// The mock shell prints no prompt, so the text goes in when the wait for
		// one gives up (4s): hence the longer poll.
		await expect
			.poll(
				async () => {
					const calls = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
					return calls
						.filter((c) => c.name === 'terminal_write')
						.map((c) => (c.args as { data: string }).data);
				},
				{ timeout: 10_000 },
			)
			// No newline: Enter is the human's.
			.toContain('gh auth login');
	});

	/**
	 * What only a browser can see of the Linear card (F34, ADR-0094): a refused
	 * key says so and stays in the field to be corrected, an accepted one leaves
	 * the page, and the private-file notice shows. Which state each failure is
	 * belongs to `tests/linear_connection.rs`.
	 */
	test('@smoke Linear takes a key, says where it went, and lets go of it', async ({ page }) => {
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			linearConnect: {
				state: 'keyRejected',
				workspaceName: null,
				workspaceKey: null,
				userName: null,
				storage: null,
				message: 'Linear refused the key',
			},
		});
		await page.goto('/');
		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-integrations').click();
		const modal = page.getByTestId('settings-modal');
		await expect(modal.getByTestId('settings-linear-state')).toHaveText(/not connected/i);
		await expect(modal.getByTestId('settings-linear-connect')).toBeDisabled();

		const key = modal.getByTestId('settings-linear-key');
		await expect(key).toHaveAttribute('type', 'password');
		await key.fill('lin_api_made_up');
		await key.press('Enter');
		await expect(modal.getByTestId('settings-linear-error')).toHaveText('Linear refused the key');
		await expect(key).toHaveValue('lin_api_made_up');

		await page.evaluate(() => {
			const fixture = window.__FACTORAI_TEST__;
			if (!fixture) throw new Error('no fixture');
			fixture.linearConnect = {
				state: 'connected',
				workspaceName: 'Acme',
				workspaceKey: 'acme',
				userName: 'Ada Lovelace',
				storage: 'file',
				message: null,
			};
		});
		await modal.getByTestId('settings-linear-connect').click();
		await expect(modal.getByTestId('settings-linear-state')).toHaveText(/^connected$/i);
		await expect(modal.getByTestId('settings-integration-linear')).toContainText(
			'Acme (linear.app/acme), signed in as Ada Lovelace',
		);
		await expect(modal.getByTestId('settings-linear-unencrypted')).toBeVisible();
		await expect(key).toHaveCount(0);
		// It wrote as it was clicked: nothing is waiting for Save.
		await expect(modal.getByTestId('settings-dirty-integrations')).toHaveCount(0);

		await modal.getByTestId('settings-linear-disconnect').click();
		await expect(modal.getByTestId('settings-linear-state')).toHaveText(/not connected/i);
		await expect(modal.getByTestId('settings-linear-key')).toHaveValue('');
	});

	/** The keychain was locked, a wrong key was tried, then it was unlocked. The
	 *  refusal belongs to the attempt and does not outlive it. */
	test('@smoke Check again finds the keychain unlocked and drops an old refusal', async ({
		page,
	}) => {
		const acme = { workspaceName: 'Acme', workspaceKey: 'acme', userName: 'Ada Lovelace' };
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			linearStatus: {
				...acme,
				state: 'keyUnavailable',
				storage: 'keychain',
				message: 'The keychain refused: it is locked.',
			},
			linearConnect: {
				state: 'keyRejected',
				workspaceName: null,
				workspaceKey: null,
				userName: null,
				storage: null,
				message: 'Linear refused the key',
			},
		});
		await page.goto('/');
		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-integrations').click();
		const modal = page.getByTestId('settings-modal');
		await expect(modal.getByTestId('settings-linear-problem')).toContainText('it is locked');
		await modal.getByTestId('settings-linear-key').fill('lin_api_made_up');
		await modal.getByTestId('settings-linear-connect').click();
		await expect(modal.getByTestId('settings-linear-error')).toHaveText('Linear refused the key');

		await page.evaluate((acme) => {
			const fixture = window.__FACTORAI_TEST__;
			if (!fixture) throw new Error('no fixture');
			fixture.linearStatus = { ...acme, state: 'connected', storage: 'keychain', message: null };
		}, acme);
		await modal
			.getByTestId('settings-integration-linear')
			.getByRole('button', { name: 'Check again' })
			.click();
		await expect(modal.getByTestId('settings-linear-state')).toHaveText(/^connected$/i);
		await expect(modal.getByTestId('settings-linear-error')).toHaveCount(0);
		await expect(modal.getByTestId('settings-linear-problem')).toHaveCount(0);
	});

	test('@smoke one open connected card fits without scrolling in the default window', async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1400, height: 900 });
		const cli = (bin: string, host: string) => ({
			state: 'connected' as const,
			binaryPath: `/usr/bin/${bin}`,
			version: '2.63.0',
			// Two accounts: work and personal is an ordinary setup.
			hosts: ['octo-user', 'octo-work'].map((login, i) => ({
				host,
				login,
				active: i === 0,
				ok: true,
			})),
		});
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			ghStatus: cli('gh', 'github.com'),
			glabStatus: cli('glab', 'gitlab.com'),
			linearStatus: {
				state: 'connected',
				workspaceName: 'Acme',
				workspaceKey: 'acme',
				userName: 'Ada Lovelace',
				storage: 'keychain',
				message: null,
			},
		});
		await page.goto('/?settings=integrations');
		const modal = page.getByTestId('settings-modal');
		await expect(modal.getByTestId('settings-gh-state')).toHaveText(/connected/i);

		for (const service of ['github', 'gitlab', 'linear']) {
			const toggle = modal.getByTestId(`settings-integration-${service}-toggle`);
			await toggle.click();
			await expect(toggle).toHaveAttribute('aria-expanded', 'true');
			const hidden = await modal.getByTestId('settings-integrations-connections').evaluate((el) => {
				const pane = el.closest('.overflow-y-auto');
				return pane ? pane.scrollHeight - pane.clientHeight : Number.NaN;
			});
			expect(hidden, `${service} open`).toBe(0);
			await toggle.click();
		}
	});
});
