import { expect, type Locator, type Page, test } from '@playwright/test';
import { fixtureWithFileTree, installMockBridge } from './fixtures';

const ROOT = '/home/alice/code/foo';

/** Open a project so the route carries a projectId, then reveal the panel. */
async function openPanelOnProject(page: Page) {
	await page.locator('aside').first().getByText('foo').click();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	return page.getByTestId('file-tree-panel');
}

/** Paths passed to list_dir so far, in call order. */
function listedPaths(page: Page) {
	return page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'list_dir')
			.map((c) => String(c.args?.path)),
	);
}

test.describe('file tree panel', () => {
	test('@smoke the top bar toggle reveals the tree and lists the project root', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');

		// Closed by default, so nothing has been listed yet.
		await expect(page.getByTestId('file-tree-panel')).toHaveCount(0);

		const panel = await openPanelOnProject(page);
		await expect(panel).toBeVisible();

		// The root row is expanded on first open, so its children are visible.
		await expect(panel.getByRole('button', { name: 'foo' })).toBeVisible();
		await expect(panel.getByRole('button', { name: 'apps' })).toBeVisible();
		await expect(panel.getByRole('button', { name: 'README.md' })).toBeVisible();
		await expect(panel.getByRole('button', { name: 'main.py' })).toBeVisible();

		// Root listing carries the project root so the backend can judge symlinks.
		const rootCall = await page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? []).find((c) => c.name === 'list_dir'),
		);
		expect(rootCall?.args).toMatchObject({ path: ROOT, root: ROOT });
	});

	test('@smoke expanding a directory fetches it lazily and reports what was cut', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openPanelOnProject(page);
		await expect(panel.getByRole('button', { name: 'apps' })).toBeVisible();

		// Nothing below the root has been listed yet — expansion drives the IPC.
		expect(await listedPaths(page)).toEqual([ROOT]);

		await panel.getByRole('button', { name: 'apps' }).click();

		await expect(panel.getByRole('button', { name: 'index.ts' })).toBeVisible();
		expect(await listedPaths(page)).toEqual([ROOT, `${ROOT}/apps`]);
		// 2 of 12 entries returned.
		await expect(panel.getByText('… 10 more entries')).toBeVisible();
	});

	test('@smoke a symlink out of the project is shown but not expandable', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openPanelOnProject(page);

		const vendor = panel.getByRole('button', { name: 'vendor' });
		await expect(vendor).toBeVisible();
		await vendor.click();

		// Clicking selects but never lists it.
		expect(await listedPaths(page)).toEqual([ROOT]);
	});

	test('@smoke collapse-all empties the tree and close hides the panel', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openPanelOnProject(page);
		await expect(panel.getByRole('button', { name: 'README.md' })).toBeVisible();

		await panel.getByRole('button', { name: 'Collapse all' }).click();
		// Root row survives; everything under it is gone.
		await expect(panel.getByRole('button', { name: 'foo' })).toBeVisible();
		await expect(panel.getByRole('button', { name: 'README.md' })).toHaveCount(0);

		await panel.getByRole('button', { name: 'Close file tree' }).click();
		await expect(page.getByTestId('file-tree-panel')).toHaveCount(0);
	});

	test('@smoke open state survives a reload', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		await openPanelOnProject(page);
		await expect(page.getByTestId('file-tree-panel')).toBeVisible();

		await page.reload();

		// Persisted through localStorage, so it comes back open on the same route.
		await expect(page.getByTestId('file-tree-panel')).toBeVisible();
		await expect(
			page.getByTestId('file-tree-panel').getByRole('button', { name: 'foo' }),
		).toBeVisible();
	});

	test('@smoke a route with no project explains itself instead of erroring', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		// Toggle from the root route, which carries no project id.
		await page.getByRole('button', { name: 'Toggle file tree' }).click();

		const panel = page.getByTestId('file-tree-panel');
		await expect(panel.getByText(/Select a project/i)).toBeVisible();
		expect(await listedPaths(page)).toEqual([]);
	});

	test('@smoke refresh spins while it refetches, then settles on its own', async ({ page }) => {
		// Before this, a click on a large repository was indistinguishable from a
		// click on nothing until rows changed — or didn't. Both header refreshes are
		// the same component, so testing one tests the other.
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openPanelOnProject(page);

		const button = panel.getByRole('button', { name: 'Refresh tree' });
		const icon = button.locator('svg');
		await expect(icon).not.toHaveClass(/animate-spin/);

		await button.click();
		// It turns on the click rather than on the response, so the affordance
		// answers even when there is nothing to refetch.
		await expect(icon).toHaveClass(/animate-spin/);
		await expect(button).toHaveAttribute('aria-busy', 'true');

		// And it stops by itself — at the end of a rotation, which is why a mock
		// bridge that answers in a millisecond still spins for one turn.
		await expect(icon).not.toHaveClass(/animate-spin/, { timeout: 3000 });
	});
});

/** Is this menu row as high as one that cannot wrap? */
async function isOneLine(row: Locator): Promise<boolean> {
	const open = row.page().getByRole('menuitem', { name: 'Open', exact: true });
	const [mine, single] = await Promise.all([row.boundingBox(), open.boundingBox()]);
	return mine !== null && mine.height === single?.height;
}

/**
 * Handing files to the agent from the tree (specs/05-features.md F20).
 *
 * The gestures are the point as much as the wire call: a modified click must
 * never open the viewer or expand a directory, because you are building a
 * selection rather than navigating, and a modal thrown over the tree on every
 * ctrl-click would make the whole thing unusable.
 */
test.describe('add files to agent context', () => {
	/** Every `ide_mention` call so far, flattened to the paths it carried. */
	function mentioned(page: Page) {
		return page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'ide_mention')
				.map((c) => ({
					sessionId: String(c.args?.sessionId),
					paths: ((c.args?.mentions ?? []) as { path: string }[]).map((m) => m.path),
				})),
		);
	}

	/** A session has to be in front for the gesture to have a target. */
	async function openSessionThenPanel(page: Page) {
		await page.locator('aside').first().getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		return page.getByTestId('file-tree-panel');
	}

	test('@smoke sends one file, to the session in front', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openSessionThenPanel(page);

		await panel.getByRole('button', { name: 'README.md' }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Add to agent context' }).click();

		expect(await mentioned(page)).toEqual([
			{ sessionId: 'session-uuid-001', paths: [`${ROOT}/README.md`] },
		]);
	});

	test('@smoke ctrl-click builds a selection without opening anything', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openSessionThenPanel(page);

		await panel.getByRole('button', { name: 'README.md' }).click();
		// The plain click above opened the viewer, as it always has. Close it —
		// Escape does not, now that the viewer is a pane beside the agent rather
		// than a modal over it (ADR-0037) — then build a selection, which must
		// not open anything further.
		await page
			.locator('[data-testid="file-tab"][aria-selected="true"]')
			.getByRole('button')
			.click();
		await panel.getByRole('button', { name: 'Cargo.toml' }).click({ modifiers: ['ControlOrMeta'] });
		await panel.getByRole('button', { name: 'knip.jsonc' }).click({ modifiers: ['ControlOrMeta'] });
		await expect(page.getByTestId('file-viewer')).toHaveCount(0);

		await panel.getByRole('button', { name: 'Cargo.toml' }).click({ button: 'right' });
		// **Three, not two**: the plain click that opened README.md selected it as
		// well, and ctrl-click adds rather than starts over — which is what every
		// file manager does. The count in the label is what makes that visible
		// before you commit to it, and it is why the label carries one.
		await page.getByRole('menuitem', { name: 'Add 3 items to agent context' }).click();

		const calls = await mentioned(page);
		expect(calls).toHaveLength(1);
		expect(calls[0].paths.sort()).toEqual(
			[`${ROOT}/Cargo.toml`, `${ROOT}/README.md`, `${ROOT}/knip.jsonc`].sort(),
		);
	});

	test('@smoke shift-click takes the run between the two rows', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openSessionThenPanel(page);

		await panel.getByRole('button', { name: 'Cargo.toml' }).click({ modifiers: ['ControlOrMeta'] });
		await panel.getByRole('button', { name: 'logo.png' }).click({ modifiers: ['Shift'] });

		await panel.getByRole('button', { name: 'logo.png' }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: /Add \d+ items to agent context/ }).click();

		// Cargo.toml, README.md, knip.jsonc, logo.png — the fixture's order.
		const calls = await mentioned(page);
		expect(calls[0].paths).toEqual([
			`${ROOT}/Cargo.toml`,
			`${ROOT}/README.md`,
			`${ROOT}/knip.jsonc`,
			`${ROOT}/logo.png`,
		]);
	});

	test('@smoke with no session in front the row is there but disabled', async ({ page }) => {
		// Disabled rather than hidden: the row is what tells you the gesture
		// exists, and a menu that changes shape by route is harder to learn.
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openPanelOnProject(page);

		await panel.getByRole('button', { name: 'README.md' }).click({ button: 'right' });

		// The reason is a tooltip, so the row reads and measures the same as with one.
		const row = page.getByRole('menuitem', { name: 'Add to agent context', exact: true });
		await expect(row).toBeVisible();
		await expect(row).toHaveAttribute('aria-disabled', 'true');
		await expect(row).toHaveAttribute('title', 'No session open');
		// A tooltip shows on what the pointer reaches.
		await row.hover();
		expect(await isOneLine(row)).toBe(true);
		await row.click({ force: true });
		await expect(row).toBeVisible();
	});

	test('@smoke the longest labels of the row stay on one line', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openPanelOnProject(page);

		await panel.getByRole('button', { name: 'apps', exact: true }).click({ button: 'right' });
		const folder = page.getByRole('menuitem', { name: /^Add folder to/ });
		expect(await isOneLine(folder)).toBe(true);
		await page.keyboard.press('Escape');

		const files = panel.getByRole('button', { name: /\.(md|toml|png|pdf|mp4|webm|mp3|svg)$/ });
		for (const file of (await files.all()).slice(0, 10)) {
			await file.click({ modifiers: ['ControlOrMeta'] });
		}
		await files.first().click({ button: 'right' });
		const many = page.getByRole('menuitem', { name: /^Add \d\d items to/ });
		expect(await isOneLine(many)).toBe(true);
	});
});

/** The strip the updater, indexing and zoom sit in (F12, F14, F15). It was the
 *  sidebar's until #231. */
test.describe('file panel footer', () => {
	test('@smoke is the bottom edge of every tab and goes with the panel', async ({ page }) => {
		await installMockBridge(page, {
			...fixtureWithFileTree(),
			// A tracker and a forge, for the two tabs that need one (F33, F34).
			linearStatus: {
				state: 'connected',
				workspaceName: 'Acme',
				workspaceKey: 'acme',
				userName: 'Ada Lovelace',
				storage: 'keychain',
				message: null,
			},
			pullRequests: {
				[ROOT]: { status: 'ready', branch: 'main', pullRequests: [], message: null },
			},
		});
		await page.goto('/');
		await expect(page.getByTestId('panel-footer')).toHaveCount(0);

		const panel = await openPanelOnProject(page);
		const footer = panel.getByTestId('panel-footer');
		await expect(panel.getByRole('tab')).toHaveCount(5);
		for (const tab of await panel.getByRole('tab').all()) {
			await tab.click();
			await expect(footer.getByTestId('update-check')).toBeVisible();
			await expect(footer.getByTestId('zoom-controls')).toBeVisible();
			await expectAtBottomOf(footer, panel);
		}

		await panel.getByRole('button', { name: 'Close file tree' }).click();
		await expect(page.getByTestId('panel-footer')).toHaveCount(0);

		// Nothing is left behind in the sidebar, expanded or collapsed.
		const sidebar = page.getByTestId('sidebar');
		await expect(sidebar.locator('footer')).toHaveCount(0);
		await page.getByTestId('sidebar-collapse').click();
		await expect(sidebar).toHaveCSS('width', '48px');
		await expect(sidebar.locator('footer')).toHaveCount(0);
	});

	test('@smoke sits under the viewer when the panel is split', async ({ page }) => {
		await page.setViewportSize({ width: 1180, height: 900 });
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openPanelOnProject(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		const split = await panel.getByTestId('viewer-split').boundingBox();
		const footer = panel.getByTestId('panel-footer');
		await expectAtBottomOf(footer, panel);
		const box = await footer.boundingBox();
		if (!split || !box) throw new Error('panel not laid out');
		expect(box.y).toBeCloseTo(split.y + split.height, 0);
	});

	test('@smoke stays in the window however tall the viewer is', async ({ page }) => {
		// The viewer keeps the height it was dragged to in a taller window, and at
		// 200% zoom even the default is most of a small one. What does not fit is
		// the viewer's to lose: this strip holds the only way to zoom back out.
		await page.setViewportSize({ width: 1180, height: 350 });
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openPanelOnProject(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		const split = await panel.getByTestId('viewer-split').boundingBox();
		const tabs = await panel.getByRole('tablist').first().boundingBox();
		const footer = panel.getByTestId('panel-footer');
		await expectAtBottomOf(footer, panel);
		const box = await footer.boundingBox();
		if (!split || !tabs || !box) throw new Error('panel not laid out');
		expect(split.height).toBe(340);
		expect(box.y + box.height).toBeLessThanOrEqual(350);
		// Nor does it cover the tabs.
		expect(split.y).toBeGreaterThanOrEqual(tabs.y + tabs.height);
	});

	test('@smoke says what indexing is doing, then gives the place back', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const footer = (await openPanelOnProject(page)).getByTestId('panel-footer');
		await expect(footer.getByTestId('update-check')).toBeVisible();

		const progress = (phase: string, processed: number) =>
			page.evaluate((payload) => window.__FACTORAI_EMIT__?.('indexer:progress', payload), {
				phase,
				processed,
				total: 40,
			});
		await progress('scanning', 12);
		await expect(footer).toContainText('Indexing… 12/40');
		await expect(footer.getByTestId('update-check')).toHaveCount(0);
		await progress('idle', 40);
		await expect(footer.getByTestId('update-check')).toBeVisible();
	});
});

async function expectAtBottomOf(footer: Locator, panel: Locator) {
	const box = await footer.boundingBox();
	const around = await panel.boundingBox();
	if (!box || !around) throw new Error('panel not laid out');
	expect(box.height).toBe(36);
	expect(box.y + box.height).toBeCloseTo(around.y + around.height, 0);
}
