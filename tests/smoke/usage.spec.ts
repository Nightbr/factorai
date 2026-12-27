import { expect, type Locator, type Page, test } from '@playwright/test';
import {
	FOO_ID,
	fixtureOneProjectOneSession,
	installMockBridge,
	type TestFixture,
} from './fixtures';

/**
 * How much of each agent's plan is used (specs/05-features.md F36, ADR-0112).
 *
 * What a CLI's answer means is Rust's (`services::usage`), and which limit and
 * when to ask again are `lib/usage.test.ts`. Here is what those become on
 * screen, and when a CLI is started to ask.
 */

type AgentUsage = Exclude<NonNullable<TestFixture['usage']>[string], string>;
type Profile = NonNullable<TestFixture['profiles']>[number];

const NOW = new Date('2026-12-27T12:00:00');
const HOUR = 3_600_000;

function profile(id: string, agent: Profile['agent'], name: string, isDefault = false): Profile {
	return {
		id,
		agent,
		name,
		configDir: `/home/mock/${id}`,
		isDefault,
		isAppDefault: id === 'home',
		missing: false,
		createdAt: 0,
	};
}

function limits(session: number, week: number, opus?: number): AgentUsage {
	const weekly = { windowMinutes: 10080, resetsAt: NOW.getTime() + 50 * HOUR };
	return {
		state: 'limits',
		limits: [
			{ windowMinutes: 300, scope: null, percent: session, resetsAt: NOW.getTime() + 2 * HOUR },
			{ ...weekly, scope: null, percent: week },
			...(opus === undefined ? [] : [{ ...weekly, scope: 'Opus', percent: opus }]),
		],
	};
}

/** Two Claude profiles, the project on the second, and Codex. */
function fixture(over: Partial<TestFixture> = {}): TestFixture {
	const base = fixtureOneProjectOneSession();
	return {
		...base,
		projects: base.projects?.map((p) => ({ ...p, profileId: 'work', profileName: 'Work' })),
		claudeCli: { installed: true, binaryPath: '/usr/bin/claude', version: '2.1.358' },
		codexCli: { installed: true, binaryPath: '/usr/bin/codex', version: '0.180.0' },
		profiles: [
			profile('home', 'claude', 'Home', true),
			profile('work', 'claude', 'Work'),
			profile('codex', 'codex', 'Default', true),
		],
		usage: { home: limits(5, 8), work: limits(12, 41, 63), codex: limits(92, 30) },
		...over,
	};
}

async function calls(page: Page, name: string): Promise<Record<string, unknown>[]> {
	const all = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
	return all.filter((c) => c.name === name).map((c) => c.args ?? {});
}

/** The profiles asked so far, in order. */
async function asked(page: Page): Promise<unknown[]> {
	return (await calls(page, 'profile_usage')).map((args) => args.id);
}

type Period = NonNullable<TestFixture['usageHistory']>[string][number];

/** A period of the weekly limit, `ago` weeks before the current one, with an
 *  answer each day: `percents[0]` a day after it started, and so on. */
function week(ago: number, ...percents: number[]): Period {
	const resetsAt = NOW.getTime() + 50 * HOUR - ago * 168 * HOUR;
	const startsAt = resetsAt - 168 * HOUR;
	const points = percents.map((percent, day) => ({
		at: startsAt + (day + 1) * 24 * HOUR,
		percent,
	}));
	return { startsAt, resetsAt, points };
}

/** The circle display, chosen before the app starts. */
function circles(page: Page) {
	return page.addInitScript(() =>
		localStorage.setItem(
			'factorai.prefs',
			JSON.stringify({ state: { usageDisplay: 'circle' }, version: 1 }),
		),
	);
}

test.describe('usage', () => {
	test('@smoke the footer shows the open project’s profile, and the default for the other agent', async ({
		page,
	}) => {
		await page.clock.setFixedTime(NOW);
		await installMockBridge(page, fixture());
		await page.goto('/');

		// No project open: each agent's default.
		const claude = page.getByTestId('usage-claude');
		const codex = page.getByTestId('usage-codex');
		await expect(claude).toHaveText('8%');
		await expect(claude).toHaveAttribute(
			'title',
			'Claude Code · Home · Weekly limit 8% used · resets Tue 14:00',
		);
		// The one closest to its cap, in red from 90%.
		await expect(codex).toHaveText('92%');
		await expect(codex).toHaveClass(/text-destructive/);
		await expect(claude).not.toHaveClass(/text-destructive/);
		expect(await asked(page)).toEqual(['home', 'codex']);

		await page.goto(`/#/projects/${FOO_ID}`);
		await expect(claude).toHaveText('63%');
		await expect(claude).toHaveAttribute('title', /^Claude Code · Work · Weekly limit, Opus 63%/);
		await expect(codex).toHaveText('92%');
	});

	test('@smoke signed out and failed keep the mark, and an API key has no entry', async ({
		page,
	}) => {
		const why = 'Codex did not answer in time.';
		await installMockBridge(page, fixture({ usage: { home: { state: 'signedOut' }, codex: why } }));
		await page.goto('/');
		const claude = page.getByTestId('usage-claude');
		await expect(claude).toHaveAttribute('data-state', 'signedOut');
		await expect(claude).toHaveAttribute('title', 'Claude Code · Home · Signed out');
		await expect(claude).toHaveText('');
		await expect(page.getByTestId('usage-codex')).toHaveAttribute(
			'title',
			`Codex · Default · ${why}`,
		);
		// The project's profile is on an API key: Codex alone is left.
		await page.goto(`/#/projects/${FOO_ID}`);
		await expect(claude).toHaveCount(0);
		await expect(page.getByTestId('usage-codex')).toBeVisible();
	});

	test('@smoke with nothing to show the sidebar has no footer', async ({ page }) => {
		await installMockBridge(page, fixture({ usage: {} }));
		await page.goto('/');
		await expect.poll(() => asked(page)).toHaveLength(2);
		await expect(page.getByTestId('sidebar-footer')).toHaveCount(0);
	});

	test('@smoke the popover lists every profile and signs one in without running anything', async ({
		page,
	}) => {
		await installMockBridge(
			page,
			fixture({
				usage: { home: { state: 'signedOut' }, work: limits(12, 41, 63), codex: limits(92, 30) },
			}),
		);
		await page.goto('/');
		await page.getByTestId('sidebar-usage').click();
		const popover = page.getByTestId('usage-popover');
		await expect(popover.getByRole('heading', { level: 3 })).toHaveText(['Claude Code', 'Codex']);
		await expect(popover.getByTestId('usage-profile-work')).toContainText(/5-hour limit.*12%/);
		await expect(popover.getByTestId('usage-profile-work')).toContainText(
			/Weekly limit, Opus.*63%/,
		);
		await expect(popover.getByTestId('usage-profile-codex')).toContainText('92%');
		// Opening asked for the one the footer does not show, and only that one.
		expect((await asked(page)).toSorted()).toEqual(['codex', 'home', 'work']);

		// A shell belongs to a project, and none is open.
		const signIn = popover.getByRole('button', { name: 'Sign in to Home' });
		await expect(signIn).toBeDisabled();
		await expect(popover).toContainText('Open a project to sign in.');
		await page.keyboard.press('Escape');
		await expect(popover).toHaveCount(0);

		await page.goto(`/#/projects/${FOO_ID}`);
		await page.getByTestId('sidebar-usage').click();
		await signIn.click();
		await expect(popover).toHaveCount(0);
		await expect(page.getByTestId('shell-pane')).toBeVisible();
		await expect.poll(async () => (await calls(page, 'shell_spawn')).length).toBe(1);
		// Under the profile that is signed out, not the project's own.
		expect((await calls(page, 'shell_spawn'))[0].opts).toMatchObject({ profileId: 'home' });
		await expect
			.poll(async () => (await calls(page, 'terminal_write')).map((c) => c.data), {
				timeout: 10_000,
			})
			.toContain('claude auth login');
		// Enter runs it, so the caret is there and not back on the usage button.
		await expect(page.getByTestId('shell-pane').locator('textarea')).toBeFocused();
	});

	test('@smoke a limit opens a chart of this period on top of the past ones', async ({ page }) => {
		await page.clock.setFixedTime(NOW);
		await installMockBridge(
			page,
			fixture({
				usageHistory: {
					'work:10080': [
						week(4, 100, 100, 100, 100, 100, 100, 100),
						week(3, 100, 100, 100, 100, 100, 100, 100),
						week(2, 5, 9, 20, 28, 40, 44, 52),
						week(1, 3, 6, 9, 14, 20, 26, 31),
						week(0, 12, 25, 36, 60),
					],
				},
			}),
		);
		await page.goto(`/#/projects/${FOO_ID}`);
		await page.getByTestId('sidebar-usage').click();
		const work = page.getByTestId('usage-profile-work');
		const weekly = work.getByRole('button', { name: /^Weekly limit resets/ });
		const chart = page.getByTestId('usage-chart');
		await expect(weekly).toHaveAttribute('aria-expanded', 'false');
		await expect(chart).toHaveCount(0);

		await weekly.focus();
		await page.keyboard.press('Enter');
		await expect(weekly).toHaveAttribute('aria-expanded', 'true');
		// 60% after four days of seven, so a hundred two days and sixteen hours on.
		await expect(chart).toContainText('At this pace, full on Tue 6:00');
		await expect(chart.getByTestId('usage-chart-current')).toBeVisible();
		await expect(chart.getByTestId('usage-chart-past')).toHaveCount(4);
		await expect(chart.getByRole('img')).toHaveAttribute(
			'aria-label',
			'Weekly limit, 60% used in this period. Last seen in the past ones, latest first: 31%, 52%, 100%, 100%',
		);
		// A week starts and ends on one weekday.
		await expect(chart).toContainText('22/12 14:0029/12 14:00');
		const legend = chart.getByTestId('usage-chart-legend');
		await expect(legend).toHaveText('This periodPast 4');
		const height = (await chart.boundingBox())?.height;

		// The pointer reads every line at the answer nearest to it.
		const box = await chart.getByRole('img').boundingBox();
		if (!box) throw new Error('the chart has no box');
		await page.mouse.move(box.x + (box.width * 3.1) / 7, box.y + 20);
		await expect(chart).toContainText('Fri 14:00');
		await expect(legend).toHaveText('36%Past 9%, 20%, 100%, 100%');
		// All of it can be read, and nothing moved.
		for (const text of await legend.locator('.truncate').all())
			expect(await text.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
		expect((await chart.boundingBox())?.height).toBe(height);
		await page.mouse.move(box.x + (box.width * 5.9) / 7, box.y + 20);
		await expect(chart).toContainText('Tomorrow 14:00');
		await expect(legend).toHaveText('NonePast 26%, 44%, 100%, 100%');
		await page.mouse.move(box.x + 20, box.y - 200);
		await expect(legend).toHaveText('This periodPast 4');
		await expect(chart.getByTestId('usage-chart-current')).toHaveClass(/text-foreground/);

		// One at a time, whichever profile it is from.
		await page
			.getByTestId('usage-profile-codex')
			.getByRole('button', { name: /^Weekly/ })
			.click();
		await expect(chart).toHaveCount(1);
		await expect(weekly).toHaveAttribute('aria-expanded', 'false');
		await expect(chart).toContainText('Past ones show here later.');
		await page.keyboard.press('Enter');
		await expect(chart).toHaveCount(0);
		// Reading what was saved starts no CLI.
		expect((await asked(page)).toSorted()).toEqual(['codex', 'home', 'work']);
	});

	test('@smoke a limit nearly used is red in its chart, which is all in view in a low window', async ({
		page,
	}) => {
		await page.clock.setFixedTime(NOW);
		await page.setViewportSize({ width: 1100, height: 430 });
		const startsAt = NOW.getTime() - 3 * HOUR;
		const points = [30, 92].map((percent, i) => ({ at: startsAt + (i + 1) * HOUR, percent }));
		const usageHistory = { 'codex:300': [{ startsAt, resetsAt: startsAt + 5 * HOUR, points }] };
		await installMockBridge(page, fixture({ usageHistory }));
		await page.goto('/');
		await page.getByTestId('sidebar-usage').click();
		await page
			.getByTestId('usage-profile-codex')
			.getByRole('button', { name: /^5-hour/ })
			.click();
		const chart = page.getByTestId('usage-chart');
		await expect(chart).toContainText('At this pace, full today 11:10');
		await expect(chart.getByTestId('usage-chart-current')).toHaveClass(/text-destructive/);
		await expect(chart.getByTestId('usage-chart-legend')).toBeInViewport({ ratio: 1 });
	});

	test('@smoke a new answer moves the chart and does not close it', async ({ page }) => {
		await page.clock.setFixedTime(NOW);
		await installMockBridge(page, fixture());
		await page.goto('/');
		await page.getByTestId('sidebar-usage').click();
		const weekly = page
			.getByTestId('usage-profile-codex')
			.getByRole('button', { name: /^Weekly limit/ });
		await weekly.click();
		await expect.poll(async () => (await calls(page, 'usage_history')).length).toBe(1);
		await page.getByRole('button', { name: 'Refresh usage' }).click();
		await expect.poll(async () => (await calls(page, 'usage_history')).length).toBe(2);
		await expect(weekly).toHaveAttribute('aria-expanded', 'true');
	});

	test('@smoke a limit that starts over at no known time has no chart', async ({ page }) => {
		const usage: AgentUsage = {
			state: 'limits',
			limits: [{ windowMinutes: 300, scope: null, percent: 0, resetsAt: null }],
		};
		await installMockBridge(page, fixture({ usage: { home: usage } }));
		await page.goto('/');
		await page.getByTestId('sidebar-usage').click();
		const home = page.getByTestId('usage-profile-home');
		await expect(home).toContainText('5-hour limit');
		await expect(home.getByRole('button')).toHaveCount(0);
	});

	test('@smoke a crash costs the footer and not the project list', async ({ page }) => {
		const broken = { state: 'limits', limits: null } as unknown as AgentUsage;
		const fx = fixture({ usage: { home: broken, codex: limits(1, 2) } });
		await installMockBridge(page, fx);
		await page.goto('/');
		await expect(page.getByRole('button', { name: 'Usage crashed. Try again' })).toBeVisible();
		await expect(page.locator('aside').getByText('foo')).toBeVisible();
	});

	test('@smoke closed with Escape, the button has focus again and no outline', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await expect(page.getByTestId('usage-codex')).toHaveText('92%');
		const looks = (id: string) =>
			page.getByTestId(id).evaluate((e) => {
				const { boxShadow, outlineStyle, color } = getComputedStyle(e);
				return { ring: /[1-9]\d*px/.test(boxShadow) || outlineStyle !== 'none', color };
			});
		for (const id of ['sidebar-usage', 'rail-usage']) {
			if (id === 'rail-usage') await page.getByTestId('sidebar-collapse').click();
			const before = await looks(id);
			await page.getByTestId(id).click();
			await expect(page.getByTestId('usage-popover')).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(page.getByTestId(id)).toBeFocused();
			await page.mouse.move(700, 300);
			await expect.poll(async () => (await looks(id)).ring).toBe(false);
			// The keyboard's focus is a tone. Red stays red: the rail's one button is.
			const tone = expect.poll(async () => (await looks(id)).color);
			await (id === 'rail-usage' ? tone.toBe(before.color) : tone.not.toBe(before.color));
		}
	});

	test('@smoke Manage profiles opens that section', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await page.getByTestId('sidebar-usage').click();
		await page.getByTestId('usage-manage-profiles').click();
		await expect(page.getByTestId('usage-popover')).toHaveCount(0);
		await expect(page.getByTestId('settings-nav-profiles')).toHaveAttribute('aria-current', 'page');
	});

	test('@smoke the collapsed rail has one button for the same popover', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/');
		await expect(page.getByTestId('usage-codex')).toHaveText('92%');
		await page.getByTestId('sidebar-collapse').click();
		const button = page.getByTestId('rail-usage');
		await expect(button).toHaveAttribute('title', 'Claude Code 8% · Codex 92%');
		await expect(page.getByTestId('sidebar-usage')).toHaveCount(0);
		await button.click();
		await expect(page.getByTestId('usage-popover')).toContainText('Weekly limit');
		// Collapsing drew the same answers again and started nothing.
		expect((await asked(page)).filter((id) => id === 'codex')).toHaveLength(1);
	});

	test('@smoke it asks again after five minutes, a minute after a turn, and on the button', async ({
		page,
	}) => {
		await page.clock.install({ time: NOW });
		await installMockBridge(page, fixture());
		await page.goto('/');
		await page.locator('aside').getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.getByTestId('usage-claude')).toHaveText('63%');
		const times = async (id: string) => (await asked(page)).filter((a) => a === id).length;
		await expect.poll(() => times('work')).toBe(1);
		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(1);

		const status = (value: string) =>
			page.evaluate((status) => {
				const [call] = (window.__FACTORAI_TEST_CALLS__ ?? []).filter(
					(c) => c.name === 'terminal_spawn',
				);
				const { terminalId } = call.args?.opts as { terminalId: string };
				window.__FACTORAI_EMIT__?.('terminal:status', {
					id: terminalId,
					status,
					attention: null,
					lastActivity: Date.now(),
				});
			}, value);

		// A turn that ends seconds after an answer waits for its minute.
		await status('working');
		await status('waiting_input');
		await page.clock.runFor(30_000);
		expect(await times('work')).toBe(1);
		await page.clock.runFor(40_000);
		await expect.poll(() => times('work')).toBe(2);
		// The other agent had no turn.
		expect(await times('codex')).toBe(1);

		await page.clock.runFor(4 * 60_000);
		await expect.poll(() => times('codex')).toBe(2);

		await page.getByTestId('sidebar-usage').click();
		await expect.poll(() => times('home')).toBe(2);
		const before = await times('work');
		// A second click while the first is out starts no second CLI.
		await page.getByRole('button', { name: 'Refresh usage' }).evaluate((button: HTMLElement) => {
			button.click();
			button.click();
		});
		await expect.poll(() => times('work')).toBe(before + 1);
		await page.clock.runFor(5_000);
		expect(await times('work')).toBe(before + 1);
	});

	test('@smoke a window nobody sees asks nothing until it is back', async ({ page }) => {
		await page.clock.install({ time: NOW });
		await installMockBridge(page, fixture());
		await page.goto('/');
		await expect.poll(() => asked(page)).toHaveLength(2);
		const turn = (state: string) =>
			page.evaluate((value) => {
				Object.defineProperty(document, 'visibilityState', { value, configurable: true });
				document.dispatchEvent(new Event('visibilitychange'));
			}, state);
		await turn('hidden');
		await page.clock.runFor(6 * 60_000);
		expect(await asked(page)).toHaveLength(2);
		await turn('visible');
		await expect.poll(() => asked(page)).toHaveLength(4);
	});

	test('@smoke a failure is an answer: it is not asked again for a minute', async ({ page }) => {
		await page.clock.install({ time: NOW });
		await installMockBridge(
			page,
			fixture({ usage: { home: 'Claude Code did not answer in time.', codex: limits(1, 2) } }),
		);
		await page.goto('/');
		await expect(page.getByTestId('usage-claude')).toHaveAttribute('data-state', 'failed');
		const times = async () => (await asked(page)).filter((id) => id === 'home').length;
		expect(await times()).toBe(1);
		await page.getByTestId('sidebar-usage').click();
		const row = page.getByTestId('usage-profile-home');
		await expect(row).toContainText('Claude Code did not answer in time.');
		await page.clock.runFor(30_000);
		expect(await times()).toBe(1);
		await page.clock.runFor(5 * 60_000);
		await expect.poll(times).toBe(2);
	});

	test('@smoke as circles, a ring fills around each mark and the figure is in the title', async ({
		page,
	}) => {
		await page.clock.setFixedTime(NOW);
		await installMockBridge(page, fixture());
		await page.goto('/?settings=agents');
		const claude = page.getByTestId('usage-claude');
		const codex = page.getByTestId('usage-codex');
		await expect(claude).toHaveText('8%');
		await expect(page.getByTestId('usage-ring')).toHaveCount(0);
		await page.getByLabel('Show usage as').click();
		await page.getByRole('option', { name: 'Circle' }).click();
		await page.getByTestId('settings-save').click();

		// How much of each ring is drawn, from the dash that draws it.
		const filled = (entry: Locator) =>
			entry
				.getByTestId('usage-ring')
				.locator('circle')
				.last()
				.evaluate((c) => {
					const whole = Number(c.getAttribute('stroke-dasharray'));
					return Math.round(100 * (1 - Number(c.getAttribute('stroke-dashoffset')) / whole));
				});
		await expect(claude).toHaveText('');
		// Around the mark: 22px, and one centre.
		const ring = await claude.getByTestId('usage-ring').boundingBox();
		const mark = await claude.locator('[data-agent]').boundingBox();
		if (!ring || !mark) throw new Error('no ring');
		expect([ring.width, mark.width]).toEqual([22, 12]);
		expect(ring.x + ring.width / 2).toBeCloseTo(mark.x + mark.width / 2, 1);
		expect(ring.y + ring.height / 2).toBeCloseTo(mark.y + mark.height / 2, 1);
		expect(await filled(claude)).toBe(8);
		expect(await filled(codex)).toBe(92);
		await expect(codex).toHaveClass(/text-destructive/);
		await expect(claude).not.toHaveClass(/text-destructive/);
		await expect(claude).toHaveAttribute('title', /Weekly limit 8% used/);
		await expect(page.getByTestId('sidebar-usage')).toHaveAccessibleName(/8% used.*92% used/);
		// The strip is as tall as the ones beside it.
		expect((await page.getByTestId('sidebar-footer').boundingBox())?.height).toBe(36);

		// Kept, and the card is the same one.
		await page.goto('/');
		await expect(claude.getByTestId('usage-ring')).toBeVisible();
		await page.getByTestId('sidebar-usage').click();
		await expect(page.getByTestId('usage-profile-home')).toContainText('8%');
	});

	test('@smoke as circles, one percent left can be seen, and nothing moves when the answer comes', async ({
		page,
	}) => {
		await circles(page);
		await installMockBridge(
			page,
			fixture({ usage: { home: limits(1, 99), codex: limits(100, 0) } }),
		);
		// The first answer is held back: the mock waits for what it is given.
		await page.addInitScript(() => {
			const w = window as unknown as {
				__FACTORAI_TEST__: { usage: Record<string, unknown> };
				answer: () => void;
			};
			const { usage } = w.__FACTORAI_TEST__;
			const { home } = usage;
			usage.home = new Promise((resolve) => {
				w.answer = () => resolve(home);
			});
		});
		await page.goto('/');
		const claude = page.getByTestId('usage-claude');
		await expect(claude).toHaveAttribute('data-state', 'loading');
		await expect(page.getByTestId('usage-codex')).toHaveAttribute('data-state', 'limits');
		await expect(claude.getByTestId('usage-ring')).toHaveCount(0);
		const before = await claude.locator('[data-agent]').boundingBox();
		await page.evaluate(() => (window as unknown as { answer: () => void }).answer());
		await expect(claude.getByTestId('usage-ring')).toBeVisible();
		expect(await claude.locator('[data-agent]').boundingBox()).toEqual(before);

		// Round ends reach past the line's own, by more than the last percents.
		await expect(claude.locator('circle').last()).toHaveCSS('stroke-linecap', 'butt');
	});

	test('@smoke as circles, a profile without a figure has its triangle and no ring', async ({
		page,
	}) => {
		await circles(page);
		const zero = limits(0, 0);
		await installMockBridge(
			page,
			fixture({ usage: { home: { state: 'signedOut' }, codex: zero } }),
		);
		await page.goto('/');
		const claude = page.getByTestId('usage-claude');
		await expect(claude).toHaveAttribute('data-state', 'signedOut');
		await expect(claude.locator('.lucide-triangle-alert')).toBeVisible();
		await expect(claude.getByTestId('usage-ring')).toHaveCount(0);
		// Nothing used is the track alone, without the dot a round end would leave.
		await expect(page.getByTestId('usage-codex').locator('circle')).toHaveCount(1);
	});

	test('@smoke switched off, no CLI is started to ask', async ({ page }) => {
		await installMockBridge(page, fixture());
		await page.goto('/?settings=agents');
		await expect(page.getByTestId('sidebar-footer')).toBeVisible();
		await page.getByTestId('settings-show-usage').click();
		await expect(page.getByLabel('Show usage as')).toBeDisabled();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('sidebar-footer')).toHaveCount(0);

		await page.reload();
		await expect(page.locator('aside').getByText('foo')).toBeVisible();
		await expect.poll(async () => (await calls(page, 'check_agent_cli')).length).toBeGreaterThan(0);
		expect(await asked(page)).toEqual([]);
		await expect(page.getByTestId('sidebar-footer')).toHaveCount(0);
	});
});
