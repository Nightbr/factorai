import { expect, test, type Page } from '@playwright/test';
import { ALPHA_ID, ZULU_ID, fixtureTwoProjectsManySessions, installMockBridge } from './fixtures';

const chord = 'ControlOrMeta+Shift+a';
const approval = 'zulu-session-01';
const question = 'zulu-session-02';
const other = 'alpha-session-1';
const count = (page: Page, name: string) =>
	page.evaluate(
		(name) => window.__FACTORAI_TEST_CALLS__?.filter((c) => c.name === name).length ?? 0,
		name,
	);

async function start(
	page: Page,
	sessionId: string,
	projectId: string,
	status: string,
	attention: string | null = null,
) {
	await page.evaluate(
		({ sessionId, projectId }) => {
			const fixture = window.__FACTORAI_TEST__;
			if (!fixture) throw new Error('fixture missing');
			fixture.terminalSpawnId = 'pty-' + sessionId;
			window.__FACTORAI_EMIT__?.('routine:fire', {
				projectId,
				sessionId,
				openTab: false,
				routineId: 'r-' + sessionId,
				routineName: 'Nightly triage',
				prompt: 'Check builds',
				cwd: '/home/alice/code/zulu',
			});
		},
		{ sessionId, projectId },
	);
	await expect
		.poll(() =>
			page.evaluate(
				(id) =>
					window.__FACTORAI_TEST_CALLS__?.some(
						(c) => c.name === 'terminal_resize' && c.args?.id === id,
					),
				'pty-' + sessionId,
			),
		)
		.toBe(true);
	await page.evaluate(
		({ sessionId, status, attention }) =>
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id: 'pty-' + sessionId,
				status,
				attention,
				lastActivity: Date.now(),
			}),
		{ sessionId, status, attention },
	);
}

async function setup(page: Page) {
	await installMockBridge(page, fixtureTwoProjectsManySessions());
	await page.goto('/');
	await expect(page.getByTestId('sidebar-search')).toBeVisible();
}

test('@smoke keyboard cycles across projects and tabless sessions in the empty palette order', async ({
	page,
}) => {
	await setup(page);
	await start(page, other, ALPHA_ID, 'waiting_input');
	await start(page, question, ZULU_ID, 'waiting_input', 'question');
	await start(page, approval, ZULU_ID, 'awaiting_process', 'permission');
	await start(page, 'zulu-session-03', ZULU_ID, 'awaiting_process');
	await page.keyboard.press('ControlOrMeta+k');
	const rows = page.locator('[data-testid^="palette-session-"]');
	await expect(rows.nth(0)).toContainText('Permission needed');
	await expect(rows.nth(1)).toContainText('Question to answer');
	await expect(rows.nth(2)).toContainText('Ready');
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	for (const id of [approval, question, other, approval]) {
		await page.keyboard.press(chord);
		await expect(page).toHaveURL(new RegExp(id));
		await expect(page.locator('main .xterm:visible textarea')).toBeFocused();
	}
	await expect(page.locator('main header')).toContainText('Permission needed');
	await page.keyboard.press('ControlOrMeta+w');
	await expect(page.getByText('Close this session?')).toBeVisible();
	expect(await count(page, 'terminal_write')).toBe(0);
	expect(await count(page, 'terminal_spawn')).toBe(4);
});

test('@smoke a stopped result opens read-only from both attention entry points', async ({
	page,
}) => {
	const fx = fixtureTwoProjectsManySessions();
	await installMockBridge(page, {
		...fx,
		unread: [
			{
				sessionId: other,
				projectId: ALPHA_ID,
				activityAt: 100,
				activityTurn: 3,
				reply: 'All builds passed.',
			},
		],
	});
	await page.goto('/');
	await expect(page.getByTestId('sidebar-search')).toBeVisible();
	await start(page, approval, ZULU_ID, 'working');
	await page.evaluate(
		(id) => window.__FACTORAI_EMIT__?.('terminal:exit', { id, code: 4, killed: false }),
		'pty-' + approval,
	);
	await page.keyboard.press(chord);
	await expect(page.getByRole('dialog')).toContainText('exited with code 4');
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+k');
	await expect(page.getByTestId('palette-session-' + other)).toContainText('Unread reply');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('dialog')).toContainText('All builds passed.');
	await expect.poll(() => count(page, 'mark_session_viewed')).toBe(1);
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.keyboard.press(chord);
	await expect(page.getByText('No other sessions need attention')).toBeVisible();
	expect(await count(page, 'terminal_spawn')).toBe(1);
});

test('@smoke rebound attention chord follows adoption and drops a disappeared target', async ({
	page,
}) => {
	await page.addInitScript(() =>
		localStorage.setItem(
			'factorai.prefs',
			JSON.stringify({ state: { keymapOverrides: { nextAttention: 'Mod+Shift+Y' } }, version: 1 }),
		),
	);
	await setup(page);
	await start(page, 'provisional', ALPHA_ID, 'waiting_input');
	await page.evaluate(
		({ adopted, projectId }) => {
			window.__FACTORAI_EMIT__?.('session:adopted', {
				id: 'pty-provisional',
				provisional: 'provisional',
				adopted,
				projectId,
			});
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id: 'pty-provisional',
				status: 'waiting_input',
				signal: 'action_required',
				attention: null,
				lastActivity: 120,
			});
		},
		{ adopted: other, projectId: ALPHA_ID },
	);
	await page.keyboard.press(chord);
	await expect(page).not.toHaveURL(/sessions/);
	await page.keyboard.press('ControlOrMeta+Shift+y');
	await expect(page).toHaveURL(new RegExp(other));
	await start(page, question, ZULU_ID, 'waiting_input', 'question');
	await page.evaluate(
		(id) => window.__FACTORAI_EMIT__?.('terminal:exit', { id, code: 0, killed: false }),
		'pty-' + question,
	);
	await page.keyboard.press('ControlOrMeta+Shift+y');
	await expect(page.getByText('No other sessions need attention')).toBeVisible();
	await expect(page).toHaveURL(new RegExp(other));
	expect(await count(page, 'terminal_spawn')).toBe(2);
});
