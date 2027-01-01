import { expect, type Page, test } from '@playwright/test';
import { around, shot } from './capture';
import { agentScreen, blur, openSessionWithTree } from './files';

/**
 * The Files tab and the viewer (guide: files/browse.md), in billing-api with a
 * session open beside it.
 */

async function expandSidebar(page: Page) {
	await page.getByRole('button', { name: 'Expand Pro', exact: true }).click();
}

/** Drag the edge between the agent and the viewer to `x`, so the viewer has
 *  room for its footer's labels. */
async function widenViewer(page: Page, x: number) {
	const viewer = await page.getByTestId('file-viewer').boundingBox();
	if (!viewer) throw new Error('no viewer');
	const seps = page.getByRole('separator', { name: 'Resize file viewer' });
	let best: { x: number; y: number } | null = null;
	for (const s of await seps.all()) {
		const b = await s.boundingBox();
		if (!b) continue;
		const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
		if (!best || Math.abs(c.x - viewer.x) < Math.abs(best.x - viewer.x)) best = c;
	}
	if (!best) throw new Error('no separator');
	await page.mouse.move(best.x, best.y);
	await page.mouse.down();
	await page.mouse.move((best.x + x) / 2, best.y, { steps: 5 });
	await page.mouse.move(x, best.y, { steps: 5 });
	await page.mouse.up();
}

/** Where the viewer's text is, for aiming a click at a line. */
function line(page: Page, text: string) {
	return page.getByTestId('file-viewer').locator('.view-line', { hasText: text }).first();
}

test('files: the tree with git decorations, and a file row menu', async ({ page }) => {
	const panel = await openSessionWithTree(page);
	await blur(page);
	// A row below the decorated ones, so the menu covers none of them.
	await panel
		.getByRole('button', { name: 'README.md' })
		.click({ button: 'right', position: { x: 60, y: 10 } });
	const menu = page.getByRole('menu');
	await expect(page.getByRole('menuitem', { name: /agent context/ })).toBeVisible();
	await page.mouse.move(-10, -10);
	const tree = await around([panel.getByText('tsconfig.json'), menu], 0);
	const head = await panel.boundingBox();
	if (!head) throw new Error('no panel');
	const left = Math.min(head.x, tree.x) - 12;
	await shot(page, 'files-tree', {
		x: left,
		y: head.y,
		width: head.x + head.width - left,
		height: tree.y + tree.height + 16 - head.y,
	});
});

test('files: a markdown file rendered in the viewer', async ({ page }) => {
	const panel = await openSessionWithTree(page);
	await expandSidebar(page);
	await panel.getByRole('button', { name: 'README.md' }).click();
	const viewer = page.getByTestId('file-viewer');
	await expect(viewer.getByRole('button', { name: 'View source' })).toBeVisible();
	await expect(viewer.locator('svg').first()).toBeVisible();
	await agentScreen(page);
	await page.waitForTimeout(500);
	await blur(page);
	await shot(page, 'files-markdown-preview', await around([viewer, panel], 0));
});

test('files: an edited file with lines selected for the agent', async ({ page }) => {
	// A shorter window, so the picture is the edit and the footer and not forty
	// more lines of code.
	await page.setViewportSize({ width: 1440, height: 760 });
	const panel = await openSessionWithTree(page);
	await panel.getByRole('button', { name: 'retry.ts' }).click();
	const viewer = page.getByTestId('file-viewer');
	await expect(line(page, 'SEEN_FOR_MS = 72')).toBeVisible();
	// The tree is not what this section is about, and the footer spells its
	// labels out only once the viewer is wide enough for them.
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await widenViewer(page, 560);
	await agentScreen(page);
	// An unsaved change, so the tab carries its mark and Save is live.
	await line(page, 'SEEN_FOR_MS = 72').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' // three days');
	// Then the lines to hand the agent.
	await line(page, 'const seen = await').click();
	await page.keyboard.press('Home');
	await line(page, 'return { invoiceId: seen').click({ modifiers: ['Shift'] });
	await page.keyboard.press('Shift+End');
	await expect(viewer.getByTestId('viewer-add-to-claude').locator('span')).toBeVisible();
	await page.mouse.move(-10, -10);
	await shot(page, 'files-editing', (await viewer.boundingBox()) ?? undefined);
});
