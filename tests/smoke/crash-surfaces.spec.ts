import { expect, type Page, test } from '@playwright/test';
import {
	fixtureFileTreeInTwoProjects,
	fixtureOneProjectOneSession,
	fixtureWithChanges,
	fixtureWithFileTree,
	fixtureWithSubagents,
	FOO_ID,
	installMockBridge,
} from './fixtures';

/**
 * A render crash, at every level that catches one (specs/05-features.md F17,
 * ADR-0093).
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

async function setBroken(page: Page, component: string, broken: boolean) {
	await page.evaluate(
		([name, on]) => {
			const w = window as unknown as { __BROKEN__: Record<string, boolean> };
			w.__BROKEN__[name as string] = on as boolean;
		},
		[component, broken] as const,
	);
}

function box(page: Page, name: string) {
	return page.getByTestId('surface-crash').filter({ hasText: `${name} crashed` });
}

async function openProject(page: Page) {
	await page.locator('aside').first().getByText('foo').click();
}

async function openSession(page: Page) {
	await openProject(page);
	await page
		.locator('main')
		.getByRole('link', { name: /Refactor the auth middleware/ })
		.first()
		.click();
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

	// The toaster went with the shell, so what fails from here on is the raw card.
	await page.evaluate(() => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { writeText: () => Promise.reject(new Error('refused')) },
		});
	});
	await page.getByTestId('crash-copy').click();
	await expect(page.locator('#factorai-error-notice')).toContainText(
		'Could not copy the details: refused',
	);
});

test('@smoke a crashed sidebar leaves the page beside it working', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await armCrash(page, 'components/layout/Sidebar.tsx', 'Sidebar');
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');

	const crash = box(page, 'The sidebar');
	await expect(crash).toBeVisible();
	await expect(crash).toContainText('Sidebar is broken');
	// The three actions, and never a reload: that is the full-screen answer.
	await expect(crash.getByRole('button', { name: 'Try again' })).toBeVisible();
	await expect(crash.getByRole('button', { name: 'Copy details' })).toBeVisible();
	await expect(crash.getByRole('button', { name: 'Report an issue' })).toBeVisible();
	await expect(crash.getByRole('button', { name: 'Reload' })).toHaveCount(0);
	await expect(page.getByTestId('crash-screen')).toHaveCount(0);

	await crash.getByRole('button', { name: 'Copy details' }).click();
	const report = await page.evaluate(() => navigator.clipboard.readText());
	expect(report).toContain('Sidebar is broken');
	// Which component, not only which message: the stack is what places it.
	expect(report).toContain('AppShell');
	// And the frame that threw, which the component stack does not have.
	expect(report).toMatch(/\*\*Stack\*\*\n\n```\n +at /);

	// Still broken, so it crashes again and the box is still the answer.
	await crash.getByRole('button', { name: 'Try again' }).click();
	await expect(crash).toBeVisible();

	await setBroken(page, 'Sidebar', false);
	await crash.getByRole('button', { name: 'Try again' }).click();
	await expect(page.locator('aside').first().getByText('foo')).toBeVisible();
	await expect(crash).toHaveCount(0);
});

test('@smoke the collapsed rail has room for one button, and it retries', async ({ page }) => {
	await armCrash(page, 'components/layout/Sidebar.tsx', 'Sidebar', false);
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await expect(page.locator('aside').first().getByText('foo')).toBeVisible();

	await setBroken(page, 'Sidebar', true);
	await page.getByRole('button', { name: 'Collapse sidebar' }).click();
	const retry = page
		.getByTestId('sidebar')
		.getByRole('button', { name: 'The sidebar crashed. Try again' });
	await expect(retry).toBeVisible();
	await expect(page.getByTestId('surface-crash')).toHaveCount(0);

	await setBroken(page, 'Sidebar', false);
	await retry.click();
	await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
	await expect(retry).toHaveCount(0);
});

test('@smoke a crashed page clears when you go to another one', async ({ page }) => {
	await armCrash(page, 'routes/project.tsx', 'ProjectView');
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await openProject(page);

	await expect(box(page, 'This page')).toBeVisible();
	// The sidebar is a different surface, and it is the way out.
	await page.getByTestId('sidebar').getByRole('button', { name: 'Expand foo' }).click();
	await page
		.getByTestId('sidebar')
		.getByRole('link', { name: /Refactor the auth middleware/ })
		.click();
	await expect(box(page, 'This page')).toHaveCount(0);
	await expect(page.locator('.xterm:visible')).toBeVisible();
});

test('@smoke a crashed terminal comes back with its output, and its agent untouched', async ({
	page,
}) => {
	await armCrash(page, 'components/terminal/Terminal.tsx', 'Terminal', false);
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await openSession(page);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	const id = await page.evaluate(() => {
		const spawn = window.__FACTORAI_TEST_CALLS__?.find((c) => c.name === 'terminal_spawn');
		return (spawn?.args?.opts as { terminalId: string }).terminalId;
	});
	await page.evaluate(
		(id) =>
			window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa('kept through it\r\n') }),
		id,
	);
	await expect(page.locator('.xterm:visible .xterm-rows')).toContainText('kept through it');

	// Away and back: the pane mounts again, and this time it cannot draw.
	await openProject(page);
	await setBroken(page, 'Terminal', true);
	await page
		.locator('main')
		.getByRole('link', { name: /Refactor the auth middleware/ })
		.first()
		.click();
	const crash = box(page, 'The terminal view');
	await expect(crash).toBeVisible();
	await expect(crash).toContainText('The agent is still running');
	// The header is outside the box, so the session can still be closed.
	await expect(page.getByRole('button', { name: 'Close session', exact: true })).toBeVisible();

	await setBroken(page, 'Terminal', false);
	await crash.getByRole('button', { name: 'Try again' }).click();
	await expect(page.locator('.xterm:visible .xterm-rows')).toContainText('kept through it');

	const calls = await page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? []).map((c) => c.name),
	);
	expect(calls.filter((name) => name === 'terminal_spawn')).toHaveLength(1);
	expect(calls).not.toContain('terminal_kill');
});

test('@smoke a crashed shell pane keeps the strip that closes it', async ({ page }) => {
	await armCrash(page, 'components/terminal/ShellPane.tsx', 'ShellPane');
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await openSession(page);
	await page.getByRole('button', { name: 'Terminal' }).click();

	await expect(box(page, 'The shell')).toBeVisible();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	// The split is the shortest surface there is, and the way out has to be on
	// screen in it rather than under the stack.
	await expect(box(page, 'The shell').getByRole('button', { name: 'Try again' })).toBeInViewport({
		ratio: 1,
	});

	// Clicking the chip you are on collapses the split, box and all.
	await page.getByTestId('shell-footer').getByRole('tab').click();
	await expect(box(page, 'The shell')).toHaveCount(0);
});

test('@smoke a crashed shell footer leaves the session above it alone', async ({ page }) => {
	await armCrash(page, 'components/terminal/ShellFooter.tsx', 'ShellFooter');
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await openSession(page);

	await expect(box(page, 'The shell footer')).toBeVisible();
	await expect(page.locator('.xterm:visible')).toBeVisible();
});

test('@smoke a crashed panel tab keeps the other tabs, and clears on the next one', async ({
	page,
}) => {
	await armCrash(page, 'components/files/ChangesView.tsx', 'ChangesView');
	await installMockBridge(page, fixtureWithChanges());
	await page.goto('/');
	await openProject(page);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	const panel = page.getByTestId('file-tree-panel');
	await panel.getByRole('tab', { name: 'Changes' }).click();

	await expect(box(page, 'Changes')).toBeVisible();
	await expect(panel.getByTestId('panel-footer').getByTestId('update-check')).toBeVisible();
	await panel.getByRole('tab', { name: 'Files' }).click();
	await expect(page.getByTestId('surface-crash')).toHaveCount(0);
});

test('@smoke a crashed file panel leaves the session alone', async ({ page }) => {
	await armCrash(page, 'components/files/FileTreePanel.tsx', 'PanelBody');
	await installMockBridge(page, fixtureWithFileTree());
	await page.goto('/');
	await openSession(page);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();

	await expect(box(page, 'The file panel')).toBeVisible();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	// Its footer is a surface of its own, and an update may be the way out.
	await expect(page.getByTestId('panel-footer').getByTestId('update-check')).toBeVisible();
	// The top bar's own toggle still puts it away.
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await expect(page.getByTestId('surface-crash')).toHaveCount(0);
});

test('@smoke a crashed panel footer costs that strip and nothing above it', async ({ page }) => {
	await armCrash(page, 'components/layout/PanelFooter.tsx', 'FooterContents');
	await installMockBridge(page, fixtureWithFileTree());
	await page.goto('/');
	await openProject(page);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();

	// 36px has no room for a box, so it is the rail's one button.
	const footer = page.getByTestId('panel-footer');
	const retry = footer.getByRole('button', { name: 'The panel footer crashed. Try again' });
	await expect(retry).toBeVisible();
	await expect(page.getByTestId('file-tree-panel').getByText('README.md')).toBeVisible();
	await expect(page.getByTestId('crash-screen')).toHaveCount(0);
	const strip = await footer.boundingBox();
	const button = await retry.boundingBox();
	if (!strip || !button) throw new Error('footer not laid out');
	expect(strip.height).toBe(36);
	expect(button.y).toBeGreaterThanOrEqual(strip.y);
	expect(button.y + button.height).toBeLessThanOrEqual(strip.y + strip.height);

	await setBroken(page, 'FooterContents', false);
	await retry.click();
	await expect(footer.getByTestId('update-check')).toBeVisible();
});

test('@smoke a crashed viewer keeps its file tabs, in the pane and expanded', async ({ page }) => {
	await armCrash(page, 'components/viewer/FileView.tsx', 'FileView');
	await installMockBridge(page, fixtureWithFileTree());
	await page.goto('/');
	await openProject(page);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByTestId('file-tree-panel').getByText('README.md').click();

	const pane = page.getByTestId('file-viewer');
	await expect(pane.getByTestId('surface-crash')).toContainText('The viewer crashed');
	// The tree is a different surface and still lists the folder.
	await expect(page.getByTestId('file-tree-panel').getByText('README.md')).toBeVisible();

	// A file that draws clears the box by itself.
	const tree = page.getByTestId('file-tree-panel');
	await setBroken(page, 'FileView', false);
	await tree.getByText('Cargo.toml').click();
	await expect(pane.getByText('name = "foo"')).toBeVisible();
	await expect(pane.getByTestId('surface-crash')).toHaveCount(0);
	// And one that throws brings it back, with nothing pressed.
	await setBroken(page, 'FileView', true);
	await tree.getByText('README.md').click();
	await expect(pane.getByTestId('surface-crash')).toHaveCount(1);

	await page.getByTestId('viewer-expand').click();
	const modal = page.getByTestId('file-viewer-modal');
	await expect(modal.getByTestId('surface-crash')).toContainText('The viewer crashed');
	await modal.getByRole('button', { name: 'Close viewer' }).click();

	// And the file can be closed, which is the way out of one that will not draw.
	await pane.getByRole('button', { name: 'Close README.md' }).click();
	await expect(page.getByTestId('surface-crash')).toHaveCount(0);
});

test('@smoke a crashed settings section keeps the nav, and clears on the next one', async ({
	page,
}) => {
	await armCrash(page, 'components/settings/AboutSection.tsx', 'AboutSection');
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/?settings=about');

	await expect(box(page, 'This section')).toBeVisible();
	await page.getByTestId('settings-nav-editor').click();
	await expect(page.getByTestId('settings-diff-inline')).toBeVisible();
	await expect(page.getByTestId('surface-crash')).toHaveCount(0);
});

test('@smoke a crashed file panel clears on another project’s page', async ({ page }) => {
	await armCrash(page, 'components/files/FileTreePanel.tsx', 'PanelBody');
	await installMockBridge(page, fixtureFileTreeInTwoProjects());
	await page.goto('/');
	await openProject(page);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await expect(box(page, 'The file panel')).toBeVisible();

	// Both are project pages, whose route calls its param `id`.
	await setBroken(page, 'PanelBody', false);
	await page.getByTestId('sidebar').getByText('zulu').click();
	await expect(page.getByTestId('file-tree-panel').getByText('importer.ts')).toBeVisible();
	await expect(page.getByTestId('surface-crash')).toHaveCount(0);
});

test('@smoke a crashed terminal view clears when the session restarts', async ({ page }) => {
	await armCrash(page, 'components/terminal/Terminal.tsx', 'Terminal', false);
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await openSession(page);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	const id = await page.evaluate(() => {
		const spawn = window.__FACTORAI_TEST_CALLS__?.find((c) => c.name === 'terminal_spawn');
		return (spawn?.args?.opts as { terminalId: string }).terminalId;
	});
	await openProject(page);
	await setBroken(page, 'Terminal', true);
	await page
		.locator('main')
		.getByRole('link', { name: /Refactor the auth middleware/ })
		.first()
		.click();
	await expect(box(page, 'The terminal view')).toBeVisible();

	await page.evaluate((id) => window.__FACTORAI_EMIT__?.('terminal:exit', { id, code: 0 }), id);
	await setBroken(page, 'Terminal', false);
	await page.getByRole('button', { name: 'Restart' }).click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await expect(page.getByTestId('surface-crash')).toHaveCount(0);
});

for (const [host, width] of [
	['viewer-column', 1600],
	['viewer-split', 1180],
] as const) {
	test(`@smoke a crash in the viewer pane itself stays in the ${host}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		await armCrash(page, 'components/viewer/ViewerPane.tsx', 'ViewerPane');
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		await openProject(page);
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		const tree = page.getByTestId('file-tree-panel');
		await tree.getByText('README.md').click();

		await expect(page.getByTestId(host).getByTestId('surface-crash')).toBeVisible();
		await expect(page.getByTestId('surface-crash')).toHaveCount(1);

		await setBroken(page, 'ViewerPane', false);
		await tree.getByText('Cargo.toml').click();
		await expect(page.getByTestId(host).getByText('name = "foo"')).toBeVisible();
		await expect(page.getByTestId('surface-crash')).toHaveCount(0);
	});
}

test('@smoke a crashed settings form closes on a click outside, edits and all', async ({
	page,
}) => {
	await armCrash(page, 'components/settings/SettingsModal.tsx', 'SettingsForm', false);
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/?settings=editor');
	const modal = page.getByTestId('settings-modal');
	await modal.getByTestId('settings-diff-inline').click();
	// With an edit pending, a click outside is refused.
	await page.mouse.click(5, 5);
	await expect(modal).toBeVisible();

	await setBroken(page, 'SettingsForm', true);
	await modal.getByTestId('settings-nav-about').click();
	await expect(box(page, 'Settings')).toContainText('Unsaved changes are lost');
	// Nothing left to guard.
	await page.mouse.click(5, 5);
	await expect(modal).toHaveCount(0);
});

test('@smoke a crashed transcript leaves its header', async ({ page }) => {
	await armCrash(page, 'components/session/SubAgentTranscript.tsx', 'SubAgentTranscript');
	await installMockBridge(page, fixtureWithSubagents());
	await page.goto(`/#/projects/${FOO_ID}/sessions/agent-1111`);
	await expect(box(page, 'The transcript')).toBeVisible();
	await expect(page.getByText('sub-agent', { exact: true })).toBeVisible();
});
