import { type Page, expect, test } from '@playwright/test';
import { FOO_ID, fixtureWithChanges, installMockBridge, type TestFixture } from './fixtures';

/**
 * The panel's tab strip (specs/05-features.md F12, Q18): every tab's name is
 * drawn, or none is. Selecting a tab never moves the others, and never decides
 * whether the names are there.
 *
 * Only a browser can answer this: the panel measures its own text, in whatever
 * font the system has.
 */

const PROJECT = `/#/projects/${FOO_ID}`;

const strip = (page: Page) => page.getByRole('tablist', { name: 'Panel' });

function fixture({ issues, pr }: { issues: boolean; pr: boolean }): TestFixture {
	const base = fixtureWithChanges();
	const root = base.projects?.[0]?.realPath ?? '';
	const [path, status] = Object.entries(base.gitStatuses ?? {})[0] ?? [];
	if (!path || !status) throw new Error('the fixture has no git status');
	return {
		...base,
		// The widest count the tab draws.
		gitStatuses: { ...base.gitStatuses, [path]: { ...status, total: 250 } },
		...(issues && {
			linearStatus: {
				state: 'connected',
				workspaceName: 'Acme',
				workspaceKey: 'acme',
				userName: 'Ada Lovelace',
				storage: 'keychain',
				message: null,
			},
		}),
		...(pr && {
			pullRequests: {
				[root]: {
					status: 'ready',
					branch: 'main',
					message: null,
					// An open one with checks, so the tab wears its dot.
					pullRequests: [
						{
							number: 1,
							title: 'One',
							url: 'https://github.com/acme/foo/pull/1',
							state: 'open',
							isDraft: false,
							headRef: 'main',
							baseRef: 'trunk',
							additions: 1,
							deletions: 1,
							updatedAt: new Date().toISOString(),
							reviewDecision: null,
							checks: [],
							rollup: 'success',
						},
					],
				},
			},
		}),
	};
}

/** Drag the panel's edge until the panel is `width` wide. */
async function resizePanel(page: Page, width: number) {
	const panel = await page.getByTestId('file-tree-panel').boundingBox();
	const handle = await page.getByRole('separator', { name: 'Resize file tree' }).boundingBox();
	if (!panel || !handle) throw new Error('no panel');
	const from = handle.x + handle.width / 2;
	await page.mouse.move(from, 300);
	await page.mouse.down();
	await page.mouse.move(from + panel.width - width, 300, { steps: 5 });
	await page.mouse.up();
}

/** What the strip looks like now: which names are drawn, where each tab is,
 *  and whether they all fit. */
function look(page: Page) {
	return strip(page).evaluate((el) => {
		const tabs = [...el.querySelectorAll<HTMLElement>('[role=tab]')];
		return {
			// The name is the span right after the icon; a badge there has a test id.
			names: tabs.flatMap(
				(tab) => tab.querySelector('svg + span:not([data-testid])')?.textContent ?? [],
			),
			tabs: tabs.map((tab) => Math.round(tab.getBoundingClientRect().x)),
			fits: el.scrollWidth <= el.clientWidth,
			spare: el.getBoundingClientRect().right - (tabs.at(-1)?.getBoundingClientRect().right ?? 0),
		};
	});
}

test.describe('panel tabs', () => {
	for (const { issues, pr, count, font } of [
		{ issues: false, pr: false, count: 3, font: '' },
		{ issues: true, pr: false, count: 4, font: '' },
		{ issues: false, pr: true, count: 4, font: '' },
		{ issues: true, pr: true, count: 5, font: '' },
		// Stands for a system font wider than this machine's.
		{ issues: true, pr: true, count: 5, font: 'letter-spacing: 0.08em' },
	]) {
		const which = `${count} tabs${issues ? ', Issues' : ''}${pr ? ', PR' : ''}${font && ', wide font'}`;
		test(`@smoke every name or none, whichever tab is open: ${which}`, async ({ page }) => {
			await installMockBridge(page, fixture({ issues, pr }));
			await page.goto(PROJECT);
			if (font) await page.addStyleTag({ content: `body { ${font} }` });
			await page.getByRole('button', { name: 'Toggle file tree' }).click();
			const tabs = strip(page).getByRole('tab');
			await expect(tabs).toHaveCount(count);
			await expect(page.getByTestId('changes-count')).toHaveText('99+');

			const names = [
				'Files',
				'Changes',
				'Graph',
				...(issues ? ['Issues'] : []),
				...(pr ? ['PR'] : []),
			];
			const needed = await page.getByTestId('panel-tab-ruler').evaluate((el) => el.offsetWidth);
			expect(needed).toBeGreaterThan(288);
			expect(needed).toBeLessThan(590);

			// The floor, the default, both sides of where the names arrive, and wide.
			for (const width of [256, 288, needed - 3, needed + 3, 600]) {
				await resizePanel(page, width);
				const drawn = width > needed ? names : [];
				await expect.poll(async () => (await look(page)).names, `${width}px`).toEqual(drawn);
				const seen = [];
				for (let i = 0; i < count; i++) {
					await tabs.nth(i).click();
					await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
					seen.push(await look(page));
				}
				const [first] = seen;
				expect(first, `${width}px`).toMatchObject({ fits: true, names: drawn });
				// The names wait for no more room than they need. Files is the tab with
				// the widest set of buttons, so it is the one with none to spare.
				if (width === needed + 3) expect(first?.spare, `${width}px`).toBeLessThan(6);
				for (const { spare: _, ...other } of seen)
					expect(first, `${width}px, another tab open`).toMatchObject(other);
			}
		});
	}
});
