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

/**
 * The Actions group (F32, ADR-0087): the keymap registry's palette actions,
 * run through the same handlers their chords call.
 */
test.describe('the command palette, actions', () => {
	const mac = process.platform === 'darwin';

	test('@smoke an action leads when it is the best match, with its chord, and Enter runs it', async ({
		page,
	}) => {
		await installMockBridge(page, fixture());
		await page.goto(`/#/projects/${ALPHA_ID}`);
		await page.getByTestId('sidebar-search').click();
		await page.getByTestId('palette-input').fill('settings');

		const row = page.getByTestId('palette-action-openSettings');
		await expect(row).toContainText('Open settings');
		await expect(row).toContainText(mac ? '⌘ ,' : 'Ctrl+,');
		// The group holding the best match is drawn first, and selected.
		const firstGroup = page.locator('[cmdk-group]').first();
		await expect(firstGroup).toContainText('Actions');
		await expect(row).toHaveAttribute('data-selected', 'true');

		await page.keyboard.press('Enter');
		await expect(page.getByTestId('palette-input')).toHaveCount(0);
		await expect(page.getByTestId('settings-modal')).toBeVisible();
	});

	test('@smoke an action runs with focus back where it was', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.goto('/');
		const html = page.locator('html');
		await expect(html).toHaveAttribute('data-theme', 'dark');
		const trigger = page.getByTestId('sidebar-search');
		await trigger.click();
		await page.getByTestId('palette-input').fill('theme');
		await page.getByTestId('palette-action-switchTheme').click();

		// System, then Light: a choice that holds against the dark OS.
		await expect(html).toHaveAttribute('data-theme', 'light');
		await expect(trigger).toBeFocused();
	});

	test('@smoke an action with nowhere to run is not listed', async ({ page }) => {
		await installMockBridge(page, fixture());
		// No project in front: nothing to start a session in or open a shell in,
		// and no session tabs to step through.
		await page.goto('/');
		await page.getByTestId('sidebar-search').click();
		await page.getByTestId('palette-input').fill('new');
		await expect(page.getByTestId('palette-action-newSessionIn')).toBeVisible();
		await expect(page.getByTestId('palette-action-newSession')).toHaveCount(0);
		await page.getByTestId('palette-input').fill('terminal');
		await expect(page.getByTestId('palette-action-openTerminal')).toHaveCount(0);
		await page.getByTestId('palette-input').fill('next tab');
		await expect(page.getByTestId('palette-action-nextTab')).toHaveCount(0);
		// What depends on focus is never listed (F32).
		await page.getByTestId('palette-input').fill('close');
		await expect(page.getByTestId('palette-action-closeFocusedTab')).toHaveCount(0);
	});

	test('@smoke an empty field ends with the actions that start work', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto(`/#/projects/${ALPHA_ID}`);
		await page.getByTestId('sidebar-search').click();

		const actions = page.locator('[data-testid^="palette-action-"]');
		await expect(actions).toHaveCount(4);
		await expect(actions.nth(0)).toHaveAttribute('data-testid', 'palette-action-newSession');
		await expect(actions.nth(1)).toHaveAttribute('data-testid', 'palette-action-newSessionIn');
		await expect(actions.nth(2)).toHaveAttribute('data-testid', 'palette-action-openTerminal');
		await expect(actions.nth(3)).toHaveAttribute('data-testid', 'palette-action-addProject');
		await expect(page.locator('[cmdk-group]').last()).toContainText('Actions');
	});

	test('@smoke Open a terminal opens a shell in the project in front', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto(`/#/projects/${ALPHA_ID}`);
		await page.getByTestId('sidebar-search').click();
		await page.getByTestId('palette-input').fill('open a terminal');
		await page.keyboard.press('Enter');
		await expect(page.getByTestId('palette-input')).toHaveCount(0);
		await expect(page.getByTestId('shell-footer').getByText('zsh', { exact: true })).toBeVisible();
	});

	test('@smoke New session in… steps to the projects, Backspace goes back', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await page.getByTestId('sidebar-search').click();
		const input = page.getByTestId('palette-input');
		await input.fill('new session in');
		await page.getByTestId('palette-action-newSessionIn').click();

		// The same dialog, a second list: the projects to start in.
		await expect(input).toHaveAttribute('placeholder', 'New session in…');
		await expect(input).toHaveValue('');
		await expect(page.getByTestId(`palette-new-session-${ALPHA_ID}`)).toBeVisible();
		await expect(page.getByTestId(`palette-new-session-${ZULU_ID}`)).toBeVisible();

		await page.keyboard.press('Backspace');
		await expect(input).toHaveAttribute(
			'placeholder',
			'Search sessions, projects, routines, actions…',
		);

		await page.getByTestId('palette-input').fill('new session in');
		await page.keyboard.press('Enter');
		await page.getByTestId('palette-input').fill('alpha');
		await page.keyboard.press('Enter');
		await expect(page.getByTestId('palette-input')).toHaveCount(0);
		await expect(page).toHaveURL(new RegExp(`/projects/${ALPHA_ID}/sessions/`));
	});

	test('@smoke a new action is a settings row to bind, and its chord shows in the palette', async ({
		page,
	}) => {
		await installMockBridge(page, fixture());
		await page.goto('/?settings=keyboard');
		const modal = page.getByTestId('settings-modal');
		const row = modal.getByTestId('shortcut-switchTheme');
		await expect(row).toHaveText('Unbound');
		await row.click();
		await page.keyboard.press('ControlOrMeta+Shift+Y');
		await expect(row).toHaveText(mac ? '⇧ ⌘ Y' : 'Ctrl+Shift+Y');
		await page.getByTestId('settings-save').click();
		await expect(modal).toHaveCount(0);

		await page.getByTestId('sidebar-search').click();
		await page.getByTestId('palette-input').fill('theme');
		await expect(page.getByTestId('palette-action-switchTheme')).toContainText(
			mac ? '⇧ ⌘ Y' : 'Ctrl+Shift+Y',
		);
	});
});
