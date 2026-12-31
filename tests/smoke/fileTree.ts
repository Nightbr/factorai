import type { Page } from '@playwright/test';
import { fixtureWithFileTree, installMockBridge, type TestFixture } from './fixtures';

/** The folder of the project in `fixtureWithFileTree`. */
export const ROOT = '/home/alice/code/foo';

/** Open that project with the file tree showing, and answer with the panel. */
export async function openTree(page: Page, fixture: TestFixture = fixtureWithFileTree()) {
	await installMockBridge(page, fixture);
	await page.goto('/');
	await page.locator('aside').first().getByText('foo').click();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	return page.getByTestId('file-tree-panel');
}

export const row = (page: Page, name: string) =>
	page.getByTestId('file-tree-panel').getByRole('button', { name, exact: true });
