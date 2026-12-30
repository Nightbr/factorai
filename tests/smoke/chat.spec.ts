import { expect, test, type Locator, type Page } from '@playwright/test';
import {
	FOO_ID,
	chatRow as row,
	fixtureWithFileTree,
	fixtureWithSubagents,
	fixtureSessionInAWorktree,
	fixtureTwoSessionsOneProject,
	installMockBridge,
	type TestFixture,
} from './fixtures';

const session = 'session-uuid-001';
const root = '/home/alice/code/foo';
const terminal = 'mock-terminal-id';

function fixture() {
	return {
		...fixtureWithFileTree(),
		...fixtureTwoSessionsOneProject(),
		filePick: [`${root}/Cargo.toml`, `${root}/README.md`],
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

/** Replies `from` to `to`, each a few lines tall. */
const replies = (from: number, to: number) =>
	Array.from({ length: to - from }, (_, i) =>
		row(`${from + i}`, 'assistant', `Reply ${from + i}.\n\nFirst line.\n\nSecond line.`),
	);

/** Sixty replies in three pages, the latest taller than the pane. */
function longFixture() {
	return {
		...fixture(),
		chatPages: {
			[session]: { before: 40, skipped: false, rows: replies(40, 60) },
			[`${session}:40`]: { before: 20, skipped: false, rows: replies(20, 40) },
			[`${session}:20`]: { before: null, skipped: false, rows: replies(0, 20) },
		},
	};
}

/** The header's view select. Its name is part of the one in Settings. */
const view = (page: Page) => page.getByRole('combobox', { name: 'Session view', exact: true });

/** Why the composer cannot send, in the line above it. */
const reason = (page: Page, text: string | RegExp) =>
	page.getByRole('status').filter({ hasText: text });

async function showView(page: Page, name: 'Terminal' | 'Chat') {
	await view(page).click();
	await page.getByRole('option', { name, exact: true }).click();
}

async function start(page: Page, data: TestFixture = fixture()) {
	await installMockBridge(page, data);
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await showView(page, 'Chat');
}
/** The messages that wait, above the composer (ADR-0116). */
const tray = (page: Page) => page.getByRole('region', { name: 'Queued messages' });

/** Queue messages through the composer, which must not be ready to send. */
async function enqueue(page: Page, texts: string[]) {
	const field = page.getByRole('textbox', { name: 'Message' });
	for (const text of texts) {
		await field.fill(text);
		await field.press('Enter');
		await expect(field).toHaveValue('');
	}
	await expect(tray(page)).toContainText(`Queued · ${texts.length}`);
}

/** Change the session's queue as Rust does by itself. */
async function change(page: Page, patch: Partial<NonNullable<TestFixture['chatQueues']>[number]>) {
	await page.evaluate((patch) => {
		const queue = window.__FACTORAI_TEST__?.chatQueues?.[0];
		if (!queue) throw new Error('Nothing is queued');
		Object.assign(queue, patch);
		window.__FACTORAI_EMIT__?.('chat:queue', structuredClone(queue));
	}, patch);
}

async function report(page: Page, patch: { status: string; promptReady?: boolean }) {
	await page.evaluate((event) => window.__FACTORAI_EMIT__?.('terminal:status', event), {
		id: terminal,
		attention: null,
		signal: null,
		promptReady: false,
		...patch,
	});
}

async function calls(page: Page, name: string) {
	return page.evaluate(
		(name) =>
			window.__FACTORAI_TEST_CALLS__?.filter((c) => c.name === name).map((c) => c.args) ?? [],
		name,
	);
}

test('@smoke the saved session view applies to newly opened tabs and survives reload', async ({
	page,
}) => {
	await installMockBridge(page, fixture());
	const url = `/#/projects/${FOO_ID}/sessions/`;
	await page.goto(url + session);
	const message = page.getByRole('textbox', { name: 'Message' });
	await expect(view(page)).toHaveText('Terminal');
	async function chooseChat() {
		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-sessions').click();
		const setting = page.getByRole('combobox', { name: 'Default session view' });
		await expect(setting).toHaveText('Terminal');
		await setting.click();
		await page.getByRole('option', { name: 'Chat', exact: true }).click();
		await expect(page.getByTestId('settings-dirty-sessions')).toBeVisible();
	}
	await chooseChat();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await chooseChat();
	await page.getByTestId('settings-save').click();
	await expect(view(page)).toHaveText('Terminal');
	await page.goto(`${url}session-uuid-002`);
	await expect(view(page)).toHaveText('Chat');
	await expect(message).toBeFocused();
	await message.fill('Continue after the switch');
	await page.goto(url + session);
	await expect(view(page)).toHaveText('Terminal');
	await page.goto(`${url}session-uuid-002`);
	await expect(message).toHaveValue('Continue after the switch');
	await showView(page, 'Terminal');
	await page.reload();
	await expect(view(page)).toHaveText('Chat');
	await expect(message).toBeFocused();
	await expect(message).toHaveValue('');
});

test('@smoke the Chat default leaves a sub-agent read-only on a direct link', async ({ page }) => {
	await installMockBridge(page, fixtureWithSubagents());
	await page.addInitScript(() => {
		localStorage.setItem(
			'factorai.prefs',
			JSON.stringify({ state: { defaultSessionView: 'chat' }, version: 1 }),
		);
	});
	await page.goto(`/#/projects/${FOO_ID}/sessions/agent-1111`);
	await expect(page.getByText('Found the sidebar at components/layout/Sidebar.tsx')).toBeVisible();
	await expect(view(page)).toHaveCount(0);
	await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
	expect(await calls(page, 'terminal_spawn')).toHaveLength(0);
	expect(await calls(page, 'read_chat')).toHaveLength(0);
});

test('@smoke Chat reads a whole conversation while one terminal keeps receiving output', async ({
	page,
}) => {
	await start(page);
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.locator('strong')).toHaveText('token');
	await expect(chat.locator('img')).toHaveCount(0);
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	await expect(chat.locator('figcaption')).toHaveText('ts');
	await chat.getByRole('button', { name: 'Copy code' }).click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe('const ttl = 60;\n');
	await expect(chat.locator('details')).toHaveCount(1);
	await chat.locator('summary').click();
	await expect(chat.locator('details')).toContainText('const ttl = 60');
	// The latest page does not fill the pane, so the one before it joins it.
	await expect(chat.getByRole('article').first()).toContainText('Look at middleware.');
	await expect(chat.locator('strong')).toHaveText('token');
	await page.evaluate(
		(id) => window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa('still connected') }),
		terminal,
	);
	await showView(page, 'Terminal');
	await expect(page.locator('.xterm-rows').first()).toContainText('still connected');
	expect(await calls(page, 'terminal_spawn')).toHaveLength(1);
	expect(await calls(page, 'terminal_kill')).toHaveLength(0);
});

test('@smoke Chat clears the unread mark once the end of the reply is on screen', async ({
	page,
}) => {
	const text = Array.from({ length: 60 }, (_, i) => `Line ${i} of the reply.`).join('\n\n');
	const reply = row('60', 'assistant', text);
	const activity = {
		projectId: FOO_ID,
		sessionId: session,
		activityAt: Date.parse(reply.timestamp ?? ''),
		activityTurn: 42,
	};
	await installMockBridge(page, {
		...fixture(),
		unread: [{ ...activity, reply: text }],
		chatPages: { [session]: { before: null, skipped: false, rows: [reply] } },
	});
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	const mark = page.locator('main header [data-unread="true"]');
	await expect(mark).toHaveCount(1);
	await page.evaluate(() => window.__FACTORAI_EMIT__?.('tauri://blur', {}));
	await showView(page, 'Chat');
	const conversation = page.getByRole('region', { name: 'Conversation' });
	await expect(conversation.getByText('Line 59 of the reply.')).toBeInViewport();
	// The start of the reply is on screen, and its end is not.
	await conversation.hover();
	await page.mouse.wheel(0, -100_000);
	await expect(conversation.getByText('Line 0 of the reply.')).toBeInViewport();
	await page.evaluate(() => window.__FACTORAI_EMIT__?.('tauri://focus', {}));
	const latest = page.getByRole('button', { name: 'Latest', exact: true });
	await expect(latest).toBeVisible();
	await expect(mark).toHaveCount(1);
	expect(await calls(page, 'mark_session_viewed')).toHaveLength(0);
	await latest.click();
	await expect(mark).toHaveCount(0);
	expect(await calls(page, 'mark_session_viewed')).toMatchObject([{ activity }]);
});

test('@smoke earlier messages join the conversation and keep the reader in place', async ({
	page,
}) => {
	await start(page, longFixture());
	const chat = page.getByRole('region', { name: 'Conversation' });
	const reply = (n: number) => chat.getByText(`Reply ${n}.`, { exact: true });
	const scroll = (top: number) => chat.evaluate((el, top) => el.scrollTo({ top }), top);
	const boundaries = async () => (await calls(page, 'read_chat')).map((args) => args?.before);
	await expect(reply(59)).toBeInViewport();
	expect(new Set(await boundaries())).toEqual(new Set([null]));

	// The read starts before the top, and what is on screen does not move.
	const top = (el: Element) => el.getBoundingClientRect().top;
	await scroll(300);
	const place = await reply(43).evaluate(top);
	await expect(reply(20)).toBeAttached();
	expect(Math.abs((await reply(43).evaluate(top)) - place)).toBeLessThan(2);
	await expect(reply(40)).toHaveCount(1);
	await expect(chat.getByText('Claude Code', { exact: true })).toHaveCount(1);

	// The latest page moves on. The reader who returns still has one timeline.
	await page.evaluate(
		({ projectId, session, rows }) => {
			const pages = window.__FACTORAI_TEST__?.chatPages;
			if (pages) pages[session] = { before: 50, skipped: false, rows };
			window.__FACTORAI_EMIT__?.('sessions:changed', { projectId });
		},
		{ projectId: FOO_ID, session, rows: replies(50, 70) },
	);
	await expect(reply(69)).toHaveCount(0);
	await chat.locator('..').getByRole('button', { name: 'Latest' }).click();
	await expect(reply(69)).toBeInViewport();
	await expect(reply(45)).toHaveCount(1);
	await expect(reply(20)).toHaveCount(1);

	// A failed read says so and waits for the reader.
	const fail = (reason?: string) =>
		page.evaluate((reason) => {
			const data = window.__FACTORAI_TEST__;
			if (data) data.commandFails = reason ? { read_chat: { kind: 'Io', message: reason } } : {};
		}, reason);
	await fail('The disk is gone');
	await scroll(0);
	await expect(chat.getByRole('alert')).toContainText('The disk is gone');
	const reads = (await boundaries()).length;
	await scroll(200);
	await scroll(0);
	expect(await boundaries()).toHaveLength(reads);
	await fail();
	await chat.getByRole('button', { name: 'Retry' }).click();
	await expect(reply(0)).toBeAttached();
	await expect(chat.getByRole('alert')).toHaveCount(0);
	await expect(chat.getByText('Loading earlier messages…')).toHaveCount(0);
	await expect(chat.getByRole('article')).toHaveCount(70);
});

test('@smoke Chat is boxed until Expanded is chosen, and stays at the latest reply across the switch', async ({
	page,
}) => {
	// Replies that wrap, so the conversation is a different height at each width.
	const prose = 'The filter runs once for each keystroke and keeps its order. '.repeat(24);
	await start(page, {
		...fixture(),
		chatPages: {
			[session]: {
				before: null,
				skipped: false,
				rows: Array.from({ length: 12 }, (_, i) =>
					row(`${i}`, 'assistant', `Reply ${i}. ${prose}`),
				),
			},
		},
	});
	const chat = page.getByRole('region', { name: 'Conversation' });
	const column = chat.locator(':scope > div');
	const field = page.getByRole('textbox', { name: 'Message' }).locator('..');
	const box = (target: Locator) =>
		target.evaluate((el) => {
			const { left, width } = el.getBoundingClientRect();
			// `clientWidth` leaves out a scrollbar that takes room, where there is one.
			return { left, width, inner: el.clientWidth };
		});
	const fromLatest = () => chat.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
	const switchWidth = async () => {
		await page.getByTestId('sidebar-search').click();
		await page.getByTestId('palette-input').fill('chat width');
		await page.getByTestId('palette-action-switchChatWidth').click();
	};
	const expectBoxed = async () => {
		await expect.poll(async () => (await box(column)).width).toBeCloseTo(768, 0);
		expect((await box(field)).width).toBeCloseTo(768, 0);
	};
	const expectExpanded = async () => {
		const pane = await box(chat);
		await expect.poll(async () => (await box(column)).width).toBeCloseTo(pane.inner - 48, 0);
		expect((await box(column)).left).toBeCloseTo(pane.left + 24, 0);
		// The composer keeps the conversation's margin on both sides.
		const composer = await box(field);
		expect(composer.left).toBeCloseTo(pane.left + 24, 0);
		expect(composer.width).toBeCloseTo(pane.width - 48, 0);
	};

	// The pane is wide enough for the two widths to differ.
	expect((await box(chat)).width).toBeGreaterThan(768 + 48 + 24);
	await expectBoxed();
	await expect.poll(fromLatest).toBeLessThan(2);

	await switchWidth();
	await expectExpanded();
	await expect.poll(fromLatest).toBeLessThan(2);

	// Back to the narrower column every line wraps again and the conversation
	// grows, under a reader who was following it. The pane's own observer
	// follows: the margin is part of the box it watches.
	await switchWidth();
	await expectBoxed();
	await expect.poll(fromLatest).toBeLessThan(2);
	await expect(chat.getByText('Reply 11.', { exact: false })).toBeInViewport();

	// Queueing a message shows nothing here yet, so the reader stays where they
	// are (F3). Sending one goes back to the latest row.
	await report(page, { status: 'working' });
	await chat.hover();
	await page.mouse.wheel(0, -900);
	await expect.poll(fromLatest).toBeGreaterThan(300);
	await enqueue(page, ['For later']);
	await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
	expect(await fromLatest()).toBeGreaterThan(300);

	// The palette saves what it switches.
	await switchWidth();
	await expectExpanded();
	await page.reload();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await showView(page, 'Chat');
	await expectExpanded();
});

test('@smoke Chat colours code like the viewer and copies it unchanged', async ({ page }) => {
	const code = {
		ts: 'const a = 1;\n\n\tif (a < 2 && a) {\n\t\treturn `é ${a}`;\t// 日本\n\t}\n',
		toml: '[package]\nname = "foo"\n',
		diff: '--- a/x.ts\n+++ b/x.ts\n-\told\n+\tnew\n',
		nonsense: 'const plain = 1;\n',
	};
	const patch = '*** Begin Patch\n*** Update File: x.ts\n-old\n+new\n*** End Patch';
	const replies = Object.entries(code).map(([label, text]) => `\`\`\`${label}\n${text}\`\`\``);
	await page.emulateMedia({ colorScheme: 'dark' });
	await installMockBridge(page, {
		...fixture(),
		chatPages: {
			[session]: {
				before: null,
				skipped: false,
				rows: [
					{ ...row('1', 'call', '{"id":"A-1"}'), callId: 'a', name: 'mcp__tracker__get' },
					{ ...row('2', 'call', patch), callId: 'b', name: 'apply_patch' },
					row('3', 'assistant', replies.join('\n\n')),
				],
			},
		},
	});
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	const block = (label: string) => chat.locator('figure').filter({ hasText: label });
	const word = (text: string) => block('ts').first().getByText(text, { exact: true });

	// The viewer's own colours, in the theme on screen and after a switch.
	await expect(word('const')).toHaveCSS('color', 'rgb(86, 156, 214)');
	await expect(word('return')).toHaveCSS('color', 'rgb(86, 156, 214)');
	await page.emulateMedia({ colorScheme: 'light' });
	await expect(word('const')).toHaveCSS('color', 'rgb(0, 0, 255)');
	await expect(word('1')).toHaveCSS('color', 'rgb(9, 134, 88)');
	await expect(block('toml').locator('pre span').first()).toBeVisible();
	await expect(block('diff').locator('.text-git-added')).toHaveText('+\tnew\n');
	await expect(block('diff').locator('.text-git-deleted')).toHaveText('-\told\n');
	await expect(block('nonsense').locator('pre span')).toHaveCount(0);

	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	for (const [i, text] of Object.values(code).entries()) {
		await chat.getByRole('button', { name: 'Copy code' }).nth(i).click();
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
	}

	const [other, codex] = [chat.locator('details').first(), chat.locator('details').last()];
	await expect(other.locator('pre')).toHaveCount(0);
	await other.locator('summary').click();
	await expect(other.getByText('"id"', { exact: true })).toHaveCSS('color', 'rgb(163, 21, 21)');
	await codex.locator('summary').click();
	await expect(codex.locator('pre .text-git-added')).toHaveText('+new\n');
});

test('@smoke Chat says what each tool did and folds a finished run', async ({ page }) => {
	const call = (id: string, name: string, input: object) => ({
		...row(`${id}-call`, 'call', JSON.stringify(input)),
		callId: id,
		name,
	});
	const result = (id: string, text: string, over = {}) => ({
		...row(`${id}-result`, 'result', text),
		callId: id,
		...over,
	});
	const file = `${root}/Cargo.toml`;
	const rows = [
		row('ask', 'user', 'Rename the crate'),
		row('first', 'assistant', 'Reading the manifest.'),
		call('read', 'Read', { file_path: file, offset: 2 }),
		result('read', '2\tname = "foo"\n3\tversion = "1.0.0"'),
		call('test', 'Bash', { command: 'cargo test --all', description: 'Run the tests' }),
		result('test', 'Exit code 101', { failed: true }),
		call('edit', 'Edit', { file_path: file, old_string: 'foo', new_string: 'bar' }),
		result('edit', 'Updated', { patch: '@@ -2,1 +2,1 @@\n-name = "foo"\n+name = "bar"\n' }),
		call('live', 'Bash', { command: 'cargo build' }),
	];
	await installMockBridge(page, {
		...fixture(),
		chatPages: { [session]: { before: null, skipped: false, rows } },
	});
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	const line = (text: string | RegExp) => chat.locator('summary').filter({ hasText: text });

	// The finished calls are one line. The one that runs stays beside it.
	await expect(chat.locator('summary')).toHaveCount(2);
	const run = line('Read a file, ran a command, edited a file');
	await expect(run).toContainText('1 failed');
	await expect(line('cargo build')).toContainText('Running');

	await run.click();
	await expect(line('Run the tests')).toContainText('cargo test --all');
	await expect(line('Run the tests')).toContainText('Failed');
	await expect(line(/^Edited/)).toContainText('+1−1');
	await line(/^Edited/).click();
	const changes = chat.getByRole('region', { name: 'Changes' });
	await expect(changes.locator('.text-git-added')).toHaveText('+name = "bar"\n');
	await line('from line 2').click();
	const output = chat.getByRole('region', { name: 'Output' });
	await expect(output.locator('pre')).toHaveText('name = "foo"\nversion = "1.0.0"');

	// The next call settles and a reply arrives. What is open stays open.
	const next = [...rows, result('live', 'ok'), row('last', 'assistant', 'Renamed.')];
	await page.evaluate(
		({ projectId, session, rows }) => {
			const current = window.__FACTORAI_TEST__?.chatPages?.[session];
			if (current) current.rows = rows;
			window.__FACTORAI_EMIT__?.('sessions:changed', { projectId });
		},
		{ projectId: FOO_ID, session, rows: next },
	);
	await expect(line('ran 2 commands')).toBeVisible();
	await expect(line('cargo build')).toContainText('Ran');
	await expect(changes).toBeVisible();
	// One turn has one speaker line, however many times the agent wrote in it.
	await expect(chat.getByRole('article', { name: 'Claude Code' })).toHaveCount(2);
	await expect(chat.getByText('Claude Code', { exact: true })).toHaveCount(1);

	await chat.getByRole('button', { name: 'Open Cargo.toml' }).first().click();
	await expect(page.getByTestId('file-viewer')).toBeVisible();
	await expect(page).toHaveURL(/line=2/);
	await run.or(line('ran 2 commands')).click();
	await expect(chat.locator('summary')).toHaveCount(1);
});

async function status(page: Page, attention: 'permission' | null = null) {
	await page.evaluate(
		({ id, attention }) => {
			window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa('\x1b[?2004h') });
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id,
				status: 'waiting_input',
				signal: attention ? null : 'idle',
				attention,
				promptReady: !attention,
			});
		},
		{ id: terminal, attention },
	);
}

test('@smoke the view select hands focus to the view it opens and works from the keyboard', async ({
	page,
}) => {
	await start(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	await expect(field).toBeFocused();
	await expect(view(page)).toHaveText('Chat');
	await showView(page, 'Terminal');
	await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
	await view(page).focus();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('option', { name: 'Terminal', exact: true })).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(page.getByRole('option', { name: 'Chat', exact: true })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(field).toBeFocused();
	// The Enter that chose the view is not also typed into it.
	await expect(field).toHaveValue('');
	// Closing it without a choice leaves the reader where they were.
	await view(page).focus();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('option', { name: 'Chat', exact: true })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(view(page)).toBeFocused();
	await expect(view(page)).toHaveText('Chat');
});

test('@smoke the view select marks the current view at the end of its row', async ({ page }) => {
	await start(page);
	await view(page).click();
	const current = page.getByRole('option', { name: 'Chat', exact: true });
	const check = current.locator('svg.lucide-check');
	await expect(check).toBeVisible();
	// The row starts with the view's own glyph, so the mark cannot sit there too.
	const box = async (target: Locator) => {
		const rect = await target.boundingBox();
		if (!rect) throw new Error('not laid out');
		return rect;
	};
	const option = await box(current);
	const glyph = await box(current.locator('svg.lucide-message-square'));
	const name = await box(current.getByText('Chat', { exact: true }));
	const mark = await box(check);
	expect(glyph.x - option.x).toBeLessThan(12);
	expect(mark.x).toBeGreaterThanOrEqual(name.x + name.width);
	expect(option.x + option.width - (mark.x + mark.width)).toBeLessThan(12);
	await expect(
		page.getByRole('option', { name: 'Terminal', exact: true }).locator('svg.lucide-check'),
	).toHaveCount(0);
});

test('@smoke a message sent while the agent asks waits in the queue and goes once', async ({
	page,
}) => {
	await start(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	await expect(field).toBeFocused();
	await field.fill('Read this');
	await field.press('Shift+Enter');
	await field.pressSequentially('and explain');
	await status(page, 'permission');
	const queue = page.getByRole('button', { name: 'Queue', exact: true });
	await expect(queue).toBeEnabled();
	// The reason shows above the composer. The header's select is the way to Terminal.
	await expect(reason(page, 'Permission needed')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Open Terminal' })).toHaveCount(0);
	await showView(page, 'Terminal');
	await showView(page, 'Chat');
	await expect(field).toHaveValue('Read this\nand explain');
	await field.press('Enter');
	await expect(field).toHaveValue('');
	await expect(tray(page)).toContainText('Queued · 1');
	await expect(tray(page)).toContainText('Waits for your answer to the permission');
	expect(await calls(page, 'send_chat')).toHaveLength(0);
	await status(page);
	await expect.poll(() => calls(page, 'send_chat')).toHaveLength(1);
	expect(await calls(page, 'send_chat')).toEqual([
		{ id: terminal, sessionId: session, text: 'Read this\nand explain', mentions: [] },
	]);
	await expect(tray(page)).toHaveCount(0);
});

test('@smoke queued messages go one a turn, in order, with Chat closed too', async ({ page }) => {
	await start(page);
	const sent = async () => (await calls(page, 'send_chat')).map((args) => args?.text);
	await report(page, { status: 'working' });
	await enqueue(page, ['First', 'Second', 'Third']);
	await expect(tray(page).getByRole('listitem')).toHaveText([/First/, /Second/, /Third/]);
	await status(page);
	await status(page);
	await expect.poll(sent).toEqual(['First']);
	await report(page, { status: 'working' });
	await showView(page, 'Terminal');
	await status(page);
	await expect.poll(sent).toEqual(['First', 'Second']);
	await report(page, { status: 'working' });
	await page.goto(`/#/projects/${FOO_ID}`);
	await status(page);
	await expect.poll(sent).toEqual(['First', 'Second', 'Third']);
	expect(await calls(page, 'claim_queued_chat')).toHaveLength(3);
});

test('@smoke a paused queue waits for Resume, and a new message or one card can still go', async ({
	page,
}) => {
	await start(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	const sent = async () => (await calls(page, 'send_chat')).map((args) => args?.text);
	await report(page, { status: 'working' });
	await enqueue(page, ['First', 'Second', 'Third']);
	await change(page, { paused: 'interrupted' });
	await status(page);
	await expect(tray(page)).toContainText('Paused · interrupted');
	await expect(tray(page)).toContainText('3 held');
	await field.fill('Look here first');
	await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
	await field.press('Enter');
	await expect.poll(sent).toEqual(['Look here first']);
	await tray(page).getByRole('button', { name: 'Send Second' }).click();
	await expect.poll(sent).toEqual(['Look here first', 'Second']);
	await report(page, { status: 'working' });
	await status(page);
	await expect(tray(page)).toContainText('2 held');
	await page.waitForTimeout(1200);
	expect(await sent()).toHaveLength(2);
	await tray(page).getByRole('button', { name: 'Resume' }).click();
	await expect.poll(sent).toEqual(['Look here first', 'Second', 'First']);
	await expect(tray(page)).toContainText('Queued · 1');
});

test('@smoke a queue from the last run is held, and one from before a reload goes on', async ({
	page,
}) => {
	const card = (id: string) => ({
		id,
		text: id,
		mentions: [],
		state: 'waiting' as const,
		error: null,
	});
	const cards = [card('Old one'), card('Old two')];
	await start(page, {
		...fixture(),
		chatQueues: [{ sessionId: session, terminalId: 'the-last-run', paused: null, cards }],
	});
	await status(page);
	await expect(tray(page)).toContainText('Held · restarted');
	await page.waitForTimeout(1200);
	expect(await calls(page, 'send_chat')).toHaveLength(0);
	await tray(page).getByRole('button', { name: 'Resume' }).click();
	await expect.poll(() => calls(page, 'send_chat')).toHaveLength(1);

	// Rust and its terminal outlive the window's contents.
	const reloaded = await page.context().newPage();
	await start(reloaded, {
		...fixture(),
		liveTerminals: [
			{
				id: terminal,
				sessionId: session,
				projectId: FOO_ID,
				status: 'waiting_input',
				attention: null,
				signal: 'done',
				promptReady: true,
				lastActivity: 1,
				agent: 'claude',
				kind: 'agent',
				clientKey: null,
				modes: [2004],
			},
		],
		chatQueues: [{ sessionId: session, terminalId: terminal, paused: null, cards }],
	});
	await expect
		.poll(async () => (await calls(reloaded, 'send_chat')).map((args) => args?.text))
		.toEqual(['Old one']);
});

test('@smoke a card that cannot be sent keeps its reason and waits for Retry', async ({ page }) => {
	await start(page);
	await report(page, { status: 'working' });
	await enqueue(page, ['First', 'Second']);
	await page.evaluate(() => {
		if (window.__FACTORAI_TEST__) window.__FACTORAI_TEST__.chatFailure = 'The terminal changed.';
	});
	await status(page);
	await expect(tray(page).getByRole('alert')).toHaveText('The terminal changed.');
	await page.waitForTimeout(1200);
	expect(await calls(page, 'send_chat')).toHaveLength(1);
	await page.evaluate(() => {
		if (window.__FACTORAI_TEST__) window.__FACTORAI_TEST__.chatFailure = undefined;
	});
	await tray(page).getByRole('button', { name: 'Retry First' }).click();
	await expect(tray(page).getByRole('listitem')).toHaveCount(1);
	expect(await calls(page, 'send_chat')).toHaveLength(2);
});

test('@smoke the queue folds, deletes and clears from the keyboard', async ({ page }) => {
	await start(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	await report(page, { status: 'working' });
	await enqueue(page, ['First', 'Second', 'Third', 'Fourth']);
	await tray(page).getByRole('button', { name: 'Fold the queue' }).press('Enter');
	await expect(tray(page).getByRole('listitem')).toHaveCount(0);
	await expect(tray(page)).toContainText('Queued · 4');
	await expect(tray(page)).toContainText('Next: First');
	await tray(page).getByRole('button', { name: 'Show the queue' }).press('Enter');
	await tray(page).getByRole('button', { name: 'Delete Second' }).press('Enter');
	await expect(tray(page).getByRole('listitem')).toHaveText([/First/, /Third/, /Fourth/]);
	await expect(tray(page).getByRole('button', { name: 'Delete Third' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(tray(page).getByRole('listitem')).toHaveCount(2);
	const clear = tray(page).getByRole('button', { name: 'Clear' });
	await clear.press('Enter');
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('Clear 2 queued messages?');
	await page.keyboard.press('Escape');
	await expect(tray(page).getByRole('listitem')).toHaveCount(2);
	await clear.press('Enter');
	await dialog.getByRole('button', { name: 'Clear 2 messages' }).press('Enter');
	await expect(tray(page)).toHaveCount(0);
	await expect(field).toBeFocused();
	expect(await calls(page, 'send_chat')).toHaveLength(0);
});

test('@smoke a stopped session keeps its draft, and closing one names what is queued', async ({
	page,
}) => {
	await start(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	await report(page, { status: 'working' });
	await enqueue(page, ['First', 'Second']);
	await page.keyboard.press('ControlOrMeta+w');
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('Its 2 queued messages are kept until you resume the queue.');
	await page.keyboard.press('Escape');
	await page.evaluate(
		(id) => window.__FACTORAI_EMIT__?.('terminal:exit', { id, code: 0, killed: false }),
		terminal,
	);
	await expect(reason(page, 'Session stopped')).toBeVisible();
	await expect(tray(page)).toContainText('Held · session stopped');
	await expect(tray(page).getByRole('button', { name: 'Resume' })).toBeDisabled();
	await field.fill('Not lost');
	await field.press('Enter');
	await expect(field).toHaveValue('Not lost');
	expect(await calls(page, 'queue_chat')).toHaveLength(2);
});

test('@smoke Chat sends while a background script runs, and never on a title alone', async ({
	page,
}) => {
	await start(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	const send = page.getByRole('button', { name: 'Send', exact: true });
	const report = (status: string, promptReady: boolean, signal: string | null = null) =>
		page.evaluate(
			({ id, status, promptReady, signal }) => {
				window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa('\x1b[?2004h') });
				// Claude Code reports neither idle nor done while its script runs.
				window.__FACTORAI_EMIT__?.('terminal:status', {
					id,
					status,
					attention: null,
					signal,
					promptReady,
				});
			},
			{ id: terminal, status, promptReady, signal },
		);
	await field.fill('I have installed it');
	// A title says waiting, with no evidence of a prompt (ADR-0102).
	await report('waiting_input', false);
	await expect(page.getByText('Check the prompt in Terminal')).toBeVisible();
	await expect(send).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Queue', exact: true })).toBeEnabled();
	// The prompt is there, over a line somebody left in Terminal (ADR-0116).
	await report('waiting_input', false, 'done');
	await expect(reason(page, /^Unsent input in Terminal/)).toBeVisible();
	// The turn is over and a dev server or a test run is still up (ADR-0110).
	for (const status of ['waiting_input', 'awaiting_process']) {
		await report(status, true);
		await expect(send).toBeEnabled();
		await expect(page.getByText('Check the prompt in Terminal')).toHaveCount(0);
	}
	await field.press('Enter');
	await expect(field).toHaveValue('');
	expect(await calls(page, 'send_chat')).toEqual([
		{ id: terminal, sessionId: session, text: 'I have installed it', mentions: [] },
	]);
});

test('@smoke Chat previews, deduplicates and removes references before sending only paths', async ({
	page,
}) => {
	await start(page);
	await status(page);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	const panel = page.getByTestId('file-tree-panel');
	await panel.getByRole('button', { name: 'README.md' }).click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Add to chat draft' }).click();
	const files = page.getByRole('list', { name: 'Attached references' });
	await expect(files.getByRole('listitem')).toHaveCount(1);
	await page.getByRole('button', { name: 'Attach', exact: true }).click();
	await expect(files.getByRole('listitem')).toHaveCount(2);
	await files.getByRole('button', { name: 'Cargo.toml', exact: true }).click();
	const viewer = page.getByTestId('file-viewer');
	await expect(viewer).toBeVisible();
	await files.getByRole('button', { name: 'Remove Cargo.toml' }).click();
	await viewer.getByTestId('viewer-add-to-claude').click();
	await expect(files.getByRole('listitem')).toHaveCount(2);
	expect(await calls(page, 'ide_mention')).toHaveLength(0);
	expect(await calls(page, 'send_chat')).toHaveLength(0);
	await page.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(files).toHaveCount(0);
	expect(await calls(page, 'send_chat')).toEqual([
		{
			id: terminal,
			sessionId: session,
			text: '',
			mentions: [{ path: `${root}/README.md` }, { path: `${root}/Cargo.toml` }],
		},
	]);
});

test('@smoke picks from outside the project are labelled, and a rejected send keeps the draft', async ({
	page,
}) => {
	await start(page);
	await status(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	await field.fill('Check these files');
	const attach = page.getByRole('button', { name: 'Attach', exact: true });
	await attach.click();
	await page.evaluate(() => {
		if (window.__FACTORAI_TEST__) {
			window.__FACTORAI_TEST__.filePick = ['/home/alice/Downloads/bank statement.csv'];
			window.__FACTORAI_TEST__.chatFailure = 'The terminal changed.';
		}
	});
	await attach.click();
	const files = page.getByRole('list', { name: 'Attached references' }).getByRole('listitem');
	await expect(files.nth(2)).toContainText('bank statement.csv');
	await expect(files.nth(2)).toContainText('Outside project');
	await expect(files.nth(0)).not.toContainText('Outside project');
	await field.press('Enter');
	await expect(page.getByText('The terminal changed.')).toBeVisible();
	await expect(field).toHaveValue('Check these files');
	await expect(files).toHaveCount(3);
	expect(await calls(page, 'send_chat')).toEqual([
		expect.objectContaining({
			mentions: [
				{ path: `${root}/Cargo.toml` },
				{ path: `${root}/README.md` },
				{ path: '/home/alice/Downloads/bank statement.csv', external: true },
			],
		}),
	]);
});

test('@smoke Chat accepts a tree selection by pointer or Alt+Enter without opening files', async ({
	page,
}) => {
	await start(page);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	const panel = page.getByTestId('file-tree-panel');
	const readme = panel.getByRole('button', { name: 'README.md' });
	await readme.click({ modifiers: ['ControlOrMeta'] });
	await panel.getByRole('button', { name: 'Cargo.toml' }).click({ modifiers: ['ControlOrMeta'] });
	const from = await readme.boundingBox();
	const to = await page.getByRole('textbox', { name: 'Message' }).boundingBox();
	if (!from || !to) throw new Error('Missing drag endpoint');
	await page.mouse.move(from.x + 50, from.y + 10);
	await page.mouse.down();
	await page.mouse.move(to.x + 20, to.y + 10, { steps: 10 });
	await expect(page.getByText('Drop to attach')).toBeVisible();
	await page.mouse.up();
	const files = page.getByRole('list', { name: 'Attached references' });
	await expect(files.getByRole('listitem')).toHaveCount(2);
	await files.getByRole('button', { name: 'Remove README.md' }).click();
	await readme.press('Alt+Enter');
	await expect(files.getByRole('listitem')).toHaveCount(2);
	await panel.getByRole('button', { name: 'apps', exact: true }).press('Alt+Enter');
	await expect(files.getByRole('listitem')).toHaveCount(3);
	await files.getByRole('button', { name: 'apps', exact: true }).click();
	await expect(panel.getByRole('button', { name: 'index.ts' })).toBeVisible();
	await expect(page.getByTestId('file-viewer')).toHaveCount(0);
	expect(await calls(page, 'send_chat')).toHaveLength(0);
});

async function dropFiles(page: Page, paths: string[], inside = true) {
	const field = page.getByRole('textbox', { name: 'Message' });
	await field.evaluate(
		(el, { inside, paths }) => {
			const rect = el.getBoundingClientRect();
			const position = inside
				? { x: (rect.left + 3) * devicePixelRatio, y: (rect.top + 3) * devicePixelRatio }
				: { x: 3, y: 3 };
			window.__FACTORAI_EMIT__?.('mock:file-drag', { type: 'drop', position, paths });
		},
		{ paths, inside },
	);
}

test('@smoke native drops target the composer and reject mixed batches atomically', async ({
	page,
}) => {
	await start(page);
	const files = page.getByRole('list', { name: 'Attached references' });
	await dropFiles(page, [`${root}/Cargo.toml`], false);
	await dropFiles(page, [`${root}/README.md`, `${root}/../secret`]);
	await expect(page.getByText(`Cannot attach ${root}/../secret`)).toBeVisible();
	await expect(files).toHaveCount(0);
	await dropFiles(page, [`${root}/README.md`, `${root}-other/src`]);
	await expect(files.getByRole('listitem')).toHaveCount(2);
	await expect(files.getByRole('listitem').nth(1)).toContainText('src· Outside project');
	expect(await calls(page, 'send_chat')).toHaveLength(0);
});

test('@smoke a file from outside the project previews, and its sent path does not open', async ({
	page,
}) => {
	const data = fixture();
	const manifest = data.files?.[`${root}/Cargo.toml`];
	if (!manifest || !data.files) throw new Error('Missing fixture file');
	const path = '/home/alice/Downloads/bank statement.csv';
	data.files[path] = { ...manifest, path };
	data.chatPages[session].rows = [row('1', 'user', `Read these\n@README.md\n@"${path}"`)];
	await installMockBridge(page, data);
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.getByRole('button', { name: '@README.md' })).toBeVisible();
	await expect(chat.getByText(`@"${path}"`)).toBeVisible();
	await expect(chat.getByRole('button', { name: 'bank statement.csv' })).toHaveCount(0);
	await dropFiles(page, [path]);
	const files = page.getByRole('list', { name: 'Attached references' });
	await files.getByRole('button', { name: /^bank statement\.csv/ }).click();
	await expect(page.getByTestId('file-viewer')).toContainText('name = "foo"');
});

async function imagePrompt(page: Page, line: string, through: number) {
	await page.evaluate(
		({ line, through, id }) => {
			const screen = `\x1b[?2004h\x1b[2J\x1b[H${line}`;
			const bytesB64 = btoa(String.fromCharCode(...new TextEncoder().encode(screen)));
			window.__FACTORAI_EMIT__?.('terminal:data', { id, epoch: id, through, bytesB64 });
		},
		{ line, through, id: terminal },
	);
}

test('@smoke dropped and picked images preview locally and wait for each live paste', async ({
	page,
}) => {
	await start(page);
	await status(page);
	await imagePrompt(page, '❯ ', 100);
	const path = '/home/alice/Downloads/invoice details.png';
	const logo = `${root}/logo.png`;
	const file = `${root}/README.md`;
	await page.evaluate(
		({ path, logo, file }) => {
			const fx = window.__FACTORAI_TEST__;
			if (!fx?.images?.[logo]) throw new Error('Missing image fixture');
			fx.images[path] = { ...fx.images[logo], path };
			fx.filePick = [logo, file];
		},
		{ path, logo, file },
	);
	await dropFiles(page, [path]);
	const preview = page.getByRole('button', { name: 'Preview invoice details.png' });
	await expect(preview).toContainText('Outside project');
	await preview.click();
	const image = page.getByRole('dialog').getByRole('img', { name: 'invoice details.png' });
	await expect(image).toHaveJSProperty('naturalWidth', 1);
	await expect(image).toHaveAttribute('src', /^data:image\/png;base64,/);
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Attach', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Preview logo.png' })).toBeEnabled();
	expect(await calls(page, 'chat_image_input')).toHaveLength(0);
	const field = page.getByRole('textbox', { name: 'Message' });
	await field.fill('Compare the invoices');
	await field.press('Enter');
	const steps = () => calls(page, 'chat_image_input');
	await expect.poll(steps).toHaveLength(1);
	await expect(field).toHaveAttribute('readonly', '');
	await imagePrompt(page, '❯ [Image #3] ', 200);
	await expect.poll(steps).toHaveLength(2);
	await imagePrompt(page, '❯ [Image #3] [Image #4] ', 300);
	await expect(field).toHaveValue('');
	expect(await steps()).toEqual(
		[0, 1, 2].map((staged) => ({
			sessionId: session,
			observed: { id: terminal, epoch: terminal, through: 100 * (staged + 1) },
			batch: {
				images: [
					{ path, external: true },
					{ path: logo, external: false },
				],
				text: 'Compare the invoices',
				mentions: [{ path: file }],
				staged,
			},
		})),
	);
	expect(await calls(page, 'send_chat')).toHaveLength(0);
});

async function paste(page: Page, files: { name: string; type: string }[], text = '') {
	return page.getByRole('textbox', { name: 'Message' }).evaluate(
		(el, { files, text }) => {
			const png =
				'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
			const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
			const data = new DataTransfer();
			for (const { name, type } of files) data.items.add(new File([bytes], name, { type }));
			if (text) data.setData('text/plain', text);
			// False when the composer took the paste.
			return el.dispatchEvent(
				new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
			);
		},
		{ files, text },
	);
}

test('@smoke a pasted image is attached once and sent as a file', async ({ page }) => {
	await start(page);
	await status(page);
	await imagePrompt(page, '❯ ', 100);
	// One picture in two formats, as GTK apps offer it.
	const taken = await paste(page, [
		{ name: 'image.png', type: 'image/png' },
		{ name: 'image.jpeg', type: 'image/jpeg' },
	]);
	expect(taken).toBe(false);
	const files = page.getByRole('list', { name: 'Attached references' });
	await expect(files.getByRole('listitem')).toHaveCount(1);
	await expect(files.getByRole('button', { name: /^Preview pasted-/ })).toBeEnabled();
	expect(await calls(page, 'save_pasted_image')).toHaveLength(1);
	// Copied files keep their own names, so each is an attachment.
	await paste(page, [
		{ name: 'before.png', type: 'image/png' },
		{ name: 'after.png', type: 'image/png' },
		{ name: 'notes.pdf', type: 'application/pdf' },
	]);
	await expect(files.getByRole('listitem')).toHaveCount(3);
	await files
		.getByRole('button', { name: /^Remove/ })
		.last()
		.click();
	await files
		.getByRole('button', { name: /^Remove/ })
		.last()
		.click();

	await page.getByRole('button', { name: 'Send', exact: true }).click();
	const steps = () => calls(page, 'chat_image_input');
	await expect.poll(steps).toHaveLength(1);
	const [{ batch }] = (await steps()) as { batch: { images: unknown[] } }[];
	expect(batch.images).toEqual([
		{ path: expect.stringMatching(/\/pasted-images\/pasted-.+\.png$/), external: true },
	]);
});

test('@smoke a queued image keeps its file and is pasted at the next prompt', async ({ page }) => {
	await start(page);
	await imagePrompt(page, '❯ ', 100);
	await report(page, { status: 'working' });
	await paste(page, [{ name: 'image.png', type: 'image/png' }]);
	const files = page.getByRole('list', { name: 'Attached references' });
	await expect(files.getByRole('button', { name: /^Preview pasted-/ })).toBeEnabled();
	await page.getByRole('textbox', { name: 'Message' }).fill('Match this');
	await page.getByRole('button', { name: 'Queue', exact: true }).click();
	await expect(files).toHaveCount(0);
	await expect(tray(page).getByRole('listitem')).toHaveText(/Match this.*1 image/);
	const steps = () => calls(page, 'chat_image_input');
	expect(await steps()).toHaveLength(0);
	await report(page, { status: 'waiting_input', promptReady: true });
	await expect.poll(steps).toHaveLength(1);
	await imagePrompt(page, '❯ [Image #1] ', 200);
	await expect.poll(steps).toHaveLength(2);
	const sent = (await steps()) as { batch: { images: unknown[]; text: string } }[];
	expect(sent[1].batch).toMatchObject({
		text: 'Match this',
		images: [{ path: expect.stringMatching(/\/pasted-images\/pasted-.+\.png$/), external: true }],
	});
	await expect(tray(page)).toHaveCount(0);
	expect(await calls(page, 'send_chat')).toHaveLength(0);
});

test('@smoke pasted text stays text and an unusable image keeps the draft', async ({ page }) => {
	await start(page);
	await status(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	await field.fill('Keep this draft');
	// A spreadsheet copies its cells and a picture of them.
	const image = { name: 'image.png', type: 'image/png' };
	expect(await paste(page, [image], 'A1\tB1')).toBe(true);
	expect(await paste(page, [{ name: 'notes.pdf', type: 'application/pdf' }])).toBe(true);
	expect(await calls(page, 'save_pasted_image')).toHaveLength(0);
	await page.evaluate(() => {
		const large = new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'a.png', { type: 'image/png' });
		const data = new DataTransfer();
		data.items.add(large);
		document.activeElement?.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
		);
	});
	await expect(page.getByText('Paste a PNG, JPEG or WebP image up to 8 MiB.')).toBeVisible();
	expect(await calls(page, 'save_pasted_image')).toHaveLength(0);
	await expect(field).toHaveValue('Keep this draft');
	await expect(page.getByRole('list', { name: 'Attached references' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
});

test('@smoke a damaged image blocks Send until removed and keeps the text', async ({ page }) => {
	await start(page);
	await status(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	await field.fill('Keep this draft');
	const send = page.getByRole('button', { name: 'Send', exact: true });
	await expect(send).toBeEnabled();
	const path = `${root}/broken.png`;
	await page.evaluate((path) => {
		const fx = window.__FACTORAI_TEST__;
		if (!fx?.images) throw new Error('Missing fixture');
		fx.images[path] = { path, base64: 'iVBORw0KGgo=', mime: 'image/png', size: 8 };
	}, path);
	await dropFiles(page, [path]);
	await expect(page.getByText('Remove unreadable images.', { exact: false })).toBeVisible();
	await expect(send).toBeDisabled();
	await field.press('Enter');
	expect(await calls(page, 'chat_image_input')).toHaveLength(0);
	expect(await calls(page, 'send_chat')).toHaveLength(0);
	await page.getByRole('button', { name: 'Remove broken.png' }).click();
	await expect(field).toHaveValue('Keep this draft');
	await expect(send).toBeEnabled();
});

/** A call and its result, as two records. */
const tool = (id: string, name: string, input: object, output: string) => [
	{ ...row(`${id}-call`, 'call', JSON.stringify(input)), callId: id, name },
	{ ...row(`${id}-result`, 'result', output), callId: id },
];

/** Hand Chat a new latest page, as the index does when the transcript grows. */
async function record(page: Page, rows: object[]) {
	await page.evaluate(
		({ projectId, session, rows }) => {
			const current = window.__FACTORAI_TEST__?.chatPages?.[session];
			if (current) current.rows = rows as typeof current.rows;
			window.__FACTORAI_EMIT__?.('sessions:changed', { projectId });
		},
		{ projectId: FOO_ID, session, rows },
	);
}

/** What the CLI in the session's terminal is doing. */
async function live(
	page: Page,
	status: 'working' | 'waiting_input',
	attention: 'permission' | null = null,
) {
	await page.evaluate(
		({ id, status, attention }) =>
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id,
				status,
				attention,
				signal: null,
				promptReady: status === 'waiting_input' && !attention,
				lastActivity: Date.now(),
			}),
		{ id: terminal, status, attention },
	);
}

test('@smoke a finished turn says how long it took and folds to its answer', async ({ page }) => {
	const data = fixture();
	data.chatPages[session] = {
		before: null,
		skipped: false,
		rows: [
			row('ask', 'user', 'Rename the crate'),
			row('first', 'assistant', 'Reading the manifest.'),
			...tool('read', 'Read', { file_path: `${root}/Cargo.toml` }, 'name = "foo"'),
			row('done', 'assistant', 'Renamed. The tests pass.'),
			{ ...row('end-1', 'end', ''), durationMs: 137_000 },
			{ ...row('bump', 'user', 'Now bump the version'), timestamp: '2026-12-22T12:20:00Z' },
			row('second', 'assistant', 'Bumping it.'),
			{ ...row('edit', 'call', '{"file_path":"Cargo.toml"}'), callId: 'edit', name: 'Edit' },
			{ ...row('stop', 'notice', 'Turn interrupted'), timestamp: '2026-12-22T12:20:41Z' },
			{ ...row('end-2', 'end', ''), interrupted: true, timestamp: '2026-12-22T12:20:41Z' },
			row('thanks', 'user', 'Thanks'),
			row('plain', 'assistant', 'Any time.'),
			{ ...row('end-3', 'end', ''), durationMs: 3200 },
		],
	};
	await start(page, data);
	const chat = page.getByRole('region', { name: 'Conversation' });
	const turn = (name: string) => chat.getByRole('button', { name, exact: true });
	const said = (text: string) => chat.getByText(text, { exact: true });

	// The CLI's own count, beside the agent's name. The work is behind it.
	const worked = turn('Worked for 2m 17s');
	await expect(worked).toHaveAttribute('aria-expanded', 'false');
	await expect(said('Renamed. The tests pass.')).toBeVisible();
	await expect(said('Reading the manifest.')).toHaveCount(0);
	await expect(chat.locator('summary')).toHaveCount(0);
	await expect(said('Claude Code')).toHaveCount(3);

	// A turn that was stopped is timed from its records, and keeps its notice
	// and the last thing the agent said.
	await expect(turn('Interrupted after 41s')).toHaveAttribute('aria-expanded', 'false');
	await expect(said('Turn interrupted')).toBeVisible();
	await expect(said('Bumping it.')).toBeVisible();

	// A plain answer has its time too, and nothing to open.
	await expect(said('Worked for 3s')).toBeVisible();
	await expect(turn('Worked for 3s')).toHaveCount(0);

	// The line opens the turn, from the keyboard too, and folds it again.
	await worked.focus();
	await page.keyboard.press('Enter');
	await expect(worked).toHaveAttribute('aria-expanded', 'true');
	await expect(said('Reading the manifest.')).toBeVisible();
	await expect(chat.locator('summary')).toHaveCount(1);
	await expect(said('Bumping it.')).toBeVisible();
	await worked.click();
	await expect(worked).toHaveAttribute('aria-expanded', 'false');
	await expect(said('Reading the manifest.')).toHaveCount(0);
});

test('@smoke a running turn counts its time, and folds at its end unless you are reading it', async ({
	page,
}) => {
	const data = fixture();
	const asked = { ...row('ask', 'user', 'Rename the crate') };
	asked.timestamp = new Date(Date.now() - 75_000).toISOString();
	data.chatPages[session] = { before: null, skipped: false, rows: [asked] };
	await start(page, data);
	const chat = page.getByRole('region', { name: 'Conversation' });
	const turn = (name: string) => chat.getByRole('button', { name, exact: true });
	const said = (text: string) => chat.getByText(text, { exact: true });

	// The agent has the turn before its first record lands.
	await live(page, 'working');
	// Counted from the message, which is 75 seconds old when the page starts.
	const clock = chat.getByText(/^Working for [1-9]m \d{1,2}s$/);
	await expect(clock).toBeVisible();
	await expect(said('Claude Code')).toHaveCount(1);
	const first = [
		asked,
		row('first', 'assistant', 'Reading the manifest.'),
		...tool('read', 'Read', { file_path: `${root}/Cargo.toml` }, 'name = "foo"'),
	];
	await record(page, first);
	await expect(said('Reading the manifest.')).toBeVisible();
	await expect(clock).toBeVisible();
	await expect(said('Claude Code')).toHaveCount(1);
	// A turn that runs is never folded, so its line opens nothing.
	await expect(chat.getByRole('button', { name: /Working for/ })).toHaveCount(0);
	await live(page, 'waiting_input', 'permission');
	await expect(said('Waiting for you')).toBeVisible();
	await expect(clock).toHaveCount(0);
	await live(page, 'working');
	await expect(clock).toBeVisible();

	// Its end is recorded while the reader follows: it folds to its answer.
	const one = [
		...first,
		row('done', 'assistant', 'Renamed.'),
		{ ...row('end-1', 'end', ''), durationMs: 80_000 },
	];
	await record(page, one);
	await live(page, 'waiting_input');
	await expect(turn('Worked for 1m 20s')).toHaveAttribute('aria-expanded', 'false');
	await expect(said('Renamed.')).toBeVisible();
	await expect(said('Reading the manifest.')).toHaveCount(0);
	await expect(chat.getByText(/Working for|Waiting for you/)).toHaveCount(0);

	// A row of the next one is open when it ends: it stays as it is.
	const second = [
		...one,
		row('ask-2', 'user', 'And the lock file?'),
		row('look', 'assistant', 'Checking it.'),
		...tool('lock', 'Read', { file_path: `${root}/Cargo.lock` }, 'version = 4'),
	];
	await record(page, second);
	await chat.locator('summary').click();
	await expect(chat.getByRole('region', { name: 'Output' })).toContainText('version = 4');
	await record(page, [
		...second,
		row('done-2', 'assistant', 'It is current.'),
		{ ...row('end-2', 'end', ''), durationMs: 4000 },
	]);
	const kept = turn('Worked for 4s');
	await expect(kept).toHaveAttribute('aria-expanded', 'true');
	await expect(said('Checking it.')).toBeVisible();
	await expect(chat.getByRole('region', { name: 'Output' })).toContainText('version = 4');
	await kept.click();
	await expect(said('Checking it.')).toHaveCount(0);
	await expect(said('It is current.')).toBeVisible();
});

test('@smoke Chat opened on a turn that runs counts its time', async ({ page }) => {
	// The CLI was already working when the reader came to Chat.
	const data = fixture();
	const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
	data.chatPages[session] = {
		before: null,
		skipped: false,
		rows: [
			{ ...row('ask', 'user', 'Rename the crate'), timestamp: ago(90) },
			{ ...row('first', 'assistant', 'Reading the manifest.'), timestamp: ago(80) },
			// A call that has no result yet.
			tool('build', 'Bash', { command: 'cargo build' }, '')[0],
		],
	};
	await installMockBridge(page, data);
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await live(page, 'working');
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.getByText(/^Working for [1-9]m \d{1,2}s$/)).toBeVisible();
});

test('@smoke a turn the CLI left without an end does not count what it does next', async ({
	page,
}) => {
	// A CLI that was closed mid-turn, or one too old to say where a turn ends.
	const data = fixture();
	const hours = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
	const old = [
		{ ...row('ask', 'user', 'Rename the crate'), timestamp: hours(3) },
		{ ...row('half', 'assistant', 'Reading the manifest.'), timestamp: hours(3) },
	];
	data.chatPages[session] = { before: null, skipped: false, rows: old };
	await start(page, data);
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.getByText('Reading the manifest.')).toBeVisible();

	// It starts, then sits at its prompt. Neither is work on that turn.
	const state = chat.getByText(/^(Working for|Waiting for you)/);
	await live(page, 'working');
	await live(page, 'waiting_input', 'permission');
	await live(page, 'waiting_input');
	await live(page, 'working');
	await expect(chat.getByText('Claude Code', { exact: true })).toHaveCount(1);
	await expect(state).toHaveCount(0);

	// The message that started the work says which turn it is.
	const sent = { ...row('ask-2', 'user', 'And the tests'), timestamp: hours(0) };
	await record(page, [...old, sent]);
	await expect(chat.getByText(/^Working for \d{1,2}s$/)).toBeVisible();
	await expect(chat.getByText(/^Worked for/)).toHaveCount(1);
});

test('@smoke a turn that ends while you read above it stays open', async ({ page }) => {
	const data = fixture();
	const running = [row('ask', 'user', 'Walk me through it'), ...replies(0, 20)];
	data.chatPages[session] = { before: null, skipped: false, rows: running };
	await start(page, data);
	const chat = page.getByRole('region', { name: 'Conversation' });
	const reply = (n: number) => chat.getByText(`Reply ${n}.`, { exact: true });
	await expect(reply(19)).toBeInViewport();
	await chat.evaluate((el) => el.scrollTo({ top: 200 }));
	const latest = page.getByRole('button', { name: 'Latest', exact: true });
	await expect(latest).toBeVisible();
	const ended = [
		...running,
		...tool('test', 'Bash', { command: 'cargo test' }, 'ok'),
		row('done', 'assistant', 'That is all of it.'),
		{ ...row('end', 'end', ''), durationMs: 61_000 },
	];
	await record(page, ended);
	await latest.click();
	const line = chat.getByRole('button', { name: 'Worked for 1m 1s', exact: true });
	await expect(line).toHaveAttribute('aria-expanded', 'true');
	await expect(reply(3)).toHaveCount(1);
	await expect(chat.getByText('That is all of it.')).toBeInViewport();

	// The next one ends in front of them, so it folds.
	const next = [...ended, row('ask-2', 'user', 'Again, shorter'), ...replies(20, 23)];
	await record(page, next);
	await expect(reply(22)).toBeInViewport();
	const shorter = [
		...next,
		...tool('test-2', 'Bash', { command: 'cargo test' }, 'ok'),
		row('done-2', 'assistant', 'Shorter.'),
		{ ...row('end-2', 'end', ''), durationMs: 2000 },
	];
	await record(page, shorter);
	const short = chat.getByRole('button', { name: 'Worked for 2s', exact: true });
	await expect(short).toHaveAttribute('aria-expanded', 'false');
	await expect(reply(22)).toHaveCount(0);
	await expect(line).toHaveAttribute('aria-expanded', 'true');

	// Opening a turn above takes them off the latest row with no scroll at all.
	const third = [...shorter, row('ask-3', 'user', 'Once more'), row('go', 'assistant', 'Going.')];
	await record(page, third);
	await expect(chat.getByText('Going.')).toBeInViewport();
	await expect(short).toBeInViewport({ ratio: 1 });
	await short.click();
	await expect(reply(22)).toHaveCount(1);
	await expect(latest).toBeVisible();
	await record(page, [
		...third,
		...tool('test-3', 'Bash', { command: 'cargo test' }, 'ok'),
		row('done-3', 'assistant', 'Thrice.'),
		{ ...row('end-3', 'end', ''), durationMs: 7000 },
	]);
	await latest.click();
	await expect(chat.getByRole('button', { name: 'Worked for 7s', exact: true })).toHaveAttribute(
		'aria-expanded',
		'true',
	);
	await expect(chat.getByText('Going.')).toHaveCount(1);
});

test('@smoke a message you sent is a bubble at the right, with its copy and time on hover', async ({
	page,
}) => {
	await start(page);
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	const chat = page.getByRole('region', { name: 'Conversation' });
	const message = chat.getByRole('article', { name: 'You' }).last();
	await expect(message).toContainText('Why is the session expiring?');
	// Its side says who wrote it, so the name is only there for a screen reader.
	await expect(message.getByText('You', { exact: true })).toHaveCount(0);
	const box = async (of: typeof message) => {
		const found = await of.boundingBox();
		if (!found) throw new Error('Not on screen');
		return found;
	};
	// It ends where the agent's own prose does.
	const mine = await box(message);
	const theirs = await box(chat.locator('figure'));
	expect(mine.x + mine.width).toBeCloseTo(theirs.x + theirs.width, 0);
	expect(mine.width).toBeLessThan(theirs.width * 0.85 + 1);
	expect(mine.x).toBeGreaterThan(theirs.x);

	const time = message.locator('time');
	const meta = time.locator('xpath=..');
	await expect(meta).toHaveCSS('opacity', '0');
	await message.hover();
	await expect(meta).toHaveCSS('opacity', '1');
	await expect(time).toHaveText(/^Dec 2[23], \d{2}:\d{2}$/);
	// The row was already there, so showing it moves nothing.
	expect(await box(message)).toEqual(mine);
	await page.mouse.move(0, 0);
	await expect(meta).toHaveCSS('opacity', '0');
	await message.getByRole('button', { name: 'Copy message' }).focus();
	await expect(meta).toHaveCSS('opacity', '1');
	await page.keyboard.press('Enter');
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe('Why is the session expiring?');
});

test('@smoke a background task and a command the human ran do not read as typed messages', async ({
	page,
}) => {
	const data = fixture();
	const summary = 'Background command "Run the suite" completed (exit code 0)';
	data.chatPages[session].before = null;
	data.chatPages[session].rows = [
		row('1', 'user', '!git pull'),
		row('2', 'result', 'Already up to date.'),
		...['3', '4', '5'].map((key) => ({
			...row(key, 'call', JSON.stringify({ file_path: `${key}.ts` })),
			name: 'Read',
			callId: key,
		})),
		...['3', '4', '5'].map((key) => ({ ...row(`r${key}`, 'result', 'x'), callId: key })),
		{ ...row('6', 'notice', summary), task: 'completed' },
		row('7', 'assistant', 'The suite passes.'),
	];
	await installMockBridge(page, data);
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.getByRole('article', { name: 'You' })).toHaveCount(1);
	await expect(chat.getByRole('note', { name: 'Background task' })).toHaveText(summary);
	// The output stays with the command, outside the agent's folded run.
	await expect(chat.getByText('Read 3 files', { exact: true })).toBeVisible();
	await chat.getByText('of your command', { exact: true }).click();
	await expect(chat.getByRole('region', { name: 'Output' })).toContainText('Already up to date.');
});

test('@smoke background tasks that end while the agent works say how, inside its turn', async ({
	page,
}) => {
	const data = fixture();
	const long = `Background command "${'pnpm test && '.repeat(40)}true" failed with exit code 1`;
	const notice = (key: string, task: 'completed' | 'failed' | 'update', text: string) => ({
		...row(key, 'notice', text),
		task,
	});
	data.chatPages[session].rows = [
		row('1', 'user', 'Run the gate'),
		row('2', 'assistant', 'Running both halves.'),
		{ ...row('3', 'call', '{"command":"ls"}'), name: 'Bash', callId: 'c' },
		{ ...row('4', 'result', 'a.ts'), callId: 'c' },
		notice('5', 'completed', 'Background command "Run the suite" completed (exit code 0)'),
		notice('6', 'failed', long),
		row('7', 'assistant', 'One half failed.'),
		{ ...row('7-end', 'end', ''), durationMs: 9000 },
		notice('8', 'update', 'Monitor event: "build"'),
		row('9', 'assistant', 'The build moved on.'),
	];
	await installMockBridge(page, data);
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	const notes = chat.getByRole('note', { name: 'Background task' });
	await expect(notes).toHaveCount(3);
	await expect(notes.nth(0)).toHaveText(
		'Background command "Run the suite" completed (exit code 0)',
	);
	// A long command gives way, and what happened to it stays readable.
	const outcome = notes.nth(1).getByText('failed with exit code 1');
	await expect(outcome).toBeVisible();
	expect(await outcome.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
	expect(await outcome.evaluate((el) => (el as HTMLElement).innerText)).toBe(
		' failed with exit code 1',
	);
	expect((await notes.nth(1).boundingBox())?.height).toBe(28);
	// Named for the first turn, and for the one the last notice started. The
	// first has ended, so it shows its notices and its closing reply.
	await expect(chat.getByText('Claude Code', { exact: true })).toHaveCount(2);
	await expect(chat.getByRole('article', { name: 'Claude Code' })).toContainText([
		'One half failed.',
		'The build moved on.',
	]);
});

test('@smoke history shows the images a message was sent with and keeps literal labels', async ({
	page,
}) => {
	const data = fixture();
	const shot = data.images?.[`${root}/logo.png`];
	if (!shot) throw new Error('Missing fixture image');
	const url = `data:${shot.mime};base64,${shot.base64}`;
	data.chatPages[session].before = null;
	data.chatPages[session].rows = [
		{ ...row('1', 'user', '[Image #1] [Image #2] Compare the two.'), imageCount: 2 },
		row('2', 'user', '[Image #1] is an example.'),
		{ ...row('3', 'user', 'The footer [Image #4] moves here [Image #3]'), imageCount: 2 },
		{ ...row('4', 'user', ''), imageCount: 1 },
	];
	await installMockBridge(page, {
		...data,
		chatImages: { '1:0': url, '1:1': url, '3:0': url, '4:0': url },
	});
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	const message = chat.getByRole('article', { name: 'You' });
	const previews = message.getByRole('button', { name: /^Preview/ });
	await expect(previews).toHaveCount(5);
	await expect(previews.nth(0).locator('img')).toHaveAttribute('src', url);
	await expect(chat.getByText('Compare the two.', { exact: true })).toBeVisible();
	await expect(chat.getByText('[Image #1] is an example.', { exact: true })).toBeVisible();
	await expect(message.nth(1).getByRole('button', { name: /^Preview/ })).toHaveCount(0);

	// A marker inside a sentence stays, and names its image. One that cannot
	// load says so in a frame of the same size.
	const inline = message.nth(2);
	await expect(inline.getByText('The footer [Image #4] moves here [Image #3]')).toBeVisible();
	await expect(inline.getByRole('button', { name: 'Preview Image #4' })).toHaveText(
		'Cannot load image',
	);
	const sizes = await previews.evaluateAll((all) =>
		all.map((el) => [el.offsetWidth, el.offsetHeight].join()),
	);
	expect(new Set(sizes).size).toBe(1);
	await inline.getByRole('button', { name: 'Preview Image #3' }).click();
	const dialog = page.getByRole('dialog', { name: 'Image #3' });
	await expect(dialog.getByRole('img', { name: 'Image #3' })).toHaveAttribute('src', url);
	await page.keyboard.press('Escape');
	await expect(message.nth(3).getByRole('button', { name: 'Preview Image' })).toBeEnabled();
	expect(await calls(page, 'read_image')).toHaveLength(0);
});

test('@smoke a reply shows the images it names under the block that names them', async ({
	page,
}) => {
	const data = fixture();
	const shot = data.images?.[`${root}/logo.png`];
	if (!shot) throw new Error('Missing fixture image');
	const url = `data:${shot.mime};base64,${shot.base64}`;
	const marked = '/private/tmp/claude-501/s/1/scratchpad/mic-joints-marked.png';
	data.chatPages[session].before = null;
	data.chatPages[session].rows = [
		row('1', 'user', 'Which joints are they?'),
		{
			...row(
				'2',
				'assistant',
				`I marked them with a red box:\n\`${marked}\`\n\nCheck it first.\n\n- ![Before](out/my%20before.png)\n- \`out/fake.png\`\n\nI removed \`old.png\`.`,
			),
			// `old.png` is third in the reply and is gone, so the page leaves it out.
			images: [
				{ index: 0, path: marked },
				{ index: 1, path: 'out/my before.png' },
				{ index: 2, path: 'out/fake.png' },
			],
		},
	];
	await installMockBridge(page, { ...data, chatImages: { '2:0': url, '2:1': url } });
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await showView(page, 'Chat');
	const reply = page
		.getByRole('region', { name: 'Conversation' })
		.getByRole('article', { name: 'Claude Code' });
	const previews = reply.getByRole('button', { name: /^Preview/ });
	await expect(previews).toHaveCount(3);
	const first = reply.getByRole('button', { name: 'Preview mic-joints-marked.png' });
	await expect(first.locator('img')).toHaveAttribute('src', url);
	// The path stays, because it is what the agent said.
	await expect(reply.getByText(marked, { exact: true })).toBeVisible();
	await expect(reply.getByRole('button', { name: 'Preview fake.png' })).toHaveText(
		'Cannot load image',
	);

	// Each one is between the block that names it and the next one, and a frame
	// has one size whether or not its image arrived.
	const top = async (at: Locator) => (await at.boundingBox())?.y ?? NaN;
	const next = await top(reply.getByText('Check it first.'));
	expect(await top(first)).toBeGreaterThan(await top(reply.getByText(marked, { exact: true })));
	expect(await top(first)).toBeLessThan(next);
	const second = await top(reply.getByRole('button', { name: 'Preview my before.png' }));
	expect(second).toBeGreaterThan(await top(reply.getByText('out/fake.png', { exact: true })));
	expect(second).toBeLessThan(await top(reply.getByText('I removed')));
	const sizes = await previews.evaluateAll((all) =>
		all.map((el) => [el.offsetWidth, el.offsetHeight].join()),
	);
	expect(new Set(sizes).size).toBe(1);

	await first.click();
	const dialog = page.getByRole('dialog', { name: 'mic-joints-marked.png' });
	await expect(dialog.getByRole('img', { name: 'mic-joints-marked.png' })).toHaveAttribute(
		'src',
		url,
	);
	await expect(dialog.getByText(marked)).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(first).toBeFocused();
	// The renderer asks by row and place. It never sends a path from a reply.
	expect(await calls(page, 'read_image')).toHaveLength(0);
	expect(await calls(page, 'read_chat_image')).toHaveLength(3);
});

test('@smoke an image a tool returned shows when its row opens', async ({ page }) => {
	const data = fixture();
	const shot = data.images?.[`${root}/logo.png`];
	if (!shot) throw new Error('Missing fixture image');
	const url = `data:${shot.mime};base64,${shot.base64}`;
	data.chatPages[session].rows = [
		{
			...row('1', 'call', JSON.stringify({ file_path: '/tmp/scratch/settings.png' })),
			name: 'Read',
			callId: 'read',
		},
		{ ...row('2', 'result', ''), callId: 'read', imageCount: 1 },
		row('3', 'assistant', 'Now the page.'),
		{ ...row('4', 'call', '{}'), name: 'mcp__browser__screenshot', callId: 'shot' },
		{ ...row('5', 'result', 'Took two'), callId: 'shot', imageCount: 2 },
	];
	await installMockBridge(page, { ...data, chatImages: { '2:0': url, '5:0': url } });
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.getByText('settings.png', { exact: true })).toBeVisible();
	expect(await calls(page, 'read_chat_image')).toHaveLength(0);

	await chat.locator('summary').first().click();
	const output = chat.getByRole('region', { name: 'Output' });
	const preview = output.getByRole('button', { name: 'Preview settings.png' });
	await expect(preview.locator('img')).toHaveAttribute('src', url);
	await expect(output).not.toContainText('Nothing recorded');
	await expect(output.getByRole('button', { name: 'Copy output' })).toHaveCount(0);
	await preview.click();
	const dialog = page.getByRole('dialog', { name: 'settings.png' });
	await expect(dialog.getByRole('img', { name: 'settings.png' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(preview).toBeFocused();
	await chat.locator('summary').first().click();

	// Text and images share the part. One that cannot load says so in place.
	await chat.locator('summary').last().click();
	await expect(output).toContainText('Took two');
	await expect(output.getByRole('button', { name: 'Preview Image (1 of 2)' })).toBeVisible();
	await expect(output.getByText('Cannot load image', { exact: true })).toHaveCount(1);
	// The transcript has the bytes, so the file on disk is never read.
	expect(await calls(page, 'read_image')).toHaveLength(0);
});

test('@smoke a changed image prompt keeps the draft and never submits a literal path', async ({
	page,
}) => {
	await start(page);
	await status(page);
	await imagePrompt(page, '› ', 100);
	await dropFiles(page, [`${root}/logo.png`]);
	const remove = page.getByRole('button', { name: 'Remove logo.png' });
	await expect(remove).toBeEnabled();
	await page.getByRole('button', { name: 'Send', exact: true }).click();
	await expect.poll(() => calls(page, 'chat_image_input')).toHaveLength(1);
	await imagePrompt(page, '› /tmp/logo.png\r\n[Image #1] ', 200);
	await status(page, 'permission');
	await imagePrompt(page, '› [Image #1] ', 300);
	await expect(page.getByText('The image prompt changed. Check Terminal.')).toBeVisible();
	await remove.click();
	await expect(remove).toHaveCount(0);
	expect(await calls(page, 'chat_image_input')).toHaveLength(1);
	expect(await calls(page, 'send_chat')).toHaveLength(0);
});

test('@smoke @ lookup walks the tree, attaches with Enter and leaves literal text on Escape', async ({
	page,
}) => {
	await start(page);
	await status(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	await field.pressSequentially('Review @ap');
	const list = page.getByRole('listbox', { name: 'Project files' });
	await expect(list.getByRole('option', { name: 'apps' })).toHaveAttribute('aria-selected', 'true');
	await field.press('Tab');
	await expect(field).toHaveValue('Review @apps/');
	await expect(list.getByRole('option', { name: 'index.ts' })).toBeVisible();
	await field.press('ArrowDown');
	await field.press('Enter');
	await expect(field).toHaveValue('Review ');
	const files = page.getByRole('list', { name: 'Attached references' });
	await expect(files).toContainText('apps/index.ts');
	await field.pressSequentially('@Read');
	await list.getByRole('option', { name: 'README.md' }).click();
	await expect(files).toContainText('README.md');
	await expect(field).toBeFocused();
	await field.fill('mail me@example.org');
	await expect(list).toHaveCount(0);
	await field.pressSequentially(' @vendor/');
	await expect(list).toContainText('No matches');
	await field.press('Escape');
	await expect(field).toHaveValue('mail me@example.org @vendor/');
	expect(await calls(page, 'send_chat')).toHaveLength(0);
	expect(await calls(page, 'list_dir')).not.toContainEqual({ path: `${root}/vendor`, root });
});

const skills = [
	{
		name: 'deploy-preview',
		description: 'Build the branch and post its address.',
		argumentHint: '[branch]',
		aliases: [],
		source: 'project',
	},
	{
		name: 'team:ask-for-help',
		description: 'Write a question a teammate can answer.',
		argumentHint: null,
		aliases: ['ask-for-help'],
		source: 'plugin',
	},
	{
		name: 'code-review',
		description: 'Review the current diff.',
		argumentHint: null,
		aliases: ['review'],
		source: 'bundled',
	},
] satisfies TestFixture['skills'];

async function startWithSkills(
	page: Page,
	more: Pick<TestFixture, 'skills' | 'commandFails'> = {},
	agent: 'claude' | 'codex' = 'claude',
) {
	await installMockBridge(page, {
		...fixture(),
		skills,
		settings: { agentDefault: agent },
		...more,
	});
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await showView(page, 'Chat');
	await status(page);
	return {
		field: page.getByRole('textbox', { name: 'Message' }),
		list: page.getByRole('listbox', { name: 'Skills' }),
	};
}

test('@smoke / lists the skills, filters them and inserts one without sending', async ({
	page,
}) => {
	const { field, list } = await startWithSkills(page);
	await expect(field).toHaveAttribute('placeholder', /\/ for skills/);
	expect(await calls(page, 'list_skills')).toHaveLength(0);
	await field.pressSequentially('Please /');
	await expect(list.getByRole('option')).toHaveCount(3);
	const first = list.getByRole('option', { name: /deploy-preview/ });
	await expect(first).toHaveAttribute('aria-selected', 'true');
	await expect(first).toContainText('[branch]');
	await expect(first).toContainText('Project');
	await expect(first).toContainText('Build the branch and post its address.');
	await field.press('ArrowUp');
	await expect(list.getByRole('option', { name: /code-review/ })).toHaveAttribute(
		'aria-selected',
		'true',
	);
	await field.pressSequentially('rev');
	await expect(list.getByRole('option')).toHaveCount(2);
	await expect(list.getByRole('option').first()).toContainText('code-review');
	await field.press('Enter');
	await expect(field).toHaveValue('Please /code-review ');
	await expect(list).toHaveCount(0);
	expect(await calls(page, 'send_chat')).toHaveLength(0);
	await field.pressSequentially('now, then /ask');
	await list.getByRole('option', { name: /team:ask-for-help/ }).click();
	await expect(field).toHaveValue('Please /code-review now, then /team:ask-for-help ');
	await expect(field).toBeFocused();
	expect(await calls(page, 'list_skills')).toEqual([{ sessionId: session }]);
	await field.press('Enter');
	await expect.poll(() => calls(page, 'send_chat')).toHaveLength(1);
});

/** Whether the skill list was ever drawn over an empty message. */
async function everListed(page: Page) {
	return page.evaluate(() => (window as unknown as { listedOverEmpty: boolean }).listedOverEmpty);
}

async function watchEmptyList(page: Page) {
	await page.evaluate(() => {
		const seen = window as unknown as { listedOverEmpty: boolean };
		seen.listedOverEmpty = false;
		new MutationObserver(() => {
			const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
			if (field?.value === '' && document.querySelector('[role="listbox"][aria-label="Skills"]'))
				seen.listedOverEmpty = true;
		}).observe(document.body, { childList: true, subtree: true });
	});
}

test('@smoke Enter sends a finished skill, a built-in command and a path as typed', async ({
	page,
}) => {
	const { field, list } = await startWithSkills(page, {
		skills: [...skills, { ...skills[0], name: 'compact-notes' }],
	});
	await watchEmptyList(page);
	const sent = async (text: string, listed: number) => {
		const before = (await calls(page, 'send_chat')).length;
		await field.pressSequentially(text);
		await expect(list.getByRole('option')).toHaveCount(listed);
		await field.press('Enter');
		await expect.poll(() => calls(page, 'send_chat')).toHaveLength(before + 1);
		expect((await calls(page, 'send_chat'))[before]).toMatchObject({ text });
		await expect(field).toHaveValue('');
		expect(await everListed(page)).toBe(false);
	};
	await sent('/deploy-preview', 1);
	// The CLI's own command, though a skill starts with its name.
	await sent('/compact', 1);
	await sent('/model', 0);
	// Text that only looks like a file lookup does not take the key.
	await sent('ask @bob /compact', 1);
	// Found inside a name, so it is offered and not chosen.
	await sent('/help', 1);
	await sent('/home/alice', 0);
	await field.pressSequentially('/help');
	await field.press('Tab');
	await expect(field).toHaveValue('/team:ask-for-help ');
	await field.fill('');
	await field.pressSequentially('/dep');
	await field.press('Escape');
	await expect(list).toHaveCount(0);
	await expect(field).toHaveValue('/dep');
});

test('@smoke Codex opens the skills with / or $ and always gets $name', async ({ page }) => {
	const { field, list } = await startWithSkills(page, {}, 'codex');
	for (const typed of ['/dep', '$dep', '/deploy-preview']) {
		await field.fill('');
		await field.pressSequentially(typed);
		await expect(list.getByRole('option')).toHaveCount(1);
		await field.press('Enter');
		await expect(field).toHaveValue('$deploy-preview ');
	}
	expect(await calls(page, 'send_chat')).toHaveLength(0);
});

test('@smoke a file name earlier in the message leaves / to the skills', async ({ page }) => {
	const { field, list } = await startWithSkills(page);
	await field.pressSequentially('See @README.md /dep');
	await expect(list.getByRole('option')).toHaveCount(1);
	await expect(page.getByRole('listbox')).toHaveCount(1);
	await field.press('Enter');
	await expect(field).toHaveValue('See @README.md /deploy-preview ');
});

test('@smoke typing on after a choice stays in place when a frame is late', async ({ page }) => {
	const { field } = await startWithSkills(page);
	await page.evaluate(() => {
		window.requestAnimationFrame = (run) =>
			window.setTimeout(() => run(performance.now()), 200) as unknown as number;
	});
	const typeOn = async (first: string, then: string) => {
		await field.press('Enter');
		await field.pressSequentially(first);
		await page.waitForTimeout(300);
		await field.pressSequentially(then);
	};
	await field.pressSequentially('/dep');
	await expect(page.getByRole('option', { name: /deploy-preview/ })).toBeVisible();
	await typeOn('now', ' please');
	await expect(field).toHaveValue('/deploy-preview now please');
	await field.fill('');
	await field.pressSequentially('Read @README');
	await expect(page.getByRole('option', { name: 'README.md' })).toBeVisible();
	await typeOn('first', ' please');
	await expect(field).toHaveValue('Read first please');
});

test('@smoke a skill list that is slow never holds the message', async ({ page }) => {
	const { field, list } = await startWithSkills(page, { skills: 'pending' });
	await watchEmptyList(page);
	await field.pressSequentially('/deploy');
	await expect(list).toContainText('Looking up skills…');
	await expect(page.getByText('to insert')).toHaveCount(0);
	await field.press('Enter');
	await expect.poll(() => calls(page, 'send_chat')).toHaveLength(1);
	await expect(field).toHaveValue('');
	await expect(list).toHaveCount(0);
	expect(await everListed(page)).toBe(false);
});

test('@smoke a skill list that fails says why, and typing goes on', async ({ page }) => {
	const { field, list } = await startWithSkills(page, {
		commandFails: { list_skills: { kind: 'Process', message: 'Claude Code did not start.' } },
	});
	await field.pressSequentially('/deploy');
	await expect(list).toContainText('Cannot list skills. Claude Code did not start.');
	await field.press('Enter');
	await expect.poll(() => calls(page, 'send_chat')).toHaveLength(1);
});

test('@smoke new records follow the reader, with readable questions and opt-in checkout links', async ({
	page,
}) => {
	await start(page);
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.locator('strong')).toHaveText('token');
	const rows = [
		row('a', 'user', 'Check this\n@Cargo.toml#L2-3'),
		{
			...row(
				'b',
				'call',
				JSON.stringify({ questions: [{ question: 'Add a test?', options: ['Yes', 'No'] }] }),
			),
			name: 'AskUserQuestion',
		},
		row('c', 'assistant', 'See [the manifest](Cargo.toml#L3) or [a file outside](../private.txt).'),
	];
	await page.evaluate(
		({ projectId, session, rows }) => {
			const current = window.__FACTORAI_TEST__?.chatPages?.[session];
			if (current) current.rows = rows;
			window.__FACTORAI_EMIT__?.('sessions:changed', { projectId });
		},
		{ projectId: FOO_ID, session, rows },
	);
	await expect(chat.locator('summary')).toContainText('Add a test?');
	await expect(chat.locator('summary')).not.toContainText('"options"');
	await expect(chat.getByText('a file outside')).toHaveJSProperty('tagName', 'SPAN');
	await expect(page.getByTestId('file-viewer')).toHaveCount(0);
	await chat.getByRole('button', { name: '@Cargo.toml#L2-3' }).click();
	await expect(page.getByTestId('file-viewer')).toBeVisible();
	await expect(page).toHaveURL(/line=2/);
	await chat.getByRole('button', { name: 'the manifest' }).click();
	await expect(page).toHaveURL(/line=3/);
});

test('@smoke root folders and quoted names reopen beside other chat references', async ({
	page,
}) => {
	const data = fixture();
	const listing = data.dirListings?.[root];
	const manifest = data.files?.[`${root}/Cargo.toml`];
	const entry = listing?.entries.find((e) => e.name === 'Cargo.toml');
	if (!listing || !entry || !manifest || !data.files) throw new Error('Missing fixture file');
	const name = 'Billing notes';
	const path = `${root}/${name}`;
	listing.entries.push({ ...entry, name, path });
	listing.total++;
	data.files[path] = { ...manifest, path };
	data.chatPages[session].rows = [
		row('1', 'user', 'Read these\n@README.md\n@"Billing notes"#L2\n@apps'),
		row('2', 'assistant', 'See [the notes](Billing%20notes#L3) or [a section](#heading).'),
	];
	await installMockBridge(page, data);
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.getByRole('button', { name: '@README.md' })).toBeVisible();
	await expect(chat.getByText('a section')).toHaveJSProperty('tagName', 'SPAN');
	await chat.getByRole('button', { name: '@apps' }).click();
	await expect(page.getByTestId('file-tree-panel').getByText('index.ts')).toBeVisible();
	await chat.getByRole('button', { name: '@"Billing notes"#L2' }).click();
	await expect(page).toHaveURL(/line=2/);
	await chat.getByRole('button', { name: 'the notes' }).click();
	await expect(page).toHaveURL(/line=3/);
});

async function questionPrompt(
	page: Page,
	lines: string[],
	through: number,
	attention: 'question' | 'permission' = 'question',
) {
	await page.evaluate(
		({ lines, through, id, attention }) => {
			const screen = `\x1b[?2004h\x1b[2J\x1b[H${lines.join('\r\n')}`;
			const bytesB64 = btoa(String.fromCharCode(...new TextEncoder().encode(screen)));
			window.__FACTORAI_EMIT__?.('terminal:data', { id, epoch: id, through, bytesB64 });
			window.__FACTORAI_EMIT__?.('terminal:status', {
				id,
				status: 'waiting_input',
				attention,
				signal: null,
				promptReady: false,
			});
		},
		{ lines, through, id: terminal, attention },
	);
}

const question = {
	header: 'Coverage',
	question: 'Which test first?',
	options: [
		{ label: 'Concurrent', description: 'Use two workers.' },
		{ label: 'Restart', description: 'Replay.' },
	],
};

const prompt = [
	'Ask · Coverage',
	'Which test first?',
	'❯ 1. Concurrent',
	'Use two workers.',
	'2. Restart',
	'Replay.',
	'3. Type something else',
	'↑/↓ to navigate · enter to select · esc to cancel',
];

test('@smoke a matching question needs an explicit answer and never accepts an approval', async ({
	page,
}) => {
	await start(page);
	const field = page.getByRole('textbox', { name: 'Message' });
	await field.fill('Save for after this question');
	const call = {
		...row('q', 'call', JSON.stringify({ questions: [question] })),
		name: 'AskUserQuestion',
		callId: 'ask-1',
	};
	// The initial session and status can arrive before the first tool call
	// lands in the rollout. There is no second index event here.
	await questionPrompt(page, prompt, 110);
	await page.evaluate(
		({ session, call }) => {
			const current = window.__FACTORAI_TEST__?.chatPages?.[session];
			if (current) current.rows.push(call);
		},
		{ session, call },
	);
	const card = page.getByRole('group', { name: 'Agent question' });
	await expect(card).toBeVisible();
	const send = card.getByRole('button', { name: 'Submit answer' });
	await expect(send).toBeDisabled();
	await card.getByRole('radio', { name: 'Concurrent' }).focus();
	await page.keyboard.press('ArrowDown');
	await expect(card.getByRole('radio', { name: 'Restart' })).toHaveAttribute(
		'aria-checked',
		'true',
	);
	expect(await calls(page, 'chat_question_input')).toHaveLength(0);
	await questionPrompt(page, prompt, 180, 'permission');
	await expect(card).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Queue', exact: true })).toBeEnabled();
	await questionPrompt(
		page,
		prompt.map((s) => s.replace('Restart', 'Allow')),
		220,
	);
	await expect(page.getByText('Question to answer').first()).toBeVisible();
	await expect(card).toHaveCount(0);
	await questionPrompt(page, prompt, 250);
	await card.getByRole('radio', { name: 'Restart' }).click();
	await send.click();
	await expect(send).toBeDisabled();
	await expect(field).toHaveValue('Save for after this question');
	expect(await calls(page, 'chat_question_input')).toEqual([
		{
			sessionId: session,
			callId: 'ask-1',
			observed: { id: terminal, epoch: terminal, through: 250 },
			input: { kind: 'choice', value: 2 },
		},
	]);
	expect(await calls(page, 'send_chat')).toHaveLength(0);
});

test('@smoke a custom answer waits for each matching redraw and stops on a changed prompt', async ({
	page,
}) => {
	const data = fixture();
	data.chatPages[session].rows.push({
		...row('q', 'call', JSON.stringify({ questions: [question] })),
		name: 'AskUserQuestion',
		callId: 'ask-2',
	});
	await installMockBridge(page, data);
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await showView(page, 'Chat');
	await questionPrompt(page, prompt, 110);
	await page.getByRole('radio', { name: 'Other' }).click();
	await page.getByRole('textbox', { name: 'Custom answer' }).fill('Simulate a timeout');
	await page.getByRole('button', { name: 'Submit answer' }).click();
	const steps = async () => (await calls(page, 'chat_question_input')).map((a) => a?.input);
	await expect.poll(steps).toEqual([{ kind: 'choice', value: 3 }]);
	const custom = prompt.map((s) =>
		s
			.replace('❯ 1.', '1.')
			.replace('3. Type', '❯ 3. Type')
			.replace('enter to select', 'enter to submit'),
	);
	await questionPrompt(page, custom, 225);
	await expect.poll(steps).toEqual([
		{ kind: 'choice', value: 3 },
		{ kind: 'text', value: 'Simulate a timeout' },
	]);
	await questionPrompt(page, ['Allow access to this directory?'], 380, 'permission');
	await expect(page.getByRole('group', { name: 'Agent question' })).toHaveCount(0);
	expect(await steps()).toHaveLength(2);
});

test('@smoke a custom answer that wraps in the terminal is sent, and is not typed again', async ({
	page,
}) => {
	const footer = '←/→ to switch · enter to select · esc to cancel';
	const tabs = 'Ask  Coverage ✔  Store  Submit';
	const listed = ['  1. Concurrent', '     Use two workers.', '  2. Restart', '     Replay.'];
	const asked = [tabs, 'Which test first?', ...listed];
	const answer = 'Create small issues and a small PR for each of them';
	const { card, steps } = await askSeveral(page, 'claude');
	const first = [tabs, ...prompt.slice(1, 7), footer];
	await questionPrompt(page, first, 110);
	await card.getByRole('radio', { name: 'Other' }).click();
	await card.getByRole('textbox', { name: 'Custom answer' }).fill(answer);
	await card.getByRole('button', { name: 'Next', exact: true }).click();
	const open = (rows: string[]) => [...asked, ...rows, 'enter to submit · esc to cancel'];
	await questionPrompt(page, open(['❯ 3. Type something else']), 200);
	const sent = [
		{ kind: 'choice', value: 3 },
		{ kind: 'text', value: answer },
	];
	await expect.poll(steps).toEqual(sent);
	await questionPrompt(page, open(['❯ 3. Create small issues and', '     a small PR']), 300);
	await questionPrompt(
		page,
		open(['❯ 3. Create small issues and', '     a small PR for each of', '     them']),
		400,
	);
	await expect.poll(steps).toEqual([...sent, { kind: 'confirm' }]);
	await expect(card.getByRole('alert')).toHaveCount(0);
	const store = ['❯ 1. Redis', '  2. Disk', '  3. Type something else', footer];
	await questionPrompt(page, [tabs, 'Where?', ...store], 500);
	await expect(card).toContainText('2 of 2');
	await card.getByRole('button', { name: 'Previous question' }).click();
	const given = ['  3. Create small issues and ✔', '     a small PR for each of them', footer];
	await questionPrompt(page, [...asked.map((l) => l.replace('  1.', '❯ 1.')), ...given], 600);
	await expect(card.getByRole('textbox', { name: 'Custom answer' })).toHaveValue(answer);
	await card.getByRole('button', { name: 'Next', exact: true }).click();
	await expect
		.poll(steps)
		.toEqual([...sent, { kind: 'confirm' }, { kind: 'previous' }, { kind: 'choice', value: 3 }]);
});

// One Ctrl+U takes out one row of the terminal, not the whole answer.
test('@smoke a wrapped answer is removed row by row before another is typed', async ({ page }) => {
	const { card, steps } = await askSeveral(page, 'claude');
	const shown = (focus: 1 | 2 | 3, rows: string[], footer: string) => [
		'Ask  Coverage ✔  Store  Submit',
		'Which test first?',
		`${focus === 1 ? '❯' : ' '} 1. Concurrent`,
		`${focus === 2 ? '❯' : ' '} 2. Restart`,
		`${focus === 3 ? '❯' : ' '} 3. ${rows[0]}`,
		...rows.slice(1).map((row) => `     ${row}`),
		`${footer} · esc to cancel`,
	];
	const given = ['Create small issues and ✔', 'a small PR for each'];
	await questionPrompt(page, shown(1, given, 'enter to select'), 110);
	const field = card.getByRole('textbox', { name: 'Custom answer' });
	await expect(field).toHaveValue('Create small issues and a small PR for each');
	await field.fill('One PR');
	await card.getByRole('button', { name: 'Next', exact: true }).click();
	const sent: { kind: string; value?: string }[] = [{ kind: 'down' }];
	await expect.poll(steps).toEqual(sent);
	const after = [
		[shown(2, given, 'enter to select'), { kind: 'down' }],
		[shown(3, given, 'enter to submit'), { kind: 'clear' }],
		[shown(3, given.slice(0, 1), 'enter to submit'), { kind: 'clear' }],
		[shown(3, ['Type something else'], 'enter to submit'), { kind: 'text', value: 'One PR' }],
		[shown(3, ['One PR'], 'enter to submit'), { kind: 'confirm' }],
	] as const;
	for (const [i, [screen, step]] of after.entries()) {
		await questionPrompt(page, [...screen], 200 + i * 50);
		sent.push(step);
		await expect.poll(steps).toEqual(sent);
	}
});

// Claude Code can hold a message back until its question is answered. The tabs
// tell which question is up by colour alone (ADR-0106).
test('@smoke questions the transcript does not have yet are read from the terminal', async ({
	page,
}) => {
	await start(page);
	const footer = '  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel';
	const tabs = (first: string, second: string, submit = ' Submit ') =>
		`  Ask ${first} ${second} ${submit}`;
	const on = (s: string) => `\x1b[7m${s}\x1b[27m`;
	const work = [
		tabs(on(' Autonomy '), ' Pay '),
		'  │ How does a hired boat get its work, and who decides which order it',
		'  │ takes when several are open?',
		'  ❯ 1. You hand it an order',
		'       It delivers alone, then waits.',
		'    2. Fully autonomous',
		'       It picks its own orders.',
		'    3. Type something else',
		footer,
	];
	const pay = [
		tabs(' Autonomy ✔ ', on(' Pay ')),
		'  How is it paid?',
		'  ❯ 1. Share',
		'    2. Wage',
		'    3. Type something else',
		footer,
	];
	const review = [
		tabs(' Autonomy ✔ ', ' Pay ✔ ', on(' Submit ')),
		'  Autonomy:  Fully autonomous',
		'  Pay:       Wage',
		'  ❯ 1. Submit answers',
		'    2. Cancel',
		footer,
	];
	const card = page.getByRole('group', { name: 'Agent question' });
	await questionPrompt(page, work, 200);
	await expect(card).toContainText('1 of 2');
	await expect(card.getByRole('heading')).toHaveText(
		'How does a hired boat get its work, and who decides which order it takes when several are open?',
	);
	await expect(card).toContainText('It picks its own orders.');
	await card.getByRole('radio', { name: 'Fully autonomous' }).click();
	await card.getByRole('button', { name: 'Next', exact: true }).click();
	await questionPrompt(page, pay, 300);
	await expect(card).toContainText('2 of 2');
	await card.getByRole('radio', { name: 'Wage' }).click();
	await card.getByRole('button', { name: 'Review answers' }).click();
	await questionPrompt(page, review, 400);
	await expect(card).toContainText('Fully autonomous');
	await card.getByRole('button', { name: 'Submit answers' }).click();
	await expect
		.poll(async () => (await calls(page, 'chat_question_input')).map((a) => [a?.callId, a?.input]))
		.toEqual([
			[null, { kind: 'choice', value: 2 }],
			[null, { kind: 'choice', value: 2 }],
			[null, { kind: 'choice', value: 1 }],
		]);
	await questionPrompt(page, work, 500, 'permission');
	await expect(card).toHaveCount(0);
});

const several = [
	question,
	{ header: 'Store', question: 'Where?', options: [{ label: 'Redis' }, { label: 'Disk' }] },
];

async function askSeveral(page: Page, agent: 'claude' | 'codex') {
	const data = {
		...fixture(),
		...(agent === 'codex' && { settings: { agentDefault: 'codex' } }),
	};
	data.chatPages[session].rows.push({
		...row('q', 'call', JSON.stringify({ questions: several })),
		name: agent === 'claude' ? 'AskUserQuestion' : 'request_user_input',
		callId: 'ask-3',
	});
	await installMockBridge(page, data);
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await showView(page, 'Chat');
	return {
		card: page.getByRole('group', { name: 'Agent question' }),
		steps: async () => (await calls(page, 'chat_question_input')).map((a) => a?.input),
	};
}

// The CLI owns which question is up, so an arrow is a key sent to it (ADR-0108).
test('@smoke arrows move between questions and keep an unsent choice', async ({ page }) => {
	const footer = '↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel';
	const first = ['Ask  Coverage  Store  Submit', ...prompt.slice(1, 7), footer];
	const store = ['❯ 1. Redis', '2. Disk', '3. Type something else', footer];
	const second = ['Ask  Coverage  Store  Submit', 'Where?', ...store];
	const { card, steps } = await askSeveral(page, 'claude');
	await questionPrompt(page, first, 110);
	const previous = card.getByRole('button', { name: 'Previous question' });
	const next = card.getByRole('button', { name: 'Next question' });
	await expect(previous).toBeDisabled();
	await card.getByRole('radio', { name: 'Restart' }).click();
	await next.click();
	await expect(next).toBeDisabled();
	await questionPrompt(page, second, 200);
	await expect(card).toContainText('2 of 2');
	await expect(card).toBeFocused();
	await expect(card.getByRole('radio', { name: 'Redis' })).not.toBeChecked();
	await page.keyboard.press('ArrowLeft');
	await questionPrompt(page, first, 300);
	await expect(card).toContainText('1 of 2');
	await expect(card.getByRole('radio', { name: 'Restart' })).toBeChecked();
	await page.keyboard.press('ArrowLeft');
	// In a custom answer the arrows belong to the text.
	await card.getByRole('radio', { name: 'Other' }).click();
	const custom = card.getByRole('textbox', { name: 'Custom answer' });
	await custom.fill('Both');
	await custom.press('ArrowRight');
	expect(await steps()).toEqual([{ kind: 'next' }, { kind: 'previous' }]);
	await next.click();
	await questionPrompt(page, second, 400);
	await card.getByRole('radio', { name: 'Disk' }).click();
	await card.getByRole('button', { name: 'Review answers' }).click();
	await questionPrompt(
		page,
		[
			'Ask  Coverage  Store ✔  Submit',
			'Coverage:  Not answered',
			'Store:     Disk',
			'❯ 1. Submit answers',
			'2. Cancel',
			footer,
		],
		500,
	);
	await expect(card).toContainText('Not answered');
	await expect(next).toBeDisabled();
	await previous.click();
	expect(await steps()).toEqual([
		{ kind: 'next' },
		{ kind: 'previous' },
		{ kind: 'next' },
		{ kind: 'choice', value: 2 },
		{ kind: 'previous' },
	]);
});

test('@smoke Codex cannot send early, and an old note is removed before a new choice', async ({
	page,
}) => {
	const keys = '| ←/→ to navigate questions | esc to interrupt';
	const { card, steps } = await askSeveral(page, 'codex');
	await questionPrompt(
		page,
		[
			'Question 2/2 (2 unanswered)',
			'Where?',
			'› 1. Redis',
			'2. Disk',
			'3. None of the above  Optionally, add details in notes (tab)',
			`tab to add notes | enter to submit all ${keys}`,
		],
		110,
	);
	await card.getByRole('radio', { name: 'Disk' }).click();
	await expect(card).toContainText('Answer the other questions first.');
	await expect(card.getByRole('button', { name: 'Submit answers' })).toBeDisabled();
	await expect(card.getByRole('button', { name: 'Next question' })).toBeDisabled();
	await card.getByRole('button', { name: 'Previous question' }).click();
	const noted = (footer: string, note = ['› My notes']) => [
		'Question 1/2 (1 unanswered)',
		'Which test first?',
		'1. Concurrent  Use two workers.',
		'2. Restart     Replay.',
		'› 3. None of the above  Optionally, add details in notes (tab)',
		...note,
		footer,
	];
	const clear = 'tab or esc to clear notes | enter to submit answer';
	await questionPrompt(page, noted(`${clear} | ←/→ to navigate questions`), 200);
	await expect(card.getByRole('textbox', { name: 'Custom answer' })).toHaveValue('My notes');
	await card.getByRole('radio', { name: 'Restart' }).click();
	await card.getByRole('button', { name: 'Next', exact: true }).click();
	const cleared = [{ kind: 'previous' }, { kind: 'clear' }];
	await expect.poll(steps).toEqual(cleared);
	await questionPrompt(page, noted(clear), 300);
	await expect.poll(steps).toEqual([...cleared, { kind: 'clear' }]);
	await questionPrompt(page, noted(`tab to add notes | enter to submit answer ${keys}`, []), 400);
	await expect.poll(steps).toEqual([...cleared, { kind: 'clear' }, { kind: 'choice', value: 2 }]);
});

test('@smoke sending from older history returns to the latest conversation', async ({ page }) => {
	await start(page, longFixture());
	await status(page);
	const chat = page.getByRole('region', { name: 'Conversation' });
	const latest = chat.getByText('Reply 59.', { exact: true });
	await expect(latest).toBeInViewport();
	await chat.evaluate((el) => el.scrollTo({ top: 0 }));
	await expect(chat.getByText('Reply 20.', { exact: true })).toBeAttached();
	await page.evaluate(
		(projectId) => window.__FACTORAI_EMIT__?.('sessions:changed', { projectId }),
		FOO_ID,
	);
	await expect(latest).not.toBeInViewport();
	const field = page.getByRole('textbox', { name: 'Message' });
	await field.fill('Show me the fix');
	await field.press('Enter');
	await expect(latest).toBeInViewport();
	expect(await calls(page, 'send_chat')).toHaveLength(1);
});

test('@smoke selected source lines become a separate, inclusive draft reference', async ({
	page,
}) => {
	await start(page);
	await status(page);
	await page.getByRole('button', { name: 'Attach', exact: true }).click();
	const files = page.getByRole('list', { name: 'Attached references' });
	await files.getByRole('button', { name: 'Cargo.toml', exact: true }).click();
	const editor = page.getByTestId('file-view-editor');
	await expect(editor.locator('.view-lines')).toContainText('name = "foo"');
	await editor.locator('.view-line').first().click();
	await page.keyboard.press('Home');
	await page.keyboard.press('Shift+ArrowDown');
	await page.keyboard.press('Shift+ArrowDown');
	const add = page.getByTestId('viewer-add-to-claude');
	await expect(add).toHaveAttribute('title', 'Add lines 1–2 to chat draft');
	await add.click();
	await expect(files).toContainText('Cargo.toml#L1-2');
	await page.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(files).toHaveCount(0);
	expect(await calls(page, 'send_chat')).toEqual([
		expect.objectContaining({
			mentions: [
				{ path: `${root}/Cargo.toml` },
				{ path: `${root}/README.md` },
				{ path: `${root}/Cargo.toml`, lineStart: 1, lineEnd: 2 },
			],
		}),
	]);
});

test('@smoke Chat and Terminal remain reachable beside a long branch, checkout and approval', async ({
	page,
}) => {
	const data = fixtureSessionInAWorktree();
	const checkout = '/home/alice/code/worktrees/feature-x';
	const branch = 'experiment/very-long-branch-name-on-a-linked-checkout';
	const git = data.gitStatuses?.[checkout];
	const tree = data.gitWorktrees?.[root]?.find((w) => w.path === checkout);
	if (!git || !tree) throw new Error('Missing worktree');
	tree.name = branch;
	git.branch = branch;
	await installMockBridge(page, data);
	await page.setViewportSize({ width: 1100, height: 730 });
	await page.goto(
		`/#/projects/${FOO_ID}/sessions/session-uuid-002?file=${encodeURIComponent(`${checkout}/switcher.ts`)}`,
	);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await expect(page.getByTestId('session-branch')).toContainText(branch);
	await showView(page, 'Chat');
	await status(page, 'permission');
	await expect(reason(page, 'Permission needed')).toBeVisible();
	const header = page.locator('main > header');
	expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
	await expect(view(page)).toBeInViewport({ ratio: 1 });
	await expect(page.getByRole('button', { name: 'Close session', exact: true })).toBeInViewport({
		ratio: 1,
	});
	await showView(page, 'Terminal');
	await expect(page.locator('.xterm:visible')).toBeVisible();
});

test('@smoke Chat holds the reading position on updates and follows the latest reply through a resize', async ({
	page,
}) => {
	const data = fixture();
	const paragraph =
		'A restart clears the in-memory set. **Keep one ledger row per key.** Read the result before deciding whether a retry is needed.\n\n';
	data.chatPages[session].rows = [
		row('long', 'assistant', paragraph.repeat(50)),
		row('end', 'assistant', 'Last reply.'),
	];
	await page.setViewportSize({ width: 1440, height: 900 });
	await installMockBridge(page, data);
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await showView(page, 'Chat');
	const chat = page.getByRole('region', { name: 'Conversation' });
	await expect(chat.getByText('Last reply.')).toBeInViewport();
	await chat.evaluate((el) => {
		el.scrollTop = 500;
	});
	const latest = page.getByRole('button', { name: 'Latest', exact: true });
	await expect(latest).toBeVisible();
	await page.evaluate(
		({ projectId, session, next }) => {
			const current = window.__FACTORAI_TEST__?.chatPages?.[session];
			if (current) current.rows.push(next);
			window.__FACTORAI_EMIT__?.('sessions:changed', { projectId });
		},
		{ projectId: FOO_ID, session, next: row('new', 'assistant', 'New reply.') },
	);
	await expect(chat).toHaveJSProperty('scrollTop', 500);
	await latest.click();
	await expect(chat.getByText('New reply.')).toBeInViewport();
	await page.getByRole('button', { name: 'Attach', exact: true }).click();
	await page
		.getByRole('list', { name: 'Attached references' })
		.getByRole('button', { name: 'Cargo.toml', exact: true })
		.click();
	await expect(page.getByTestId('file-viewer')).toBeVisible();
	await page.setViewportSize({ width: 1100, height: 700 });
	await expect(chat.getByText('New reply.')).toBeInViewport();
	await expect(latest).toHaveCount(0);
});
