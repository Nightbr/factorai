import { expect, test } from '@playwright/test';
import { Film, agentWrites, around } from './capture';
import {
	chatFixture,
	conversation,
	firstTurn,
	fixingTurn,
	live,
	message,
	openSession,
	PTY,
	record,
	say,
	tool,
	viewSelect,
} from './chat';

const TERMINAL = [
	'\x1b[1m> Do it, and cover the retry with a test.\x1b[0m',
	'',
	'\x1b[36m●\x1b[0m Moving the insert into the transaction, then the test.',
	'',
	'\x1b[36m●\x1b[0m Update(src/webhooks/stripe.ts)',
	'  \x1b[2m⎿\x1b[0m  Added 5 lines, removed 2 lines',
	'',
	'\x1b[36m●\x1b[0m Bash(pnpm test webhooks)',
	'  \x1b[2m⎿\x1b[0m  Running…',
	'',
].join('\n');

// One session in Terminal, then in Chat: a message waits for the turn to end,
// the turn folds to its answer, and the message goes by itself (F3).
test('release 0.59: Chat, from Terminal to a queued message', async ({ page }) => {
	await page.clock.install();
	await page.setViewportSize({ width: 1100, height: 720 });
	const before = firstTurn(400);
	await openSession(page, chatFixture([...before, ...fixingTurn(44)]));
	await live(page, 'working');
	await agentWrites(page, PTY, TERMINAL);
	await page.mouse.move(-10, -10);
	await page.waitForTimeout(600);

	const film = new Film(page, await around([page.locator('body')], 0));
	await film.start();
	await film.hold(1750);

	await viewSelect(page).click();
	await film.hold(500);
	const chat = page.getByRole('option', { name: 'Chat', exact: true });
	await chat.hover();
	await film.hold(500);
	await chat.click();
	await page.mouse.move(-10, -10);
	await page.clock.runFor(300);
	await expect(conversation(page).getByText(/^Working for/)).toBeVisible();
	await film.hold(2000);

	const next = 'Then write the changelog entry.';
	await film.type(message(page), next);
	await film.hold(500);
	await message(page).press('Enter');
	await page.clock.runFor(100);
	await expect(page.getByRole('region', { name: 'Queued messages' })).toContainText(next);
	await film.hold(2000);

	// The tests pass, the turn ends and folds.
	const fixing = fixingTurn(56);
	const done = [
		...before,
		...fixing.slice(0, -1),
		...tool('test', 'Bash', { command: 'pnpm test webhooks' }, '14 passed', 20),
		say(
			'fixed',
			'assistant',
			'Fixed. Both writes share one transaction now, so a retried delivery finds its event id and stops. The new test sends the same delivery twice and gets **one** invoice.',
			2,
		),
		say('end-2', 'end', '', 1, { durationMs: 57_000 }),
	];
	await record(page, done);
	await page.clock.runFor(200);
	await expect(conversation(page).getByText(/Fixed\. Both writes/)).toBeVisible();
	await film.hold(1500);
	await live(page, 'waiting_input');
	await page.clock.runFor(50);
	await film.hold(250);

	// What waited is sent, and the agent starts on it.
	await expect
		.poll(async () => {
			await page.clock.runFor(100);
			return page.evaluate(
				() => window.__FACTORAI_TEST_CALLS__?.filter((c) => c.name === 'send_chat').length,
			);
		})
		.toBe(1);
	await live(page, 'working');
	const sent = say('log', 'user', next, 0);
	await record(page, [...done, sent]);
	await page.clock.runFor(200);
	await expect(page.getByRole('region', { name: 'Queued messages' })).toHaveCount(0);
	await film.hold(1500);
	await record(page, [
		...done,
		sent,
		{ ...say('log-1', 'assistant', 'Reading how the last entries are written.', 0) },
		...tool('log-2', 'Read', { file_path: 'CHANGELOG.md' }, null, 0),
	]);
	await page.clock.runFor(200);
	await film.hold(2500);
	film.save('release-0-59-chat');
});
