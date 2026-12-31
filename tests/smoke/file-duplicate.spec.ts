import { expect, type Page, test } from '@playwright/test';
import { fixtureWithFileTree } from './fixtures';
import { openTree, ROOT, row } from './fileTree';

/**
 * Duplicating from the file tree (specs/05-features.md F12, ADR-0126). What a copy
 * holds and what it is called is `services::file_ops`' own tests.
 */
async function duplicate(page: Page, name: string, item = 'Duplicate') {
	await row(page, name).click({ button: 'right' });
	await page.getByRole('menuitem', { name: item }).click();
}

/** The tree's own mark for a selected row. */
const SELECTED = /bg-secondary text-foreground/;

const duplicated = (page: Page) =>
	page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'duplicate_path')
			.map((c) => String(c.args?.path)),
	);

test.describe('duplicating from the file tree', () => {
	test('@smoke the copy is selected and has focus, and a second one gets a number', async ({
		page,
	}) => {
		await openTree(page);
		await duplicate(page, 'main.py');
		await expect(row(page, 'main copy.py')).toBeFocused();
		await expect(row(page, 'main copy.py')).toHaveClass(SELECTED);
		await expect(row(page, 'main.py')).not.toHaveClass(SELECTED);

		await duplicate(page, 'main.py');
		await expect(row(page, 'main copy 2.py')).toBeFocused();
	});

	test('@smoke a selection is copied whole, without the root', async ({ page }) => {
		await openTree(page);
		for (const name of ['main.py', 'apps', 'foo']) {
			await row(page, name).click({ modifiers: ['ControlOrMeta'] });
		}
		await duplicate(page, 'main.py', 'Duplicate 2 items');

		await expect(row(page, 'main copy.py')).toHaveClass(SELECTED);
		await expect(row(page, 'apps copy')).toHaveClass(SELECTED);
		expect(await duplicated(page)).toEqual([`${ROOT}/main.py`, `${ROOT}/apps`]);
	});

	test('@smoke one that fails does not stop the others', async ({ page }) => {
		const fixture = fixtureWithFileTree();
		fixture.duplicateRefuses = { [`${ROOT}/main.py`]: 'No space left on device.' };
		await openTree(page, fixture);
		for (const name of ['main.py', 'apps']) {
			await row(page, name).click({ modifiers: ['ControlOrMeta'] });
		}
		await duplicate(page, 'main.py', 'Duplicate 2 items');

		await expect(row(page, 'apps copy')).toBeFocused();
		await expect(page.locator('[data-toaster]')).toContainText('Could not duplicate 1 of 2 items');
		await expect(row(page, 'main copy.py')).toHaveCount(0);
	});

	test('@smoke a copy that ends late leaves what was selected since alone', async ({ page }) => {
		const fixture = fixtureWithFileTree();
		fixture.duplicateDelayMs = 1500;
		await openTree(page, fixture);
		await duplicate(page, 'main.py');
		await row(page, 'Cargo.toml').click({ modifiers: ['ControlOrMeta'] });
		await expect(row(page, 'main copy.py')).toBeVisible();
		await expect(row(page, 'main copy.py')).not.toHaveClass(SELECTED);
		await expect(row(page, 'Cargo.toml')).toHaveClass(SELECTED);
	});

	test('@smoke a copy that fails says why', async ({ page }) => {
		const fixture = fixtureWithFileTree();
		fixture.commandFails = {
			duplicate_path: { kind: 'Io', message: 'No space left on device.' },
		};
		await openTree(page, fixture);
		await duplicate(page, 'main.py');

		const toast = page.locator('[data-toaster]');
		await expect(toast).toContainText('Could not duplicate main.py');
		await expect(toast).toContainText('No space left on device.');
		await expect(row(page, 'main.py')).toBeFocused();
	});

	test('@smoke the root row does not offer it', async ({ page }) => {
		await openTree(page);
		await row(page, 'foo').click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeDisabled();
	});
});
