import { expect, test } from '@playwright/test';
import { installMockBridge } from '../smoke/fixtures';
import { agentWrites, around, shot } from './capture';
import { world } from './world';

test('agents: the Agents section of Settings', async ({ page }) => {
	await installMockBridge(page, world());
	await page.goto('/?settings=agents');
	const modal = page.getByTestId('settings-modal');
	await expect(modal).toBeVisible();
	await expect(modal).toContainText('2.1.4');
	// The card open, so the picture shows the two fields the page names.
	await modal
		.getByRole('button', { name: /Claude Code/ })
		.first()
		.click();
	await expect(modal).toContainText('Override path');
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await shot(page, 'agents-settings', (await modal.boundingBox()) ?? undefined);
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
