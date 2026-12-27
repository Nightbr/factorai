/**
 * F31 — a session you are not looking at tells the OS.
 *
 * The rules are pinned in vitest (`lib/notifications`, `lib/sessionNotifications`);
 * these tests own the wiring those cannot reach: that a `terminal:status` event
 * arriving at the root becomes a notification, that the route decides whether
 * you are looking, that Settings switches it off, and that a click on a banner
 * opens the session.
 *
 * No browser can show an OS banner, so the mock bridge records
 * `notification.notify` with the banner as its arguments, and a click is the
 * `notification:click` mock event.
 */
import { expect, type Page, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge, type TestFixture } from './fixtures';

const TERMINAL_ID = 'mock-terminal-id';
const SESSION_ID = 'session-uuid-001';

/** Longer than the 1.5s the centre holds a notice for, with room for a slow
 *  runner. Only used to prove that nothing was sent. */
const AFTER_WINDOW_MS = 2000;

type TerminalStatus = 'working' | 'awaiting_process' | 'waiting_input' | 'stopped';

/** Open the fixture's session, so there is a live PTY, and take it through the
 *  boot edge a real one starts with: idle title first, then a turn. The session
 *  ends up `working`, with a history, and on screen. */
async function openWorkingSession(
	page: Page,
	fixture: TestFixture = fixtureOneProjectOneSession(),
) {
	await installMockBridge(page, fixture);
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await page.getByText('Refactor the auth middleware').click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await emitStatus(page, 'waiting_input');
	await emitStatus(page, 'working');
	await expect(page.locator('main header [title="Working"]')).toHaveCount(1);
}

/** Switch on the banner for a finished turn, which is off by default. */
async function announceFinishedTurns(page: Page) {
	await page.addInitScript(() =>
		localStorage.setItem(
			'factorai.prefs',
			JSON.stringify({ state: { notifyKinds: { 'session-needs-input': true } }, version: 1 }),
		),
	);
}

async function emitStatus(
	page: Page,
	status: TerminalStatus,
	attention: 'permission' | 'question' | null = null,
) {
	await page.evaluate(
		({ id, status, attention }) => {
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id,
				status,
				attention,
				promptReady: status === 'waiting_input' && !attention,
				lastActivity: Date.now(),
			});
		},
		{ id: TERMINAL_ID, status, attention },
	);
}

/** Leave the session's route without closing it: the project page. */
async function lookAway(page: Page) {
	await page.evaluate(() => {
		const hash = window.location.hash;
		window.location.hash = hash.slice(0, hash.indexOf('/sessions/'));
	});
	await expect(page).not.toHaveURL(/\/sessions\//);
}

/** Every banner handed to the OS so far, as the mock bridge recorded it. */
async function banners(page: Page) {
	return page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((call) => call.name === 'notification.notify')
			.map((call) => call.args),
	);
}

test.describe('F31 desktop notifications', () => {
	test('@smoke a session blocked on a question while you are elsewhere sends one banner', async ({
		page,
	}) => {
		await openWorkingSession(page);
		await lookAway(page);

		await emitStatus(page, 'waiting_input', 'question');

		await expect.poll(() => banners(page)).toHaveLength(1);
		expect((await banners(page))[0]).toEqual({
			title: 'Refactor the auth middleware',
			body: 'Question to answer · foo',
			target: { type: 'session', sessionId: SESSION_ID, projectId: expect.any(String) },
		});
	});

	test('@smoke a finished turn says nothing while a queued message follows it (ADR-0116)', async ({
		page,
	}) => {
		await announceFinishedTurns(page);
		const card = { mentions: [], state: 'waiting' as const, error: null };
		const queue = {
			sessionId: SESSION_ID,
			terminalId: TERMINAL_ID,
			paused: null,
			cards: [{ ...card, id: 'one', text: 'Next' }],
		};
		await openWorkingSession(page, { ...fixtureOneProjectOneSession(), chatQueues: [queue] });
		await lookAway(page);

		await page.evaluate(
			(id) => window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa('\x1b[?2004h') }),
			TERMINAL_ID,
		);
		await emitStatus(page, 'waiting_input');
		await page.waitForTimeout(AFTER_WINDOW_MS);
		expect(await banners(page)).toHaveLength(0);

		// Interrupted: Rust pauses the queue before it reports the end of the turn.
		await emitStatus(page, 'working');
		await page.evaluate(
			(queue) => window.__FACTORAI_EMIT__?.('chat:queue', { ...queue, paused: 'interrupted' }),
			queue,
		);
		await emitStatus(page, 'waiting_input');
		await expect.poll(() => banners(page)).toHaveLength(1);
	});

	test('@smoke a queue that cannot go on says so, however its prompt was lost (ADR-0116)', async ({
		page,
	}) => {
		await announceFinishedTurns(page);
		const card = { mentions: [], state: 'waiting' as const, error: null };
		const queue = {
			sessionId: SESSION_ID,
			terminalId: TERMINAL_ID,
			paused: null,
			cards: [{ ...card, id: 'one', text: 'Next' }],
		};
		await openWorkingSession(page, { ...fixtureOneProjectOneSession(), chatQueues: [queue] });
		await lookAway(page);

		// The turn ends over input that someone left in Terminal.
		await page.evaluate(
			(id) =>
				window.__FACTORAI_EMIT__?.('terminal:status', {
					id,
					status: 'waiting_input',
					signal: 'done',
					promptReady: false,
				}),
			TERMINAL_ID,
		);
		await expect.poll(() => banners(page)).toHaveLength(1);

		// The prompt comes back, and the message cannot be delivered to it.
		await emitStatus(page, 'working');
		await page.evaluate(() => {
			const fixture = window.__FACTORAI_TEST__;
			if (fixture) fixture.chatFailure = { kind: 'Io', message: 'Check Terminal.' };
		});
		await emitStatus(page, 'waiting_input');
		await expect.poll(() => banners(page)).toHaveLength(2);
	});

	test('@smoke a Codex that reports nothing still asks through its title, with no reason to give', async ({
		page,
	}) => {
		await openWorkingSession(page);
		await lookAway(page);

		await page.evaluate((id) => {
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id,
				status: 'waiting_input',
				attention: null,
				signal: 'action_required',
				lastActivity: Date.now(),
			});
		}, TERMINAL_ID);

		await expect.poll(() => banners(page)).toHaveLength(1);
		expect((await banners(page))[0]).toMatchObject({ body: 'Decision needed · foo' });
	});

	test('@smoke a question Codex asks while it works on is announced, and it stays working', async ({
		page,
	}) => {
		await openWorkingSession(page);
		await lookAway(page);

		await page.evaluate((id) => {
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id,
				status: 'working',
				attention: 'question',
				signal: null,
				lastActivity: Date.now(),
			});
		}, TERMINAL_ID);

		await expect.poll(() => banners(page)).toHaveLength(1);
		expect((await banners(page))[0]).toMatchObject({ body: 'Question to answer · foo' });
		await page.getByText('Refactor the auth middleware').first().click();
		const header = page.locator('main header');
		await expect(header.getByText('Question to answer')).toBeVisible();
		await expect(header.getByText('Still working')).toBeVisible();
	});

	test('@smoke a finished turn sends nothing until its switch is on', async ({ page }) => {
		await openWorkingSession(page);
		await lookAway(page);

		await emitStatus(page, 'waiting_input');
		await page.waitForTimeout(AFTER_WINDOW_MS);
		expect(await banners(page)).toEqual([]);

		await page.getByRole('button', { name: 'Settings' }).click();
		await page.getByTestId('settings-nav-notifications').click();
		await page.getByTestId('settings-notify-session-needs-input').click();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		await emitStatus(page, 'working');
		await emitStatus(page, 'waiting_input');
		await expect.poll(() => banners(page)).toHaveLength(1);
		expect((await banners(page))[0]).toMatchObject({ body: 'Waiting for input · foo' });
	});

	test('@smoke the session on screen sends nothing while the window has focus', async ({
		page,
	}) => {
		await openWorkingSession(page);

		await emitStatus(page, 'waiting_input', 'question');
		await expect(page.locator('main header').getByText('Question to answer')).toBeVisible();

		await page.waitForTimeout(AFTER_WINDOW_MS);
		expect(await banners(page)).toEqual([]);
	});

	test('@smoke the session on screen does send once the window is behind another', async ({
		page,
	}) => {
		await openWorkingSession(page);
		// On its route, and nobody is looking: the case the feature is named for.
		await page.evaluate(() => window.__FACTORAI_EMIT__?.('tauri://blur', {}));

		await emitStatus(page, 'waiting_input', 'question');

		await expect.poll(() => banners(page)).toHaveLength(1);
		expect((await banners(page))[0]).toMatchObject({ body: 'Question to answer · foo' });
	});

	test('@smoke a session booting in the background is not announced, its first turn is', async ({
		page,
	}) => {
		await announceFinishedTurns(page);
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await page.locator('aside').getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();
		await lookAway(page);

		// The agent's first title, moments after the spawn: it is ready, which is
		// not it handing anything back.
		await emitStatus(page, 'waiting_input');
		await page.waitForTimeout(AFTER_WINDOW_MS);
		expect(await banners(page)).toEqual([]);

		// The same edge after a turn is news.
		await emitStatus(page, 'working');
		await emitStatus(page, 'waiting_input');
		await expect.poll(() => banners(page)).toHaveLength(1);
	});

	test('@smoke a session that ends by itself is announced', async ({ page }) => {
		await openWorkingSession(page);
		await lookAway(page);

		await page.evaluate((id) => {
			window.__FACTORAI_EMIT__?.('terminal:exit', { id, code: 0, killed: false });
		}, TERMINAL_ID);

		await expect.poll(() => banners(page)).toHaveLength(1);
		expect((await banners(page))[0]).toMatchObject({ body: 'Session ended · foo' });
	});

	test('@smoke a process factorai killed sends nothing', async ({ page }) => {
		await openWorkingSession(page);
		await lookAway(page);

		await page.evaluate((id) => {
			window.__FACTORAI_EMIT__?.('terminal:exit', { id, code: null, killed: true });
		}, TERMINAL_ID);

		await page.waitForTimeout(AFTER_WINDOW_MS);
		expect(await banners(page)).toEqual([]);
	});

	test('@smoke a click on a banner brings the window forward and opens the session', async ({
		page,
	}) => {
		await openWorkingSession(page);
		await lookAway(page);
		await emitStatus(page, 'waiting_input', 'question');
		await expect.poll(() => banners(page)).toHaveLength(1);
		const [banner] = await banners(page);

		await page.evaluate((extra) => {
			window.__FACTORAI_EMIT__?.('notification:click', { extra });
		}, banner?.target);

		await expect(page).toHaveURL(new RegExp(`/sessions/${SESSION_ID}`));
		const calls = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
		expect(calls.some((call) => call.name === 'window.focus')).toBe(true);
	});

	test('@smoke a click on a banner leaves an open Settings draft alone', async ({ page }) => {
		await openWorkingSession(page);
		await lookAway(page);
		await emitStatus(page, 'waiting_input', 'question');
		await expect.poll(() => banners(page)).toHaveLength(1);
		const [banner] = await banners(page);

		await page.getByRole('button', { name: 'Settings' }).click();
		await page.getByTestId('settings-nav-notifications').click();
		await page.getByTestId('settings-notify-session-exited').click();
		await expect(page.getByTestId('settings-dirty-notifications')).toBeVisible();

		await page.evaluate((extra) => {
			window.__FACTORAI_EMIT__?.('notification:click', { extra });
		}, banner?.target);

		await expect(page).toHaveURL(new RegExp(`/sessions/${SESSION_ID}`));
		await expect(page.getByTestId('settings-modal')).toBeVisible();
		await expect(page.getByTestId('settings-dirty-notifications')).toBeVisible();
	});

	test('@smoke Settings lists a switch per kind and the master switch silences them', async ({
		page,
	}) => {
		await openWorkingSession(page);
		await lookAway(page);

		await page.getByRole('button', { name: 'Settings' }).click();
		await page.getByTestId('settings-nav-notifications').click();
		await expect(page).toHaveURL(/[?&]settings=notifications/);

		const master = page.getByTestId('settings-notify-enabled');
		const blocked = page.getByTestId('settings-notify-session-blocked');
		const parked = page.getByTestId('settings-notify-session-awaiting-process');
		await expect(master).toBeChecked();
		await expect(blocked).toBeChecked();
		await expect(page.getByTestId('settings-notify-session-needs-input')).not.toBeChecked();
		await expect(page.getByTestId('settings-notify-session-exited')).toBeChecked();
		// The calm state is off until somebody asks for it (ADR-0077).
		await expect(parked).not.toBeChecked();

		await master.click();
		// Disabled, not hidden, and still showing the choice it will come back to.
		await expect(blocked).toBeDisabled();
		await expect(blocked).toBeChecked();
		await expect(page.getByTestId('settings-dirty-notifications')).toBeVisible();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		await emitStatus(page, 'waiting_input', 'question');
		await page.waitForTimeout(AFTER_WINDOW_MS);
		expect(await banners(page)).toEqual([]);
	});

	test('@smoke the test button sends at once, whatever the switches say', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=notifications');

		await page.getByTestId('settings-notify-enabled').click();
		await page.getByTestId('settings-notify-test').click();

		await expect(page.getByTestId('settings-notify-test-result')).toHaveText(
			'Sent to your desktop.',
		);
		expect(await banners(page)).toEqual([
			{ title: 'factorai', body: 'Notifications are working.', target: null },
		]);
	});

	test('@smoke the test button says so when the request is refused', async ({ page }) => {
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			notifyFails: 'no notification server',
		});
		await page.goto('/?settings=notifications');

		await page.getByTestId('settings-notify-test').click();

		await expect(page.getByTestId('settings-notify-test-result')).toHaveText(
			'Could not send: no notification server',
		);
	});
});

test('@smoke a decision over a running test sends one request and one later completion', async ({
	page,
}) => {
	await announceFinishedTurns(page);
	await openWorkingSession(page);
	await lookAway(page);
	await emitStatus(page, 'awaiting_process');
	await emitStatus(page, 'awaiting_process', 'permission');
	await emitStatus(page, 'awaiting_process', 'permission');
	await expect.poll(() => banners(page)).toHaveLength(1);
	expect((await banners(page))[0]).toMatchObject({ body: 'Permission needed · foo' });
	await emitStatus(page, 'awaiting_process');
	await page.waitForTimeout(AFTER_WINDOW_MS);
	expect(await banners(page)).toHaveLength(1);
	await emitStatus(page, 'working');
	await emitStatus(page, 'waiting_input');
	await expect.poll(() => banners(page)).toHaveLength(2);
	expect((await banners(page))[1]).toMatchObject({ body: 'Waiting for input · foo' });
});
