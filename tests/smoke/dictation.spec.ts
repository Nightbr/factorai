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
/** It reads Queue while the agent has no ready prompt (ADR-0112). */
const submit = (page: Page) => page.getByRole('button', { name: /^(Send|Queue)$/ });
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

const ready: TestFixture['dictation'] = {
	models: { parakeet: 'ready' },
	words: 'Run the billing tests.',
};

test('@smoke dictated words land at the caret and are not sent', async ({ page }) => {
	await openChat(page, ready);
	await message(page).fill('First. Then stop.');
	for (let i = 0; i < ' Then stop.'.length; i++) await page.keyboard.press('ArrowLeft');
	await dictate(page).click();
	await expect(listening(page)).toBeVisible();
	await expect(submit(page)).toBeHidden();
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
	await expect(submit(page)).toBeVisible();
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
	await openChat(page, { models: { parakeet: 'ready' } });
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

/** The Dictation section, over the same chat. */
async function openSettings(page: Page) {
	await page.goto(`/#/projects/${FOO_ID}/sessions/${session}?settings=dictation`);
	return page.getByTestId('settings-modal');
}

async function save(page: Page) {
	await page.getByTestId('settings-save').click();
	await expect(page.getByTestId('settings-modal')).toBeHidden();
}

test('Settings downloads and deletes a model without Save', async ({ page }) => {
	await openChat(page, { models: { whisper: 'ready' }, downloadMs: 300 });
	const settings = await openSettings(page);
	await settings.getByRole('button', { name: 'Download Parakeet v3 (463 MB)' }).click();
	await expect(settings.getByText(/Downloading… \d+%/)).toBeVisible();
	await settings.getByRole('button', { name: 'Delete Parakeet v3 (463 MB)' }).click();
	await expect(settings.getByRole('button', { name: 'Download Parakeet v3' })).toBeVisible();
	await expect(settings.getByRole('button', { name: /^Delete Whisper/ })).toBeVisible();
	expect(await calls(page, 'dictation_delete_model')).toEqual([{ model: 'parakeet' }]);
	await expect(page.getByTestId('settings-save')).toBeDisabled();
});

test('@smoke Settings chooses the model, the language and the microphone', async ({ page }) => {
	const microphones = [
		{ id: 'coreaudio:desk', name: 'Desk microphone' },
		{ id: 'coreaudio:buds', name: 'Earbuds' },
	];
	await openChat(page, { ...ready, microphones });
	const settings = await openSettings(page);
	const language = settings.getByRole('combobox', { name: 'Language' });
	await expect(language).toBeDisabled();
	await settings.getByRole('radio', { name: 'Parakeet v3' }).focus();
	await page.keyboard.press('ArrowDown');
	const whisper = settings.getByRole('radio', { name: 'Whisper large v3 turbo' });
	await expect(whisper).toBeChecked();
	await expect(whisper).toBeFocused();
	await language.click();
	await page.getByRole('option', { name: 'Japanese' }).click();
	await settings.getByRole('combobox', { name: 'Microphone' }).click();
	await page.getByRole('option', { name: 'Desk microphone' }).click();
	await save(page);

	// The composer offers the one that was chosen, not the one that is there.
	await dictate(page).click();
	await expect(page.getByText('Dictation needs a speech model (845 MB, once).')).toBeVisible();
	await page.getByRole('button', { name: 'Download' }).click();
	await expect(page.getByText('The speech model is ready.')).toBeVisible();
	await dictate(page).first().click();
	await expect(listening(page)).toBeVisible();
	expect((await calls(page, 'dictation_start'))?.map((args) => args?.options)).toEqual([
		{ model: 'whisper', language: 'ja', microphone: 'coreaudio:desk' },
	]);
});

test('a chosen microphone that is unplugged keeps its name', async ({ page }) => {
	const desk = { id: 'coreaudio:desk', name: 'Desk microphone' };
	await openChat(page, { ...ready, microphones: [desk] });
	let settings = await openSettings(page);
	await settings.getByRole('combobox', { name: 'Microphone' }).click();
	await page.getByRole('option', { name: 'Desk microphone' }).click();
	await save(page);
	await page.evaluate(() => {
		const dictation = window.__FACTORAI_TEST__?.dictation;
		if (dictation) dictation.microphones = [];
	});
	settings = await openSettings(page);
	await expect(settings.getByRole('combobox', { name: 'Microphone' })).toHaveText(
		'Desk microphone',
	);
	await expect(settings.getByText('Desk microphone is not connected')).toBeVisible();
	await expect(page.getByTestId('settings-save')).toBeDisabled();
});

test('switched off, Chat has no microphone and no shortcut', async ({ page }) => {
	await openChat(page, ready);
	const settings = await openSettings(page);
	await settings.getByRole('switch', { name: 'Dictation' }).click();
	await expect(settings.getByRole('radio', { name: 'Parakeet v3' })).toBeDisabled();
	await expect(settings.getByRole('button', { name: /^Delete Parakeet/ })).toBeEnabled();
	await save(page);
	await expect(dictate(page)).toBeHidden();
	await message(page).focus();
	await page.keyboard.press('ControlOrMeta+Shift+D');
	await page.waitForTimeout(200);
	expect(await calls(page, 'dictation_start')).toEqual([]);
});

test('Edit goes to the shortcut in Keyboard', async ({ page }) => {
	await openChat(page, ready);
	const settings = await openSettings(page);
	await expect(settings.getByTestId('settings-dictation-shortcut')).toHaveText(/D$/);
	await settings.getByRole('button', { name: 'Edit the dictation shortcut' }).click();
	await expect(settings.getByTestId('settings-nav-keyboard')).toHaveAttribute(
		'aria-current',
		'page',
	);
	await expect(settings.getByTestId('shortcut-dictate')).toBeFocused();
	await expect(settings.getByTestId('shortcut-dictate')).toBeInViewport();
});

test('a computer that cannot run the model says why', async ({ page }) => {
	await openChat(page, { unsupported: 'Dictation needs a processor with AVX2.' });
	await expect(dictate(page)).toBeDisabled();
	await expect(dictate(page)).toHaveAttribute('title', 'Dictation needs a processor with AVX2.');
	await page.keyboard.press('ControlOrMeta+Shift+D');
	await expect(page.getByRole('status').getByText('needs a processor with AVX2')).toBeVisible();
	expect(await calls(page, 'dictation_start')).toEqual([]);
	const settings = await openSettings(page);
	await expect(settings.getByRole('switch', { name: 'Dictation' })).toBeDisabled();
	await expect(settings.getByText('Dictation needs a processor with AVX2.')).toBeVisible();
	await expect(settings.getByRole('radio')).toHaveCount(0);
});
