import { expect, test, type Page } from '@playwright/test';
import { installMockBridge, type TestFixture } from '../smoke/fixtures';
import { agentWrites, around, expandProjects, shot, windowShot } from './capture';
import { IDS, world } from './world';

type SearchHit = NonNullable<TestFixture['searchHits']>[number];
type LiveTerminal = NonNullable<TestFixture['liveTerminals']>[number];

const w = () => world();

/** Open a session from the sidebar under its own PTY id, so each tab can be
 *  given its own status afterwards (the mock hands every spawn the fixture's
 *  `terminalSpawnId`, read at call time). */
async function open(page: Page, title: string, ptyId: string) {
	await page.evaluate((id) => {
		if (window.__FACTORAI_TEST__) window.__FACTORAI_TEST__.terminalSpawnId = id;
	}, ptyId);
	await page
		.getByRole('link', { name: new RegExp(title) })
		.first()
		.click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
}

async function status(
	page: Page,
	id: string,
	status: LiveTerminal['status'],
	attention: LiveTerminal['attention'] = null,
) {
	await page.evaluate((payload) => window.__FACTORAI_EMIT__?.('terminal:status', payload), {
		id,
		status,
		attention,
		lastActivity: Date.now(),
	});
}

async function rest(page: Page) {
	await page.mouse.move(-10, -10);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.waitForTimeout(300);
}

const TRANSCRIPT = [
	'\x1b[1m> Stripe retries are duplicating invoices. Find out why.\x1b[0m',
	'',
	'\x1b[36m●\x1b[0m Reading src/webhooks/stripe.ts',
	'\x1b[36m●\x1b[0m Reading src/invoices/create.ts',
	'',
	'The webhook handler creates an invoice before it records the event id, so',
	'a retried delivery passes the duplicate check. Moving the insert of',
	'`stripe_events.id` into the same transaction as the invoice fixes it.',
	'',
	'\x1b[36m●\x1b[0m Editing src/webhooks/stripe.ts \x1b[2m(+14 -6)\x1b[0m',
	'',
].join('\n');

test('sessions: the full window for the README', async ({ page }) => {
	await installMockBridge(page, w());
	await page.goto('/');
	await expandProjects(page);
	await open(page, 'Move Jellyfin', 'pty-jellyfin');
	await open(page, 'Write the install page', 'pty-install');
	await open(page, 'Stripe retries', 'pty-stripe');
	await status(page, 'pty-jellyfin', 'stopped');
	await status(page, 'pty-install', 'waiting_input');
	await status(page, 'pty-stripe', 'working');
	await agentWrites(page, 'pty-stripe', TRANSCRIPT);
	await rest(page);
	await windowShot(page, 'sessions');
});

test('sessions: status marks and a request during a background command', async ({ page }) => {
	await page.setViewportSize({ width: 900, height: 720 });
	await installMockBridge(page, w());
	await page.goto('/');
	await expandProjects(page);
	await open(page, 'Stripe retries', 'pty-stripe');
	await open(page, 'Flaky e2e', 'pty-checkout');
	await open(page, 'Proration', 'pty-plan');
	await status(page, 'pty-stripe', 'awaiting_process');
	await status(page, 'pty-checkout', 'waiting_input');
	await status(page, 'pty-plan', 'working');
	await page.getByTestId('sidebar').getByText('billing-api', { exact: true }).click();
	const main = page.getByRole('main');
	await expect(main.getByTitle('Waiting on a background process')).toBeVisible();
	await rest(page);
	await shot(page, 'sessions-status', await around([main.getByRole('list')], 10));

	// The next turn asks for a decision with a command still running (F10).
	await open(page, 'Flaky e2e', 'pty-checkout');
	await status(page, 'pty-checkout', 'awaiting_process', 'permission');
	await agentWrites(
		page,
		'pty-checkout',
		[
			'Running the checkout tests in the background.',
			'',
			'Edit tests/checkout.spec.ts?',
			'  1. Yes',
			'  2. No',
		].join('\n'),
	);
	await expect(page.locator('main header')).toContainText('Background process running');
	await rest(page);
	await shot(page, 'sessions-tabs', { x: 0, y: 0, width: 900, height: 172 });
});

test('sessions: unread result and reply reader', async ({ page }) => {
	const fx = w();
	const [stripe, checkout] = fx.sessionsByProject[IDS.billing];
	// Markdown, as an agent writes it: the reader renders it (F10).
	const reply = [
		'**The checkout test passes** on all three browsers.',
		'',
		'- The redirect now waits for the invoice to appear.',
		'- `checkout.spec.ts` no longer sleeps for two seconds.',
	].join('\n');
	await page.setViewportSize({ width: 900, height: 720 });
	await installMockBridge(page, {
		...fx,
		unread: [stripe, checkout].map((s) => ({
			projectId: s.projectId,
			sessionId: s.id,
			activityAt: s.updatedAt,
			activityTurn: s.turnCount,
			reply: s.id === checkout.id ? reply : 'The retry tests are running.',
		})),
	});
	await page.goto('/');
	await expandProjects(page);
	await open(page, 'Stripe retries', 'pty-stripe');
	await status(page, 'pty-stripe', 'awaiting_process');
	await page.getByTestId('sidebar').getByText('billing-api', { exact: true }).click();
	const main = page.getByRole('main');
	await expect(main.getByRole('button', { name: /Read latest reply/ })).toHaveCount(2);
	await rest(page);
	await shot(page, 'sessions-unread', await around([main.getByRole('list')], 10));

	await main.getByRole('button', { name: /Read latest reply from Flaky/ }).click();
	const reader = page.getByRole('dialog');
	await expect(reader.locator('strong')).toHaveText('The checkout test passes');
	await rest(page);
	await shot(page, 'sessions-reply', await around([reader], 0));
});

test('sessions: one picture per status mark for the guide table', async ({ page }) => {
	const fx = w();
	const [stripe, checkout, plan] = fx.sessionsByProject[IDS.billing];
	// Proration runs as a routine with no tab: the blue mark (F22).
	Object.assign(plan, {
		routineId: 'routine-nightly',
		routineName: 'Nightly proration check',
		routineStartedAt: Date.now(),
	});
	await page.setViewportSize({ width: 900, height: 720 });
	await installMockBridge(page, {
		...fx,
		terminalSpawnId: 'pty-routine',
		pendingRoutineFires: [
			{
				sessionId: plan.id,
				projectId: IDS.billing,
				routineId: 'routine-nightly',
				routineName: 'Nightly proration check',
				prompt: 'Check proration on mid-cycle plan changes.',
				openTab: false,
				cwd: plan.cwd,
			},
		],
		unread: [
			{
				projectId: checkout.projectId,
				sessionId: checkout.id,
				activityAt: checkout.updatedAt,
				activityTurn: checkout.turnCount,
				reply: 'The checkout test passes on all three browsers.',
			},
		],
	});
	await page.goto('/');
	await expandProjects(page);
	// The routine's pane is a second visible terminal, so `open` cannot be used.
	for (const [title, id] of [
		['Stripe retries', 'pty-stripe'],
		['Flaky e2e', 'pty-checkout'],
	]) {
		await page.evaluate((id) => {
			if (window.__FACTORAI_TEST__) window.__FACTORAI_TEST__.terminalSpawnId = id;
		}, id);
		await page
			.getByRole('link', { name: new RegExp(title) })
			.first()
			.click();
		await expect(page.locator('main header')).toContainText(title);
	}
	await status(page, 'pty-routine', 'working');
	await status(page, 'pty-checkout', 'working');
	await page.getByTestId('sidebar').getByText('billing-api', { exact: true }).click();
	const main = page.getByRole('main');
	const row = (title: RegExp) => main.getByRole('listitem').filter({ hasText: title });
	const mark = async (name: string, title: RegExp, label: string | RegExp) => {
		const dot = row(title).getByRole('img', { name: label });
		await expect(dot).toBeVisible();
		await rest(page);
		// One fixed square per mark, centred, so the table's column lines up
		// and the 16px ring around a waveform is never cut.
		const box = await around([dot], 0);
		const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
		await shot(page, `sessions-mark-${name}`, { x: cx - 12, y: cy - 12, width: 24, height: 24 });
	};
	await mark('background', /Proration/, 'Working in the background — no tab open');
	await mark('unread', /Flaky e2e/, 'Working · Unread reply');
	const states: [string, LiveTerminal['status'], LiveTerminal['attention'], string][] = [
		['request', 'waiting_input', 'permission', 'Permission needed'],
		['waiting', 'waiting_input', null, 'Waiting for input'],
		['awaiting', 'awaiting_process', null, 'Waiting on a background process'],
		['working', 'working', null, 'Working'],
		['unknown', 'unknown', null, 'Live, status unknown'],
		// Last: a stopped PTY takes no further status.
		['stopped', 'stopped', null, 'Stopped'],
	];
	for (const [name, state, attention, label] of states) {
		await status(page, 'pty-stripe', state, attention);
		await mark(name, /Stripe retries/, label);
	}
});

test('sessions: the project page lists its sessions', async ({ page }) => {
	const fx = w();
	const billing = fx.projects[0];
	const more = [
		['Webhook signature check fails behind the proxy', 6 * 86_400_000],
		['Add idempotency keys to the refunds endpoint', 9 * 86_400_000],
		['Upgrade the Stripe SDK to v17', 13 * 86_400_000],
	] as const;
	const list = fx.sessionsByProject[billing.id];
	more.forEach(([title, ago], i) => {
		const base = list[0];
		list.push({
			...base,
			id: `${base.id.slice(0, -2)}${String(10 + i)}`,
			title,
			updatedAt: Date.now() - ago,
			createdAt: Date.now() - ago - 3_600_000,
			turnCount: 20 + i * 11,
		});
	});
	list[2] = { ...list[2], pinned: true };
	fx.projects[0] = { ...billing, sessionCount: list.length };
	await installMockBridge(page, fx);
	await page.goto(`/#/projects/${IDS.billing}`);
	const main = page.locator('main');
	await expect(main).toContainText('Upgrade the Stripe SDK');
	await rest(page);
	// The page itself, from its title to the last row — the sidebar beside it
	// is collapsed groups and says nothing here.
	const title = page.locator('main').getByText('/home/ada/code/billing-api');
	const last = page.locator('main').getByText('Upgrade the Stripe SDK to v17');
	const newSession = page.locator('main').getByRole('button', { name: /New session/ });
	const box = await around([title, last, newSession], 28);
	// Down past the list's bottom border, and clear of the top bar's rule.
	await shot(page, 'sessions-project-page', { ...box, y: box.y + 6, height: box.height + 8 });
});

test('sessions: the right-click menu on a session row', async ({ page }) => {
	await installMockBridge(page, w());
	await page.goto('/');
	await page.getByRole('button', { name: 'Expand Pro', exact: true }).click();
	await page.getByRole('button', { name: 'Expand billing-api', exact: true }).click();
	const row = page.getByRole('link', { name: /Flaky e2e on CI/ }).first();
	await row.click({ button: 'right' });
	const menu = page.getByRole('menu');
	await expect(menu).toBeVisible();
	const header = page.getByTestId('sidebar').getByText('Projects', { exact: true });
	await shot(
		page,
		'sessions-row-menu',
		await around(
			[header, page.getByTestId('add-project-menu'), page.getByTestId('projects'), menu],
			12,
		),
	);
});

test('sessions: search results', async ({ page }) => {
	const fx = w();
	const hit = (
		projectIndex: number,
		sessionIndex: number,
		role: 'user' | 'assistant',
		snippet: string,
	): SearchHit => {
		const p = fx.projects[projectIndex];
		const s = fx.sessionsByProject[p.id][sessionIndex];
		return {
			sessionId: s.id,
			projectId: p.id,
			projectName: p.displayName,
			projectPath: p.realPath,
			title: s.title,
			role,
			snippet,
			agent: 'claude',
		};
	};
	await installMockBridge(page, {
		...fx,
		searchHits: [
			hit(
				0,
				0,
				'assistant',
				'a retried delivery passes the duplicate check, so the webhook creates a second invoice …',
			),
			hit(
				0,
				1,
				'user',
				'the checkout spec times out when the webhook retry lands before the redirect …',
			),
			hit(
				2,
				1,
				'assistant',
				'the backup job retries every ten minutes after a failure, which is what wakes the NAS …',
			),
			hit(1, 0, 'user', 'mention that the updater retries a failed download on the next launch …'),
		],
	});
	await page.goto('/#/search?q=retry');
	await expect(page.getByText(/wakes the NAS/)).toBeVisible();
	await rest(page);
	const results = await around([page.getByText(/updater retries a failed download/)], 0);
	await shot(page, 'sessions-search', {
		x: 0,
		y: 0,
		width: 1440,
		height: results.y + results.height + 24,
	});
	await expandProjects(page);
	await rest(page);
	await windowShot(page, 'search');
});
