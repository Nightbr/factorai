import { type Page, expect, test } from '@playwright/test';
import { FOO_ID, fixtureWithChanges, installMockBridge, type TestFixture } from './fixtures';

/**
 * The panel's tab strip (specs/05-features.md F12, Q18): every tab's name is
 * drawn, or none is. Selecting a tab never moves the others, and never decides
 * whether the names are there.
 *
 * Only a browser can answer this: the widths in `namesFrom` are measured text.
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
			// The name is the span right after the icon.
			names: tabs.filter((tab) => tab.querySelector<HTMLElement>('svg + span')?.offsetWidth).length,
			tabs: tabs.map((tab) => Math.round(tab.getBoundingClientRect().x)),
			fits: el.scrollWidth <= el.clientWidth,
		};
	});
}

test.describe('panel tabs', () => {
	for (const { issues, pr, count, wide } of [
		{ issues: false, pr: false, count: 3, wide: 360 },
		{ issues: true, pr: false, count: 4, wide: 430 },
		{ issues: false, pr: true, count: 4, wide: 430 },
		{ issues: true, pr: true, count: 5, wide: 500 },
	]) {
		const which = `${count} tabs${issues ? ', Issues' : ''}${pr ? ', PR' : ''}`;
		test(`@smoke every name or none, whichever tab is open: ${which}`, async ({ page }) => {
			await installMockBridge(page, fixture({ issues, pr }));
			await page.goto(PROJECT);
			await page.getByRole('button', { name: 'Toggle file tree' }).click();
			const tabs = strip(page).getByRole('tab');
			await expect(tabs).toHaveCount(count);
			await expect(page.getByTestId('changes-count')).toHaveText('99+');

			// The floor, the default, both sides of where the names arrive, and wide.
			for (const width of [256, 288, wide - 30, wide - 20, wide - 10, wide, 600]) {
				await resizePanel(page, width);
				const seen = [];
				for (let i = 0; i < count; i++) {
					await tabs.nth(i).click();
					await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
					seen.push(await look(page));
				}
				const [first] = seen;
				expect(first?.fits, `${width}px fits`).toBe(true);
				expect([0, count], `${width}px draws all or none`).toContain(first?.names);
				for (const other of seen) expect(other, `${width}px, another tab open`).toEqual(first);
				if (width <= 288) expect(first?.names, `${width}px`).toBe(0);
				if (width >= wide) expect(first?.names, `${width}px`).toBe(count);
			}
		});
	}
});
