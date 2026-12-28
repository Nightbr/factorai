import { expect, test } from '@playwright/test';
import { FOO_ID, fixtureOneProjectOneSession, installMockBridge } from './fixtures';

const sessionId = 'session-uuid-001';
const url = `/#/projects/${FOO_ID}/sessions/${sessionId}`;

test('@smoke a process that finishes inside spawn leaves one marker and a working Restart', async ({
	page,
}) => {
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		shortTerminal: { text: 'first line\r\nlast line', code: 7 },
	});
	await page.goto(url);
	const screen = page.locator('.xterm:visible .xterm-rows');
	await expect(screen).toContainText(/first line\s*last line\s*\[process exited: 7\]/);
	await expect(screen.getByText(/process exited/)).toHaveCount(1);
	await page.getByRole('button', { name: 'Restart' }).click();
	await expect(page.getByRole('button', { name: 'Close session' })).toBeVisible();
	const ids = await page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'terminal_spawn')
			.map((c) => (c.args?.opts as { terminalId: string }).terminalId),
	);
	expect(new Set(ids).size).toBe(2);
	await page.evaluate(([old, fresh]) => {
		window.__FACTORAI_EMIT__?.('terminal:data', { id: old, bytesB64: btoa('stale') });
		window.__FACTORAI_EMIT__?.('terminal:data', { id: fresh, bytesB64: btoa('fresh') });
	}, ids);
	await expect(screen).toContainText('fresh');
	await expect(screen).not.toContainText(/stale|process exited/);
});

test('@smoke reload binds the live PTY and Codex adoption keeps the same xterm', async ({
	page,
}) => {
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		terminalListDelayMs: 400,
		liveTerminals: [
			{
				id: 'live-pty',
				sessionId,
				projectId: FOO_ID,
				kind: 'agent',
				agent: 'codex',
				status: 'working',
				clientKey: null,
				attention: null,
				signal: null,
				promptReady: false,
				lastActivity: Date.now(),
				cwd: '/home/alice/code/foo',
				modes: [],
			},
		],
	});
	await page.goto(url);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await page.reload();
	await page.waitForFunction(() =>
		window.__FACTORAI_TEST_CALLS__?.some((c) => c.name === 'terminal_output_resume'),
	);
	const screen = page.locator('.xterm:visible .xterm-rows');
	await expect(screen).toBeVisible();
	await page.evaluate(
		({ sessionId, projectId }) => {
			const id = 'live-pty';
			window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa('before\r\n') });
			window.__FACTORAI_EMIT__?.('session:adopted', {
				id,
				provisional: sessionId,
				adopted: 'thread-id',
				projectId,
			});
		},
		{ sessionId, projectId: FOO_ID },
	);
	await expect(page).toHaveURL(/sessions\/thread-id/);
	await page.evaluate(() =>
		window.__FACTORAI_EMIT__?.('terminal:data', { id: 'live-pty', bytesB64: btoa('after') }),
	);
	await expect(screen).toContainText(/before\s*after/);
	expect(
		await page.evaluate(() =>
			window.__FACTORAI_TEST_CALLS__?.filter((c) => c.name === 'terminal_spawn'),
		),
	).toEqual([]);
});

test('@smoke a tabless terminal drains on reload before its first visit', async ({ page }) => {
	const id = 'hidden-pty';
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		liveTerminals: [
			{
				id,
				sessionId,
				projectId: FOO_ID,
				kind: 'agent',
				agent: 'claude',
				status: 'working',
				clientKey: null,
				attention: null,
				signal: null,
				promptReady: false,
				lastActivity: Date.now(),
				cwd: '/home/alice/code/foo',
				modes: [],
			},
		],
	});
	await page.goto('/#/projects/' + FOO_ID);
	await page.waitForFunction(() =>
		window.__FACTORAI_TEST_CALLS__?.some((c) => c.name === 'terminal_output_resume'),
	);
	const epoch = await page.evaluate((id) => {
		const args = window.__FACTORAI_TEST_CALLS__?.find(
			(c) => c.name === 'terminal_output_resume',
		)?.args;
		const epoch = args?.epoch;
		for (const [source, line] of [
			[id, 'stale'],
			[epoch, 'ready'],
		]) {
			window.__FACTORAI_EMIT__?.('terminal:data', {
				id,
				epoch: source,
				through: 5,
				bytesB64: btoa(String(line)),
			});
		}
		return epoch;
	}, id);
	expect(epoch).toBeTruthy();
	await expect
		.poll(() =>
			page.evaluate(() =>
				window.__FACTORAI_TEST_CALLS__
					?.filter((c) => c.name === 'terminal_output_ack')
					.map((c) => c.args?.acks),
			),
		)
		.toEqual([[{ id, epoch, through: 5 }]]);
	await expect(page.getByTestId('routine-pane').locator('.xterm-rows')).toContainText('ready');
	await page.getByText('Refactor the auth middleware').first().click();
	const screen = page.locator('.xterm:visible .xterm-rows');
	await expect(screen).toContainText('ready');
	await expect(screen).not.toContainText('stale');
	await screen.click();
	await expect
		.poll(() =>
			page.evaluate(() =>
				window.__FACTORAI_TEST_CALLS__
					?.filter((c) => c.name === 'terminal_output_focus')
					.map((c) => c.args?.id),
			),
		)
		.toContain(id);
	expect(
		await page.evaluate(() =>
			window.__FACTORAI_TEST_CALLS__?.some((c) => c.name === 'terminal_spawn'),
		),
	).toBe(false);
});

/**
 * A program asks for the mouse once, as it starts. The xterm a reload builds
 * never heard it, so every click in a running Claude Code was lost while the
 * keyboard still worked (ADR-0120).
 */
for (const { kind, modes, clicks } of [
	{ kind: 'still reads the mouse', modes: [2004, 1004, 1049, 1003, 1006], clicks: true },
	{ kind: 'never asked for the mouse', modes: [2004], clicks: false },
]) {
	test(`@smoke after a reload a click reaches the program only if it ${kind}`, async ({ page }) => {
		const id = 'live-pty';
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			liveTerminals: [
				{
					id,
					sessionId,
					projectId: FOO_ID,
					kind: 'agent',
					agent: 'claude',
					status: 'waiting_input',
					clientKey: null,
					attention: 'question',
					signal: null,
					promptReady: false,
					lastActivity: Date.now(),
					cwd: '/home/alice/code/foo',
					modes,
				},
			],
		});
		await page.goto(url);
		const answer = page.locator('.xterm:visible .xterm-rows span', { hasText: '2. Banana' });
		await page.waitForFunction(() =>
			window.__FACTORAI_TEST_CALLS__?.some((c) => c.name === 'terminal_output_resume'),
		);
		await expect(page.locator('.xterm:visible')).toBeVisible();
		await page.evaluate(
			(id) =>
				window.__FACTORAI_EMIT__?.('terminal:data', {
					id,
					bytesB64: btoa('\x1b[2J\x1b[5;1H2. Banana'),
				}),
			id,
		);
		await answer.click({ position: { x: 4, y: 4 } });
		await page.keyboard.type('x');

		const written = () =>
			page.evaluate(() =>
				(window.__FACTORAI_TEST_CALLS__ ?? [])
					.filter((c) => c.name === 'terminal_write')
					.map((c) => String(c.args?.data ?? ''))
					.join(''),
			);
		// The key comes after the click, so once it is here the click would be too.
		await expect.poll(written).toContain('x');
		const press = '\x1b[<0;1;5M\x1b[<0;1;5m';
		if (clicks) expect(await written()).toContain(press);
		else expect(await written()).toBe('x');
	});
}
