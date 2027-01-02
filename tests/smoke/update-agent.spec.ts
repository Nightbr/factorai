import type { TerminalStatus, TerminalStatusDto } from '@factorai/types';
import { expect, type Page, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge, type TestFixture } from './fixtures';

/**
 * Updating an agent from its card (specs/05-features.md F30 § "Updating an agent",
 * ADR-0129). The dialog is the installer's, so what both share is in
 * `install-agent.spec.ts`.
 *
 * The mock starts nothing: each test says what the updater printed and how it ended.
 */
const id = 'mock-installer-id';
const claudeCli = { installed: true, binaryPath: '/home/sam/.local/bin/claude', version: '2.1.0' };
const codexCli = { installed: true, binaryPath: '/home/sam/.local/bin/codex', version: '0.180.0' };

const claude = {
	owner: 'native',
	command: 'claude update',
	state: 'available',
	latest: '2.3.0',
	updater: 'ready',
} as const;
const codex = { ...claude, command: 'codex update', latest: '0.181.0' } as const;
const current = { state: 'current', latest: null, updater: null, restartsServer: false } as const;

/** What is on disk once Claude Code's updater has worked. */
const claudeUpdated: TestFixture = {
	claudeCli: { ...claudeCli, version: '2.3.0' },
	agentUpdates: { claude: { ...claude, ...current }, codex: { ...codex, ...current } },
};

function terminal(over: Partial<TerminalStatusDto>): TerminalStatusDto {
	return {
		id: 'pty-1',
		sessionId: null,
		projectId: '',
		status: 'working',
		attention: null,
		signal: null,
		promptReady: false,
		lastActivity: 0,
		kind: 'agent',
		clientKey: null,
		cwd: '/h',
		agent: null,
		modes: [],
		...over,
	};
}

async function openSettings(page: Page, over: TestFixture = {}) {
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		claudeCli,
		codexCli,
		agentUpdates: { claude, codex },
		...over,
	});
	await page.goto('/#/?settings=agents');
}

async function emit(page: Page, event: string, payload: unknown) {
	await page.evaluate(([e, p]) => window.__FACTORAI_EMIT__?.(e as string, p), [event, payload]);
}

/** The updater prints `text`, then ends. What is on disk then is `found`. */
async function ends(
	page: Page,
	text: string,
	exit: { code: number | null; killed?: boolean },
	found: TestFixture = {},
) {
	await page.evaluate((next) => {
		if (window.__FACTORAI_TEST__) Object.assign(window.__FACTORAI_TEST__, next);
	}, found);
	await emit(page, 'terminal:data', { id, bytesB64: Buffer.from(text).toString('base64') });
	await emit(page, 'terminal:exit', { id, killed: false, ...exit });
}

async function runs(page: Page) {
	const all = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
	return all.filter((c) => c.name === 'update_agent');
}

async function start(page: Page, over: TestFixture = {}) {
	await openSettings(page, over);
	await page.getByRole('button', { name: 'Update Claude Code' }).click();
	await expect.poll(() => runs(page)).toHaveLength(1);
	return page.getByTestId('install-agent');
}

test.describe('updating an agent', () => {
	test('@smoke Update runs it in sight, and then nothing is left to update', async ({ page }) => {
		await openSettings(page, { agentUpdates: { claude, codex: { ...codex, ...current } } });
		const card = page.getByTestId('settings-agent-claude');
		await expect(card).toContainText('Running sessions are unaffected.');
		await card.getByRole('button', { name: 'Update Claude Code' }).click();

		const dialog = page.getByTestId('install-agent');
		await expect(dialog.getByRole('heading', { name: 'Updating Claude Code…' })).toBeVisible();
		await expect(dialog.getByTestId('install-agent-command')).toHaveText('claude update');
		await expect.poll(() => runs(page)).toHaveLength(1);
		expect((await runs(page))[0]?.args).toMatchObject({ opts: { agent: 'claude' } });

		await ends(page, 'Successfully updated', { code: 0 }, claudeUpdated);
		await expect(dialog.getByRole('heading', { name: 'Claude Code was updated' })).toBeVisible();
		await expect(dialog).toContainText('Version 2.3.0 is installed. New sessions use it.');
		await expect(dialog.getByTestId('install-agent-output')).toContainText('Successfully updated');

		await dialog.getByRole('button', { name: 'Done' }).click();
		await expect(card).toContainText('This is the latest version.');
		await expect(card.getByRole('button', { name: 'Update Claude Code' })).toHaveCount(0);
		await expect(page.getByTestId('update-list-trigger')).toHaveCount(0);
	});

	test('@smoke a failure keeps the output and the command, and can be retried', async ({
		page,
	}) => {
		const dialog = await start(page);
		await ends(page, 'Error: no space left on device', { code: 1 });
		const title = dialog.getByRole('heading', { name: 'Claude Code was not updated' });
		await expect(title).toBeVisible();
		await expect(dialog.getByTestId('install-agent-output')).toContainText('no space left');
		await expect(dialog.getByTestId('install-agent-command')).toHaveText('claude update');

		await dialog.getByRole('button', { name: 'Try again' }).click();
		await expect.poll(() => runs(page)).toHaveLength(2);
		await ends(page, 'Successfully updated', { code: 0 }, claudeUpdated);
		await expect(dialog.getByRole('heading', { name: 'Claude Code was updated' })).toBeVisible();
	});

	/** The agent was found before the run as well, so that says nothing here. */
	test('@smoke a clean finish at the same version is not an update', async ({ page }) => {
		const dialog = await start(page);
		await ends(page, 'Claude Code is up to date', { code: 0 });
		const title = dialog.getByRole('heading', { name: 'Claude Code was not updated' });
		await expect(title).toBeVisible();
		await expect(dialog).toContainText('factorai finds no newer version');
		await dialog.getByRole('button', { name: 'Close' }).click();
		await expect(page.getByRole('button', { name: 'Update Claude Code' })).toBeVisible();
	});

	/** Codex updates its background server after itself, and that can fail alone. */
	test('@smoke an error after the new version is in place says both', async ({ page }) => {
		const dialog = await start(page);
		await ends(page, 'the background server update failed', { code: 1 }, claudeUpdated);
		await expect(dialog.getByRole('heading', { name: 'Claude Code was updated' })).toBeVisible();
		await expect(dialog).toContainText('the update then ended with an error');
	});

	test('@smoke Cancel stops it', async ({ page }) => {
		const dialog = await start(page);
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		const all = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
		expect(all.find((c) => c.name === 'terminal_kill')?.args).toEqual({ id });
		await ends(page, '', { code: null, killed: true });
		await expect(dialog.getByRole('heading', { name: 'Update cancelled' })).toBeVisible();
	});

	const question = 'Update Codex while a session is working?';
	const codexAt = (status: TerminalStatus) =>
		terminal({ sessionId: 'sess-codex', projectId: 'proj-1', status, agent: 'codex' });

	for (const [status, asks] of [
		['working', true],
		['waiting_input', false],
	] as [TerminalStatus, boolean][]) {
		test(`@smoke a server restart ${asks ? 'asks first' : 'does not ask'} with a Codex session ${status}`, async ({
			page,
		}) => {
			await openSettings(page, {
				agentUpdates: { claude, codex: { ...codex, restartsServer: true } },
				liveTerminals: [codexAt(status)],
			});
			const card = page.getByTestId('settings-agent-codex');
			await expect(card).toContainText("It also restarts Codex's background server");
			await expect(card).not.toContainText('Running sessions are unaffected. ');
			await page.getByRole('button', { name: 'Update Codex' }).click();
			const dialog = page.getByTestId('install-agent');
			if (asks) {
				await expect(dialog.getByRole('heading', { name: question })).toBeVisible();
				expect(await runs(page)).toHaveLength(0);
				await dialog.getByRole('button', { name: 'Update', exact: true }).click();
			}
			await expect(dialog.getByRole('heading', { name: 'Updating Codex…' })).toBeVisible();
			await expect.poll(() => runs(page)).toHaveLength(1);
		});
	}

	/** The check behind the card can be hours old. Rust reads the disk at the click. */
	test('@smoke a server set up since the check is asked about as well', async ({ page }) => {
		await openSettings(page, { newServer: true, liveTerminals: [codexAt('working')] });
		await expect(page.getByTestId('settings-agent-codex')).toContainText(
			'Running sessions are unaffected.',
		);
		await page.getByRole('button', { name: 'Update Codex' }).click();
		const dialog = page.getByTestId('install-agent');
		await expect(dialog.getByRole('heading', { name: question })).toBeVisible();
		await dialog.getByRole('button', { name: 'Update', exact: true }).click();
		await expect(dialog.getByRole('heading', { name: 'Updating Codex…' })).toBeVisible();
		await expect
			.poll(async () => (await runs(page)).map((run) => run.args?.mayRestartServer))
			.toEqual([false, true]);
	});

	test('@smoke Try again asks when a session went to work since', async ({ page }) => {
		await openSettings(page, {
			agentUpdates: { claude, codex: { ...codex, restartsServer: true } },
			liveTerminals: [codexAt('waiting_input')],
		});
		await page.getByRole('button', { name: 'Update Codex' }).click();
		await expect.poll(() => runs(page)).toHaveLength(1);
		await ends(page, 'Error: no space left on device', { code: 1 });
		await emit(page, 'terminal:status', {
			id: 'pty-1',
			status: 'working',
			attention: null,
			signal: null,
			promptReady: false,
		});
		const dialog = page.getByTestId('install-agent');
		await dialog.getByRole('button', { name: 'Try again' }).click();
		await expect(dialog.getByRole('heading', { name: question })).toBeVisible();
		expect(await runs(page)).toHaveLength(1);
	});

	/** Codex in another home: a bare `codex update` typed in a terminal does not find it. */
	test('@smoke the dialog shows the command of the card', async ({ page }) => {
		const command = "CODEX_HOME='/home/sam/work' codex update";
		await openSettings(page, { agentUpdates: { claude, codex: { ...codex, command } } });
		await page.getByRole('button', { name: 'Update Codex' }).click();
		await expect(page.getByTestId('install-agent-command')).toHaveText(command);
	});

	test('@smoke an install factorai cannot update says why, with the command', async ({ page }) => {
		const installer =
			'curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh';
		await openSettings(page, {
			agentUpdates: {
				claude: { ...claude, updater: 'notWritable' },
				codex: { ...codex, command: installer, updater: 'tooOld' },
			},
		});
		const claudeCard = page.getByTestId('settings-agent-claude');
		await expect(claudeCard).toContainText('You cannot write to its folder');
		await expect(claudeCard).toContainText('claude update');
		const codexCard = page.getByTestId('settings-agent-codex');
		await expect(codexCard).toContainText('This version cannot update itself.');
		await expect(codexCard).toContainText(installer);
		await expect(page.getByRole('button', { name: /^Update / })).toHaveCount(0);
	});

	test('@smoke a reload finds a running update again', async ({ page }) => {
		await installMockBridge(page, {
			claudeCli,
			codexCli,
			agentUpdates: { claude, codex },
			liveTerminals: [terminal({ id, kind: 'installer', clientKey: 'update:claude' })],
		});
		await page.goto('/');
		const dialog = page.getByTestId('install-agent');
		await expect(dialog.getByRole('heading', { name: 'Updating Claude Code…' })).toBeVisible();
		expect(await runs(page)).toHaveLength(0);
		await ends(page, 'Successfully updated', { code: 0 }, claudeUpdated);
		await expect(dialog.getByRole('heading', { name: 'Claude Code was updated' })).toBeVisible();
	});

	/** The version it started from went with the old window, so without the feed
	 *  nothing says whether the one that is there now is new. */
	test('@smoke a reload and no answer from the feed is not called a failure', async ({ page }) => {
		await installMockBridge(page, {
			claudeCli,
			codexCli,
			agentUpdates: { claude, codex },
			liveTerminals: [terminal({ id, kind: 'installer', clientKey: 'update:claude' })],
		});
		await page.goto('/');
		const dialog = page.getByTestId('install-agent');
		await expect(dialog.getByRole('heading', { name: 'Updating Claude Code…' })).toBeVisible();
		await ends(
			page,
			'Successfully updated',
			{ code: 0 },
			{
				...claudeUpdated,
				agentUpdates: { claude: { ...claude, ...current, state: 'unanswered' }, codex },
			},
		);
		await expect(dialog.getByRole('heading', { name: 'The update has ended' })).toBeVisible();
		await expect(dialog).toContainText('Version 2.3.0 is installed.');
		await expect(dialog).toContainText('could not check whether that is the latest');
	});
});
