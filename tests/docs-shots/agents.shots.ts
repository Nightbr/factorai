import { expect, test } from '@playwright/test';
import { installMockBridge, openPanelFooter } from '../smoke/fixtures';
import { agentWrites, around, shot } from './capture';
import { world } from './world';

test('agents: the Agents section of Settings', async ({ page }) => {
	await installMockBridge(page, {
		...world(),
		agentUpdates: {
			claude: {
				owner: 'native',
				command: 'claude update',
				state: 'available',
				latest: '2.3.0',
				updater: 'ready',
			},
		},
	});
	await page.goto('/?settings=agents');
	const modal = page.getByTestId('settings-modal');
	await expect(modal).toBeVisible();
	await expect(modal).toContainText('2.1.4');
	// An agent with an update has its card open: the fields the page names.
	await expect(modal.getByRole('button', { name: 'Update Claude Code' })).toBeVisible();
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await shot(page, 'agents-settings', (await modal.boundingBox()) ?? undefined);
});

/** A newer version of an agent (guide: agents.md, F30). */
test('agents: the list of updates at the foot of the file panel', async ({ page }) => {
	await page.setViewportSize({ width: 1100, height: 800 });
	await installMockBridge(page, {
		...world(),
		agentUpdates: {
			claude: { owner: 'native', command: 'claude update', state: 'available', latest: '2.3.0' },
			codex: {
				owner: 'homebrew',
				command: 'brew upgrade --cask codex',
				state: 'available',
				latest: '0.45.0',
			},
		},
	});
	await page.goto('/');
	await openPanelFooter(page);
	const badge = page.getByTestId('update-list-trigger');
	await badge.click();
	const list = page.getByTestId('update-list');
	await expect(list.getByRole('listitem')).toHaveCount(2);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.waitForTimeout(300);
	await shot(page, 'agents-update', await around([list, badge], 12));
});

test('agents: installing Codex', async ({ page }) => {
	const { codexCli: _missing, ...w } = world();
	await installMockBridge(page, w);
	await page.goto('/?settings=agents');
	await page.getByRole('button', { name: 'Install Codex' }).click();
	const dialog = page.getByTestId('install-agent');
	await dialog.getByRole('button', { name: 'Install', exact: true }).click();
	// What the real installer prints while it downloads, on Linux.
	await agentWrites(
		page,
		'mock-installer-id',
		[
			'==> Installing Codex CLI',
			'==> Detected platform: Linux (x64)',
			'==> Resolved version: 0.44.0',
			'==> Downloading Codex CLI',
			'',
		].join('\r\n'),
	);
	await expect(dialog.getByTestId('install-agent-output')).toContainText('Downloading');
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await shot(page, 'agents-install', await around([dialog], 24));
});
