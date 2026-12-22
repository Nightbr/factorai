import { expect, type Page, test } from '@playwright/test';
import {
	FOO_ID,
	fixtureGroupedProjects,
	fixtureOneProjectOneSession,
	fixtureTwoProjectsManySessions,
	fixtureWithFileTree,
	installMockBridge,
	PERSO_GROUP_ID,
	PRO_GROUP_ID,
	type TestFixture,
} from './fixtures';

/**
 * Something you asked for did not happen, and a toast says what and why
 * (specs/05-features.md § "Error UX", ADR-0065).
 *
 * Each of these used to do nothing visible, put a raw stack on screen, or flash
 * a red mark that gave no reason.
 */

const REASON = 'the backend said no';

function failing(fixture: TestFixture, ...commands: string[]): TestFixture {
	const refusal = { kind: 'Io', message: REASON };
	return { ...fixture, commandFails: Object.fromEntries(commands.map((c) => [c, refusal])) };
}

async function expectFailure(page: Page, title: string) {
	const toast = page.locator('[data-sonner-toast]');
	await expect(toast).toHaveCount(1);
	await expect(toast).toContainText(title);
	// The reason, without the `AppError` kind the title makes redundant.
	await expect(toast).toContainText(REASON);
	await expect(toast).not.toContainText('Io:');
	await expect(page.locator('#factorai-error-notice')).toHaveCount(0);
}

async function projectMenu(page: Page) {
	await page.getByTestId(`project-row-${FOO_ID}`).click({ button: 'right' });
}

async function sessionMenu(page: Page) {
	await page.getByRole('button', { name: 'Expand foo' }).click();
	await page
		.getByTestId(`sidebar-sessions-${FOO_ID}`)
		.getByRole('link', { name: /Refactor the auth middleware/ })
		.click({ button: 'right' });
}

async function openSession(page: Page) {
	await page.getByRole('button', { name: 'Expand foo' }).click();
	await page.getByRole('link', { name: /Refactor the auth middleware/ }).click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
}

test.describe('failures you asked for', () => {
	test('@smoke a tracker that was not set', async ({ page }) => {
		await installMockBridge(page, failing(fixtureOneProjectOneSession(), 'set_project_tracker'));
		await page.goto('/');
		await projectMenu(page);
		await page.getByTestId(`project-tracker-${FOO_ID}`).hover();
		await page.getByTestId(`project-tracker-none-${FOO_ID}`).click();
		await expectFailure(page, 'Could not change the issue tracker');
	});

	test('@smoke a session that would not start', async ({ page }) => {
		await installMockBridge(page, failing(fixtureOneProjectOneSession(), 'start_session'));
		await page.goto('/');
		await projectMenu(page);
		await page.getByTestId(`new-session-${FOO_ID}`).click();
		await expectFailure(page, 'Could not start a session');
	});

	test('@smoke a session that would not close keeps its tab', async ({ page }) => {
		await installMockBridge(page, failing(fixtureOneProjectOneSession(), 'terminal_kill'));
		await page.goto('/');
		await openSession(page);
		await page.getByRole('button', { name: 'Close session' }).click();
		await page.getByRole('button', { name: /Close & kill session/ }).click();
		await expectFailure(page, 'Could not close the session');
		await expect(page.getByTestId('session-tabs').getByRole('tab')).toHaveCount(1);
	});

	test('@smoke a project that would not go is still listed', async ({ page }) => {
		await installMockBridge(page, failing(fixtureOneProjectOneSession(), 'remove_project'));
		await page.goto('/');
		await projectMenu(page);
		await page.getByTestId(`remove-project-${FOO_ID}`).click();
		await expectFailure(page, 'Could not remove the project');
		await expect(page.getByTestId(`project-row-${FOO_ID}`)).toBeVisible();
	});

	test('@smoke a pin that did not take', async ({ page }) => {
		await installMockBridge(page, failing(fixtureOneProjectOneSession(), 'set_session_pinned'));
		await page.goto('/');
		await sessionMenu(page);
		await page.getByRole('menuitem', { name: 'Pin session' }).click();
		await expectFailure(page, 'Could not pin the session');
	});

	test('@smoke a transcript path that could not be copied leaves no tick', async ({ page }) => {
		await installMockBridge(
			page,
			failing(fixtureOneProjectOneSession(), 'session_transcript_path'),
		);
		await page.goto('/');
		await sessionMenu(page);
		await page.getByRole('menuitem', { name: 'Copy transcript path' }).click();
		await expectFailure(page, 'Could not copy the transcript path');
		await expect(page.getByTestId('session-path-copied')).toHaveCount(0);
	});

	test('@smoke a group that could not be created', async ({ page }) => {
		await installMockBridge(page, failing(fixtureGroupedProjects(), 'create_group'));
		await page.goto('/');
		await page.getByRole('button', { name: 'Add a project or group' }).click();
		await page.getByTestId('new-group').click();
		await expectFailure(page, 'Could not create the group');
	});

	test('@smoke a group that could not be renamed keeps its name', async ({ page }) => {
		await installMockBridge(page, failing(fixtureGroupedProjects(), 'rename_group'));
		await page.goto('/');
		await page.getByTestId(`group-${PRO_GROUP_ID}`).locator('> div').click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Rename…' }).click();
		await page.keyboard.type('Work');
		await page.keyboard.press('Enter');
		await expectFailure(page, 'Could not rename the group');
		await expect(page.getByTestId(`group-${PRO_GROUP_ID}`)).not.toContainText('Work');
	});

	test('@smoke a file with no app to open it, or no file manager to show it', async ({ page }) => {
		await installMockBridge(page, failing(fixtureWithFileTree(), 'open', 'reveal_in_file_manager'));
		await page.goto('/');
		await page.locator('aside').first().getByText('foo').click();
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		const row = page.getByTestId('file-tree-panel').getByRole('button', { name: 'README.md' });

		await row.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Open in default app' }).click();
		await expectFailure(page, 'Could not open it in another app');
		await page.getByRole('button', { name: 'Close toast' }).click();

		await row.click({ button: 'right' });
		const reveal = process.platform === 'darwin' ? 'Reveal in Finder' : 'Reveal in file manager';
		await page.getByRole('menuitem', { name: reveal, exact: true }).click();
		await expectFailure(page, 'Could not reveal it in the file manager');
	});

	test('@smoke a link the desktop would not open, over the dialog it is in', async ({ page }) => {
		await installMockBridge(page, failing(fixtureOneProjectOneSession(), 'open'));
		await page.goto('/?settings=about');
		await page.getByRole('button', { name: 'Open on GitHub' }).click();
		await expectFailure(page, 'Could not open the link');
		await expect(page.getByTestId('settings-modal')).toBeVisible();
	});

	test('@smoke a tab that would not close stays', async ({ page }) => {
		await installMockBridge(page, failing(fixtureOneProjectOneSession(), 'terminal_kill'));
		await page.goto('/');
		await openSession(page);
		await page.getByRole('button', { name: 'Close Refactor the auth middleware' }).click();
		await page.getByRole('button', { name: /Close & kill session/ }).click();
		await expectFailure(page, 'Could not close the session');
		await expect(page.locator('.xterm:visible')).toBeVisible();
	});

	test('@smoke a sidebar that would not be rearranged goes back', async ({ page }) => {
		await installMockBridge(page, failing(fixtureTwoProjectsManySessions(), 'reorder_sidebar'));
		await page.goto('/');
		const rows = page.locator('[data-testid^="project-row-"]');
		await expect(rows.first()).toContainText('zulu');
		await page.getByRole('link', { name: 'zulu' }).focus();
		await page.keyboard.press('Alt+ArrowDown');
		await expectFailure(page, 'Could not save the new arrangement');
		await expect(rows.first()).toContainText('zulu');
	});

	test('@smoke a group that could not be removed is still there', async ({ page }) => {
		await installMockBridge(page, failing(fixtureGroupedProjects(), 'remove_group'));
		await page.goto('/');
		await page.getByTestId(`group-${PERSO_GROUP_ID}`).locator('> div').click({ button: 'right' });
		await page.getByTestId(`remove-group-${PERSO_GROUP_ID}`).click();
		await expectFailure(page, 'Could not remove the group');
		await expect(page.getByTestId(`group-${PERSO_GROUP_ID}`)).toBeVisible();
	});

	test('@smoke a profile that was not assigned', async ({ page }) => {
		const profile = {
			agent: 'claude' as const,
			configDir: '/home/mock/.claude',
			isDefault: true,
			isAppDefault: true,
			missing: false,
			createdAt: 0,
		};
		await installMockBridge(page, {
			...failing(fixtureOneProjectOneSession(), 'set_project_profile'),
			profiles: [
				{ ...profile, id: 'profile-default', name: 'Personal' },
				{ ...profile, id: 'profile-2', name: 'Work', isDefault: false, isAppDefault: false },
			],
		});
		await page.goto('/');
		await projectMenu(page);
		await page.getByTestId(`project-profile-${FOO_ID}`).click();
		await page.getByTestId(`project-profile-${FOO_ID}-profile-2`).click();
		await expectFailure(page, 'Could not change the profile');
	});

	test('@smoke the reason and the close button are legible in the light theme', async ({
		page,
	}) => {
		// Sonner colours both for its own dark theme, over ours.
		await page.emulateMedia({ colorScheme: 'light' });
		await installMockBridge(page, failing(fixtureOneProjectOneSession(), 'start_session'));
		await page.goto('/');
		await projectMenu(page);
		await page.getByTestId(`new-session-${FOO_ID}`).click();
		await expectFailure(page, 'Could not start a session');
		const muted = await page.getByTestId('update-check').evaluate((el) => {
			const probe = document.createElement('span');
			probe.className = 'text-muted-foreground';
			el.append(probe);
			const color = getComputedStyle(probe).color;
			probe.remove();
			return color;
		});
		const toast = page.locator('[data-sonner-toast]');
		await expect(toast.locator('[data-description]')).toHaveCSS('color', muted);
		await expect(toast.locator('[data-close-button]')).toHaveCSS('color', muted);
	});
});
