import { expect, test, type Locator, type Page } from '@playwright/test';
import {
	FOO_ID,
	fixtureTwoSessionsOneProject,
	installMockBridge,
	routineFixture,
} from './fixtures';

const terminal = 'mock-terminal-id';
const auth = 'session-uuid-001';
const settings = 'session-uuid-002';
const authReply = 'The middleware now rejects expired sessions.';
const settingsReply = 'The settings modal saves the selected theme.';

function fixture() {
	return {
		...fixtureTwoSessionsOneProject(),
		unread: [auth, settings].map((sessionId, i) => ({
			projectId: FOO_ID,
			sessionId,
			activityAt: 100 + i,
			activityTurn: 42,
			reply: i ? settingsReply : authReply,
		})),
	};
}

async function emit(page: Page, event: string, payload: unknown) {
	await page.evaluate(({ event, payload }) => window.__FACTORAI_EMIT__?.(event, payload), {
		event,
		payload,
	});
}

async function calls(page: Page, command: string) {
	return page.evaluate(
		(name) =>
			window.__FACTORAI_TEST_CALLS__?.filter((c) => c.name === name).map((c) => c.args) ?? [],
		command,
	);
}

/** The mark sets its own colour and the ring takes it (DESIGN.md § Status Dot). */
async function ringMatches(mark: Locator, token: string) {
	const colors = await mark.evaluate((el, token) => {
		const probe = document.createElement('i');
		probe.style.color = `var(${token})`;
		el.append(probe);
		const expected = getComputedStyle(probe).color;
		probe.remove();
		const ring = el.querySelector(':scope > span');
		const svg = el.querySelector(':scope > svg');
		return {
			expected,
			ring: ring && getComputedStyle(ring).borderTopColor,
			centre: svg ? getComputedStyle(svg).stroke : getComputedStyle(el).backgroundColor,
		};
	}, token);
	expect(colors.ring).toBe(colors.expected);
	expect(colors.centre).toBe(colors.expected);
}

async function output(page: Page, text: string) {
	await emit(page, 'terminal:data', { id: terminal, bytesB64: btoa(text + '\r\n') });
	await expect(
		page.locator('.xterm-rows').getByText(text, { exact: false }).first(),
	).toBeAttached();
}

test('@smoke read a stopped result without starting its agent or reading its neighbour', async ({
	page,
}) => {
	await installMockBridge(page, fixture());
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await page.getByRole('button', { name: 'Expand foo' }).click();
	const marks = page.locator('aside [data-unread="true"]');
	await expect(marks).toHaveCount(2);
	await expect(marks.first()).toHaveAccessibleName('Unread reply');
	await ringMatches(marks.first(), '--foreground');
	await page.getByRole('button', { name: /Read latest reply from Refactor/ }).click();
	await expect(page.getByRole('dialog')).toContainText(authReply);
	await expect(marks).toHaveCount(1);
	await page.keyboard.press('Escape');
	await expect(page.getByRole('button', { name: /Read latest reply from Wire/ })).toBeVisible();
	expect(await calls(page, 'terminal_spawn')).toHaveLength(0);
	expect(await calls(page, 'mark_session_viewed')).toMatchObject([
		{ activity: { sessionId: auth } },
	]);
});

test('@smoke the reply dialog renders the markdown an agent wrote', async ({ page }) => {
	const fx = fixture();
	fx.unread[0].reply = [
		'## Summary',
		'',
		'The middleware now rejects **expired** sessions:',
		'Tokens are checked first.',
		'',
		'- checks `exp` on every request',
		'- see [RFC 7519](https://www.rfc-editor.org/rfc/rfc7519)',
		'',
		'See [notes](./NOTES.md) and ![chart](https://example.com/c.png).',
		'',
		'[![](https://ci.example.com/badge.svg)](https://ci.example.com/run)',
		'',
		'<script>alert(1)</script>',
	].join('\n');
	await installMockBridge(page, fx);
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await page.getByRole('button', { name: /Read latest reply from Refactor/ }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('heading', { name: 'Summary' })).toBeVisible();
	await expect(dialog.locator('strong')).toHaveText('expired');
	await expect(dialog.getByRole('listitem')).toHaveCount(2);
	await expect(dialog.locator('code')).toHaveText('exp');
	await expect(dialog).not.toContainText('**');
	// A soft line break stays a line break (innerText follows white-space).
	expect(await dialog.getByText(/rejects expired sessions/).innerText()).toContain(
		'sessions:\nTokens',
	);
	// Web links open in the browser and never navigate the webview.
	const url = page.url();
	await dialog.getByRole('link', { name: 'RFC 7519' }).click();
	expect(page.url()).toBe(url);
	// A relative link and an image stay text; a badge link keeps a name.
	await expect(dialog.getByRole('link', { name: 'notes' })).toHaveCount(0);
	await expect(dialog).toContainText('See notes and chart.');
	await expect(dialog.locator('img')).toHaveCount(0);
	await expect(dialog.getByRole('link', { name: 'image' })).toBeVisible();
	// Raw HTML is shown as literal text, never as an element.
	await expect(dialog).toContainText('<script>alert(1)</script>');
	await expect(dialog.locator('script')).toHaveCount(0);
});

test('@smoke reading a reply leaves the background process icon in place', async ({ page }) => {
	await installMockBridge(page, fixture());
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await page.getByText('Refactor the auth middleware').click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await emit(page, 'terminal:status', {
		id: terminal,
		status: 'awaiting_process',
		lastActivity: Date.now(),
	});
	const header = page.locator('main header');
	const mark = header.getByRole('img', { name: /Waiting on a background process/ });
	await expect(mark).toHaveAccessibleName('Waiting on a background process · Unread reply');
	await expect(mark.locator('svg')).toBeVisible();
	await expect(mark.locator('span')).toBeVisible();
	await ringMatches(mark, '--primary');
	await emit(page, 'terminal:status', {
		id: terminal,
		status: 'working',
		lastActivity: Date.now(),
	});
	await ringMatches(
		header.getByRole('img', { name: 'Working · Unread reply' }),
		'--status-working',
	);
	await emit(page, 'terminal:status', {
		id: terminal,
		status: 'awaiting_process',
		lastActivity: Date.now(),
	});
	await expect(mark).toBeVisible();
	// The ring takes no layout space and still clears the title (DESIGN.md).
	const tab = page.getByTestId('session-tabs');
	const ring = tab.locator('[data-unread="true"] span');
	await expect(ring).toBeVisible();
	const bounds = await ring.boundingBox();
	const title = await tab.getByText('Refactor the auth middleware').boundingBox();
	if (!bounds || !title) throw Error('missing tab ring or title');
	expect(bounds.x + bounds.width).toBeLessThan(title.x);
	await output(page, authReply);
	await expect(mark).toHaveAccessibleName('Waiting on a background process');
	await expect(mark.locator('span')).toHaveCount(0);
	await expect(mark.locator('svg')).toBeVisible();
});

test('@smoke visible replies acknowledge only the selected session and preserve permission and work', async ({
	page,
}) => {
	await installMockBridge(page, fixture());
	await page.addInitScript(() =>
		localStorage.setItem(
			'factorai.prefs',
			JSON.stringify({ state: { notifyEnabled: false }, version: 1 }),
		),
	);
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await page.getByText('Refactor the auth middleware').click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	const read = page.getByRole('button', { name: /Read latest reply from Refactor/ });
	await expect(read).toBeVisible();
	await emit(page, 'tauri://blur', {});
	await emit(page, 'terminal:status', {
		id: terminal,
		status: 'awaiting_process',
		attention: 'permission',
		lastActivity: Date.now(),
	});
	await output(page, authReply);
	await page.getByRole('button', { name: 'Expand foo' }).click();
	await expect(page.locator('aside [data-unread="true"]')).toHaveCount(2);
	expect(await calls(page, 'mark_session_viewed')).toHaveLength(0);
	// The ring is independent of the pending request in the centre.
	const request = page.locator('main header [data-unread="true"]');
	await expect(request).toHaveAccessibleName(/Permission needed.*Unread reply/);
	// The ring is steady: nothing in a list of sessions moves (DESIGN.md § Status Dot).
	const ring = request.locator('span');
	await ringMatches(request, '--primary');
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await expect(ring).toBeVisible();
	await expect(ring).toHaveCSS('animation-name', 'none');
	await expect(page.getByTestId('session-tabs').locator('[data-unread="true"] span')).toHaveCSS(
		'animation-name',
		'none',
	);
	await emit(page, 'tauri://focus', {});
	await expect(request).toHaveCount(0);
	await expect(page.getByTestId('session-tabs').locator('[data-unread="true"]')).toHaveCount(0);
	await expect(
		page.locator('main header').getByRole('img', { name: /^Permission needed/ }),
	).toBeVisible();
	await expect(read).toHaveCount(0);
	await expect(page.locator('aside [data-unread="true"]')).toHaveCount(1);
	await expect(page.locator('main header').getByText('Permission needed')).toBeVisible();
	await page.getByRole('button', { name: 'Close session' }).click();
	await expect(page.getByText('Close this session?')).toBeVisible();
	expect(await calls(page, 'terminal_write')).toHaveLength(0);
	expect(await calls(page, 'notification.notify')).toHaveLength(0);
});

test('@smoke a tabless routine stays unread until its terminal is shown', async ({ page }) => {
	const fx = fixture();
	const routine = routineFixture();
	const run = fx.sessionsByProject?.[FOO_ID]?.[1];
	if (!run) throw new Error('Missing fixture run');
	Object.assign(run, {
		routineId: routine.id,
		routineName: routine.name,
		routineStartedAt: Date.now(),
	});
	await installMockBridge(page, {
		...fx,
		pendingRoutineFires: [
			{
				sessionId: settings,
				projectId: FOO_ID,
				routineId: routine.id,
				routineName: routine.name,
				prompt: routine.prompt,
				openTab: false,
				cwd: '/home/alice/code/foo',
			},
		],
	});
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await expect(page.getByTestId('routine-pane').locator('.xterm')).toBeAttached();
	// xterm intentionally skips offscreen paints. This output is visible
	// only once the session adopts its routine host.
	await emit(page, 'terminal:data', { id: terminal, bytesB64: btoa(settingsReply + '\r\n') });
	await expect(page.getByRole('button', { name: /Read latest reply from Wire/ })).toBeVisible();
	expect(await calls(page, 'mark_session_viewed')).toHaveLength(0);
	await page.locator('main').getByText('Wire the settings modal').click();
	await expect
		.poll(() => calls(page, 'mark_session_viewed'))
		.toMatchObject([{ activity: { sessionId: settings } }]);
	expect(await calls(page, 'terminal_spawn')).toHaveLength(1);
});

test('@smoke Codex adoption reads by the rollout id only after the reply appears', async ({
	page,
}) => {
	const fx = fixture();
	await installMockBridge(page, {
		...fx,
		settings: { agentDefault: 'codex' },
		unread: fx.unread.slice(1),
	});
	await page.goto(`/#/projects/${FOO_ID}/sessions/provisional`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await emit(page, 'session:adopted', {
		id: terminal,
		provisional: 'provisional',
		adopted: settings,
		projectId: FOO_ID,
	});
	await expect(page).toHaveURL(new RegExp(settings));
	await expect(page.getByRole('button', { name: /Read latest reply from Wire/ })).toBeVisible();
	await output(page, 'Welcome to Codex');
	expect(await calls(page, 'mark_session_viewed')).toHaveLength(0);
	await output(page, settingsReply);
	await expect
		.poll(() => calls(page, 'mark_session_viewed'))
		.toMatchObject([{ activity: { sessionId: settings } }]);
	expect(await calls(page, 'terminal_spawn')).toHaveLength(1);
});

test('@smoke a new reply arriving while reading stays unread and leaves the dialog alone', async ({
	page,
}) => {
	await installMockBridge(page, fixture());
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await emit(page, 'tauri://blur', {});
	const read = page.getByRole('button', { name: /Read latest reply from Refactor/ });
	await read.click();
	await expect(page.getByRole('dialog')).toContainText(authReply);
	await page.evaluate((id) => {
		const row = window.__FACTORAI_TEST__?.unread?.find((a) => a.sessionId === id);
		if (!row) throw Error('missing unread session');
		row.activityTurn++;
		row.reply = 'The regression suite also passed.';
		window.__FACTORAI_EMIT__?.('sessions:changed', {
			projectId: row.projectId,
			sessionIds: [id],
			issues: false,
			pullRequests: false,
		});
	}, auth);
	await emit(page, 'tauri://focus', {});
	await expect
		.poll(() => calls(page, 'mark_session_viewed'))
		.toMatchObject([{ activity: { sessionId: auth, activityTurn: 42 } }]);
	await expect(page.getByRole('dialog')).toContainText(authReply);
	await page.keyboard.press('Escape');
	await read.click();
	await expect(page.getByRole('dialog')).toContainText('The regression suite also passed.');
	await expect.poll(() => calls(page, 'mark_session_viewed')).toHaveLength(2);
});

test('@smoke a short reply is not a substring of the terminal welcome screen', async ({ page }) => {
	const fx = fixture();
	fx.unread[0].reply = 'No';
	await installMockBridge(page, fx);
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await page.getByText('Refactor the auth middleware').click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await output(page, 'Nothing to resume');
	await page.getByRole('button', { name: 'Expand foo' }).click();
	const marks = page.locator('aside [data-unread="true"]');
	await expect(marks).toHaveCount(2);
	await output(page, 'No');
	await expect(marks).toHaveCount(1);
});

test('@smoke a reply that ends in a link is read once its ending is on screen', async ({
	page,
}) => {
	const fx = fixture();
	fx.unread[0].reply =
		'The fix is in review.\n\n[Official Codex documentation](https://example.com/codex/app-server)';
	await installMockBridge(page, fx);
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await page.getByText('Refactor the auth middleware').click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	const mark = page.locator('main header [data-unread="true"]');
	await output(page, 'The fix is in review.');
	await expect(mark).toHaveCount(1);
	// Painted, but then scrolled out of view: history is not on screen.
	await emit(page, 'tauri://blur', {});
	await output(page, 'Official Codex documentation (https://example.com/codex/app-server)');
	await emit(page, 'terminal:data', { id: terminal, bytesB64: btoa('later\r\n'.repeat(200)) });
	await expect(page.locator('.xterm-rows').getByText('Official Codex')).toHaveCount(0);
	await page.locator('.xterm:visible').hover();
	await page.mouse.wheel(0, -100_000);
	await expect(page.locator('.xterm-rows').getByText('Official Codex')).toBeAttached();
	await emit(page, 'tauri://focus', {});
	await expect(mark).toHaveCount(1);
	expect(await calls(page, 'mark_session_viewed')).toHaveLength(0);
	await page.mouse.wheel(0, 100_000);
	await expect(page.locator('.xterm-rows').getByText('Official Codex')).toHaveCount(0);
	await output(page, 'Official Codex documentation (https://example.com/codex/app-server)');
	await expect(mark).toHaveCount(0);
});

test('@smoke alternating replies keep both open session lists in tab order', async ({ page }) => {
	await installMockBridge(page, fixture());
	await page.goto('/');
	await page.getByRole('button', { name: 'Expand foo' }).click();
	const sidebar = page.getByTestId(`sidebar-sessions-${FOO_ID}`).getByRole('link');
	await sidebar.filter({ hasText: 'Wire' }).click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await sidebar.filter({ hasText: 'Refactor' }).click();
	await expect(page.locator('main header')).toContainText('Refactor');
	await page.locator('aside').getByText('foo', { exact: true }).click();
	const project = page.getByRole('main').getByRole('link', { name: /Wire|Refactor/ });
	for (const [step, id] of [auth, settings, auth, settings].entries()) {
		const turns = 90 + step;
		await page.evaluate(
			({ projectId, id, turns }) => {
				const fx = window.__FACTORAI_TEST__;
				if (!fx?.sessionsByProject || !fx.unread) throw Error('missing fixture');
				fx.sessionsByProject[projectId] = fx.sessionsByProject[projectId].map((row) =>
					row.id === id ? { ...row, updatedAt: Date.now() + turns * 1000, turnCount: turns } : row,
				);
				fx.unread = fx.unread.map((reply) =>
					reply.sessionId === id ? { ...reply, activityTurn: turns } : reply,
				);
				window.__FACTORAI_EMIT__?.('sessions:changed', {
					projectId,
					sessionIds: [id],
					issues: false,
					pullRequests: false,
				});
			},
			{ projectId: FOO_ID, id, turns },
		);
		await expect(page.getByText(new RegExp(turns + ' turns'))).toBeVisible();
		for (const rows of [sidebar, project]) {
			await expect(rows.first()).toContainText('Wire');
			await expect(rows.nth(1)).toContainText('Refactor');
		}
	}
});
