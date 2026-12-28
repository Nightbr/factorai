import { expect, type Page } from '@playwright/test';
import { chatRow, installMockBridge, type TestFixture } from '../smoke/fixtures';
import { expandProjects } from './capture';
import { HOME, IDS, world } from './world';

/**
 * One conversation in billing-api, for every picture of Chat (F3): the guide's
 * page, the README's window and a release's film. The transcript is the one the
 * Terminal pictures show, so the two views are seen to be one session.
 */

export const ROOT = `${HOME}/billing-api`;
export const SESSION = `${IDS.billing.slice(0, 8)}-5e55-4000-8000-000000000001`;
export const PTY = 'docs-chat-agent';

type Row = ReturnType<typeof chatRow>;

export const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

export function say(key: string, kind: Row['kind'], text: string, seconds: number, over = {}): Row {
	return { ...chatRow(key, kind, text), timestamp: ago(seconds), ...over };
}

/** A call and its result, or a call that still runs when `output` is null. */
export function tool(
	id: string,
	name: string,
	input: object,
	output: string | null,
	seconds: number,
	over = {},
): Row[] {
	const call = say(`${id}-call`, 'call', JSON.stringify(input), seconds, { callId: id, name });
	if (output === null) return [call];
	return [call, say(`${id}-result`, 'result', output, seconds - 2, { callId: id, ...over })];
}

export const PATCH = `@@ -18,7 +18,9 @@
 export async function onInvoicePaid(event: Stripe.Event) {
-	const invoice = await createInvoice(event);
-	await db.webhookEvents.insert({ id: event.id });
+	return db.transaction(async (tx) => {
+		const isNew = await tx.webhookEvents.insertOnce(event.id);
+		if (!isNew) return;
+		await createInvoice(event, tx);
+	});
 }
`;

/** The turn that finds the bug, over since `end` seconds. */
export function firstTurn(end: number): Row[] {
	const at = (s: number) => end + s;
	return [
		say('ask', 'user', 'Stripe retries are duplicating invoices. Find out why.', at(137)),
		say('look', 'assistant', 'I will read the webhook handler first.', at(130)),
		...tool('read-1', 'Read', { file_path: `${ROOT}/src/webhooks/stripe.ts` }, '…', at(120)),
		...tool('read-2', 'Read', { file_path: `${ROOT}/src/invoices/create.ts` }, '…', at(110)),
		...tool('grep', 'Grep', { pattern: 'webhookEvents', path: ROOT }, '3 matches', at(100)),
		say(
			'found',
			'assistant',
			'The handler creates the invoice **before** it records the event id. When Stripe retries a delivery in between, the duplicate check in `src/webhooks/stripe.ts` finds nothing and a second invoice is written.\n\nMoving both writes into one transaction fixes it:\n\n```ts\nawait db.transaction(async (tx) => {\n\tconst isNew = await tx.webhookEvents.insertOnce(event.id);\n\tif (isNew) await createInvoice(event, tx);\n});\n```',
			at(4),
		),
		say('end-1', 'end', '', end, { durationMs: 133_000 }),
	];
}

/** The turn that fixes it, asked `start` seconds ago, with the tests running. */
export function fixingTurn(start: number): Row[] {
	const at = (s: number) => start - s;
	return [
		say('fix', 'user', 'Do it, and cover the retry with a test.', at(0)),
		say('plan', 'assistant', 'Moving the insert into the transaction, then the test.', at(4)),
		...tool(
			'edit',
			'Edit',
			{ file_path: `${ROOT}/src/webhooks/stripe.ts`, old_string: 'a', new_string: 'b' },
			'Updated',
			at(12),
			{ patch: PATCH },
		),
		...tool(
			'test',
			'Bash',
			{ command: 'pnpm test webhooks', description: 'Run the webhook tests' },
			null,
			at(30),
		),
	];
}

export function chatFixture(rows: Row[], over: Partial<TestFixture> = {}): TestFixture {
	return {
		...world(),
		terminalSpawnId: PTY,
		chatPages: { [SESSION]: { before: null, skipped: false, rows } },
		...over,
	};
}

/** Hand Chat a new latest page, as the index does when the transcript grows. */
export async function record(page: Page, rows: Row[]) {
	await page.evaluate(
		({ projectId, session, rows }) => {
			const current = window.__FACTORAI_TEST__?.chatPages?.[session];
			if (current) current.rows = rows;
			window.__FACTORAI_EMIT__?.('sessions:changed', { projectId });
		},
		{ projectId: IDS.billing, session: SESSION, rows },
	);
}

/** What the agent in the session's terminal is doing. */
export async function live(page: Page, status: 'working' | 'waiting_input') {
	await page.evaluate(
		({ id, status }) => {
			if (status === 'waiting_input')
				window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa('\x1b[?2004h') });
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id,
				status,
				attention: null,
				signal: status === 'waiting_input' ? 'idle' : null,
				promptReady: status === 'waiting_input',
				lastActivity: Date.now(),
			});
		},
		{ id: PTY, status },
	);
}

export const message = (page: Page) => page.getByRole('textbox', { name: 'Message' });
export const conversation = (page: Page) => page.getByRole('region', { name: 'Conversation' });
export const viewSelect = (page: Page) =>
	page.getByRole('combobox', { name: 'Session view', exact: true });

/** The session on screen in Terminal, its projects open in the sidebar. */
export async function openSession(page: Page, fixture: TestFixture) {
	await installMockBridge(page, fixture);
	await page.goto('/');
	await expandProjects(page);
	await page
		.getByTestId('sidebar')
		.getByRole('link', { name: /Stripe retries/ })
		.click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
}

/** The same in Chat. The agent's state comes first: a turn that Chat finds
 *  running has its clock, and one that starts later waits for its row. */
export async function openChat(
	page: Page,
	fixture: TestFixture,
	status: Parameters<typeof live>[1] = 'waiting_input',
) {
	await openSession(page, fixture);
	await live(page, status);
	await viewSelect(page).click();
	await page.getByRole('option', { name: 'Chat', exact: true }).click();
	await expect(message(page)).toBeVisible();
	await expect(conversation(page).getByRole('article').first()).toBeVisible();
}

export async function rest(page: Page) {
	await page.mouse.move(-10, -10);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.waitForTimeout(400);
}
