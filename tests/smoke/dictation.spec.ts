import { expect, test, type Page } from '@playwright/test';
import {
	FOO_ID,
	type TestFixture,
	fixtureTwoSessionsOneProject,
	fixtureWithFileTree,
	installMockBridge,
} from './fixtures';

const session = 'session-uuid-001';
const other = 'session-uuid-002';

const message = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const dictate = (page: Page) => page.getByRole('button', { name: 'Dictate', exact: true });
const listening = (page: Page) => page.getByRole('status').filter({ hasText: 'Listening' });

async function openChat(page: Page, dictation: TestFixture['dictation'], id = session) {
	await page.addInitScript(() =>
		localStorage.setItem(
			'factorai.prefs',
			JSON.stringify({ state: { defaultSessionView: 'chat' }, version: 1 }),
		),
	);
	await installMockBridge(page, {
		...fixtureWithFileTree(),
		...fixtureTwoSessionsOneProject(),
		dictation,
	});
	await page.goto(`/#/projects/${FOO_ID}/sessions/${id}`);
	await expect(message(page)).toBeFocused();
}

async function calls(page: Page, name: string) {
	return page.evaluate(
		(name) => window.__FACTORAI_TEST_CALLS__?.filter((c) => c.name === name).map((c) => c.args),
		name,
	);
}

/** An event about the dictation that is running. */
async function emit(page: Page, event: string, payload: object = {}) {
	await page.evaluate(
		([event, payload]) => {
			const started = window.__FACTORAI_TEST_CALLS__?.findLast((c) => c.name === 'dictation_start');
			window.__FACTORAI_EMIT__?.(event, { id: started?.args?.id, ...payload });
		},
		[event, payload] as const,
	);
}

const ready = { model: 'ready', words: 'Run the billing tests.' } as const;

test('@smoke dictated words land at the caret and are not sent', async ({ page }) => {
	await openChat(page, ready);
	await message(page).fill('First. Then stop.');
	for (let i = 0; i < ' Then stop.'.length; i++) await page.keyboard.press('ArrowLeft');
	await dictate(page).click();
	await expect(listening(page)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Send' })).toBeHidden();
	await emit(page, 'dictation:level', { level: 0.5 });
	await expect(page.getByTestId('dictation-level')).toHaveAttribute('style', /scaleX\(0\.5\)/);

	await page.getByRole('button', { name: 'Done' }).click();
	await expect(message(page)).toHaveValue('First. Run the billing tests. Then stop.');
	await expect(message(page)).toBeFocused();
	await page.keyboard.type(' Twice.');
	await expect(message(page)).toHaveValue('First. Run the billing tests. Twice. Then stop.');
	expect(await calls(page, 'send_chat')).toEqual([]);
});

test('Enter ends a dictation, and the next one sends', async ({ page }) => {
	await openChat(page, ready);
	await dictate(page).click();
	await expect(listening(page)).toBeVisible();
	await page.keyboard.press('Enter');
	await expect(message(page)).toHaveValue('Run the billing tests.');
	await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
	expect(await calls(page, 'send_chat')).toEqual([]);
});

test('Cancel forgets what was said', async ({ page }) => {
	await openChat(page, ready);
	await message(page).fill('Keep this.');
	await dictate(page).click();
	await expect(listening(page)).toBeVisible();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect(dictate(page)).toBeVisible();
	await expect(message(page)).toHaveValue('Keep this.');
	await expect(message(page)).toBeFocused();
	expect(await calls(page, 'dictation_stop')).toEqual([]);
});

test('the shortcut toggles when tapped and is push-to-talk when held', async ({ page }) => {
	await openChat(page, ready);
	await page.keyboard.press('ControlOrMeta+Shift+D');
	await expect(listening(page)).toBeVisible();
	await page.waitForTimeout(400);
	await expect(listening(page)).toBeVisible();
	await page.keyboard.press('ControlOrMeta+Shift+D');
	await expect(message(page)).toHaveValue('Run the billing tests.');

	await page.keyboard.down('ControlOrMeta');
	await page.keyboard.down('Shift');
	await page.keyboard.down('D');
	await expect(listening(page)).toBeVisible();
	await page.waitForTimeout(400);
	// A key that is held repeats, and a repeat is not a second press.
	await page.keyboard.down('D');
	await expect(listening(page)).toBeVisible();
	await page.keyboard.up('D');
	await page.keyboard.up('Shift');
	await page.keyboard.up('ControlOrMeta');
	await expect(message(page)).toHaveValue('Run the billing tests. Run the billing tests.');
	expect(await calls(page, 'dictation_start')).toHaveLength(2);
});

test('leaving the composer closes the microphone and keeps the words', async ({ page }) => {
	await openChat(page, ready);
	await message(page).fill('Please.');
	await dictate(page).click();
	await expect(listening(page)).toBeVisible();
	await page.goto(`/#/projects/${FOO_ID}/sessions/${other}`);
	await expect.poll(() => calls(page, 'dictation_stop')).toHaveLength(1);
	await expect(message(page)).toHaveValue('');
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}`);
	await expect(message(page)).toHaveValue('Please. Run the billing tests.');
});

test('a microphone that closes by itself keeps the words', async ({ page }) => {
	await openChat(page, ready);
	await dictate(page).click();
	await expect(listening(page)).toBeVisible();
	await emit(page, 'dictation:ended');
	await expect(message(page)).toHaveValue('Run the billing tests.');
});

test('silence and a refused microphone are explained', async ({ page }) => {
	await openChat(page, { model: 'ready' });
	await dictate(page).click();
	await page.getByRole('button', { name: 'Done' }).click();
	await expect(page.getByText('No speech was heard.')).toBeVisible();

	await page.evaluate(() => {
		const fixture = window.__FACTORAI_TEST__;
		if (fixture)
			fixture.commandFails = {
				dictation_start: { kind: 'Process', message: 'No microphone was found.' },
			};
	});
	await dictate(page).click();
	await expect(page.getByText('No microphone was found.')).toBeVisible();
	await page.getByRole('button', { name: 'Dismiss' }).click();
	await expect(page.getByText('No microphone was found.')).toBeHidden();
	await expect(dictate(page)).toBeVisible();
});

test('@smoke the speech model is downloaded only when asked for', async ({ page }) => {
	await openChat(page, { words: 'Hello.', downloadMs: 1_500 });
	await dictate(page).click();
	await expect(page.getByText('Dictation needs a speech model (463 MB, once).')).toBeVisible();
	expect(await calls(page, 'dictation_download_model')).toEqual([]);

	await page.getByRole('button', { name: 'Download' }).click();
	await expect(page.getByText(/Downloading the speech model… \d+%/)).toBeVisible();
	await page.getByRole('button', { name: 'Cancel' }).click();
	const download = page.getByRole('button', { name: 'Download' });
	await expect(download).toBeVisible();
	await page.waitForTimeout(150);
	await download.click();
	await expect(page.getByText('The speech model is ready.')).toBeVisible();
	expect(await calls(page, 'dictation_start')).toEqual([]);
	await dictate(page).first().click();
	await expect(listening(page)).toBeVisible();
	await page.getByRole('button', { name: 'Done' }).click();
	await expect(message(page)).toHaveValue('Hello.');
});

test('Settings downloads and deletes the model without Save', async ({ page }) => {
	await openChat(page, { downloadMs: 300 });
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}?settings=sessions`);
	const settings = page.getByTestId('settings-modal');
	await settings.getByRole('button', { name: 'Download (463 MB)' }).click();
	await expect(settings.getByText(/Downloading… \d+%/)).toBeVisible();
	await settings.getByRole('button', { name: 'Delete model (463 MB)' }).click();
	await expect(settings.getByRole('button', { name: 'Download (463 MB)' })).toBeVisible();
	await expect(page.getByTestId('settings-save')).toBeDisabled();
});

test('a computer that cannot run the model says why', async ({ page }) => {
	await openChat(page, { unsupported: 'Dictation needs a processor with AVX2.' });
	await expect(dictate(page)).toBeDisabled();
	await expect(dictate(page)).toHaveAttribute('title', 'Dictation needs a processor with AVX2.');
	await page.keyboard.press('ControlOrMeta+Shift+D');
	await expect(page.getByRole('status').getByText('needs a processor with AVX2')).toBeVisible();
	expect(await calls(page, 'dictation_start')).toEqual([]);
});
