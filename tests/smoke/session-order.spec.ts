import { expect, test } from '@playwright/test';
import { ZULU_ID, fixtureTwoProjectsManySessions, installMockBridge } from './fixtures';

/**
 * The sidebar and the project page rank a project's sessions the same way:
 * pinned, then live, then recency (specs/05-features.md F2). The project page
 * used to keep the backend's order, which cannot know which PTYs are live, so a
 * running session sat lower there than in the sidebar.
 *
 * The fixture's twelve sessions are oldest first, so `Zulu task 2` is near the
 * bottom by recency. Opening it gives it a live PTY.
 */
test('@smoke a running, older session leads both lists in the same order', async ({ page }) => {
	await installMockBridge(page, fixtureTwoProjectsManySessions());
	await page.goto('/');
	await page.getByRole('button', { name: 'Expand zulu' }).click();

	const sidebarRows = page.getByTestId(`sidebar-sessions-${ZULU_ID}`).getByRole('link');
	await expect(sidebarRows.first()).toHaveText(/Zulu task 11/);

	await sidebarRows.filter({ hasText: /Zulu task 2$/ }).click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await expect(sidebarRows.first()).toHaveText(/Zulu task 2/);

	// Through the sidebar's link rather than `page.goto`, so the live PTY the
	// ranking depends on is still in the store.
	await page.getByRole('link', { name: /more…/ }).click();
	await expect(page).toHaveURL(new RegExp(`#/projects/${ZULU_ID}$`));

	const pageRows = page.getByRole('main').getByRole('link', { name: /Zulu task/ });
	await expect(pageRows.first()).toHaveText(/Zulu task 2/);
	await expect(pageRows.nth(1)).toHaveText(/Zulu task 11/);

	// The sidebar's rows are a prefix of the page's, in the same order. Compared
	// by the session each row links to: a row's text runs the title into the
	// turn count, so it cannot be split back reliably.
	const hrefs = (rows: typeof pageRows) =>
		rows.evaluateAll((links) =>
			links.map((l) => l.getAttribute('href')).filter((h) => h?.includes('/sessions/')),
		);
	const sidebar = await hrefs(sidebarRows);
	const full = await hrefs(pageRows);
	expect(sidebar).toHaveLength(10);
	expect(full.slice(0, sidebar.length)).toEqual(sidebar);
});
