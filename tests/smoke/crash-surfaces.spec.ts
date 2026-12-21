import { expect, type Page, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge } from './fixtures';

/**
 * A render crash, at every level that catches one (specs/05-features.md F17,
 * ADR-0091).
 *
 * **Nothing in the app can be told to throw**, and nothing should be: a crash
 * switch in the shipped renderer is a feature nobody asked for. So the throw is
 * put there from outside. `armCrash` rewrites one component's module on its way
 * from the dev server, and the component then throws while the page says so —
 * which also lets a test mend it and press Try again.
 */

/**
 * `source` with a throw as the first statement of `component`.
 *
 * Found by walking the parameter list to its closing bracket, because the next
 * brace after that is the body — and it holds for a declaration and for a
 * function handed to `memo` alike.
 */
function throwFirst(source: string, component: string, path: string): string {
	const declaration = `function ${component}(`;
	const start = source.indexOf(declaration);
	// A renamed component would otherwise leave the test green over nothing.
	if (start < 0) throw new Error(`${component} is not declared in ${path}`);
	let at = start + declaration.length;
	for (let depth = 1; depth > 0; at++) {
		if (source[at] === '(') depth++;
		if (source[at] === ')') depth--;
	}
	const body = source.indexOf('{', at) + 1;
	const crash = `if (window.__BROKEN__?.${component}) throw new Error('${component} is broken');`;
	return `${source.slice(0, body)}${crash}${source.slice(body)}`;
}

/** Make `component`, from the module at `path`, throw while it is broken. */
async function armCrash(page: Page, path: string, component: string, broken = true) {
	await page.addInitScript(
		([name, on]) => {
			const w = window as unknown as { __BROKEN__?: Record<string, boolean> };
			w.__BROKEN__ = { ...w.__BROKEN__, [name as string]: on as boolean };
		},
		[component, broken] as const,
	);
	await page.route(`**/src/${path}*`, async (route) => {
		const response = await route.fetch();
		const source = await response.text();
		await route.fulfill({ response, body: throwFirst(source, component, path) });
	});
}

test('@smoke a crash with no box left to hold it reaches the crash screen', async ({ page }) => {
	await armCrash(page, 'components/layout/TopBar.tsx', 'TopBar');
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');

	// TanStack Router puts a boundary of its own round every route and draws a
	// bare "Something went wrong!" in it. It sits inside ours, so for as long as
	// it was on, this screen could not be reached at all.
	await expect(page.getByTestId('crash-screen')).toBeVisible();
	await expect(page.getByTestId('crash-detail')).toContainText('TopBar is broken');
	await expect(page.getByTestId('crash-reload')).toBeVisible();
	await expect(page.getByText('Something went wrong!')).toHaveCount(0);
});
