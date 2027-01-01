import { expect, type Locator, type Page, test } from '@playwright/test';
import { installMockBridge } from '../smoke/fixtures';
import { agentWrites, around, expandProjects, Film, Gif, shot } from './capture';
import { blur, fixture, openSessionWithTree, PTY, ROOT } from './files';
import { world } from './world';

/** Short lines, so the narrower terminal beside an open file wraps none. */
const TERMINAL = [
	'\x1b[1m> Key each invoice on the event id.\x1b[0m',
	'',
	'\x1b[36m●\x1b[0m Update(src/invoices/retry.ts)',
	'  \x1b[2m⎿\x1b[0m  Added 18 lines, removed 4 lines',
	'',
	'\x1b[36m●\x1b[0m Bash(pnpm test invoices)',
	'  \x1b[2m⎿\x1b[0m  14 passed',
	'',
	'A retried delivery now finds its first row.',
	'',
].join('\n');

const row = (page: Page, name: string) =>
	page.getByTestId('file-tree-panel').getByRole('button', { name, exact: true });
const item = (page: Page, name: string) => page.getByRole('menuitem', { name });

/** Git's word on a file that the film makes, for the tree's next poll. */
async function untracked(page: Page, name: string) {
	await page.evaluate(
		({ root, name }) => {
			const status = window.__FACTORAI_TEST__?.gitStatuses?.[root];
			if (!status) throw new Error('no git status');
			const changes = status.changes.filter((c) => !/^src\/tax/.test(c.relPath));
			const made = {
				...changes[0],
				path: `${root}/src/${name}`,
				relPath: `src/${name}`,
				kind: 'untracked' as const,
			};
			status.changes = [...changes, made];
			status.total = status.changes.length;
		},
		{ root: ROOT, name },
	);
}

// A file is made, written, renamed with its edit, and two others go to the
// trash, all from the tree (F12).
test('release 0.60: the file tree changes files', async ({ page }) => {
	await page.clock.install();
	await page.setViewportSize({ width: 1000, height: 660 });
	await openSessionWithTree(page);
	await page.getByRole('button', { name: 'Collapse sidebar' }).click();
	await agentWrites(page, PTY, TERMINAL);
	await blur(page);
	await page.waitForTimeout(600);

	const film = new Film(page, await around([page.locator('body')], 0));
	const type = async (text: string) => {
		for (let i = 0; i < text.length; i += 2) {
			await page.keyboard.type(text.slice(i, i + 2));
			await film.frame(80);
		}
	};
	/** Wait for something the app shows after a timer, which the film has stopped. */
	const appears = async (target: Locator) =>
		expect
			.poll(async () => {
				await page.clock.runFor(50);
				return target.isVisible();
			})
			.toBe(true);
	const choose = async (from: string, name: string) => {
		await row(page, from).click({ button: 'right', position: { x: 50, y: 10 } });
		await expect(item(page, name)).toBeVisible();
		await film.hold(700);
		await item(page, name).hover();
		await film.hold(700);
		await item(page, name).click();
		await page.mouse.move(-10, -10);
		await page.clock.runFor(100);
	};
	// Playwright's clock keeps no performance entries, and Monaco reads one for
	// each key that is typed.
	await page.evaluate(() => {
		performance.getEntriesByName = (name) => [{ name, duration: 0 } as PerformanceEntry];
	});
	await film.start();
	await film.hold(1250);

	await choose('src', 'New file…');
	await expect(page.getByTestId('new-entry')).toBeFocused();
	await film.hold(500);
	await type('tax.ts');
	await film.hold(400);
	await page.keyboard.press('Enter');
	const viewer = page.getByTestId('file-viewer');
	await appears(viewer.locator('.monaco-editor.focused'));
	await untracked(page, 'tax.ts');
	await film.hold(750);
	await type('export const RATES = { FR: 0.2, DE: 0.19 };');
	await film.hold(1000);

	await choose('tax.ts', 'Rename…');
	await expect(page.getByTestId('rename-file')).toBeFocused();
	await film.hold(500);
	await type('taxRates');
	await film.hold(400);
	await page.keyboard.press('Enter');
	await untracked(page, 'taxRates.ts');
	await appears(page.getByTestId('file-tab').filter({ hasText: 'taxRates.ts' }));
	await appears(viewer.locator('.view-line', { hasText: 'RATES' }));
	await film.hold(2000);

	// The renamed file is still selected, and it stays.
	await row(page, 'taxRates.ts').click({ modifiers: ['ControlOrMeta'] });
	for (const name of ['index.ts', 'proration.ts']) {
		await row(page, name).click({ modifiers: ['ControlOrMeta'] });
		await page.mouse.move(-10, -10);
		await film.hold(500);
	}
	await choose('proration.ts', 'Delete 2 items');
	const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
	await expect(dialog).toBeVisible();
	await film.hold(2000);
	await dialog.getByRole('button', { name: 'Delete' }).click();
	await page.mouse.move(-10, -10);
	await page.clock.runFor(200);
	await expect(row(page, 'proration.ts')).toHaveCount(0);
	await film.hold(2500);
	film.save('release-0-60-files');
});

test('release 0.60: paste from the file manager', async ({ page }) => {
	await page.setViewportSize({ width: 1000, height: 660 });
	const docs = `${ROOT}/docs`;
	const fx = fixture();
	const readme = fx.dirListings?.[ROOT].entries.find((e) => e.name === 'README.md');
	if (!fx.dirListings || !readme) throw new Error('no README.md');
	fx.dirListings[docs] = {
		entries: [{ ...readme, name: 'runbook.md', path: `${docs}/runbook.md` }],
		total: 1,
		truncated: false,
	};
	const panel = await openSessionWithTree(page, {
		dirListings: fx.dirListings,
		clipboardFiles: ['/home/ada/Desktop/sequence.png', '/home/ada/Desktop/stripe-retries.pdf'],
	});
	await row(page, 'src').click();
	await blur(page);
	await page.waitForTimeout(400);
	const box = await around([panel], 0);
	const clip = { x: box.x - 90, y: box.y, width: box.width + 90, height: 470 };
	const gif = new Gif(page, clip);
	await gif.frame(1200);
	await row(page, 'docs').click({ button: 'right', position: { x: 50, y: 10 } });
	await expect(item(page, 'Paste')).toBeEnabled();
	await page.waitForTimeout(300);
	await gif.frame(1000);
	await item(page, 'Paste').hover();
	await page.waitForTimeout(200);
	await gif.frame(1200);
	await item(page, 'Paste').click();
	await page.mouse.move(-10, -10);
	await expect(row(page, 'sequence.png')).toBeFocused();
	await page.waitForTimeout(300);
	await gif.frame(3000);
	gif.save('release-0-60-paste');
});

test('release 0.60: the menu of a session tab', async ({ page }) => {
	await page.setViewportSize({ width: 900, height: 720 });
	await installMockBridge(page, world());
	await page.goto('/');
	await expandProjects(page);
	for (const [i, title] of ['Stripe retries', 'Flaky e2e', 'Proration'].entries()) {
		await page.evaluate((id) => {
			if (window.__FACTORAI_TEST__) window.__FACTORAI_TEST__.terminalSpawnId = id;
		}, `pty-${i}`);
		await page
			.getByTestId('sidebar')
			.getByRole('link', { name: new RegExp(title) })
			.click();
		await expect(page.locator('.xterm:visible')).toBeVisible();
	}
	for (const [i, status] of (['working', 'waiting_input', 'working'] as const).entries()) {
		await page.evaluate((payload) => window.__FACTORAI_EMIT__?.('terminal:status', payload), {
			id: `pty-${i}`,
			status,
			attention: null,
			lastActivity: Date.now(),
		});
	}
	await page
		.getByRole('tab', { name: /Flaky e2e/ })
		.click({ button: 'right', position: { x: 90, y: 24 } });
	const menu = page.getByRole('menu');
	await expect(item(page, 'Close session')).toBeVisible();
	await page.waitForTimeout(300);
	const end = await around([menu], 16);
	await shot(page, 'release-0-60-tab-menu', {
		x: 0,
		y: 0,
		width: 900,
		height: end.y + end.height,
	});
});
