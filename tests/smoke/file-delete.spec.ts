import { expect, type Page, test } from '@playwright/test';
import {
	fixtureFileTreeInTwoProjects,
	fixtureFileTreeWithSops,
	fixtureFolderInUse,
	fixtureWithFileTree,
} from './fixtures';
import { openTree, ROOT, row } from './fileTree';

/**
 * Deleting from the file tree (specs/05-features.md F12, ADR-0126).
 *
 * The mock removes from the fixture, so what these prove is the question, what is
 * asked of the trash, and what closes with the file. What the trash does is
 * `services::file_ops`' own tests.
 */
const dialog = (page: Page) => page.getByTestId('confirm-delete-files');

const trashCalls = (page: Page) =>
	page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'trash_paths')
			.map((c) => (c.args as { paths: string[] }).paths),
	);

async function select(page: Page, ...names: string[]) {
	for (const name of names) await row(page, name).click({ modifiers: ['ControlOrMeta'] });
}

async function chooseDelete(page: Page, name: string, item = 'Delete') {
	await row(page, name).click({ button: 'right' });
	await page.getByRole('menuitem', { name: item }).click();
	await expect(dialog(page)).toBeVisible();
}

test.describe('deleting from the file tree', () => {
	// The key follows the platform the webview reports, not the one the suite is on.
	test.use({
		userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)',
	});

	test('@smoke it asks first, and cancelling leaves the file and gives the row focus', async ({
		page,
	}) => {
		await openTree(page);
		await chooseDelete(page, 'main.py');
		await expect(dialog(page)).toContainText('Delete main.py?');
		await expect(dialog(page)).toContainText('moves to the trash');

		await dialog(page).getByRole('button', { name: 'Cancel' }).click();

		await expect(dialog(page)).toHaveCount(0);
		await expect(row(page, 'main.py')).toBeFocused();
		expect(await trashCalls(page)).toEqual([]);
	});

	test('@smoke the key deletes the row that has focus, and focus goes to its folder', async ({
		page,
	}) => {
		await openTree(page);
		await select(page, 'main.py');
		await page.keyboard.press('Delete');
		await dialog(page).getByRole('button', { name: 'Delete' }).click();

		await expect(row(page, 'main.py')).toHaveCount(0);
		await expect(row(page, 'foo')).toBeFocused();
		expect(await trashCalls(page)).toEqual([[`${ROOT}/main.py`]]);
	});

	test('@smoke a selection goes at once, a folder and what is in it as one', async ({ page }) => {
		await openTree(page);
		await row(page, 'apps').click();
		await expect(row(page, 'index.ts')).toBeVisible();
		await select(page, 'index.ts', 'main.py', 'foo');

		await chooseDelete(page, 'main.py', 'Delete 2 items');
		await expect(dialog(page)).toContainText('Delete 2 items?');
		await dialog(page).getByRole('button', { name: 'Delete' }).click();

		await expect(row(page, 'apps')).toHaveCount(0);
		await expect(row(page, 'foo')).toBeVisible();
		expect(await trashCalls(page)).toEqual([[`${ROOT}/apps`, `${ROOT}/main.py`]]);
	});

	test('@smoke unsaved edits are named, and go with the file and its tab', async ({ page }) => {
		await openTree(page);
		await row(page, 'main.py').dblclick();
		await row(page, 'Cargo.toml').dblclick();
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByRole('tab')).toHaveCount(2);
		const editor = viewer.locator('.monaco-editor').first();
		await editor.click();
		await page.keyboard.type('typed');
		await expect(viewer.getByRole('button', { name: 'Save' })).toBeEnabled();

		await chooseDelete(page, 'Cargo.toml');
		await expect(dialog(page).getByTestId('delete-unsaved')).toContainText('Cargo.toml');
		await dialog(page).getByRole('button', { name: 'Delete' }).click();

		await expect(viewer.getByRole('tab')).toHaveCount(1);
		await expect(viewer.getByRole('tab', { name: 'main.py' })).toBeVisible();
		await expect.poll(() => decodeURIComponent(page.url())).toContain(`${ROOT}/main.py`);

		// An agent makes a file with that name. It opens with its own text.
		await page.evaluate(
			([from, to]) => {
				const fixture = window.__FACTORAI_TEST__;
				const listing = fixture?.dirListings?.[from.slice(0, from.lastIndexOf('/'))];
				const file = fixture?.files?.[from];
				const entry = listing?.entries.find((e) => e.path === from);
				if (!fixture?.files || !listing || !file || !entry) throw new Error('no fixture file');
				fixture.files[to] = { ...file, path: to, contents: 'a new file' };
				listing.entries.push({ ...entry, path: to, name: 'Cargo.toml' });
			},
			[`${ROOT}/README.md`, `${ROOT}/Cargo.toml`],
		);
		await page.getByTestId('file-tree-panel').getByRole('button', { name: 'Refresh' }).click();
		await row(page, 'Cargo.toml').click();
		await expect(viewer.locator('.monaco-editor').first()).toContainText('a new file');
		await expect(viewer.getByRole('button', { name: 'Save' })).toBeDisabled();
	});

	test('@smoke a decrypted file with unsaved edits is named too', async ({ page }) => {
		await openTree(page, fixtureFileTreeWithSops());
		await row(page, 'secrets.yaml').click();
		await page.getByTestId('viewer-decrypt').click();
		const editor = page.getByTestId('file-view-editor');
		await expect(editor).toContainText('sk-live-abc123');
		await editor.click();
		await page.keyboard.type('typed');
		await expect(page.getByTestId('viewer-save')).toBeEnabled();

		await chooseDelete(page, 'secrets.yaml');
		await expect(dialog(page).getByTestId('delete-unsaved')).toContainText('secrets.yaml');
	});

	test('@smoke what was selected in another project is not in it', async ({ page }) => {
		await openTree(page, fixtureFileTreeInTwoProjects());
		await select(page, 'foo', 'main.py');
		await page.locator('aside').first().getByText('zulu').click();
		await expect(row(page, 'importer.ts')).toBeVisible();

		await select(page, 'importer.ts');
		await page.keyboard.press('Delete');
		await expect(dialog(page)).toContainText('Delete importer.ts?');
		await dialog(page).getByRole('button', { name: 'Delete' }).click();
		await expect(row(page, 'importer.ts')).toHaveCount(0);
		expect(await trashCalls(page)).toEqual([['/home/alice/code/zulu/importer.ts']]);
	});

	test('@smoke what the trash refuses stays, with its tab, and says why', async ({ page }) => {
		const fixture = fixtureWithFileTree();
		fixture.trashRefuses = { [`${ROOT}/Cargo.toml`]: 'The volume has no trash.' };
		await openTree(page, fixture);
		await row(page, 'Cargo.toml').dblclick();
		const viewer = page.getByTestId('file-viewer');
		await viewer.locator('.monaco-editor').first().click();
		await page.keyboard.type('typed');
		await expect(viewer.getByRole('button', { name: 'Save' })).toBeEnabled();
		await select(page, 'main.py');

		await chooseDelete(page, 'Cargo.toml', 'Delete 2 items');
		await dialog(page).getByRole('button', { name: 'Delete' }).click();

		await expect(row(page, 'main.py')).toHaveCount(0);
		await expect(row(page, 'Cargo.toml')).toBeVisible();
		await expect(viewer.getByRole('tab')).toHaveCount(1);
		await expect(viewer.locator('.monaco-editor').first()).toContainText('typed');
		await expect(page.locator('[data-toaster]')).toContainText(
			'1 of 2 items stayed. The volume has no trash.',
		);
	});

	test('@smoke one file that stays is named, and so is a call that fails', async ({ page }) => {
		const fixture = fixtureWithFileTree();
		fixture.trashRefuses = { [`${ROOT}/main.py`]: 'The volume has no trash.' };
		await openTree(page, fixture);
		await chooseDelete(page, 'main.py');
		await dialog(page).getByRole('button', { name: 'Delete' }).click();
		const toast = page.locator('[data-toaster]');
		await expect(toast).toContainText('Could not delete main.py');
		await expect(row(page, 'main.py')).toBeFocused();

		await page.evaluate(() => {
			const fx = window.__FACTORAI_TEST__;
			if (fx) fx.commandFails = { trash_paths: { kind: 'Process', message: 'The host is gone.' } };
		});
		await chooseDelete(page, 'main.py');
		await dialog(page).getByRole('button', { name: 'Delete' }).click();
		await expect(toast).toContainText('The host is gone.');
		await expect(dialog(page)).toHaveCount(0);
	});

	test('@smoke the root row does not offer it, by menu or by key', async ({ page }) => {
		await openTree(page);
		await row(page, 'foo').click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeDisabled();
		await page.keyboard.press('Escape');
		await row(page, 'foo').focus();
		await page.keyboard.press('Delete');
		await expect(dialog(page)).toHaveCount(0);
	});

	test('@smoke a folder in use says what each use loses', async ({ page }) => {
		const { fixture, session } = fixtureFolderInUse();
		await openTree(page, fixture);
		await chooseDelete(page, 'apps');

		const uses = dialog(page).getByTestId('folder-uses');
		await expect(uses).toContainText(session);
		await expect(uses).toContainText('feature-x');

		await dialog(page).getByRole('button', { name: 'Delete' }).click();
		await expect(row(page, 'apps')).toHaveCount(0);
	});
});

test.describe('on macOS', () => {
	test.use({
		userAgent:
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
	});

	test('@smoke the key is Cmd+Backspace, and the menu shows it', async ({ page }) => {
		await openTree(page);
		await row(page, 'main.py').click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Delete' })).toContainText('⌘⌫');
		await page.keyboard.press('Escape');

		await row(page, 'main.py').focus();
		await page.keyboard.press('Meta+Backspace');
		await expect(dialog(page)).toContainText('Delete main.py?');
	});
});
