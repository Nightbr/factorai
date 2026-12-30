import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
	ALPHA_ID,
	FOO_ID,
	ZULU_ID,
	fixtureOneProjectOneSession,
	fixtureTwoProjectsManySessions,
	installMockBridge,
} from './fixtures';

/**
 * The right-click menu on a session tab (specs/05-features.md F16).
 *
 * It is the sidebar row's menu with `Close session` added, so what each item
 * does is covered by `pin-session`, `copy-session-path` and `delete-session`.
 * These cover what the strip owes it: the menu reaches the tab it was opened on,
 * the outcome shows there, and a delete that takes the tab away still reports.
 */
const SESSION_ID = 'session-uuid-001';
const SESSION_TITLE = 'Refactor the auth middleware';
const NEW_ID = 'aaaaaaaa-0000-4000-8000-00000000000a';

/** Restored tabs: stopped, and nothing spawned (F16). */
async function seedTabs(page: Page, tabs: Array<{ sessionId: string; projectId: string }>) {
	await page.addInitScript((t) => {
		window.localStorage.setItem(
			'factorai.terminals',
			JSON.stringify({ state: { tabs: t }, version: 1 }),
		);
	}, tabs);
}

async function commands(page: Page): Promise<string[]> {
	const calls = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
	return calls.map((c) => c.name);
}

test.describe('session tab menu', () => {
	test('@smoke right-clicking a tab offers the session menu and leaves you where you are', async ({
		page,
	}) => {
		await seedTabs(page, [
			{ sessionId: 'zulu-session-11', projectId: ZULU_ID },
			{ sessionId: 'zulu-session-02', projectId: ZULU_ID },
		]);
		await installMockBridge(page, fixtureTwoProjectsManySessions());
		await page.goto('/');
		const url = page.url();

		await page.getByRole('tab', { name: /Zulu task 2/ }).click({ button: 'right' });

		await expect(page.getByRole('menuitem')).toHaveText([
			'Pin session',
			'Copy transcript path',
			'Close session',
			'Delete session',
		]);
		// Asking what you can do with a stopped tab must not start it.
		expect(page.url()).toBe(url);
		expect(await commands(page)).not.toContain('terminal_spawn');
	});

	test('@smoke pinning from a tab pins that session', async ({ page }) => {
		await seedTabs(page, [
			{ sessionId: 'zulu-session-11', projectId: ZULU_ID },
			{ sessionId: 'zulu-session-02', projectId: ZULU_ID },
		]);
		await installMockBridge(page, fixtureTwoProjectsManySessions());
		await page.goto('/');
		await page.getByRole('button', { name: 'Expand zulu' }).click();
		const rows = page.getByTestId(`sidebar-sessions-${ZULU_ID}`).getByRole('link');
		await expect(rows.first()).toHaveText(/Zulu task 11/);

		const tab = page.getByRole('tab', { name: /Zulu task 2/ });
		await tab.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Pin session' }).click();
		await expect(rows.first()).toHaveText(/Zulu task 2/);

		// And the tab's menu knows it now.
		await tab.click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Unpin session' })).toBeVisible();
	});

	test('@smoke copying the transcript path marks the tab', async ({ page, context }) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await seedTabs(page, [{ sessionId: SESSION_ID, projectId: FOO_ID }]);
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');

		const tab = page.getByRole('tab', { name: new RegExp(SESSION_TITLE) });
		await tab.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Copy transcript path' }).click();

		await expect(tab.getByTestId('session-path-copied')).toBeVisible();
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
			`/mock/.claude/projects/-home-alice-code-foo/${SESSION_ID}.jsonl`,
		);
	});

	test('@smoke closing from the menu asks when the × would', async ({ page }) => {
		await installMockBridge(page, fixtureTwoProjectsManySessions());
		await page.goto('/');
		await page.getByRole('button', { name: 'Expand zulu' }).click();
		await page.getByRole('link', { name: /Zulu task 11/ }).click();
		await expect(page.locator('.xterm:visible')).toBeVisible();

		await page.getByRole('tab', { name: /Zulu task 11/ }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Close session' }).click();

		await expect(page.getByText('Close this session?')).toBeVisible();
		expect(await commands(page)).not.toContain('terminal_kill');

		await page.getByRole('button', { name: /Close & kill session/ }).click();
		await expect(page.getByTestId('session-tabs')).toHaveCount(0);
		expect(await commands(page)).toContain('terminal_kill');
	});

	test('@smoke closing a stopped tab from the menu does not ask', async ({ page }) => {
		await seedTabs(page, [{ sessionId: SESSION_ID, projectId: FOO_ID }]);
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');

		await page.getByRole('tab', { name: new RegExp(SESSION_TITLE) }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Close session' }).click();

		await expect(page.getByTestId('session-tabs')).toHaveCount(0);
		await expect(page.getByRole('dialog')).toHaveCount(0);
		// The tab went, the session did not.
		expect(await commands(page)).not.toContain('delete_session');
	});

	test('@smoke deleting a running session stops it first and takes its tab', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await page.locator('aside').getByText('foo').click();
		await page.getByText(SESSION_TITLE).first().click();
		await expect(page.locator('.xterm:visible')).toBeVisible();

		await page.getByRole('tab', { name: new RegExp(SESSION_TITLE) }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Delete session' }).click();

		const dialog = page.getByTestId('confirm-delete-session');
		await expect(dialog).toContainText(`Delete ${SESSION_TITLE}?`);
		expect(await commands(page)).not.toContain('delete_session');
		await expect(page.getByTestId('confirm-delete-session-yes')).toHaveText('Stop & delete');
		await page.getByTestId('confirm-delete-session-yes').click();

		await expect(dialog).toHaveCount(0);
		await expect(page.getByTestId('session-tabs')).toHaveCount(0);
		const names = await commands(page);
		expect(names.indexOf('terminal_kill')).toBeGreaterThanOrEqual(0);
		expect(names.indexOf('delete_session')).toBeGreaterThan(names.indexOf('terminal_kill'));
		await expect(page).not.toHaveURL(new RegExp(`sessions/${SESSION_ID}`));
	});

	test('@smoke a refused delete still says why once its tab has gone', async ({ page }) => {
		// The delete drops the tab before the trash answers. With this the only tab,
		// the whole strip goes, and the dialog has to outlive it.
		await seedTabs(page, [{ sessionId: SESSION_ID, projectId: FOO_ID }]);
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			commandFails: {
				delete_session: { kind: 'Io', message: 'no trash on this filesystem' },
			},
		});
		await page.goto('/');

		await page.getByRole('tab', { name: new RegExp(SESSION_TITLE) }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Delete session' }).click();
		await page.getByTestId('confirm-delete-session-yes').click();

		await expect(page.getByTestId('session-tabs')).toHaveCount(0);
		await expect(page.getByTestId('delete-session-error')).toContainText(
			'no trash on this filesystem',
		);
		await expect(page.getByTestId('confirm-delete-session')).toContainText(SESSION_TITLE);
	});

	test('@smoke a session with no transcript yet can only be closed', async ({ page }) => {
		await installMockBridge(page, { ...fixtureTwoProjectsManySessions(), newSessionId: NEW_ID });
		await page.goto('/');
		await page.getByRole('button', { name: 'Expand alpha' }).click();
		await page.getByRole('button', { name: 'New session in alpha' }).click();
		await expect(page.getByTestId(`sidebar-sessions-${ALPHA_ID}`)).toContainText('New session');

		await page.getByRole('tab', { name: new RegExp(NEW_ID.slice(0, 8)) }).click({
			button: 'right',
		});

		for (const name of ['Pin session', 'Copy transcript path', 'Delete session']) {
			await expect(page.getByRole('menuitem', { name })).toBeDisabled();
		}
		await expect(page.getByRole('menuitem', { name: 'Close session' })).toBeEnabled();
	});
});
