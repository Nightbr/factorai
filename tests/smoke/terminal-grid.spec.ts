import { expect, test } from '@playwright/test';
import { FOO_ID, fixtureOneProjectOneSession, installMockBridge } from './fixtures';

/**
 * The terminal's grid geometry (F5).
 *
 * The clipping this guards cannot be *reproduced* here: it needs a fractional
 * device pixel ratio and WebKit's text layout, and it turns on the rounding of
 * one `offsetWidth` — Chromium at the same zoom rounds the other way and shows
 * nothing. What the browser lane can hold onto is the rule itself: the slack
 * exists, and it is horizontal only. Both halves are a stylesheet rule against
 * an xterm internal (`.xterm-rows > div`, whose width and `overflow` xterm sets
 * inline), so the thing most likely to break them is an xterm upgrade that
 * renames or restructures a row — which is exactly what this notices.
 */
test.describe('terminal grid', () => {
	test('@smoke a row can paint past the grid horizontally, but not vertically', async ({
		page,
	}) => {
		const fx = fixtureOneProjectOneSession();
		await installMockBridge(page, fx);
		await page.goto('/');
		await page.locator('aside').getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();

		const row = page.locator('.xterm-rows > div').first();
		const box = await row.evaluate((el) => ({
			gridWidth: Number.parseFloat(el.style.width),
			clipWidth: el.clientWidth,
			overflow: getComputedStyle(el).overflow,
		}));

		// xterm sizes the row to the grid; the rule widens only what clips it.
		expect(box.gridWidth).toBeGreaterThan(0);
		expect(box.clipWidth).toBeCloseTo(box.gridWidth + 8, 0);
		// Still clipped — the slack is the row's padding, not a licence to spill.
		expect(box.overflow).toBe('hidden');
	});

	test('@smoke a window resized while Chat is open leaves the terminal the size of its pane', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.addInitScript(() => {
			localStorage.setItem(
				'factorai.prefs',
				JSON.stringify({ state: { defaultSessionView: 'chat' }, version: 1 }),
			);
			// xterm redraws a hidden terminal's grid in an idle callback. A busy
			// window has no idle time, so two resizes land before the redraw.
			window.requestIdleCallback = () => 1;
			window.cancelIdleCallback = () => undefined;
		});
		await page.goto(`/#/projects/${FOO_ID}/sessions/session-uuid-001`);
		await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();

		const grids = () =>
			page.evaluate(() =>
				(window.__FACTORAI_TEST_CALLS__ ?? [])
					.filter((c) => c.name === 'terminal_resize')
					.map((c) => ({ cols: Number(c.args?.cols), rows: Number(c.args?.rows) })),
			);
		await expect.poll(async () => (await grids()).length).toBeGreaterThan(0);
		for (const size of [
			{ width: 1700, height: 1100 },
			{ width: 1720, height: 1120 },
		]) {
			const before = (await grids()).length;
			await page.setViewportSize(size);
			await expect.poll(async () => (await grids()).length).toBeGreaterThan(before);
		}

		await page.getByRole('combobox', { name: 'Session view', exact: true }).click();
		await page.getByRole('option', { name: 'Terminal', exact: true }).click();
		await expect(page.locator('.xterm:visible')).toBeVisible();

		const { cols, rows } = (await grids()).at(-1) ?? { cols: 0, rows: 0 };
		await expect(page.locator('.xterm-rows > div')).toHaveCount(rows);
		const slack = await page.locator('.xterm-screen').evaluate((screen) => {
			const pane = screen.closest('.xterm')?.parentElement;
			const box = screen.getBoundingClientRect();
			return {
				x: (pane?.clientWidth ?? 0) - box.width,
				y: (pane?.clientHeight ?? 0) - box.height,
				width: box.width,
				height: box.height,
			};
		});
		// Inside the pane, with less than one cell left over on each axis.
		expect(slack.x).toBeGreaterThanOrEqual(0);
		expect(slack.x).toBeLessThan(slack.width / cols);
		expect(slack.y).toBeGreaterThanOrEqual(0);
		expect(slack.y).toBeLessThan(slack.height / rows);
	});
});
