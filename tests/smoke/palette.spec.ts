import { expect, test } from '@playwright/test';
import {
	ALPHA_ID,
	ZULU_ID,
	fixtureTwoProjectsManySessions,
	fixtureWithSearchHits,
	installMockBridge,
	routineFixture,
} from './fixtures';

/**
 * The command palette on `Mod+K` (specs/05-features.md F32, ADR-0081).
 *
 * Opened by the sidebar's Search trigger in most of these: CDP keystrokes are
 * not a reliable way to press `Mod` chords (ADR-0046), and the trigger is the
 * same `show()` the binding calls. One test presses the chord displayed for
 * this platform and checks the resulting focus.
 */
const DIGEST = routineFixture({
	id: 'routine-0000-4000-8000-0000000000aa',
	projectId: ALPHA_ID,
	name: 'Weekly digest',
});

function fixture() {
	return { ...fixtureTwoProjectsManySessions(), routinesByProject: { [ALPHA_ID]: [DIGEST] } };
}

test.describe('the command palette', () => {
	test('@smoke the sidebar trigger shows its chord and opens the palette', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');

		const trigger = page.getByTestId('sidebar-search');
		await expect(trigger).toContainText('Search');
		await expect(trigger).toContainText(/K/);
		await trigger.click();

		await expect(page.getByTestId('palette-input')).toBeFocused();
		await expect(page.getByRole('dialog')).toBeVisible();
		// The keys that drive it, under the list.
		const footer = page.getByTestId('palette-footer');
		await expect(footer).toContainText('Navigate');
		await expect(footer).toContainText('Open');
		await expect(footer).toContainText('Close');
	});

	test('@smoke Mod+K opens it from anywhere', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await expect(page.getByTestId('sidebar-search')).toContainText(
			process.platform === 'darwin' ? '⌘ K' : 'Ctrl+K',
		);
		await page.keyboard.press('ControlOrMeta+k');
		await expect(page.getByTestId('palette-input')).toBeFocused();
	});

	test('@smoke an empty field lists recent sessions, newest first, and projects', async ({
		page,
	}) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await page.getByTestId('sidebar-search').click();

		const list = page.getByTestId('palette-list');
		await expect(list.getByText('Recent sessions')).toBeVisible();
		// Eight recent sessions, not all thirteen: the newest zulu task leads.
		const sessions = list.locator('[data-testid^="palette-session-"]');
		await expect(sessions).toHaveCount(8);
		await expect(sessions.first()).toContainText('Zulu task 11');
		await expect(list.getByTestId(`palette-project-${ZULU_ID}`)).toBeVisible();
		await expect(list.getByTestId(`palette-project-${ALPHA_ID}`)).toBeVisible();
		// Routines wait for a query.
		await expect(list.getByTestId(`palette-routine-${DIGEST.id}`)).toHaveCount(0);
	});

	test('@smoke typing reaches an old session, and Enter opens it', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await page.getByTestId('sidebar-search').click();

		// Zulu task 0 is the oldest: outside the empty state's recent eight.
		await page.getByTestId('palette-input').fill('zulu task 0');
		await expect(page.getByTestId('palette-session-zulu-session-00')).toBeVisible();
		await page.keyboard.press('Enter');

		await expect(page).toHaveURL(new RegExp(`/projects/${ZULU_ID}/sessions/zulu-session-00`));
		await expect(page.getByRole('dialog')).toHaveCount(0);
	});

	test('@smoke a project opens its page', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await page.getByTestId('sidebar-search').click();
		await page.getByTestId('palette-input').fill('alpha');
		await page.getByTestId(`palette-project-${ALPHA_ID}`).click();
		await expect(page).toHaveURL(new RegExp(`/projects/${ALPHA_ID}(\\?|$)`));
	});

	test('@smoke a routine opens its editor on the Routines tab', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await page.getByTestId('sidebar-search').click();
		await page.getByTestId('palette-input').fill('digest');
		await page.getByTestId(`palette-routine-${DIGEST.id}`).click();

		await expect(page).toHaveURL(/tab=routines/);
		await expect(page.getByTestId('routine-name')).toHaveValue('Weekly digest');
		// The one-shot param is spent, so a reload does not reopen the editor.
		await expect(page).not.toHaveURL(/routine=/);
	});

	test('@smoke a session is found by what was said in it, with the excerpt', async ({ page }) => {
		await installMockBridge(page, fixtureWithSearchHits());
		await page.goto('/');
		await page.getByTestId('sidebar-search').click();
		// "jwt" is nowhere in the title: only the conversation says it.
		await page.getByTestId('palette-input').fill('jwt');

		const row = page.getByTestId('palette-session-session-uuid-001');
		await expect(row).toContainText('Refactor the auth middleware');
		await expect(page.getByTestId('palette-snippet-session-uuid-001')).toContainText('to use jwt');
		// No second kind of result: a session is a session.
		await expect(page.getByText(/transcripts/i)).toHaveCount(0);

		await page.keyboard.press('Enter');
		await expect(page).toHaveURL(/\/sessions\/session-uuid-001/);
	});

	test('@smoke a query that matches nothing says so', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await page.getByTestId('sidebar-search').click();
		await page.getByTestId('palette-input').fill('qqqq');
		await expect(page.getByTestId('palette-empty')).toBeVisible();
	});

	test('@smoke Escape closes it and gives focus back', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		const trigger = page.getByTestId('sidebar-search');
		await trigger.click();
		await expect(page.getByTestId('palette-input')).toBeFocused();

		await page.keyboard.press('Escape');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(trigger).toBeFocused();
	});
});
