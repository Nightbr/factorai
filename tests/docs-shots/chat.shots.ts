import { expect, test, type Page } from '@playwright/test';
import {
	chatFixture,
	conversation,
	firstTurn,
	fixingTurn,
	message,
	openChat,
	PTY,
	rest,
	ROOT,
	viewSelect,
} from './chat';
import { around, shot, windowShot } from './capture';

/** Chat in a session (guide: chat.md), and the README's picture of it. */

const running = () => [...firstTurn(400), ...fixingTurn(52)];

/** The composer with what sits on it, as wide as the conversation's column. */
async function composer(page: Page, ...above: Parameters<typeof around>[0]) {
	const send = page.getByRole('button', { name: /^(Send|Queue|Done)$/ });
	return around([...above, message(page).locator('..'), send], 16);
}

test('chat: the window, a turn folded and one running', async ({ page }) => {
	await openChat(page, chatFixture(running()), 'working');
	await expect(conversation(page).getByText(/^Working for/)).toBeVisible();
	await rest(page);
	await windowShot(page, 'chat');
});

test('chat: the view select', async ({ page }) => {
	await page.setViewportSize({ width: 1100, height: 700 });
	await openChat(page, chatFixture(firstTurn(400)));
	// The open list hides the rest of the page from roles, so measure first.
	const main = await around([page.getByRole('main')], 0);
	await viewSelect(page).click();
	await expect(page.getByRole('option', { name: 'Terminal', exact: true })).toBeVisible();
	await page.waitForTimeout(300);
	await shot(page, 'chat-view', { ...main, height: 232 });
});

test('chat: a turn opened, with a diff', async ({ page }) => {
	await page.setViewportSize({ width: 1100, height: 900 });
	await openChat(page, chatFixture(running()), 'working');
	const chat = conversation(page);
	await chat
		.locator('summary')
		.filter({ hasText: /^Edited/ })
		.click();
	await expect(chat.getByRole('region', { name: 'Changes' })).toBeVisible();
	await rest(page);
	const last = chat.locator('summary').filter({ hasText: 'Run the webhook tests' });
	await last.scrollIntoViewIfNeeded();
	const from = await around([chat.getByText('Do it, and cover the retry with a test.')], 24);
	const to = await around([last], 14);
	const column = await around([chat.locator(':scope > div')], 8);
	await shot(page, 'chat-tools', { ...column, y: from.y, height: to.y + to.height - from.y });
});

test('chat: two messages queued', async ({ page }) => {
	await page.setViewportSize({ width: 1100, height: 760 });
	await openChat(page, chatFixture(running()), 'working');
	for (const text of ['Then run the whole billing suite.', 'Write the changelog entry.']) {
		await message(page).fill(text);
		await message(page).press('Enter');
		await expect(message(page)).toHaveValue('');
	}
	const tray = page.getByRole('region', { name: 'Queued messages' });
	await expect(tray).toContainText('Queued · 2');
	await rest(page);
	await shot(
		page,
		'chat-queue',
		await composer(page, tray, page.getByRole('status').filter({ hasText: 'Working…' })),
	);
});

test('chat: the skills behind a slash', async ({ page }) => {
	await page.setViewportSize({ width: 1100, height: 760 });
	const skill = (
		name: string,
		description: string,
		source: 'project' | 'user' | 'bundled',
		argumentHint: string | null = null,
	) => ({ name, description, source, argumentHint, aliases: [] });
	await openChat(
		page,
		chatFixture(firstTurn(400), {
			skills: [
				skill('release-notes', 'Write the notes for the next release.', 'project', '[version]'),
				skill('replay-webhook', 'Send a recorded Stripe event to the local server.', 'project'),
				skill('review-migration', 'Check a migration for locks and lost data.', 'user'),
				skill('code-review', 'Review the current diff.', 'bundled'),
			],
		}),
	);
	await message(page).pressSequentially('/re');
	const list = page.getByRole('listbox', { name: 'Skills' });
	await expect(list.getByRole('option')).toHaveCount(4);
	await page.waitForTimeout(300);
	// From just above the list, so the reply behind it does not show.
	const all = await composer(page, list.locator('..'));
	await shot(page, 'chat-skills', { ...all, y: all.y + 14, height: all.height - 14 });
});

test('chat: dictating', async ({ page }) => {
	await page.setViewportSize({ width: 1100, height: 760 });
	await openChat(
		page,
		chatFixture(firstTurn(400), { dictation: { models: { parakeet: 'ready' } } }),
	);
	await message(page).fill('Do it, and ');
	await page.getByRole('button', { name: 'Dictate', exact: true }).click();
	const listening = page.getByRole('status').filter({ hasText: 'Listening' });
	await expect(listening).toBeVisible();
	await page.evaluate(() => {
		const started = window.__FACTORAI_TEST_CALLS__?.findLast((c) => c.name === 'dictation_start');
		window.__FACTORAI_EMIT__?.('dictation:level', { id: started?.args?.id, level: 0.6 });
	});
	await page.waitForTimeout(2300);
	await shot(page, 'chat-dictation', await composer(page, listening));
});

test('chat: files on a message, one from outside the project', async ({ page }) => {
	await page.setViewportSize({ width: 1100, height: 760 });
	await openChat(
		page,
		chatFixture(firstTurn(400), {
			filePick: [`${ROOT}/src/webhooks/stripe.ts`, '/home/ada/Downloads/stripe-events.csv'],
		}),
	);
	await message(page).fill('These are the deliveries that were charged twice.');
	await page.getByRole('button', { name: 'Attach', exact: true }).click();
	const files = page.getByRole('list', { name: 'Attached references' });
	await expect(files).toContainText('Outside project');
	await rest(page);
	await shot(page, 'chat-attach', await composer(page, files));
});

test('chat: a question, the second of three', async ({ page }) => {
	await page.setViewportSize({ width: 1100, height: 900 });
	await openChat(page, chatFixture(firstTurn(400)));
	const screen = [
		'  Ask  Scope ✔  \x1b[7m Old invoices \x1b[27m  Alert   Submit ',
		'  What should happen to the invoices that are already duplicated?',
		'  ❯ 1. Void the later one',
		'       Keeps the first invoice and writes a credit note.',
		'    2. List them for review',
		'       Writes a CSV and changes nothing.',
		'    3. Type something else',
		'  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel',
	].join('\r\n');
	await page.evaluate(
		({ id, screen }) => {
			const bytes = new TextEncoder().encode(`\x1b[?2004h\x1b[2J\x1b[H${screen}`);
			window.__FACTORAI_EMIT__?.('terminal:data', {
				id,
				epoch: id,
				through: 200,
				bytesB64: btoa(String.fromCharCode(...bytes)),
			});
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id,
				status: 'waiting_input',
				attention: 'question',
				signal: null,
				promptReady: false,
				lastActivity: Date.now(),
			});
		},
		{ id: PTY, screen },
	);
	const card = page.getByRole('group', { name: 'Agent question' });
	await expect(card).toContainText('2 of 3');
	await card.getByRole('radio', { name: 'List them for review' }).click();
	await rest(page);
	await shot(page, 'chat-question', await around([card], 16));
});
