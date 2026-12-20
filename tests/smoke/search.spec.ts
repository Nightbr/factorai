import { expect, test } from '@playwright/test';
import { fixtureWithSearchHits, installMockBridge } from './fixtures';

test.describe('full-text search', () => {
	test('@smoke the palette hands a query to transcript search, which opens a session', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithSearchHits());
		await page.goto('/');

		// The palette's last row hands the words to the full-text index (F32).
		await page.getByTestId('sidebar-search').click();
		await page.getByTestId('palette-input').fill('auth');
		await page.getByTestId('palette-transcripts').click();

		// The hit's title and snippet render on the search route. (Exact match
		// for the title — it's a substring of the snippet text below.)
		await expect(page.getByText('Refactor the auth middleware', { exact: true })).toBeVisible();
		await expect(page.getByText(/please refactor the auth middleware/i)).toBeVisible();

		// A hit names the project it came from — two projects routinely hold
		// sessions with the same title, so the title alone doesn't place it.
		const hit = page.locator('li', { hasText: 'Refactor the auth middleware' });
		await expect(hit.getByText('foo', { exact: true })).toBeVisible();
		await expect(hit.getByTestId('project-icon')).toBeVisible();

		// Clicking the hit opens that session's terminal view.
		await page.getByText(/please refactor the auth middleware/i).click();
		// Header names the session by title; the uuid is on the hover title (F6).
		await expect(page.locator('header').getByTitle('session-uuid-001')).toBeVisible();
		await expect(page.locator('.xterm:visible')).toBeVisible();
	});

	test('@smoke empty query shows the prompt, not a stale list', async ({ page }) => {
		await installMockBridge(page, fixtureWithSearchHits());
		await page.goto('/#/search?q=');
		// The prompt points at this page's own field: the sidebar has no field
		// (F32), and this route is reached from the palette's transcripts row.
		await expect(page.getByText(/Type above to search/i)).toBeVisible();
		await expect(page.getByTestId('search-field')).toBeVisible();
	});
});
