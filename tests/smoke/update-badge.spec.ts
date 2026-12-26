import { expect, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge, openPanelFooter } from './fixtures';

/**
 * The update badge in the file panel's footer (specs/05-features.md F14).
 *
 * The updater itself is a Tauri plugin and inert in the browser, so the fixture
 * drives the `ready` state. What's under test is the part that can actually go
 * wrong: whether a restart can kill a *working* agent session without asking —
 * and, since 2026-08-21, whether it stops to ask about one that isn't
 * (ADR-0020).
 */
test.describe('update badge', () => {
	test('@smoke offers a manual check when nothing is staged', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openPanelFooter(page);

		// The restart badge is absent, but the footer still says what the updater
		// is for — and clicking it checks now rather than waiting for the poll.
		await expect(page.getByTestId('update-badge')).toHaveCount(0);
		const check = page.getByTestId('update-check');
		await expect(check).toHaveText('Check for updates');

		await check.click();
		await expect(check).toHaveText('Up to date');
		// …and it settles back rather than leaving a stale acknowledgement.
		await expect(check).toHaveText('Check for updates', { timeout: 6000 });
	});

	test('@smoke a check you asked for says why it failed', async ({ page }) => {
		// ADR-0065: the one toast the updater raises for a lookup is for a check
		// somebody is waiting on. The launch check fails the same way here and
		// must stay quiet — offline is not news every six hours.
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			updateFails: { message: 'Process: update check: error sending request' },
		});
		await page.goto('/');
		await openPanelFooter(page);
		const check = page.getByTestId('update-check');
		await expect(check).toHaveText('Check for updates');
		await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);

		await check.click();
		const toast = page.locator('[data-sonner-toast]');
		await expect(toast).toHaveCount(1);
		await expect(toast).toContainText('Could not check for updates');
		await expect(toast).toContainText('error sending request');
		// It opens clear of the strip that holds the control just pressed.
		await expect
			.poll(async () => {
				const card = await toast.boundingBox();
				const strip = await page.getByTestId('panel-footer').boundingBox();
				return card && strip ? strip.y - (card.y + card.height) : -1;
			})
			.toBeGreaterThanOrEqual(0);
		// A second failed check replaces it rather than stacking a copy.
		await check.click();
		await expect(toast).toHaveCount(1);
		// And it closes: sonner positions its close button off the card when
		// unstyled, so a visible, clickable one is the primitive's own fix (ADR-0065).
		await toast.getByRole('button', { name: 'Close toast' }).click();
		await expect(toast).toHaveCount(0);
	});

	test('@smoke an update that was found and could not install says so unasked', async ({
		page,
	}) => {
		// The 2026-09-25 alpha pointer: the launch check found the update, the
		// download 404'd, and nothing on screen changed.
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			updateFails: { message: 'Process: download failed: 404', version: '0.50.0-alpha.2' },
		});
		await page.goto('/');
		const toast = page.locator('[data-sonner-toast]');
		await expect(toast).toContainText('Could not install 0.50.0-alpha.2');
		await expect(toast).toContainText('404');
	});

	test('@smoke shows the staged version and restarts when nothing is running', async ({ page }) => {
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');
		await openPanelFooter(page);

		const badge = page.getByTestId('update-badge');
		// **The label says `Update ready`; the version is in the tooltip.** F14 has
		// said so since 2026-08-17 and the code said `v0.2.0 ready · Restart` until
		// 2026-08-18 — a label whose min-content width the footer does not have.
		await expect(badge).toHaveText('Update ready');
		await expect(badge).toHaveAttribute('title', /Version 0\.2\.0/);
		await badge.click();

		// No live PTY, so no dialog — straight to relaunch.
		await expect(page.getByText('Restart to update?')).toHaveCount(0);
		const calls = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(true);
	});

	test('@smoke confirms before killing a working session', async ({ page }) => {
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');
		await openPanelFooter(page);

		// Open a session so a terminal is live — relaunch() would kill it, and
		// unlike a window close it never reaches the quit guard (ADR-0005).
		await page.locator('aside').getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();

		await page.getByTestId('update-badge').click();

		await expect(page.getByText('Restart to update?')).toBeVisible();
		await expect(page.getByText(/An agent is working in 1 session/)).toBeVisible();
		// Nothing happened yet.
		let calls = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(false);

		await page.getByRole('button', { name: /restart & kill sessions/i }).click();
		calls = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(true);
	});

	test('@smoke restarts without asking when the session is only waiting', async ({ page }) => {
		// The complaint this fixes: a session that finished its turn an hour ago is
		// still a live PTY, and the restart used to stop and warn about losing work
		// that had already landed.
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');
		await openPanelFooter(page);
		await page.locator('aside').getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();

		// Spawn leaves a session `working`; this is Claude handing the turn back.
		await page.evaluate(() => {
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id: 'mock-terminal-id',
				status: 'waiting_input',
				lastActivity: Date.now(),
			});
		});
		await expect(page.locator('main header [title="Waiting for input"]')).toHaveCount(1);

		await page.getByTestId('update-badge').click();

		await expect(page.getByText('Restart to update?')).toHaveCount(0);
		const calls = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(true);
	});

	test('@smoke the badge degrades instead of pushing the zoom controls out', async ({ page }) => {
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');
		await openPanelFooter(page);

		const badge = page.getByTestId('update-badge');
		const zoom = page.getByRole('button', { name: 'Zoom in' });
		await expect(badge).toBeVisible();

		// Squeeze the panel to its 256px floor through the same keyboard path the
		// resize test uses, then zoom to 120% — the reported case, from when this
		// footer was the sidebar's, had the badge run under the zoom controls and
		// clipped mid-word.
		const separator = page.getByRole('separator', { name: 'Resize file tree' });
		await separator.focus();
		for (let i = 0; i < 30; i++) await separator.press('ArrowRight');
		await page.getByRole('button', { name: 'Zoom in' }).click();
		await page.getByRole('button', { name: 'Zoom in' }).click();

		const panel = await page.getByTestId('file-tree-panel').boundingBox();
		const badgeBox = await badge.boundingBox();
		const zoomBox = await zoom.boundingBox();
		if (!panel || !badgeBox || !zoomBox) throw new Error('footer not laid out');
		expect(panel.width).toBe(256);
		// The whole label, since nothing narrower is drawn in its place (F14).
		expect(
			await badge.evaluate((el) =>
				[el, ...el.querySelectorAll('*')].every(
					(e) => e.scrollWidth <= e.clientWidth || !e.clientWidth,
				),
			),
		).toBe(true);

		// Nothing leaves the panel, and the badge stops before the controls it used
		// to run under. A clipped badge still reports a bounding box, so the
		// assertion that catches the bug is this one: its right edge against its
		// neighbour's left.
		expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(zoomBox.x + 1);
		expect(zoomBox.x + zoomBox.width).toBeLessThanOrEqual(panel.x + panel.width + 1);
		// And the control it used to displace is still fully inside the panel.
		expect(zoomBox.width).toBeGreaterThan(0);
	});

	test('@smoke the badge does not change the footer height', async ({ page }) => {
		// The footer used to hug its content, and the badge is 24px against an 18px
		// row — so staging an update grew the footer by 6px and shifted the whole
		// column to say something the badge was already saying (F14).
		const footer = page.getByTestId('panel-footer');

		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openPanelFooter(page);
		await expect(page.getByTestId('update-check')).toBeVisible();
		const atRest = await footer.boundingBox();

		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.reload();
		await expect(page.getByTestId('update-badge')).toBeVisible();
		const staged = await footer.boundingBox();

		if (!atRest || !staged) throw new Error('footer not laid out');
		expect(staged.height).toBe(atRest.height);
	});

	test('@smoke Later dismisses without restarting', async ({ page }) => {
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');
		await openPanelFooter(page);
		await page.locator('aside').getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();

		await page.getByTestId('update-badge').click();
		await page.getByRole('button', { name: /later/i }).click();

		await expect(page.getByText('Restart to update?')).toHaveCount(0);
		const calls = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(false);
		// The badge is still there — the update is staged, just not applied.
		await expect(page.getByTestId('update-badge')).toBeVisible();
	});
});
