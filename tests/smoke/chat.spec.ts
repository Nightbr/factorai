import { expect, test, type Page } from '@playwright/test';
import type { ChatRow } from '@factorai/types';
import { FOO_ID, fixtureTwoSessionsOneProject, installMockBridge } from './fixtures';

const session = 'session-uuid-001';
const terminal = 'mock-terminal-id';

function row(key: string, kind: ChatRow['kind'], text: string): ChatRow {
	return {
		key,
		kind,
		text,
		timestamp: '2026-12-22T12:15:00Z',
		name: null,
		callId: null,
		failed: false,
		truncated: false,
	};
}

function fixture() {
	return {
		...fixtureTwoSessionsOneProject(),
		chatPages: {
			[session]: {
				before: 20,
				skipped: false,
				rows: [
					row('1', 'user', 'Why is the session expiring?'),
					{ ...row('2', 'call', '{"file_path":"auth.ts"}'), callId: 'tool', name: 'Read' },
					{ ...row('3', 'result', 'const ttl = 60;'), callId: 'tool' },
					row(
						'4',
						'assistant',
						'The **token** expires after one minute.\n\n```ts\nconst ttl = 60;\n```\n![tracking](https://invalid.test/image)',
					),
				],
			},
			[`${session}:20`]: {
				before: null,
				skipped: false,
				rows: [row('0', 'user', 'Look at middleware.')],
			},
		},
	};
}

async function start(page: Page) {
	await installMockBridge(page, fixture());
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await page.getByRole('tab', { name: 'Chat', exact: true }).click();
}
async function calls(page: Page, name: string) {
	return page.evaluate(
		(name) =>
			window.__FACTORAI_TEST_CALLS__?.filter((c) => c.name === name).map((c) => c.args) ?? [],
		name,
	);
}

test('@smoke Chat reads and pages a conversation while one terminal keeps receiving output', async ({
	page,
}) => {
	await start(page);
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.locator('strong')).toHaveText('token');
	await expect(chat.locator('img')).toHaveCount(0);
	await expect(chat.locator('details')).toHaveCount(1);
	await chat.locator('summary').click();
	await expect(chat.locator('details')).toContainText('const ttl = 60');
	await chat.getByText('Earlier messages').click();
	await expect(chat).toContainText('Look at middleware.');
	await chat.getByText('Newer messages').click();
	await expect(chat.locator('strong')).toHaveText('token');
	await page.evaluate(
		(id) => window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa('still connected') }),
		terminal,
	);
	await page.getByRole('tab', { name: 'Terminal', exact: true }).click();
	await expect(page.locator('.xterm-rows').first()).toContainText('still connected');
	expect(await calls(page, 'terminal_spawn')).toHaveLength(1);
	expect(await calls(page, 'terminal_kill')).toHaveLength(0);
});
