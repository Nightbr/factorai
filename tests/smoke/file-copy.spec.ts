import { expect, type Page, test } from '@playwright/test';
import { fixtureWithFileTree } from './fixtures';
import { openTree, ROOT, row } from './fileTree';

/**
 * Files on the system clipboard, from the file tree (specs/05-features.md F12). A
 * browser cannot read them back, so this is what the shell is asked for.
 */
async function copy(page: Page, from: string, item = 'Copy') {
	await row(page, from).click({ button: 'right' });
	await page.getByRole('menuitem', { name: item, exact: true }).click();
}

const copied = (page: Page) =>
	page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'copy_files')
			.map((c) => c.args?.paths),
	);

test.describe('copying files from the file tree', () => {
	test('@smoke a file, and the row says it worked', async ({ page }) => {
		await openTree(page);
		await copy(page, 'main.py');
		await expect(page.getByTestId('row-copied')).toBeVisible();
		expect(await copied(page)).toEqual([[`${ROOT}/main.py`]]);
	});

	test('@smoke a selection goes in one call, and the root row on its own', async ({ page }) => {
		await openTree(page);
		for (const name of ['main.py', 'apps']) {
			await row(page, name).click({ modifiers: ['ControlOrMeta'] });
		}
		await copy(page, 'main.py', 'Copy 2 items');
		await copy(page, 'foo');
		expect(await copied(page)).toEqual([[`${ROOT}/main.py`, `${ROOT}/apps`], [ROOT]]);
	});

	test('@smoke a clipboard that refuses says why', async ({ page }) => {
		const fixture = fixtureWithFileTree();
		fixture.commandFails = {
			copy_files: { kind: 'Process', message: 'The clipboard is in use.' },
		};
		await openTree(page, fixture);
		await copy(page, 'main.py');
		await expect(page.locator('[data-toaster]')).toContainText('The clipboard is in use.');
		await expect(page.getByTestId('row-copied')).toHaveCount(0);
	});
});
