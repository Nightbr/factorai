import { type Page, expect, test } from '@playwright/test';
import {
	FOO_ID,
	ZULU_ID,
	fixtureFileTreeInTwoCheckouts,
	fixtureFileTreeInTwoProjects,
	fixtureFileTreeTwoSessions,
	fixtureFileTreeWithSops,
	fixtureWithFileTree,
	installMockBridge,
} from './fixtures';

const ROOT = '/home/alice/code/foo';
const SWITCHER = '/home/alice/code/worktrees/feature-x/switcher.ts';

/** Open a project, reveal the tree, and return the panel locator. */
async function openTree(page: Page) {
	await page.locator('aside').first().getByText('foo').click();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	const panel = page.getByTestId('file-tree-panel');
	await expect(panel.getByRole('button', { name: 'README.md' })).toBeVisible();
	return panel;
}

/** Close whatever the viewer has open, through the active tab's own `×` — the
 *  only close there is. Escape does not do this any more: the viewer is a pane
 *  beside the agent now, not a modal over it (ADR-0037). */
async function closeViewer(page: Page) {
	await page.locator('[data-testid="file-tab"][aria-selected="true"]').getByRole('button').click();
}

/** The expanded view — the demoted modal, reached only from the pane. */
async function expandViewer(page: Page) {
	await page.getByTestId('viewer-expand').click();
	return page.getByTestId('file-viewer-modal');
}

/**
 * Arguments of every read_file call so far. `maxBytes` is stringified because
 * the two cases we care about are `undefined` (backend default cap) and `null`
 * (uncapped), which `??` would collapse into one.
 */
function readCalls(page: Page) {
	return page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'read_file')
			.map((c) => ({ path: String(c.args?.path), maxBytes: String(c.args?.maxBytes) })),
	);
}

/** Every watch/unwatch the viewer asked for, in order — the subscription's
 *  whole lifetime as the renderer drove it. */
function watchCalls(page: Page) {
	return page.evaluate(() =>
		(window.__FACTORAI_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'watch_file' || c.name === 'unwatch_file')
			.map((c) => ({ name: c.name, path: String(c.args?.path) })),
	);
}

test.describe('file viewer', () => {
	test('@smoke clicking a file opens it in the viewer and records it in the URL', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer).toBeVisible();
		// The file is a tab now, and the tab is what names it (ADR-0037).
		await expect(viewer.getByTestId('file-tab')).toHaveText(/Cargo\.toml/);
		// Monaco mounted, and the footer describes what we're looking at. One
		// string, not four spans: it has to ellipsize as a unit at 400px.
		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();
		await expect(viewer).toContainText(/ · 41 B · 3 lines/);

		// The open file lives in the URL, which is what the tab system will grow
		// out of — and what makes a reload reopen it.
		expect(page.url()).toContain(`file=${encodeURIComponent(`${ROOT}/Cargo.toml`)}`);
		expect(await readCalls(page)).toEqual([{ path: `${ROOT}/Cargo.toml`, maxBytes: 'undefined' }]);
	});

	test('@smoke the header asks the file manager to reveal the open file', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		// The path toolbar lives in the expanded view — the pane's own strip
		// carries the tabs and two controls, and nothing else fits at 400px.
		const modal = await expandViewer(page);
		// Matched by prefix: the label carries the platform's own name for the
		// file manager, so it reads "Reveal in Finder" on macOS.
		await modal.getByRole('button', { name: /^Reveal in / }).click();

		// The absolute path, verbatim, is the renderer's whole share of this.
		// What a desktop then does with it belongs to `services::reveal`, and
		// there is no file manager behind a browser tab to assert against.
		const asked = await page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'reveal_in_file_manager')
				.map((c) => String(c.args?.path)),
		);
		expect(asked).toEqual([`${ROOT}/Cargo.toml`]);
	});

	test('@smoke right-clicking a tab reveals the file without expanding', async ({ page }) => {
		await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		const tab = page.getByTestId('file-tab').filter({ hasText: 'Cargo.toml' });
		await tab.click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Open in default app' })).toBeVisible();
		await page.getByRole('menuitem', { name: /^Reveal in / }).click();

		const asked = await page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'reveal_in_file_manager')
				.map((c) => String(c.args?.path)),
		);
		expect(asked).toEqual([`${ROOT}/Cargo.toml`]);
		await expect(page.getByTestId('file-viewer-modal')).toHaveCount(0);

		// Copy path is the absolute path, and the tab wears the tick.
		await tab.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Copy path' }).click();
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${ROOT}/Cargo.toml`);
		await expect(page.getByTestId('tab-outcome-yes')).toBeVisible();
	});

	test('@smoke closing the last file clears the URL, and Esc outside the pane closes nothing', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'README.md' }).click();
		await expect(page.getByTestId('file-viewer')).toBeVisible();

		// `Escape` is the pane's and nowhere else's (ADR-0047): with focus back on
		// a tree row it closes nothing. This used to be asserted with focus left
		// wherever the open had put it, which was the same row — an open now lands
		// focus in the pane (ADR-0048), so the row has to be focused on purpose
		// for the question to still be the one this test is asking.
		await panel.getByRole('button', { name: 'Cargo.toml', exact: true }).focus();
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('file-viewer')).toBeVisible();

		await closeViewer(page);

		await expect(page.getByTestId('file-viewer')).toHaveCount(0);
		expect(page.url()).not.toContain('file=');
	});

	test('@smoke a reload with ?file= reopens the same file', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'README.md' }).click();
		await expect(page.getByTestId('file-viewer')).toBeVisible();

		await page.reload();

		// **And the strip knows what it is showing.** A reload restores `?file=`
		// from the URL without passing through `open()`, so the tab has to be
		// re-derived or the viewer shows a file the strip has lost (ADR-0037).
		await expect(page.getByTestId('file-tab')).toHaveText(/README\.md/);

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer).toBeVisible();
		await expect(viewer.getByText('README.md', { exact: true })).toBeVisible();
	});

	test('@smoke switching session leaves the viewer showing the same file', async ({ page }) => {
		await installMockBridge(page, fixtureFileTreeTwoSessions());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'README.md' }).click();
		await expect(page.getByTestId('file-viewer')).toBeVisible();

		await page.getByRole('button', { name: 'Expand foo' }).click();
		await page
			.getByTestId(`sidebar-sessions-${FOO_ID}`)
			.getByRole('link', { name: /Wire the settings modal/ })
			.click();
		await expect(page).toHaveURL(/sessions\/session-uuid-002/);

		// **The pane does not blank.** A `<Link>` to a session asks for a route
		// and nothing else, and without the root route's retain middleware the
		// param went with it — the strip's own persistence could not put it back,
		// because `?file=` is the live answer (F7).
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer).toBeVisible();
		await expect(viewer.getByTestId('file-tab')).toHaveText(/README\.md/);
		expect(page.url()).toContain(`file=${encodeURIComponent(`${ROOT}/README.md`)}`);
	});

	test('@smoke a session in another checkout comes back to that checkout\u2019s own file', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureFileTreeInTwoCheckouts());
		await page.goto(`/#/projects/${FOO_ID}/sessions/session-uuid-002`);
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		const panel = page.getByTestId('file-tree-panel');

		// The worktree session's own tree, and a file open in it.
		await panel.getByRole('button', { name: 'switcher.ts' }).click();
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('file-tab')).toHaveText(/switcher\.ts/);

		// Over to the session in the project's own checkout, which has read
		// nothing yet: the worktree's file is not carried in (ADR-0076). Carried,
		// it would land in this checkout's strip and outlive a close in the
		// worktree.
		const sessions = page.getByTestId(`sidebar-sessions-${FOO_ID}`);
		await page.getByRole('button', { name: 'Expand foo' }).click();
		await sessions.getByRole('link', { name: /Refactor the auth middleware/ }).click();
		await expect(page).toHaveURL(/sessions\/session-uuid-001/);
		await expect(viewer).toBeHidden();
		expect(page.url()).not.toContain('file=');

		// Read something in this checkout, and now the two strips differ.
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();
		await expect(viewer.getByTestId('file-tab')).toHaveText(/Cargo\.toml/);

		// **Back, and the pane returns to what that checkout was reading** — not
		// to the file the other one is on.
		await sessions.getByRole('link', { name: /Add the worktree switcher/ }).click();
		await expect(page).toHaveURL(/sessions\/session-uuid-002/);
		await expect(viewer.getByTestId('file-tab')).toHaveText(/switcher\.ts/);
		expect(page.url()).toContain(`file=${encodeURIComponent(SWITCHER)}`);

		// **And the re-seed does not take focus** (ADR-0048). Nobody opened this
		// file — coming back to the session is what put it there — so focus stays
		// on the link that navigated rather than jumping into the pane.
		await expect(viewer).not.toBeFocused();
	});

	test('@smoke a file closed in one checkout is not left open in another', async ({ page }) => {
		// The bug ADR-0076 fixes: a file open in the main checkout rode across to a
		// session in a worktree, landed in that worktree's strip, and outlived the
		// close in the main checkout.
		await installMockBridge(page, fixtureFileTreeInTwoCheckouts());
		await page.goto(`/#/projects/${FOO_ID}/sessions/session-uuid-001`);
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		const panel = page.getByTestId('file-tree-panel');
		const viewer = page.getByTestId('file-viewer');
		const sessions = page.getByTestId(`sidebar-sessions-${FOO_ID}`);
		await page.getByRole('button', { name: 'Expand foo' }).click();

		// Open a file in the main checkout's session.
		await panel.getByRole('button', { name: 'Cargo.toml' }).dblclick();
		await expect(viewer.getByTestId('file-tab')).toHaveText(/Cargo\.toml/);

		// The worktree's session does not inherit it.
		await sessions.getByRole('link', { name: /Add the worktree switcher/ }).click();
		await expect(page).toHaveURL(/sessions\/session-uuid-002/);
		await expect(viewer).toBeHidden();

		// Back in the main checkout it is still there, and is closed there.
		await sessions.getByRole('link', { name: /Refactor the auth middleware/ }).click();
		await expect(page).toHaveURL(/sessions\/session-uuid-001/);
		await expect(viewer.getByTestId('file-tab')).toHaveText(/Cargo\.toml/);
		await viewer.getByRole('button', { name: 'Close Cargo.toml' }).click();
		await expect(viewer).toBeHidden();

		// And nowhere else has a copy.
		await sessions.getByRole('link', { name: /Add the worktree switcher/ }).click();
		await expect(page).toHaveURL(/sessions\/session-uuid-002/);
		await expect(viewer).toBeHidden();
		expect(page.url()).not.toContain('file=');
	});

	test('@smoke switching project leaves that project\u2019s own viewer, not the last one\u2019s', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureFileTreeInTwoProjects());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'README.md' }).click();
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('file-tab')).toHaveText(/README\.md/);

		// **A project that has read nothing shows nothing** (ADR-0043). `?file=`
		// rides across a navigation, and a path in `foo` is in no tree `zulu`
		// has — it would be one project's file over another project's tree.
		await page.locator('aside').first().getByText('zulu').click();
		await expect(page).toHaveURL(new RegExp(`projects/${ZULU_ID}`));
		await expect(viewer).toBeHidden();
		expect(page.url()).not.toContain('file=');

		// And it is not adopted into this project's strip either: read something
		// here, and the strip holds that alone.
		await panel.getByRole('button', { name: 'importer.ts' }).click();
		await expect(viewer.getByTestId('file-tab')).toHaveText(/importer\.ts/);
		await expect(viewer.getByTestId('file-tab')).toHaveCount(1);

		// **Back, and each project returns to its own last file.**
		await page.locator('aside').first().getByText('foo').click();
		await expect(viewer.getByTestId('file-tab')).toHaveText(/README\.md/);
		expect(page.url()).toContain(`file=${encodeURIComponent(`${ROOT}/README.md`)}`);
	});

	test('@smoke a binary file gets a card instead of an editor', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'data.bin' }).click();

		const viewer = page.getByTestId('file-viewer');
		const card = viewer.getByTestId('binary-card');
		await expect(card.getByText(/Cannot preview binary file \(20 KB\)/)).toBeVisible();
		await expect(card.getByRole('button', { name: 'Open in default app' })).toBeVisible();
		await expect(viewer.getByTestId('file-view-editor')).toHaveCount(0);
	});

	test('@smoke an image renders, with its type and pixel dimensions', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'logo.png' }).click();

		const viewer = page.getByTestId('file-viewer');
		const img = viewer.getByTestId('image-view');
		await expect(img).toBeVisible();
		// Actually decoded, not merely present: a broken data URL still renders
		// an <img> element, so assert the browser got pixels out of it.
		await expect
			.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
			.toBeGreaterThan(0);
		await expect(viewer.getByText('image/png')).toBeVisible();
		await expect(viewer.getByText('1 × 1')).toBeVisible();
		// No Monaco, and none of the text footer's line count.
		await expect(viewer.getByTestId('file-view-editor')).toHaveCount(0);

		// read_file is never called for an image — it would read the bytes only
		// to report isBinary and discard them.
		const calls = await page.evaluate(() => window.__FACTORAI_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'read_image')).toBe(true);
		expect(
			calls.some((c) => c.name === 'read_file' && String(c.args?.path).endsWith('logo.png')),
		).toBe(false);
	});

	test('@smoke an image zooms, pans while zoomed, and resets', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'logo.png' }).click();

		const viewer = page.getByTestId('file-viewer');
		const img = viewer.getByTestId('image-view');
		const stage = viewer.getByTestId('image-stage');
		const readout = viewer.getByTestId('image-zoom-readout');
		const transform = () => img.evaluate((el) => getComputedStyle(el).transform);

		await expect(readout).toHaveText('100%');
		// Fit is the resting state, so there is nothing to drag yet.
		await expect(stage).toHaveCSS('cursor', 'default');

		await viewer.getByRole('button', { name: 'Zoom in' }).click();
		await expect(readout).toHaveText('125%');
		// A matrix, not the string we wrote — proof it actually applied. Polled
		// because the transform is animated: read too early and you catch it
		// mid-transition at some value on the way to 1.25.
		await expect.poll(async () => (await transform()).startsWith('matrix(1.25')).toBe(true);
		await expect(stage).toHaveCSS('cursor', 'grab');

		// Drag to pan. The matrix's last two entries are the translation.
		const box = await stage.boundingBox();
		if (!box) throw new Error('no stage');
		const cx = box.x + box.width / 2;
		const cy = box.y + box.height / 2;
		await page.mouse.move(cx, cy);
		await page.mouse.down();
		await page.mouse.move(cx + 60, cy + 40, { steps: 5 });
		await page.mouse.up();
		await expect.poll(async () => (await transform()).endsWith('60, 40)')).toBe(true);

		// The readout resets zoom *and* the pan — a reset that left the image in
		// a corner wouldn't look like one.
		await readout.click();
		await expect(readout).toHaveText('100%');
		await expect.poll(async () => (await transform()).endsWith('0, 0)')).toBe(true);
	});

	test('@smoke copying an image puts a PNG on the clipboard', async ({ page }) => {
		// Stub the clipboard rather than granting permission and reading it back:
		// what this test owns is *what we hand over*, and the platform's own
		// clipboard is neither ours nor reliably readable in a headless run.
		await page.addInitScript(() => {
			(window as unknown as { __COPIED__: string[] }).__COPIED__ = [];
			Object.defineProperty(navigator, 'clipboard', {
				configurable: true,
				value: {
					write: async (items: ClipboardItem[]) => {
						(window as unknown as { __COPIED__: string[] }).__COPIED__.push(...items[0].types);
					},
					writeText: async () => undefined,
				},
			});
		});
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'logo.png' }).click();
		await expect(page.getByTestId('image-view')).toBeVisible();

		await page.getByRole('button', { name: 'Copy image' }).click();

		// PNG regardless of the source format: clipboards want it, and encoding
		// through a canvas is what makes a jpeg or webp behave the same.
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { __COPIED__: string[] }).__COPIED__))
			.toEqual(['image/png']);
	});

	test('@smoke an svg opens rendered and can be switched to source', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'mark.svg' }).click();

		const viewer = page.getByTestId('file-viewer');
		const svg = viewer.getByTestId('svg-view');
		await expect(svg).toBeVisible();
		// Decoded, not just present — and via a data URL, which is what keeps a
		// <script> inside someone's svg from running with our origin.
		await expect
			.poll(() => svg.evaluate((el: HTMLImageElement) => el.naturalWidth))
			.toBeGreaterThan(0);
		await expect(svg).toHaveAttribute('src', /^data:image\/svg\+xml,/);
		await expect(viewer.getByTestId('file-view-editor')).toHaveCount(0);

		// Same toggle markdown gets, because it's the same question.
		await viewer.getByRole('button', { name: 'View source' }).click();
		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();
		await expect(viewer.getByTestId('svg-view')).toHaveCount(0);
	});

	test('@smoke a file that only looks like an image falls back to the card', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'broken.png' }).click();

		// Routing is by extension, the verdict is the backend's — so a .png that
		// isn't one lands here rather than drawing a broken-image icon.
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('image-view')).toHaveCount(0);
		await expect(
			viewer.getByTestId('binary-card').getByRole('button', { name: 'Open in default app' }),
		).toBeVisible();
	});

	test('@smoke a truncated file offers Show anyway, which re-reads uncapped', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'huge.log' }).click();

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByText('truncated')).toBeVisible();
		// Size reported is the real one on disk, not the bytes we received.
		await expect(viewer.getByText('12 MB')).toBeVisible();

		await viewer.getByRole('button', { name: 'Show anyway' }).click();

		await expect(viewer.getByText('truncated')).toHaveCount(0);
		expect(await readCalls(page)).toEqual([
			{ path: `${ROOT}/huge.log`, maxBytes: 'undefined' },
			{ path: `${ROOT}/huge.log`, maxBytes: 'null' },
		]);
	});

	test('@smoke markdown opens rendered, and can be switched to source', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'README.md' }).click();

		const viewer = page.getByTestId('file-viewer');
		// Rendered by default: a real heading element and a GFM table, neither of
		// which Monaco would produce.
		const md = viewer.getByTestId('markdown-view');
		await expect(md).toBeVisible();
		await expect(md.getByRole('heading', { name: 'foo' })).toBeVisible();
		await expect(md.getByRole('table')).toBeVisible();
		await expect(viewer.getByTestId('file-view-editor')).toHaveCount(0);

		await viewer.getByRole('button', { name: 'View source' }).click();

		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();
		await expect(viewer.getByTestId('markdown-view')).toHaveCount(0);

		// And back again.
		await viewer.getByRole('button', { name: 'Preview' }).click();
		await expect(viewer.getByTestId('markdown-view')).toBeVisible();
	});

	/**
	 * Find over the **rendered** document (F7 § "Find").
	 *
	 * Not Monaco's widget: a preview is a DOM tree and not a model, so this is
	 * the app's own bar drawn as the widget's twin. The paint is a CSS Custom
	 * Highlight registration rather than `<mark>` wrappers — `react-markdown`
	 * owns this DOM and would undo the wrappers on its next render — and that
	 * registry is the one half of this no unit test can reach, so it is asserted
	 * directly.
	 */
	test('@smoke Cmd/Ctrl+F searches the rendered markdown preview', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'README.md' }).click();

		const viewer = page.getByTestId('file-viewer');
		const md = viewer.getByTestId('markdown-view');
		await expect(md).toBeVisible();
		// No editor here at all, so the key has nothing of Monaco's to reach.
		await expect(viewer.getByTestId('file-view-editor')).toHaveCount(0);
		// **Wait for the diagram before searching**, and take it by `.first()` for
		// the reason the fence test below spells out: the document is still being
		// built while mermaid's chunk loads, so a match list taken before it lands
		// is taken against a different document.
		await expect(md.getByTestId('mermaid-diagram').first().locator('svg')).toBeVisible({
			timeout: 15_000,
		});

		await viewer.getByTestId('file-tab').click();
		await page.keyboard.press('ControlOrMeta+f');

		await expect(viewer.getByTestId('preview-find')).toBeVisible();
		await page.keyboard.type('project');
		await expect(viewer.getByTestId('preview-find-count')).toHaveText('1 of 1');

		const painted = () =>
			page.evaluate(() => CSS.highlights.get('factorai-find-current')?.size ?? 0);
		expect(await painted()).toBe(1);

		// Appends, so the query becomes one nothing matches.
		await page.keyboard.type('zzz');
		await expect(viewer.getByTestId('preview-find-count')).toHaveText('No results');
		expect(await painted()).toBe(0);

		// Escape closes the bar, and the paint goes with it — a highlight outlives
		// the component that registered it.
		await page.keyboard.press('Escape');
		await expect(viewer.getByTestId('preview-find')).toHaveCount(0);
		expect(await painted()).toBe(0);
		// The bar and not the file: the pane's own Escape is gated on the bar
		// being open, and this bar does not stop the key on its way up (ADR-0047).
		await expect(viewer.getByTestId('markdown-view')).toBeVisible();
	});

	test('@smoke reopening a file re-reads it, so an agent edit shows', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'README.md' }).click();
		const viewer = page.getByTestId('file-viewer');
		await expect(
			viewer.getByTestId('markdown-view').getByRole('heading', { name: 'foo' }),
		).toBeVisible();

		await closeViewer(page);
		await expect(page.getByTestId('file-viewer')).toHaveCount(0);

		// The agent edits the file while the viewer is closed. Nothing tells the
		// renderer — there is no watcher on the viewer's path — so the reopen is
		// the only thing that can notice.
		// A fresh object, not a mutated one: `read_file` returns a new
		// `FileContents` per call, and mutating the fixture's in place would put the
		// new bytes into the *cache entry* as well — the test would then pass
		// against a viewer that never re-read anything.
		await page.evaluate((path) => {
			const files = window.__FACTORAI_TEST__?.files;
			const file = files?.[path];
			if (files && file) files[path] = { ...file, contents: '# rewritten\n\nby the agent.\n' };
		}, `${ROOT}/README.md`);

		await panel.getByRole('button', { name: 'README.md' }).click();

		const md = page.getByTestId('file-viewer').getByTestId('markdown-view');
		await expect(md.getByRole('heading', { name: 'rewritten' })).toBeVisible();
		// And it got there by reading again, not from a cache that happened to
		// expire: two reads of the document, one per open. Filtered by path
		// because the rendered page reads its inline SVG through read_file too.
		const reads = (await readCalls(page)).filter((c) => c.path === `${ROOT}/README.md`);
		expect(reads).toEqual([
			{ path: `${ROOT}/README.md`, maxBytes: 'undefined' },
			{ path: `${ROOT}/README.md`, maxBytes: 'undefined' },
		]);
	});

	test('@smoke an edit lands in the open file without reopening it', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'README.md' }).click();
		const md = page.getByTestId('file-viewer').getByTestId('markdown-view');
		await expect(md.getByRole('heading', { name: 'foo' })).toBeVisible();

		// The agent edits the file the reader is looking at, and Rust's watch on
		// it fires. Nothing is closed and nothing is clicked.
		await page.evaluate((path) => {
			const files = window.__FACTORAI_TEST__?.files;
			const file = files?.[path];
			if (files && file) files[path] = { ...file, contents: '# live\n\nedited while open.\n' };
			window.__FACTORAI_EMIT__?.('file:changed', { path });
		}, `${ROOT}/README.md`);

		await expect(md.getByRole('heading', { name: 'live' })).toBeVisible();
	});

	test('@smoke an edit lands in the editor, not only in the footer', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		// A source file, so the text is Monaco's rather than the markdown
		// preview's: the preview reads the query, and the editor is created from
		// the buffer — two paths, and only one of them had coverage.
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();
		const editor = page.getByTestId('file-viewer').getByTestId('file-view-editor');
		await expect(editor.locator('.view-lines')).toContainText('name = "foo"');

		await page.evaluate((path) => {
			const files = window.__FACTORAI_TEST__?.files;
			const file = files?.[path];
			if (files && file) files[path] = { ...file, contents: '[package]\nname = "rewritten"\n' };
			window.__FACTORAI_EMIT__?.('file:changed', { path });
		}, `${ROOT}/Cargo.toml`);

		await expect(editor.locator('.view-lines')).toContainText('name = "rewritten"');
		await expect(editor.locator('.view-lines')).not.toContainText('name = "foo"');
		// Clean, because what is on screen is what is on disk.
		await expect(page.getByTestId('file-viewer').getByTestId('viewer-save')).toBeDisabled();
	});

	test('@smoke an event for another file leaves the open one alone', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'README.md' }).click();
		const md = page.getByTestId('file-viewer').getByTestId('markdown-view');
		await expect(md.getByRole('heading', { name: 'foo' })).toBeVisible();

		// A stale notification — the watch fired for a file the reader has since
		// moved off. It invalidates that path's cache entry, not this one's.
		await page.evaluate((root) => {
			const files = window.__FACTORAI_TEST__?.files;
			const open = `${root}/README.md`;
			const file = files?.[open];
			if (files && file) files[open] = { ...file, contents: '# should not appear\n' };
			window.__FACTORAI_EMIT__?.('file:changed', { path: `${root}/docs/guide.md` });
		}, ROOT);

		await expect(md.getByRole('heading', { name: 'foo' })).toBeVisible();
		await expect(md.getByRole('heading', { name: 'should not appear' })).toHaveCount(0);
	});

	test('@smoke the viewer watches the file it opens and releases it on close', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'README.md' }).click();
		await expect(page.getByTestId('file-viewer')).toBeVisible();
		await expect
			.poll(() => watchCalls(page))
			.toEqual([{ name: 'watch_file', path: `${ROOT}/README.md` }]);

		// Switching files moves the watch, and the file being left is released
		// *first* — React runs the old effect's cleanup before the new effect, which
		// is what makes a path-scoped `unwatch_file` safe. Through the document's
		// own link rather than the tree, because that is the path a relative
		// markdown link takes and it has to move the watch too.
		await page.getByTestId('file-viewer').getByRole('link', { name: 'the guide' }).click();
		await expect
			.poll(() => watchCalls(page))
			.toEqual([
				{ name: 'watch_file', path: `${ROOT}/README.md` },
				{ name: 'unwatch_file', path: `${ROOT}/README.md` },
				{ name: 'watch_file', path: `${ROOT}/docs/guide.md` },
			]);

		// Closing the file being watched moves the watch to the tab underneath —
		// the strip is what the viewer is showing now, so a close is a switch
		// until the last one goes (ADR-0037).
		await closeViewer(page);
		await expect(page.getByTestId('file-viewer')).toBeVisible();
		// And closing the last one leaves nothing watching.
		await closeViewer(page);
		await expect(page.getByTestId('file-viewer')).toHaveCount(0);
		await expect
			.poll(() => watchCalls(page))
			.toEqual([
				{ name: 'watch_file', path: `${ROOT}/README.md` },
				{ name: 'unwatch_file', path: `${ROOT}/README.md` },
				{ name: 'watch_file', path: `${ROOT}/docs/guide.md` },
				// The first close went back to the tab underneath, so the watch
				// followed it there before the last close released everything.
				{ name: 'unwatch_file', path: `${ROOT}/docs/guide.md` },
				{ name: 'watch_file', path: `${ROOT}/README.md` },
				{ name: 'unwatch_file', path: `${ROOT}/README.md` },
			]);
	});

	test('@smoke frontmatter is laid out as fields, and collapses', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'README.md' }).click();

		const md = page.getByTestId('file-viewer').getByTestId('markdown-view');
		const frontmatter = md.getByTestId('frontmatter');
		// Open, because the preference ships that way.
		await expect(frontmatter).toHaveAttribute('data-state', 'open');
		// Fields in document order, the nested map's own key included — not the
		// one run-together paragraph remark used to make of the block.
		await expect(frontmatter.locator('dt')).toHaveText([
			'title',
			'reviewers',
			'notion_source',
			'links',
			'issue',
		]);
		await expect(frontmatter.getByText('Noé Pion')).toBeVisible();
		// A URL field is a link handed to the OS, like a link in the prose.
		await expect(
			frontmatter.getByRole('link', { name: 'https://example.com/ENG-3150' }),
		).toBeVisible();
		// And the YAML is gone from the document itself.
		await expect(md.locator('p', { hasText: 'title: foo' })).toHaveCount(0);

		await frontmatter.getByTestId('frontmatter-toggle').click();

		await expect(frontmatter).toHaveAttribute('data-state', 'collapsed');
		await expect(frontmatter.locator('dt')).toHaveCount(0);
		// What is behind the chevron, only while it is shut.
		await expect(frontmatter).toContainText('4 fields');
	});

	test('@smoke a mermaid fence renders as a diagram, and a broken one keeps its source', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'README.md' }).click();

		const md = page.getByTestId('file-viewer').getByTestId('markdown-view');
		// An `<svg>` that mermaid laid out, with the node label in it — not the
		// fence's text sitting in a code block. Mermaid loads lazily, so this is
		// the one place in the suite that waits for a chunk.
		//
		// **`.first()`, because this document has two fences.** Until mermaid
		// lands they are two `mermaid-diagram` nodes — the broken one only becomes
		// `mermaid-error` once mermaid has rejected it — so a bare locator is
		// ambiguous for as long as the chunk is in flight, and a slow load
		// reported itself as a strict-mode violation rather than as the wait it
		// is. The valid fence is first in the document either way.
		const diagram = md.getByTestId('mermaid-diagram').first();
		await expect(diagram.locator('svg')).toBeVisible({ timeout: 15_000 });
		await expect(diagram).toContainText('Terminal');

		// The fence mermaid rejects reports it and keeps the source, rather than
		// leaving a gap or replacing the page with mermaid's bomb glyph.
		const failed = md.getByTestId('mermaid-error');
		await expect(failed).toBeVisible();
		await expect(failed).toContainText('nothing mermaid knows how to draw');

		// And a fence in any other language is still a code block.
		await expect(md.locator('pre code.language-ts')).toHaveText('const answer = 42;\n');
	});

	test('@smoke markdown images resolve against the file they are in', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'README.md' }).click();

		const md = page.getByTestId('file-viewer').getByTestId('markdown-view');
		// A relative src cannot load as a URL — the webview has no filesystem
		// origin — so neither of these paints unless the path was resolved and the
		// bytes read through a command.
		const logo = md.getByAltText('the logo');
		await expect(logo).toHaveAttribute('src', /^data:image\/png;base64,/);
		// Decoded, not merely present — same reason as the image view above.
		await expect
			.poll(() => logo.evaluate((el: HTMLImageElement) => el.naturalWidth))
			.toBeGreaterThan(0);
		// SVG is text, so it comes back through read_file rather than read_image.
		const mark = md.getByAltText('the mark');
		await expect(mark).toHaveAttribute('src', /^data:image\/svg\+xml,/);
		await expect
			.poll(() => mark.evaluate((el: HTMLImageElement) => el.naturalWidth))
			.toBeGreaterThan(0);
		// And a file that isn't there leaves the alt text behind, not a gap.
		await expect(md.getByTestId('markdown-image-missing')).toHaveText('a gap');
	});

	test('@smoke a relative markdown link opens that file in the viewer', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'README.md' }).click();

		const viewer = page.getByTestId('file-viewer');
		await viewer.getByRole('link', { name: 'the guide' }).click();

		// docs/guide.md resolved against the README's directory. Scoped to the
		// rendered body — the modal title says "guide.md", which also matches.
		await expect(
			viewer.getByTestId('markdown-view').getByRole('heading', { name: 'Guide' }),
		).toBeVisible();
		expect(page.url()).toContain(encodeURIComponent(`${ROOT}/docs/guide.md`));
	});

	test('@smoke the expanded header controls sit on one row with the close button', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		const viewer = await expandViewer(page);
		const names = ['Copy path', 'Open in default app', 'Close viewer'];
		const boxes = [];
		for (const name of names) {
			const box = await viewer.getByRole('button', { name }).boundingBox();
			expect(box, `${name} should be rendered`).not.toBeNull();
			boxes.push(box as { y: number; height: number });
		}

		// Same vertical centre, within a pixel — the built-in absolutely
		// positioned close button used to sit off this row.
		const centres = boxes.map((b) => b.y + b.height / 2);
		for (const c of centres) {
			expect(Math.abs(c - centres[0])).toBeLessThanOrEqual(1);
		}

		// Closing the expanded view puts the file back in the pane rather than
		// closing it: expanding is a way of looking, not a second open (ADR-0037).
		await viewer.getByRole('button', { name: 'Close viewer' }).click();
		await expect(page.getByTestId('file-viewer-modal')).toHaveCount(0);
		await expect(page.getByTestId('file-viewer')).toBeVisible();
		expect(page.url()).toContain(encodeURIComponent(`${ROOT}/Cargo.toml`));
	});

	test('@smoke a file that vanished since the tree listed it explains itself', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		// main.py is in the listing but absent from `files`, so read_file rejects.
		await panel.getByRole('button', { name: 'main.py' }).click();

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByText(/File not found/i)).toBeVisible();
		await expect(viewer.getByText(/tree may be out of date/i)).toBeVisible();
	});

	/**
	 * JSON is the one common language `basic-languages` does not register, so
	 * before this it resolved to `plaintext` and the footer said `Plain Text` —
	 * a whole file type silently unhighlighted. `components/viewer/monaco.ts`
	 * registers it by hand; this is the guard that it stays registered, and that
	 * the two dialect extensions we add on top of Monaco's list keep working.
	 */
	test('@smoke a .jsonc file is recognised as JSON, not plain text', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'knip.jsonc' }).click();

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();
		// The footer is one string now, so the language is matched inside it
		// rather than as a span of its own.
		await expect(viewer).toContainText(/JSON · /);
		await expect(viewer.getByText('Plain Text')).toHaveCount(0);
	});

	/**
	 * Find (F7). Two halves of this are ours and both are here.
	 *
	 * **The forward**, because Monaco's own `Cmd/Ctrl+F` fires only when the
	 * editor has focus, and the tab strip is the other place a reader's focus
	 * sits in this pane. **The count**, because a find widget that opens and
	 * does not search is the state this feature spent a year in: `editor.api`
	 * registers no editor contributions, so the key did nothing at all while
	 * both F7 and ADR-0007 said it worked.
	 */
	test('@smoke Cmd/Ctrl+F opens find from the tab strip and searches the file', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		// Through the tree rather than by URL: this needs a tab to put focus on,
		// and a tab needs a checkout — `?file=` on its own has none.
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();

		// Focus on the tab, not in the file: this is the keystroke Monaco never
		// sees, and the one the pane has to forward.
		await viewer.getByTestId('file-tab').click();
		await page.keyboard.press('ControlOrMeta+f');

		const find = viewer.locator('.find-widget.visible');
		await expect(find).toBeVisible();

		// Three `o`s in `[package] / name = "foo" / version = "0.1.0"`.
		await page.keyboard.type('o');
		await expect(find.locator('.matchesCount')).toHaveText('1 of 3');

		// Enter steps, which is Monaco's keymap rather than ours — and the
		// cheapest proof the widget is bound to a model and not just drawn.
		await page.keyboard.press('Enter');
		await expect(find.locator('.matchesCount')).toHaveText('2 of 3');

		// Escape is the widget's, and the file stays open. The pane's own Escape
		// (ADR-0047) is behind every meaning Monaco has for the key: the widget
		// here, and then the selection this search left behind — Monaco stops what
		// it handles, so the pane hears the key only once the editor is done with
		// it.
		await page.keyboard.press('Escape');
		await expect(viewer.locator('.find-widget.visible')).toHaveCount(0);
		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();

		await page.keyboard.press('Escape');
		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();

		// Third time, with nothing of Monaco's left to cancel.
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('file-viewer')).toHaveCount(0);
	});

	/**
	 * The `Escape` order in the expanded view.
	 *
	 * Radix listens on the document in the **capture** phase, so it beats
	 * Monaco's editor-level handler to the key. Ungated, one keystroke took away
	 * the widget and the expanded view together; gated, the first closes find and
	 * the second closes the modal.
	 */
	test('@smoke in the expanded view Escape closes find before it closes the modal', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		const file = encodeURIComponent(`${ROOT}/src/deep.ts`);
		await page.goto(`/#/?file=${file}`);
		await expect(page.getByTestId('file-view-editor').first()).toBeVisible();

		const modal = await expandViewer(page);
		await expect(modal.getByTestId('file-view-editor')).toBeVisible();

		await page.keyboard.press('ControlOrMeta+f');
		const find = modal.locator('.find-widget.visible');
		await expect(find).toBeVisible();

		await page.keyboard.press('Escape');
		await expect(modal.locator('.find-widget.visible')).toHaveCount(0);
		await expect(modal).toBeVisible();

		await page.keyboard.press('Escape');
		await expect(page.getByTestId('file-viewer-modal')).toHaveCount(0);
		// Closing the expand puts the file back in the pane rather than closing
		// it (ADR-0037).
		await expect(page.getByTestId('file-viewer')).toBeVisible();
	});

	/**
	 * `&line=` (F19). The terminal's link provider can't be driven from this lane
	 * — there is no PTY in browser-only mode — but the contract it depends on is
	 * a URL param on the root route, and that is reachable by typing one. Which
	 * is also the point of holding viewer state in the URL.
	 */
	test('@smoke ?line= opens the file scrolled to that line', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		const file = encodeURIComponent(`${ROOT}/src/deep.ts`);
		await page.goto(`/#/?file=${file}&line=300`);

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();

		// Monaco renders only what is on screen, so the line being in the DOM at
		// all is the assertion: it was scrolled to, not merely opened.
		await expect(viewer.getByText('const line300 = 300;')).toBeVisible();
		await expect(viewer.getByText('const line1 = 1;', { exact: true })).toHaveCount(0);
	});

	test('@smoke a line past the end of the file lands at the end, not nowhere', async ({ page }) => {
		// The number came off output the agent printed, and the file may have
		// shrunk since. Stale `deep.ts:9000` should show the end of the file
		// rather than throwing Monaco at a line that isn't there.
		await installMockBridge(page, fixtureWithFileTree());
		const file = encodeURIComponent(`${ROOT}/src/deep.ts`);
		await page.goto(`/#/?file=${file}&line=9000`);

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();
		await expect(viewer.getByText('const line400 = 400;')).toBeVisible();
	});

	test('@smoke a nonsense line is ignored rather than obeyed', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		const file = encodeURIComponent(`${ROOT}/src/deep.ts`);
		await page.goto(`/#/?file=${file}&line=-4`);

		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('file-view-editor')).toBeVisible();
		await expect(viewer.getByText('const line1 = 1;', { exact: true })).toBeVisible();
	});

	/**
	 * Handing the open file to the agent (F20).
	 *
	 * The control lives in the footer because that is the only place that knows
	 * the selection, and its label names the range — a control that sends more
	 * than you highlighted is worse than one you press twice.
	 */
	test('@smoke offers the whole file when nothing is selected', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		// Through a session, so there is an agent to send to.
		await page.locator('aside').first().getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		await page.goto(`${page.url().split('?')[0]}?file=${encodeURIComponent(`${ROOT}/Cargo.toml`)}`);

		const button = page.getByTestId('viewer-add-to-claude');
		await expect(button).toHaveText('Add file to agent context');

		// **The label goes before the row does.** This is the longest string in
		// the footer, and the footer is a `@container` in a column the user can
		// drag to 400px — where every label spelled out needed ~570px and the
		// spans wrapped instead (ADR-0037). The control stays and keeps its
		// `title`; only the label drops.
		//
		// Asserted on the label's own visibility, not on the button's text:
		// `toHaveText` reads `textContent`, which happily returns a string from a
		// `display: none` child and would pass either way.
		const label = button.locator('span');
		await expect(label).toBeHidden();
		await expect(button).toBeVisible();
		await expect(page.getByTestId('file-viewer')).toContainText('· 3 lines');

		// Wide enough for it, and it is back. 1600 leaves the viewer column room
		// to be dragged past the 36rem the label needs.
		await page.setViewportSize({ width: 1600, height: 900 });
		await page
			.getByRole('separator', { name: 'Resize file viewer' })
			.dragTo(page.getByTestId('sidebar'));
		await expect(label).toBeVisible();

		// **Bottom right, past the metadata.** Everything to the left of the
		// spacer describes the file; this is the one control in the row that
		// *does* something. Asserted on geometry rather than on the DOM order,
		// because the thing that would break it is a stray second `flex-1`
		// leaving the button stranded mid-row — which reads fine in the markup.
		const meta = page.getByTestId('file-viewer').getByText('· 3 lines');
		const [buttonBox, metaBox] = await Promise.all([button.boundingBox(), meta.boundingBox()]);
		expect(buttonBox && metaBox).toBeTruthy();
		if (!buttonBox || !metaBox) throw new Error('both are visible');
		expect(buttonBox.x).toBeGreaterThan(metaBox.x + metaBox.width);

		await button.click();
		const calls = await page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'ide_mention')
				.map((c) => c.args?.mentions),
		);
		expect(calls).toEqual([[{ path: `${ROOT}/Cargo.toml` }]]);
	});

	test('@smoke there is nothing to send to outside a session', async ({ page }) => {
		// Absent rather than disabled: in a row of metadata a greyed control
		// reads as broken rather than unavailable.
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		await expect(page.getByTestId('file-viewer')).toBeVisible();
		await expect(page.getByTestId('viewer-add-to-claude')).toHaveCount(0);
	});

	test('@smoke a single click previews, a double click pins, so browsing leaves one tab', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		await panel.getByRole('button', { name: 'Cargo.toml' }).click();
		const tabs = page.getByTestId('file-tab');
		await expect(tabs).toHaveCount(1);
		await expect(tabs.first()).toHaveAttribute('data-preview', 'true');

		// A second single click replaces the preview rather than growing the
		// strip — the whole point of the preview tab (ADR-0037).
		await panel.getByRole('button', { name: 'README.md' }).click();
		await expect(tabs).toHaveCount(1);
		await expect(tabs.first()).toHaveText(/README\.md/);

		// A double-click pins it, so the next single click lands beside it.
		await panel.getByRole('button', { name: 'README.md' }).dblclick();
		await expect(tabs.first()).toHaveAttribute('data-preview', 'false');
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();
		await expect(tabs).toHaveCount(2);

		// And a tab switches the viewer back without going through the tree.
		await tabs.first().click();
		expect(page.url()).toContain(encodeURIComponent(`${ROOT}/README.md`));
	});

	test('@smoke a shell too narrow for four columns moves the viewer under the tree', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'README.md' }).click();

		// Wide: the viewer has a column of its own, between the session and the
		// tree.
		await expect(page.getByTestId('viewer-column')).toBeVisible();
		await expect(page.getByTestId('viewer-split')).toHaveCount(0);

		// Narrow: the same pane, split under the tree inside the panel. Nothing
		// closes, and the file stays open.
		await page.setViewportSize({ width: 1180, height: 900 });
		await expect(page.getByTestId('viewer-split')).toBeVisible();
		await expect(page.getByTestId('viewer-column')).toHaveCount(0);
		await expect(page.getByTestId('file-viewer').getByTestId('markdown-view')).toBeVisible();

		// And back, once the shell is a dead band clear of the threshold again.
		await page.setViewportSize({ width: 1440, height: 900 });
		await expect(page.getByTestId('viewer-column')).toBeVisible();
	});

	// ---- editing (F26) -------------------------------------------------------

	/**
	 * Type `text` into the open editor, at wherever the click put the caret.
	 *
	 * **At the caret, not over a selection**, and that is a constraint of the
	 * harness rather than a choice: this Monaco drives input through the
	 * EditContext API where the browser has it — the only `textarea` it renders
	 * is a readonly, aria-hidden IME shim — and a CDP `insertText` there inserts
	 * rather than replacing what a `Cmd/Ctrl+A` selected. So these specs assert
	 * that the buffer reached disk, not that it equals some exact document.
	 *
	 * Waiting for Monaco's own `focused` class is load-bearing: clicking the
	 * container and typing straight away raced the editor's own mount.
	 */
	async function typeInEditor(page: Page, text: string) {
		const host = page.getByTestId('file-view-editor');
		await host.click();
		await expect(host.locator('.monaco-editor').first()).toHaveClass(/(^|\s)focused(\s|$)/);
		await page.keyboard.insertText(text);
	}

	/** What `write_file` was asked to write, in order. */
	function writeCalls(page: Page) {
		return page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'write_file')
				.map((c) => ({ path: String(c.args?.path), contents: String(c.args?.contents) })),
		);
	}

	test('@smoke typing enables Save, and Save writes the file', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		const viewer = page.getByTestId('file-viewer');
		// Save is the dirty indicator, so it starts disabled: there is nothing to
		// write and no second dot saying so.
		await expect(viewer.getByTestId('viewer-save')).toBeDisabled();

		await typeInEditor(page, 'edited-by-a-human');
		await expect(viewer.getByTestId('viewer-save')).toBeEnabled();

		await viewer.getByTestId('viewer-save').click();

		// One write, of the buffer: what the reader typed, on top of what was
		// already in the file. Nothing normalised, nothing dropped.
		const writes = await writeCalls(page);
		expect(writes).toHaveLength(1);
		expect(writes[0].path).toBe(`${ROOT}/Cargo.toml`);
		expect(writes[0].contents).toContain('edited-by-a-human');
		expect(writes[0].contents).toContain('[package]');
		// Clean again — and no error in the footer.
		await expect(viewer.getByTestId('viewer-save')).toBeDisabled();
		await expect(viewer.getByTestId('viewer-save-error')).toHaveCount(0);
	});

	/**
	 * **Monaco's keybindings cannot be driven from here**, so `Cmd/Ctrl+S` has no
	 * smoke coverage, and undo is asked of the model where a test needs it.
	 *
	 * `Cmd/Ctrl+A` and `Cmd/Ctrl+Z` pressed through CDP never reach the editor —
	 * on macOS Chromium they are browser-level shortcuts, and what the page sees
	 * is a select-all or an undo the browser has already handled against the
	 * contenteditable. It is a limitation of the harness rather than of the
	 * feature.
	 */
	test('@smoke going clean drops the draft, so the tab comes back unedited', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).dblclick();

		await typeInEditor(page, 'gone the moment this is dropped');
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('viewer-save')).toBeEnabled();

		// Something else writes the file, and the reader takes their version.
		await page.evaluate((path) => {
			const files = window.__FACTORAI_TEST__?.files;
			const file = files?.[path];
			if (files && file) files[path] = { ...file, contents: 'theirs\n' };
			window.__FACTORAI_EMIT__?.('file:changed', { path });
		}, `${ROOT}/Cargo.toml`);
		await viewer.getByTestId('viewer-conflict-reload').click();
		await expect(viewer.getByTestId('viewer-save')).toBeDisabled();

		// And the draft went with it: leaving the tab and coming back finds a file
		// with nothing unsaved, rather than one still marked from an edit that no
		// longer exists.
		await panel.getByRole('button', { name: 'knip.jsonc' }).dblclick();
		await page.getByTestId('file-tab').filter({ hasText: 'Cargo.toml' }).click();

		await expect(page.getByTestId('file-viewer').getByTestId('viewer-save')).toBeDisabled();
		expect(await writeCalls(page)).toEqual([]);
	});

	test('@smoke an agent writing the file under a dirty buffer banners instead of clobbering', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		await typeInEditor(page, 'mine-and-unsaved');
		const viewer = page.getByTestId('file-viewer');

		// The agent writes it, and Rust's watch fires. With a clean buffer this
		// re-reads silently (the test above); with a dirty one it must not.
		await page.evaluate((path) => {
			const files = window.__FACTORAI_TEST__?.files;
			const file = files?.[path];
			if (files && file) files[path] = { ...file, contents: 'theirs\n' };
			window.__FACTORAI_EMIT__?.('file:changed', { path });
		}, `${ROOT}/Cargo.toml`);

		await expect(viewer.getByTestId('viewer-conflict')).toBeVisible();
		// Still dirty, still mine: the re-read was not applied over the edit.
		await expect(viewer.getByTestId('viewer-save')).toBeEnabled();

		// **Save is now Overwrite, and it asks.** Writing over a change nobody has
		// read is a different act from saving.
		await viewer.getByTestId('viewer-save').click();
		await expect(page.getByTestId('viewer-edit-confirm')).toBeVisible();
		await page.getByTestId('viewer-edit-confirm-ok').click();

		// Mine reached disk, and theirs did not leak into the buffer on the way.
		const writes = await writeCalls(page);
		expect(writes).toHaveLength(1);
		expect(writes[0].contents).toContain('mine-and-unsaved');
		expect(writes[0].contents).not.toContain('theirs');
		await expect(viewer.getByTestId('viewer-conflict')).toHaveCount(0);
	});

	test('@smoke Reload takes their version and drops the buffer', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).click();

		await typeInEditor(page, 'mine-and-unsaved');
		await page.evaluate((path) => {
			const files = window.__FACTORAI_TEST__?.files;
			const file = files?.[path];
			if (files && file) files[path] = { ...file, contents: 'theirs\n' };
			window.__FACTORAI_EMIT__?.('file:changed', { path });
		}, `${ROOT}/Cargo.toml`);

		const viewer = page.getByTestId('file-viewer');
		await viewer.getByTestId('viewer-conflict-reload').click();

		await expect(viewer.getByTestId('viewer-conflict')).toHaveCount(0);
		await expect(viewer.getByTestId('viewer-save')).toBeDisabled();
		// Theirs is what the editor shows, not merely what the footer says: a
		// Reload that left the buffer on screen would be a clean buffer that
		// disagrees with disk, which is the one state F26 rules out.
		await expect(viewer.getByTestId('file-view-editor').locator('.view-lines')).toContainText(
			'theirs',
		);
		await expect(viewer.getByTestId('file-view-editor').locator('.view-lines')).not.toContainText(
			'mine-and-unsaved',
		);
		expect(await writeCalls(page)).toEqual([]);
	});

	test('@smoke a plan is read-only, and says which kind of read-only', async ({ page }) => {
		const fx = fixtureWithFileTree();
		// A plan, reachable from the tree. Its own entries rather than the shared
		// fixture's, so nothing else has to grow a `.claude` directory.
		const claude = `${ROOT}/.claude`;
		const plans = `${claude}/plans`;
		fx.dirListings = {
			...fx.dirListings,
			[claude]: {
				entries: [
					{
						name: 'plans',
						path: plans,
						isDir: true,
						isSymlink: false,
						symlinkOutsideRoot: false,
						size: 0,
						modifiedAt: null,
						ignored: false,
					},
				],
				total: 1,
				truncated: false,
			},
			[plans]: {
				entries: [
					{
						name: 'refactor.md',
						path: `${plans}/refactor.md`,
						isDir: false,
						isSymlink: false,
						symlinkOutsideRoot: false,
						size: 12,
						modifiedAt: null,
						ignored: false,
					},
				],
				total: 1,
				truncated: false,
			},
		};
		fx.files = {
			...fx.files,
			[`${plans}/refactor.md`]: {
				path: `${plans}/refactor.md`,
				contents: '# The plan\n',
				size: 11,
				isBinary: false,
				truncated: false,
				lineCount: 1,
				lossy: false,
				sopsEncrypted: false,
			},
		};
		fx.dirListings[ROOT] = {
			...fx.dirListings[ROOT],
			entries: [
				{
					name: '.claude',
					path: claude,
					isDir: true,
					isSymlink: false,
					symlinkOutsideRoot: false,
					size: 0,
					modifiedAt: null,
					ignored: false,
				},
				...fx.dirListings[ROOT].entries,
			],
			total: fx.dirListings[ROOT].total + 1,
		};

		await installMockBridge(page, fx);
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: '.claude' }).click();
		await panel.getByRole('button', { name: 'plans' }).click();
		await panel.getByRole('button', { name: 'refactor.md' }).click();

		const viewer = page.getByTestId('file-viewer');
		// Rendered markdown, and the footer says why it cannot be saved.
		await expect(viewer.getByTestId('viewer-read-only')).toHaveText('plan — read-only');
		await expect(viewer.getByTestId('viewer-save')).toHaveCount(0);
	});

	test('@smoke a truncated file cannot be edited until it is read whole', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'huge.log' }).click();

		const viewer = page.getByTestId('file-viewer');
		// A prefix, so saving it would delete everything past the cap.
		await expect(viewer.getByTestId('viewer-read-only')).toHaveText('truncated — read-only');
		await expect(viewer.getByTestId('viewer-save')).toHaveCount(0);

		await viewer.getByRole('button', { name: 'Show anyway' }).click();

		await expect(viewer.getByTestId('viewer-read-only')).toHaveCount(0);
		await expect(viewer.getByTestId('viewer-save')).toBeVisible();
	});

	test('@smoke Preview renders the unsaved buffer, not what is on disk', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'README.md' }).click();

		const viewer = page.getByTestId('file-viewer');
		await viewer.getByRole('button', { name: 'View source' }).click();

		// Inserted at the caret rather than replacing the document: what is under
		// test is which *source* the preview renders, and a word is enough to
		// answer that. Where in the file it lands is Monaco's business.
		const host = page.getByTestId('file-view-editor');
		await host.click();
		await expect(host.locator('.monaco-editor').first()).toHaveClass(/(^|\s)focused(\s|$)/);
		await page.keyboard.insertText('typed-but-not-saved');

		await viewer.getByRole('button', { name: 'Preview' }).click();

		// The point of editing CLAUDE.md in here: type, toggle, see it.
		await expect(viewer.getByTestId('markdown-view')).toContainText('typed-but-not-saved');
		expect(await writeCalls(page)).toEqual([]);
	});

	test('@smoke a dirty buffer survives switching tabs', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).dblclick();
		await typeInEditor(page, 'still here');

		await panel.getByRole('button', { name: 'knip.jsonc' }).dblclick();
		await expect(page.getByTestId('file-tab')).toHaveCount(2);

		// Back to the first tab. The strip switches which file the one viewer is
		// pointed at, so without somewhere to keep the buffer this click is where
		// the edit would have vanished.
		await page.getByTestId('file-tab').filter({ hasText: 'Cargo.toml' }).click();
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('viewer-save')).toBeEnabled();

		// The text and not only the mark: the edit is on screen, and it is what a
		// save writes with no key pressed since.
		await expect(viewer.getByTestId('file-view-editor')).toContainText('still here');
		await viewer.getByTestId('viewer-save').click();
		await expect(viewer.getByTestId('viewer-save')).toBeDisabled();
		expect((await writeCalls(page))[0].contents).toContain('still here');
	});

	test('@smoke a file the agent wrote while its tab was away is still a conflict', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).dblclick();
		await typeInEditor(page, 'mine-and-unsaved');
		await page.evaluate((path) => {
			const files = window.__FACTORAI_TEST__?.files;
			const file = files?.[path];
			if (files && file) files[path] = { ...file, contents: 'theirs\n' };
			window.__FACTORAI_EMIT__?.('file:changed', { path });
		}, `${ROOT}/Cargo.toml`);
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer.getByTestId('viewer-conflict')).toBeVisible();

		await panel.getByRole('button', { name: 'knip.jsonc' }).dblclick();
		await page.getByTestId('file-tab').filter({ hasText: 'Cargo.toml' }).click();

		// Their version is not what my edit was typed against, whichever tab was in
		// front when they wrote it: the banner is back, and Save asks.
		await expect(viewer.getByTestId('viewer-conflict')).toBeVisible();
		await expect(viewer.getByTestId('file-view-editor')).toContainText('mine-and-unsaved');
		await viewer.getByTestId('viewer-save').click();
		await expect(page.getByTestId('viewer-edit-confirm')).toBeVisible();
		expect(await writeCalls(page)).toEqual([]);
	});

	test('@smoke undoing back to the edits of an earlier visit keeps them', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'Cargo.toml' }).dblclick();
		await typeInEditor(page, 'still here');
		await panel.getByRole('button', { name: 'knip.jsonc' }).dblclick();
		await page.getByTestId('file-tab').filter({ hasText: 'Cargo.toml' }).click();

		const viewer = page.getByTestId('file-viewer');
		await typeInEditor(page, 'and more');
		await expect(viewer.getByTestId('file-view-editor')).toContainText('and more');
		// Asked of the model, since the key never reaches Monaco from here (above).
		await page.evaluate(async (module) => {
			const { monaco } = await import(module);
			monaco.editor.getEditors()[0].getModel().undo();
		}, '/src/components/viewer/monaco.ts');

		await expect(viewer.getByTestId('file-view-editor')).not.toContainText('and more');
		await expect(viewer.getByTestId('viewer-save')).toBeEnabled();
		await viewer.getByTestId('viewer-save').click();
		await expect(viewer.getByTestId('viewer-save')).toBeDisabled();
		expect((await writeCalls(page))[0].contents).toContain('still here');
	});

	test('@smoke the strip scrolls to whatever is showing', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		// Enough files to outrun a 400px column several times over. Each is
		// double-clicked so it stays: a strip of previews would never overflow.
		for (const name of ['Cargo.toml', 'README.md', 'knip.jsonc', 'main.py', 'logo.png']) {
			await panel.getByRole('button', { name, exact: true }).dblclick();
		}
		const tabs = page.getByTestId('file-tab');
		await expect(tabs).toHaveCount(5);

		// The last one opened is what the viewer is showing, so it is what the
		// strip has to be scrolled to — the failure found in the dev app was a
		// strip stuck at the first three tabs with no active one in sight.
		const active = page.locator('[data-testid="file-tab"][aria-selected="true"]');
		await expect(active).toHaveText(/logo\.png/);
		await expect(active).toBeInViewport();

		// And going back to the first tab scrolls the other way.
		await tabs.first().click();
		await expect(tabs.first()).toBeInViewport();
	});

	test('@smoke Escape closes the file the pane is showing (ADR-0047)', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		for (const name of ['Cargo.toml', 'knip.jsonc']) {
			await panel.getByRole('button', { name, exact: true }).dblclick();
		}
		const tabs = page.getByTestId('file-tab');
		await expect(tabs).toHaveCount(2);

		// From inside the editor — the place a reader's focus actually is, and the
		// one the first cut of this binding could not reach.
		const host = page.getByTestId('file-view-editor');
		await host.click();
		await expect(host.locator('.monaco-editor').first()).toHaveClass(/(^|\s)focused(\s|$)/);
		await page.keyboard.press('Escape');
		await expect(tabs).toHaveCount(1);
		await expect(tabs.first()).toHaveText(/Cargo\.toml/);

		// And again without touching the mouse: the pane took focus back when the
		// editor under it went away.
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('file-viewer')).toHaveCount(0);
	});

	test('@smoke Escape closes a rendered markdown file too', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'README.md' }).click();

		const viewer = page.getByTestId('file-viewer');
		const md = viewer.getByTestId('markdown-view');
		await expect(md).toBeVisible();

		// A rendered document has nothing focusable in it, so this click is the
		// case `tabIndex={-1}` on the pane exists for: without it focus sits on
		// `<body>` and the pane never sees the key.
		await md.click();
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('file-viewer')).toHaveCount(0);
	});

	test('@smoke Escape on a tab that is not showing closes that tab', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		for (const name of ['Cargo.toml', 'knip.jsonc']) {
			await panel.getByRole('button', { name, exact: true }).dblclick();
		}
		const tabs = page.getByTestId('file-tab');
		await expect(tabs).toHaveCount(2);

		// knip.jsonc is what the viewer shows; Escape on the other chip takes the
		// other file, and leaves focus on the tab that took its place.
		await tabs.filter({ hasText: 'Cargo.toml' }).focus();
		await page.keyboard.press('Escape');
		await expect(tabs).toHaveCount(1);
		await expect(tabs.first()).toHaveText(/knip\.jsonc/);
		await expect(tabs.first()).toBeFocused();
		await expect(page.getByTestId('file-viewer')).toBeVisible();
	});

	test('@smoke a file opened from the tree lands with focus in the pane (ADR-0048)', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);

		// One click in the tree, and **nothing touched in the viewer** — the state
		// a reader is actually in after opening a file. The click that opened it
		// left focus on the tree row.
		await panel.getByRole('button', { name: 'README.md' }).click();
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer).toBeFocused();

		// Which is the whole point: the pane's keys are reachable without a second
		// click on the thing you just asked for.
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('file-viewer')).toHaveCount(0);
	});

	test('@smoke the second file takes focus back from the tree', async ({ page }) => {
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'README.md' }).click();
		const viewer = page.getByTestId('file-viewer');
		await expect(viewer).toBeFocused();

		// Back to the tree for the next file: the request is per open, not per
		// mount, so the pane takes focus again rather than only the first time.
		await panel.getByRole('button', { name: 'Cargo.toml', exact: true }).click();
		await expect(viewer.getByTestId('file-tab')).toHaveText(/Cargo\.toml/);
		await expect(viewer).toBeFocused();
	});

	test('@smoke dragging the viewer edge resizes the terminal once, on release', async ({
		page,
	}) => {
		// PERF-30: a refit per drag frame was a PTY resize per frame, and the
		// agent behind it redrew its whole screen for each one.
		await installMockBridge(page, fixtureWithFileTree());
		await page.setViewportSize({ width: 1800, height: 1000 });
		await page.goto('/');
		await page.locator('aside').first().getByText('foo').click();
		await page.getByRole('link', { name: /Refactor the auth middleware/ }).click();
		await expect(page.locator('.xterm:visible')).toBeVisible();
		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		await page.getByTestId('file-tree-panel').getByRole('button', { name: 'README.md' }).click();
		const column = page.getByTestId('viewer-column');
		await expect(column).toBeVisible();

		const resizes = () =>
			page.evaluate(
				() =>
					(window.__FACTORAI_TEST_CALLS__ ?? []).filter((c) => c.name === 'terminal_resize').length,
			);
		const handle = page.getByRole('separator', { name: 'Resize file viewer' });
		const box = await handle.boundingBox();
		if (!box) throw new Error('the viewer handle has no box');
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		const widthBefore = (await column.boundingBox())?.width ?? 0;
		const before = await resizes();

		await page.mouse.move(x, y);
		await page.mouse.down();
		for (let i = 1; i <= 20; i++) await page.mouse.move(x - 10 * i, y);
		// The column follows the pointer while the terminal holds its geometry.
		await expect
			.poll(async () => (await column.boundingBox())?.width ?? 0)
			.toBeGreaterThan(widthBefore + 150);
		expect(await resizes()).toBe(before);

		await page.mouse.up();
		await expect.poll(resizes).toBe(before + 1);
	});
});

test.describe('SOPS (F27)', () => {
	/** Every `write_file` the renderer attempted. Its own copy rather than the
	 *  editing block's, which is scoped to that describe. */
	async function writes(page: Page) {
		return page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? []).filter((c) => c.name === 'write_file'),
		);
	}

	test('@smoke an encrypted file reads, says it is encrypted, and cannot be saved', async ({
		page,
	}) => {
		// The default fixture is a machine with no `sops` on it.
		await installMockBridge(page, fixtureWithFileTree());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'secrets.yaml' }).click();

		const viewer = page.getByTestId('file-viewer');
		// The ciphertext is shown — it is text, and refusing to render it would
		// teach the reader nothing about what the file is.
		await expect(viewer.getByTestId('viewer-read-only')).toHaveText('encrypted (SOPS) — read-only');
		await expect(viewer.getByTestId('viewer-save')).toHaveCount(0);

		// The control is there and disabled, with the reason on it, rather than
		// absent or failing when pressed.
		const decrypt = viewer.getByTestId('viewer-decrypt');
		await expect(decrypt).toBeDisabled();
		await expect(decrypt).toHaveAttribute('title', /not installed/);
	});

	test('@smoke Decrypt shows the plaintext, and Re-lock takes it away again', async ({ page }) => {
		await installMockBridge(page, fixtureFileTreeWithSops());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'secrets.yaml' }).click();

		const viewer = page.getByTestId('file-viewer');
		const editor = page.getByTestId('file-view-editor');
		await expect(editor).toContainText('ENC[AES256_GCM');
		// An age-keyed file has nothing to sign in to, so no AWS profile picker.
		await expect(viewer.getByTestId('viewer-decrypt')).toBeEnabled();
		await expect(viewer.getByTestId('viewer-aws-profile')).toHaveCount(0);

		await viewer.getByTestId('viewer-decrypt').click();

		await expect(editor).toContainText('sk-live-abc123');
		await expect(editor).not.toContainText('ENC[AES256_GCM');
		await expect(viewer.getByTestId('viewer-read-only')).toHaveText('decrypted — Save encrypts');
		// Nothing was written: the encrypted file is what is on disk throughout.
		expect(await writes(page)).toEqual([]);

		await viewer.getByTestId('viewer-decrypt').click();

		await expect(editor).toContainText('ENC[AES256_GCM');
		await expect(viewer.getByTestId('viewer-read-only')).toHaveText('encrypted (SOPS) — read-only');
	});

	test('@smoke a refusal is shown with its reason, and can be retried', async ({ page }) => {
		const fx = fixtureFileTreeWithSops();
		// A usable `sops`, and no key that opens this file — the case the
		// classified message exists for.
		fx.sopsPlaintext = {};
		await installMockBridge(page, fx);
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'secrets.yaml' }).click();

		const viewer = page.getByTestId('file-viewer');
		await viewer.getByTestId('viewer-decrypt').click();

		const banner = viewer.getByTestId('viewer-decrypt-error');
		await expect(banner).toContainText('none of your keys can decrypt this file');
		// The recipients are named, because "ask whoever holds one of these" is
		// the next step and only the file knows who they are.
		await expect(banner).toContainText('age1example');
		// The ciphertext is still what is on screen.
		await expect(page.getByTestId('file-view-editor')).toContainText('ENC[AES256_GCM');

		await viewer.getByTestId('viewer-decrypt-dismiss').click();
		await expect(banner).toHaveCount(0);
	});

	test('@smoke a file keyed by AWS KMS offers a profile, starting on its account, and decrypts with it', async ({
		page,
	}) => {
		const fx = fixtureFileTreeWithSops();
		const secrets = `${ROOT}/secrets.yaml`;
		fx.sopsAws = {
			[secrets]: {
				profiles: [
					{ name: 'default', accountId: null },
					{ name: 'prod', accountId: '222222222222' },
					{ name: 'staging', accountId: '111111111111' },
				],
				accountIds: ['111111111111'],
				suggested: 'staging',
				fileProfile: null,
				envProfile: null,
			},
		};
		await installMockBridge(page, fx);
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'secrets.yaml' }).click();

		const viewer = page.getByTestId('file-viewer');
		const picker = viewer.getByTestId('viewer-aws-profile');
		// Starts on the profile that signs in to the key's account.
		await expect(picker).toContainText('staging');
		await expect(picker).toHaveAttribute('title', /account 111111111111/);

		await picker.click();
		await page.getByTestId('viewer-aws-profile-prod').click();
		await expect(picker).toContainText('prod');

		await viewer.getByTestId('viewer-decrypt').click();
		await expect(page.getByTestId('file-view-editor')).toContainText('sk-live-abc123');

		// Handed to `sops` as the child's `AWS_PROFILE`, and only there.
		const args = await page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'sops_decrypt')
				.map((c) => c.args?.awsProfile),
		);
		expect(args).toEqual(['prod']);

		// Remembered for this file: the next open starts on it.
		// Polled: the store's writes are deferred a frame or two (PERF-12).
		await expect
			.poll(() => page.evaluate(() => localStorage.getItem('factorai.sopsAwsProfiles')))
			.toContain('"prod"');
	});

	test('@smoke editing the plaintext and saving writes the encrypted file back', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureFileTreeWithSops());
		await page.goto('/');
		const panel = await openTree(page);
		await panel.getByRole('button', { name: 'secrets.yaml' }).click();

		const viewer = page.getByTestId('file-viewer');
		await viewer.getByTestId('viewer-decrypt').click();
		const editor = page.getByTestId('file-view-editor');
		await expect(editor).toContainText('sk-live-abc123');

		// Nothing to save until something is typed — Save is the dirty indicator
		// here exactly as it is for an ordinary file (F26).
		await expect(viewer.getByTestId('viewer-save')).toBeDisabled();

		await editor.click();
		await expect(editor.locator('.monaco-editor').first()).toHaveClass(/(^|\s)focused(\s|$)/);
		await page.keyboard.insertText('rotated-');
		const save = viewer.getByTestId('viewer-save');
		await expect(save).toBeEnabled();
		await expect(save).toContainText('Encrypt & save');

		await save.click();

		// **Back to the ciphertext**, because that is what is on disk — and the
		// plaintext is gone with the buffer that held it.
		await expect(editor).toContainText('ENC[AES256_GCM');
		await expect(viewer.getByTestId('viewer-read-only')).toHaveText('encrypted (SOPS) — read-only');
		// Written through `sops_encrypt`, never through `write_file`: the one
		// command that would have put the plaintext on disk was not called.
		const calls = await page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'sops_encrypt' || c.name === 'write_file')
				.map((c) => c.name),
		);
		expect(calls).toEqual(['sops_encrypt']);
	});

	test('@smoke an encrypted file is never offered to the agent', async ({ page }) => {
		await installMockBridge(page, fixtureFileTreeWithSops());
		await page.goto('/');
		// Through a session, so there is an agent to send to at all (F20).
		await page.locator('aside').first().getByText('foo').click();
		await page.getByText('Refactor the auth middleware').click();
		const session = page.url().split('?')[0];
		await page.goto(`${session}?file=${encodeURIComponent(`${ROOT}/Cargo.toml`)}`);

		const viewer = page.getByTestId('file-viewer');
		// The control is there for an ordinary file in a session…
		await expect(viewer.getByTestId('viewer-add-to-claude')).toBeVisible();

		await page.goto(`${session}?file=${encodeURIComponent(`${ROOT}/secrets.yaml`)}`);
		// …and gone for this one, encrypted (F26 § "Secrets": a selection sent to
		// an agent cannot be taken back)…
		await expect(viewer.getByTestId('viewer-add-to-claude')).toHaveCount(0);

		await viewer.getByTestId('viewer-decrypt').click();
		await expect(page.getByTestId('file-view-editor')).toContainText('sk-live-abc123');
		// …and still gone once it is decrypted, which is when it matters most.
		await expect(viewer.getByTestId('viewer-add-to-claude')).toHaveCount(0);
	});
});
