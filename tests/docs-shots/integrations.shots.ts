import { expect, type Locator, type Page, test } from '@playwright/test';
import { installMockBridge, type TestFixture } from '../smoke/fixtures';
import { around, shot } from './capture';
import { IDS, world } from './world';

/** Each card of Settings › Integrations before it is connected (guide: the
 *  Configuration part of integrations/github.md, gitlab.md and linear.md). */

const SESSION = `${IDS.billing.slice(0, 8)}-5e55-4000-8000-000000000001`;

const cli = (bin: string, version: string, host: string, signedIn: boolean) => ({
	state: signedIn ? ('connected' as const) : ('signedOut' as const),
	binaryPath: `/usr/bin/${bin}`,
	version,
	hosts: signedIn ? [{ host, login: 'ada-lovelace', active: true, ok: true }] : [],
});

function fixture(over: { gh: boolean; glab: boolean }): TestFixture {
	return {
		...world(),
		ghStatus: cli('gh', '2.63.0', 'github.com', over.gh),
		glabStatus: cli('glab', '1.140.0', 'gitlab.com', over.glab),
	};
}

/** Open the section with a session in front, so that a sign-in has a terminal. */
async function openIntegrations(page: Page): Promise<Locator> {
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.locator('.xterm').first()).toBeVisible();
	await page.getByTestId('open-settings').click();
	await page.getByTestId('settings-nav-integrations').click();
	return page.getByTestId('settings-modal');
}

test('integrations: GitHub, not signed in', async ({ page }) => {
	await installMockBridge(page, fixture({ gh: false, glab: true }));
	const modal = await openIntegrations(page);
	await expect(modal.getByTestId('settings-gh-sign-in')).toBeEnabled();
	await modal.getByTestId('settings-linear-state').click();
	await shot(page, 'github-setup', await around([modal], 0));
});

test('integrations: GitLab, not signed in', async ({ page }) => {
	await installMockBridge(page, fixture({ gh: true, glab: false }));
	const modal = await openIntegrations(page);
	await expect(modal.getByTestId('settings-glab-sign-in')).toBeEnabled();
	await modal.getByTestId('settings-linear-state').click();
	await shot(page, 'gitlab-setup', await around([modal], 0));
});

test('integrations: Linear, not connected', async ({ page }) => {
	await installMockBridge(page, fixture({ gh: true, glab: true }));
	const modal = await openIntegrations(page);
	await expect(modal.getByTestId('settings-linear-key')).toBeVisible();
	await shot(page, 'linear-setup', await around([modal], 0));
});
