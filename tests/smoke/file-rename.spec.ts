import { expect, type Page, test } from '@playwright/test';
import {
	fixtureFileTreeInTwoCheckouts,
	fixtureWithFileTree,
	installMockBridge,
	type TestFixture,
} from './fixtures';

const ROOT = '/home/alice/code/foo';

/**
 * Renaming from the file tree (specs/05-features.md F12, ADR-0126).
 *
 * The mock renames in the fixture, so what these prove is the tree, the field and
 * what follows the file. That nothing is ever overwritten is `services::file_ops`'
 * own tests.
 */
async function openTree(page: Page, fixture: TestFixture = fixtureWithFileTree()) {
	await installMockBridge(page, fixture);
	await page.goto('/');
	await page.locator('aside').first().getByText('foo').click();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	return page.getByTestId('file-tree-panel');
}

const row = (page: Page, name: string) =>
	page.getByTestId('file-tree-panel').getByRole('button', { name, exact: true });

const field = (page: Page) => page.getByTestId('rename-file');

async function openField(page: Page, name: string) {
	await row(page, name).click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Rename…' }).click();
	await expect(field(page)).toBeFocused();
}

/** What is selected in the field, which is what the next key replaces. */
const selection = (page: Page) =>
	field(page).evaluate((el: HTMLInputElement) =>
		el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
	);

test.describe('renaming from the file tree', () => {
	test('@smoke the menu turns the name into a field, selected up to its extension', async ({
		page,
	}) => {
		await openTree(page);
		await openField(page, 'main.py');
		await expect.poll(() => selection(page)).toBe('main');

		await page.keyboard.type('server');
		await page.keyboard.press('Enter');

		await expect(row(page, 'server.py')).toBeFocused();
		await expect(row(page, 'main.py')).toHaveCount(0);
		await expect(field(page)).toHaveCount(0);
	});

	test('@smoke F2 renames the row that has focus, and Escape puts the name back', async ({
		page,
	}) => {
		await openTree(page);
		// A modified click selects without opening, so focus stays on the row.
		await row(page, 'Cargo.toml').click({ modifiers: ['ControlOrMeta'] });
		await page.keyboard.press('F2');
		await expect(field(page)).toBeFocused();

		await page.keyboard.type('gone');
		await page.keyboard.press('Escape');

		await expect(field(page)).toHaveCount(0);
		await expect(row(page, 'Cargo.toml')).toBeFocused();
	});

	test('@smoke a name that is taken is refused with the reason, and the text is kept', async ({
		page,
	}) => {
		const panel = await openTree(page);
		await openField(page, 'main.py');
		await field(page).fill('README.md');
		await page.keyboard.press('Enter');

		await expect(panel.getByRole('alert')).toHaveText('“README.md” already exists in this folder.');
		await expect(field(page)).toHaveValue('README.md');
		await expect(field(page)).toBeFocused();

		// The same field takes a name that is free.
		await field(page).fill('app.py');
		await page.keyboard.press('Enter');
		await expect(row(page, 'app.py')).toBeVisible();
		await expect(row(page, 'README.md')).toBeVisible();
	});

	test('@smoke an empty name and a path are refused, and leaving the field gives up', async ({
		page,
	}) => {
		const panel = await openTree(page);
		await openField(page, 'main.py');
		await field(page).fill('');
		await page.keyboard.press('Enter');
		await expect(panel.getByRole('alert')).toHaveText('A name is required.');

		await field(page).fill('apps/main.py');
		await page.keyboard.press('Enter');
		await expect(panel.getByRole('alert')).toHaveText('A name cannot contain a path separator.');

		await row(page, 'knip.jsonc').click({ modifiers: ['ControlOrMeta'] });
		await expect(field(page)).toHaveCount(0);
		await expect(panel.getByRole('alert')).toHaveCount(0);
		await expect(row(page, 'main.py')).toBeVisible();
	});

	test('@smoke an open file keeps its tab and its unsaved edits', async ({ page }) => {
		await openTree(page);
		await row(page, 'Cargo.toml').dblclick();
		const editor = page.getByTestId('file-viewer').locator('.monaco-editor').first();
		await editor.click();
		await page.keyboard.press('ControlOrMeta+Home');
		await page.keyboard.type('# typed');
		await expect(editor).toContainText('# typed');

		await openField(page, 'Cargo.toml');
		await page.keyboard.type('Config');
		await page.keyboard.press('Enter');

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByRole('tab')).toHaveCount(1);
		await expect(viewer.getByRole('tab', { name: 'Config.toml' })).toBeVisible();
		await expect(viewer.locator('.monaco-editor').first()).toContainText('# typed');
		await expect(viewer.getByRole('button', { name: 'Save' })).toBeEnabled();
	});

	test('@smoke a renamed folder stays open, and a file in it stays in the viewer', async ({
		page,
	}) => {
		const fixture = fixtureWithFileTree();
		const readme = fixture.files?.[`${ROOT}/README.md`];
		if (!readme || !fixture.files) throw new Error('the fixture has no README');
		fixture.files[`${ROOT}/apps/index.ts`] = { ...readme, path: `${ROOT}/apps/index.ts` };
		await openTree(page, fixture);
		await row(page, 'apps').click();
		await row(page, 'index.ts').click();

		await openField(page, 'apps');
		await expect.poll(() => selection(page)).toBe('apps');
		await page.keyboard.type('packages');
		await page.keyboard.press('Enter');

		await expect(row(page, 'packages')).toHaveAttribute('aria-expanded', 'true');
		await expect(row(page, 'index.ts')).toBeVisible();
		await expect.poll(() => decodeURIComponent(page.url())).toContain(`${ROOT}/packages/index.ts`);
	});

	test('@smoke one row is renamed however many are selected, and never the root', async ({
		page,
	}) => {
		await openTree(page);
		await row(page, 'main.py').click({ modifiers: ['ControlOrMeta'] });
		await row(page, 'Cargo.toml').click({ modifiers: ['ControlOrMeta'] });
		await openField(page, 'main.py');
		await expect(field(page)).toHaveCount(1);
		await page.keyboard.press('Escape');

		await row(page, 'foo').click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Rename…' })).toBeDisabled();
		await page.keyboard.press('Escape');
		await row(page, 'foo').focus();
		await page.keyboard.press('F2');
		await expect(field(page)).toHaveCount(0);
	});

	test('@smoke a folder a session is running in asks first, and can go on', async ({ page }) => {
		const fixture = fixtureFileTreeInTwoCheckouts();
		const project = fixture.projects?.[0];
		const session = project && fixture.sessionsByProject?.[project.id]?.[0];
		const linked = project && fixture.gitWorktrees?.[project.realPath]?.[1];
		if (!project || !session || !linked) throw new Error('the fixture has no session');
		linked.path = `${ROOT}/apps/wt`;
		fixture.liveTerminals = [
			{
				id: 'pty-1',
				sessionId: session.id,
				projectId: project.id,
				status: 'waiting_input',
				attention: null,
				signal: null,
				promptReady: true,
				lastActivity: 0,
				kind: 'agent',
				clientKey: null,
				cwd: `${ROOT}/apps`,
				agent: 'claude',
				modes: [],
			},
		];
		await openTree(page, fixture);
		await openField(page, 'apps');
		await page.keyboard.type('packages');
		await page.keyboard.press('Enter');

		const dialog = page.getByTestId('confirm-rename-in-use');
		await expect(dialog.getByTestId('folder-uses')).toContainText(session.title);
		await expect(dialog.getByTestId('folder-uses')).toContainText('feature-x');

		// Cancelling keeps the text, so changing your mind costs nothing.
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(field(page)).toHaveValue('packages');
		await expect(field(page)).toBeFocused();

		await page.keyboard.press('Enter');
		await dialog.getByRole('button', { name: 'Rename anyway' }).click();
		await expect(row(page, 'packages')).toBeVisible();
	});
});
