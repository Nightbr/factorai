import { expect, test, type Page } from '@playwright/test';
import { installMockBridge, type TestFixture } from '../smoke/fixtures';
import { around, expandProjects, shot } from './capture';
import { IDS, world } from './world';

type LiveTerminal = NonNullable<TestFixture['liveTerminals']>[number];

async function rest(page: Page) {
	await page.mouse.move(-10, -10);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.waitForTimeout(300);
}

// Every mark 0.58 added or changed, in one project (F10): a permission, a
// question, a background command, a finished reply, and plain work beside them.
test('release 0.58: the session statuses', async ({ page }) => {
	const fx = world();
	const list = fx.sessionsByProject[IDS.billing];
	const base = list[0];
	const states: [string, LiveTerminal['status'], LiveTerminal['attention'], boolean][] = [
		['Flaky e2e on CI: the checkout spec', 'awaiting_process', 'permission', false],
		['Proration on mid-cycle plan changes', 'waiting_input', 'question', false],
		['Stripe retries are duplicating invoices', 'awaiting_process', null, false],
		['Add idempotency keys to refunds', 'waiting_input', null, true],
		['Upgrade the Stripe SDK to v17', 'working', null, false],
	];
	const sessions = states.map(([title], i) => ({
		...base,
		id: `${base.id.slice(0, -2)}${String(20 + i)}`,
		title,
		updatedAt: Date.now() - (i * 9 + 2) * 60_000,
		turnCount: 14 + i * 6,
	}));
	fx.sessionsByProject[IDS.billing] = sessions;
	fx.projects[0].sessionCount = sessions.length;
	await page.setViewportSize({ width: 1100, height: 760 });
	await installMockBridge(page, {
		...fx,
		unread: states.flatMap(([, , , unread], i) =>
			unread
				? [
						{
							projectId: IDS.billing,
							sessionId: sessions[i].id,
							activityAt: sessions[i].updatedAt,
							activityTurn: sessions[i].turnCount,
							reply: 'Refunds now carry an idempotency key.',
						},
					]
				: [],
		),
	});
	await page.goto('/');
	await expandProjects(page);
	// In list order: the tabs open left to right, and the list follows them.
	for (const [i, [title]] of states.entries()) {
		await page.evaluate((id) => {
			if (window.__FACTORAI_TEST__) window.__FACTORAI_TEST__.terminalSpawnId = id;
		}, `pty-${i}`);
		await page
			.getByTestId('sidebar')
			.getByRole('link', { name: new RegExp(title) })
			.click();
		await expect(page.locator('main header')).toContainText(title);
	}
	await page.getByTestId('sidebar').getByText('billing-api', { exact: true }).click();
	for (const [i, [, status, attention]] of states.entries()) {
		await page.evaluate((payload) => window.__FACTORAI_EMIT__?.('terminal:status', payload), {
			id: `pty-${i}`,
			status,
			attention,
			lastActivity: Date.now(),
		});
	}
	const main = page.getByRole('main');
	await expect(main.getByTitle('Waiting on a background process')).toBeVisible();
	await rest(page);
	const rows = await around([main.getByRole('list')], 20);
	await shot(page, 'release-0-58-statuses', {
		x: 0,
		y: 0,
		width: 1100,
		height: rows.y + rows.height,
	});
});

test.describe('on Windows', () => {
	test.use({
		userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
	});

	test('release 0.58: the menu that opens a WSL distribution', async ({ page }) => {
		await page.addInitScript(() =>
			Object.defineProperty(navigator, 'platform', { value: 'Win32' }),
		);
		const fx = world();
		for (const p of fx.projects) p.realPath = `C:\\Users\\ada\\code\\${p.displayName}`;
		await page.setViewportSize({ width: 1100, height: 760 });
		await installMockBridge(page, { ...fx, wslHosts: ['Debian', 'Ubuntu-24.04'] });
		await page.goto(`/#/projects/${IDS.billing}`);
		await expandProjects(page);
		await page.getByRole('button', { name: 'Windows' }).click();
		await expect(page.getByRole('menuitem', { name: 'Ubuntu-24.04' })).toBeVisible();
		await page.waitForTimeout(300);
		await shot(page, 'release-0-58-windows', { x: 0, y: 0, width: 1100, height: 420 });
	});
});
