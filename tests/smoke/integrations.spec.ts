import { expect, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge } from './fixtures';

/**
 * Settings › Integrations (specs/05-features.md F11, F33; ADR-0082).
 *
 * One test, for the one thing only a browser can see: **Sign in types the
 * command into a footer shell and does not run it.** What `gh auth status`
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
		// Grouped by kind, each card folded to its header like an agent's. GitHub
		// opens by itself because it needs you; a connected glab stays folded.
		await expect(modal.getByTestId('settings-integrations-forges')).toContainText(
			/forge platforms/i,
		);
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
});
