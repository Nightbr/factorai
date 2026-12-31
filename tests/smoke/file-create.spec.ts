import { expect, type Page, test } from '@playwright/test';
import { openTree, ROOT, row } from './fileTree';

/**
 * New files and folders from the file tree (specs/05-features.md F12, ADR-0126).
 */
const field = (page: Page) => page.getByTestId('new-entry');

async function choose(page: Page, from: string, item: 'New file…' | 'New folder…') {
	await row(page, from).click({ button: 'right' });
	await page.getByRole('menuitem', { name: item }).click();
	await expect(field(page)).toBeFocused();
}

const createCalls = (page: Page) =>
	page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'create_path')
			.map((c) => c.args),
	);

test.describe('creating from the file tree', () => {
	test('@smoke a new file in a closed folder opens the folder, and then the file', async ({
		page,
	}) => {
		await openTree(page);
		await choose(page, 'apps', 'New file…');
		await expect(row(page, 'apps')).toHaveAttribute('aria-expanded', 'true');
		expect(await createCalls(page)).toEqual([]);

		await page.keyboard.type('server.ts');
		await page.keyboard.press('Enter');

		await expect(field(page)).toHaveCount(0);
		await expect(row(page, 'server.ts')).toBeVisible();
		expect(await createCalls(page)).toEqual([
			{ parent: `${ROOT}/apps`, name: 'server.ts', isDir: false },
		]);
		// Pinned: a second file does not take its place.
		await expect(page.getByTestId('file-tab')).toHaveCount(1);
		await row(page, 'main.py').click();
		await expect(page.getByTestId('file-tab')).toHaveCount(2);
	});

	test('@smoke a new file has the caret in it, markdown too, and saves what is typed', async ({
		page,
	}) => {
		await openTree(page);
		await choose(page, 'foo', 'New file…');
		await page.keyboard.type('NOTES.md');
		await page.keyboard.press('Enter');

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.locator('.monaco-editor.focused')).toBeVisible();
		await page.keyboard.type('first line');
		await expect(viewer.locator('.view-line').first()).toHaveText('first line');
		await viewer.getByTestId('viewer-save').click();
		await expect
			.poll(() =>
				page.evaluate(() =>
					(window.__FACTORAI_TEST_CALLS__ ?? [])
						.filter((c) => c.name === 'write_file')
						.map((c) => [c.args?.path, c.args?.contents]),
				),
			)
			.toEqual([[`${ROOT}/NOTES.md`, 'first line']]);

		// A rename from the tree leaves focus there, and not in the editor again.
		await row(page, 'NOTES.md').click({ modifiers: ['ControlOrMeta'] });
		await page.keyboard.press('F2');
		await page.getByTestId('rename-file').fill('TODO.md');
		await page.keyboard.press('Enter');
		await expect(page.getByTestId('file-tab')).toHaveText(/TODO\.md/);
		await page.waitForTimeout(500);
		await expect(row(page, 'TODO.md')).toBeFocused();
	});

	test('@smoke from a file it goes beside it, and a new folder is selected', async ({ page }) => {
		await openTree(page);
		await choose(page, 'main.py', 'New folder…');
		await page.keyboard.type('docs');
		await page.keyboard.press('Enter');

		await expect(row(page, 'docs')).toBeFocused();
		await expect(row(page, 'docs')).toHaveAttribute('aria-expanded', 'false');
		expect(await createCalls(page)).toEqual([{ parent: ROOT, name: 'docs', isDir: true }]);
		await expect(page.getByTestId('file-viewer')).toHaveCount(0);
	});

	test('@smoke nothing is made by Escape, or by leaving the field', async ({ page }) => {
		await openTree(page);
		await choose(page, 'main.py', 'New file…');
		await page.keyboard.type('gone.ts');
		await page.keyboard.press('Escape');
		await expect(field(page)).toHaveCount(0);
		await expect(row(page, 'main.py')).toBeFocused();

		await choose(page, 'foo', 'New file…');
		await page.keyboard.type('gone.ts');
		await row(page, 'Cargo.toml').click({ modifiers: ['ControlOrMeta'] });
		await expect(field(page)).toHaveCount(0);
		await expect(row(page, 'Cargo.toml')).toBeFocused();
		await expect(row(page, 'Cargo.toml')).toHaveClass(/bg-secondary text-foreground/);
		expect(await createCalls(page)).toEqual([]);
	});

	test('@smoke a click that leaves the field reaches the row it was aimed at', async ({ page }) => {
		await openTree(page);
		await choose(page, 'main.py', 'New file…');
		await row(page, 'Cargo.toml').click();
		await expect(field(page)).toHaveCount(0);
		await expect(page.getByTestId('file-tab')).toHaveText(/Cargo\.toml/);

		await choose(page, 'main.py', 'New file…');
		await row(page, 'Cargo.toml').click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Rename…' }).click();
		await expect(page.getByTestId('rename-file')).toHaveValue('Cargo.toml');
		await expect(field(page)).toHaveCount(0);
	});

	test('@smoke a name that is taken, empty or a path is refused, and the text is kept', async ({
		page,
	}) => {
		const panel = await openTree(page);
		await choose(page, 'foo', 'New file…');
		await page.keyboard.press('Enter');
		await expect(panel.getByRole('alert')).toHaveText('A name is required.');

		await field(page).fill('src/a.ts');
		await page.keyboard.press('Enter');
		await expect(panel.getByRole('alert')).toHaveText('A name cannot contain a path separator.');

		await field(page).fill('README.md');
		await page.keyboard.press('Enter');
		await expect(panel.getByRole('alert')).toHaveText('“README.md” already exists in this folder.');
		await expect(field(page)).toHaveValue('README.md');
		await expect(field(page)).toBeFocused();
	});

	test('@smoke a folder that links out of the project does not offer them', async ({ page }) => {
		await openTree(page);
		await row(page, 'vendor').click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'New file…' })).toBeDisabled();
		await expect(page.getByRole('menuitem', { name: 'New folder…' })).toBeDisabled();
	});

	test('@smoke closing the panel gives the name up', async ({ page }) => {
		await openTree(page);
		await choose(page, 'main.py', 'New file…');
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		await expect(row(page, 'main.py')).toBeVisible();
		await expect(field(page)).toHaveCount(0);
	});
});
