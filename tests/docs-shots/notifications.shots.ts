import { expect, test } from '@playwright/test';
import { installMockBridge } from '../smoke/fixtures';
import { shot } from './capture';
import { world } from './world';

test('notifications: Settings → Notifications', async ({ page }) => {
	await installMockBridge(page, world());
	await page.goto('/?settings=notifications');
	const modal = page.getByTestId('settings-modal');
	await expect(modal.getByTestId('settings-notify-enabled')).toBeVisible();
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	const box = await modal.boundingBox();
	await shot(page, 'notifications-settings', box ?? undefined);
});
