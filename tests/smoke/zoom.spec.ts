import { expect, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge, openPanelFooter } from './fixtures';

/**
 * Zoom controls in the file panel's footer (specs/05-features.md F15).
 *
 * The webview call itself is a Tauri API and inert here; what's testable in the
 * browser is the control's state machine and that it persists.
 */
test.describe('zoom controls', () => {
	test('@smoke steps up and down, and resets by clicking the readout', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openPanelFooter(page);

		const zoom = page.getByTestId('zoom-controls');
		await expect(zoom).toContainText('100%');

		await zoom.getByRole('button', { name: 'Zoom in' }).click();
		await expect(zoom).toContainText('110%');
		await zoom.getByRole('button', { name: 'Zoom out' }).click();
		await zoom.getByRole('button', { name: 'Zoom out' }).click();
		// 90%, not 90.00000000000001% — the rounding in clampZoom.
		await expect(zoom).toContainText('90%');

		await zoom.getByRole('button', { name: 'Reset zoom' }).click();
		await expect(zoom).toContainText('100%');
	});

	test('@smoke disables each control at its limit', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openPanelFooter(page);
		const zoom = page.getByTestId('zoom-controls');
		const zoomIn = zoom.getByRole('button', { name: 'Zoom in' });
		const zoomOut = zoom.getByRole('button', { name: 'Zoom out' });

		// Ten steps of 0.1 from 100% reaches the 200% ceiling exactly. The button
		// disabling there IS the clamp, as far as the UI is concerned — clicking
		// past it isn't possible, which is the point.
		for (let i = 0; i < 10; i++) await zoomIn.click();
		await expect(zoom).toContainText('200%');
		await expect(zoomIn).toBeDisabled();
		await expect(zoomOut).toBeEnabled();

		await zoom.getByRole('button', { name: 'Reset zoom' }).click();
		await expect(zoomIn).toBeEnabled();

		// And five steps down reaches the 50% floor.
		for (let i = 0; i < 5; i++) await zoomOut.click();
		await expect(zoom).toContainText('50%');
		await expect(zoomOut).toBeDisabled();
	});

	test('@smoke keeps the level across a reload', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openPanelFooter(page);
		const zoom = page.getByTestId('zoom-controls');

		await zoom.getByRole('button', { name: 'Zoom in' }).click();
		await zoom.getByRole('button', { name: 'Zoom in' }).click();
		await expect(zoom).toContainText('120%');

		await page.reload();
		await expect(page.getByTestId('zoom-controls')).toContainText('120%');
	});

	test('@smoke applies the saved level at launch with the panel closed', async ({ page }) => {
		// The controls unmount with the panel, and it is closed by default: a level
		// they applied themselves would come back only once someone opened it.
		await page.addInitScript(() => {
			window.localStorage.setItem(
				'factorai.zoom',
				JSON.stringify({ state: { zoom: 1.2 }, version: 1 }),
			);
		});
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');

		await expect(page.getByTestId('sidebar')).toBeVisible();
		await expect(page.getByTestId('zoom-controls')).toHaveCount(0);
		// Every call, because StrictMode mounts twice in dev: none may be the
		// default the store starts from.
		await page.waitForFunction(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? []).some((c) => c.name === 'set_webview_zoom'),
		);
		const levels = await page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'set_webview_zoom')
				.map((c) => c.args?.zoom),
		);
		expect(new Set(levels)).toEqual(new Set([1.2]));
	});
});
