import { expect, type Page, test } from '@playwright/test';
import { fixtureWithFileTree } from './fixtures';
import { openTree, ROOT, row } from './fileTree';

/**
 * Files on the system clipboard, from the file tree and into it
 * (specs/05-features.md F12, ADR-0126). A browser's clipboard takes no files, so
 * the mock keeps them, and this is what the shell is asked for.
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

const pasteRow = (page: Page) => page.getByRole('menuitem', { name: /^Paste/ });

async function paste(page: Page, into: string) {
	await row(page, into).click({ button: 'right' });
	await pasteRow(page).click();
}

const pasted = (page: Page) =>
	page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'paste_files')
			.map((c) => c.args),
	);

function fixtureWithClipboard(clipboardFiles: string[] | 'unreachable') {
	return { ...fixtureWithFileTree(), clipboardFiles };
}

test.describe('pasting files into the file tree', () => {
	test('@smoke into a closed folder, which opens, with the copies selected', async ({ page }) => {
		const files = ['/Users/dev/Desktop/cover.png', '/Users/dev/Desktop/brief.md'];
		await openTree(page, fixtureWithClipboard(files));
		await paste(page, 'apps');

		await expect(row(page, 'apps')).toHaveAttribute('aria-expanded', 'true');
		await expect(row(page, 'cover.png')).toBeFocused();
		await expect(row(page, 'brief.md')).toBeVisible();
		expect(await pasted(page)).toEqual([{ paths: files, into: `${ROOT}/apps` }]);
	});

	test('@smoke what the tree copied, beside the file that was clicked', async ({ page }) => {
		await openTree(page);
		await copy(page, 'main.py');
		await paste(page, 'Cargo.toml');
		await expect(row(page, 'main copy.py')).toBeFocused();
		expect(await pasted(page)).toEqual([{ paths: [`${ROOT}/main.py`], into: ROOT }]);
	});

	test('@smoke the row is off with nothing to paste, and asks again each time', async ({
		page,
	}) => {
		await openTree(page);
		await row(page, 'apps').click({ button: 'right' });
		await expect(pasteRow(page)).toHaveText('Paste');
		await expect(pasteRow(page)).toBeDisabled();
		await page.keyboard.press('Escape');

		await copy(page, 'main.py');
		await row(page, 'apps').click({ button: 'right' });
		await expect(pasteRow(page)).toBeEnabled();
		// The files are read only once somebody asks to paste them.
		expect(
			await page.evaluate(() =>
				(window.__FACTORAI_TEST_CALLS__ ?? []).filter((c) => c.name === 'clipboard_files'),
			),
		).toEqual([]);
	});

	test('@smoke a WSL window says why', async ({ page }) => {
		await openTree(page, fixtureWithClipboard('unreachable'));
		await row(page, 'apps').click({ button: 'right' });
		await expect(pasteRow(page)).toHaveText('Paste (not readable in WSL)');
		await expect(pasteRow(page)).toBeDisabled();
	});

	test('@smoke a folder that links out of the project does not offer it', async ({ page }) => {
		await openTree(page, fixtureWithClipboard(['/Users/dev/a.md']));
		await row(page, 'apps').click({ button: 'right' });
		await expect(pasteRow(page)).toBeEnabled();
		await page.keyboard.press('Escape');

		await row(page, 'vendor').click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Reveal' })).toBeEnabled();
		await expect(pasteRow(page)).toBeDisabled();
	});

	test('@smoke a clipboard that gives nothing after all is said', async ({ page }) => {
		const fixture = fixtureWithClipboard(['/Users/dev/a.md']);
		await openTree(page, fixture);
		await row(page, 'apps').click({ button: 'right' });
		await expect(pasteRow(page)).toBeEnabled();
		await page.evaluate(() => {
			if (window.__FACTORAI_TEST__) window.__FACTORAI_TEST__.clipboardFiles = [];
		});
		await pasteRow(page).click();

		await expect(page.locator('[data-toaster]')).toContainText('The clipboard gave no files.');
		await expect(row(page, 'apps')).toBeFocused();
		await expect(row(page, 'apps')).toHaveAttribute('aria-expanded', 'false');
		expect(await pasted(page)).toEqual([]);
	});

	test('@smoke into the root, where one that fails is said and the others are there', async ({
		page,
	}) => {
		const fixture = fixtureWithClipboard(['/Users/dev/a.md', '/Users/dev/b.md']);
		await openTree(page, {
			...fixture,
			pasteRefuses: { '/Users/dev/a.md': 'permission denied copying /Users/dev/a.md' },
		});
		await paste(page, 'foo');
		const toast = page.locator('[data-toaster]');
		await expect(toast).toContainText('Could not paste 1 of 2 items');
		await expect(toast).toContainText('permission denied');
		await expect(row(page, 'b.md')).toBeFocused();
		expect(await pasted(page)).toEqual([
			{ paths: ['/Users/dev/a.md', '/Users/dev/b.md'], into: ROOT },
		]);
	});
});
