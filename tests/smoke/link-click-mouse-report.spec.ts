import { expect, type Locator, type Page, test } from '@playwright/test';
import { fixtureWithFileTree, installMockBridge } from './fixtures';

const PTY = 'shell-pty-1';

/** What a program writes to turn on mouse reporting, the way Claude Code does:
 *  button press/release (`?1000h`) in SGR encoding (`?1006h`). */
const MOUSE_REPORTING_ON = '\x1b[?1000h\x1b[?1006h';

/** Every SGR mouse report starts with this. */
const SGR_REPORT = '\x1b[<';

/**
 * **One click, one open** (F5, #80).
 *
 * A program with mouse reporting on got a Ctrl/Cmd-click on a link as well as
 * our link handler, and Claude Code then opened the link a second time. These
 * drive xterm for real: the program's escape sequence, the hover, the click,
 * and what the renderer wrote back to the PTY. A file link stands in for a URL
 * because a URL leaves through the shell plugin, which the browser lane does
 * not have; the guard does not tell the three link paths apart.
 */
test.describe('a link click while the program reads mouse clicks', () => {
	async function openPane(page: Page): Promise<Locator> {
		await installMockBridge(page, { ...fixtureWithFileTree(), shellSpawnId: PTY });
		await page.goto('/');
		await page.locator('aside').getByText('foo').click();
		await page.getByTestId('shell-footer').getByRole('button', { name: 'Terminal' }).click();
		const host = page.getByTestId('shell-pane-host');
		await expect(host).toBeVisible();
		return host;
	}

	async function print(page: Page, text: string): Promise<void> {
		await page.evaluate(
			([id, out]) => {
				window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa(out) });
			},
			[PTY, text] as const,
		);
	}

	/** Hover `path` until xterm underlines it, and return the underlined span. */
	async function hoverLink(host: Locator, path: string): Promise<Locator> {
		const span = host.locator('.xterm-rows span', { hasText: path }).first();
		// xterm's DOM renderer writes a space as `&nbsp;`.
		const text = ((await span.textContent()) ?? '').replaceAll('\u00a0', ' ');
		const box = await span.boundingBox();
		if (!box || !text.includes(path)) throw new Error(`no rendered "${path}" to hover`);
		const cell = box.width / text.length;
		await host
			.page()
			.mouse.move(box.x + (text.indexOf(path) + path.length / 2) * cell, box.y + box.height / 2);
		const underlined = host.locator('span[style*="underline"]', { hasText: path }).first();
		await expect(underlined).toBeVisible();
		return underlined;
	}

	/** Everything the renderer wrote to the PTY since the page loaded. */
	async function written(page: Page): Promise<string> {
		return page.evaluate(() =>
			(window.__FACTORAI_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'terminal_write')
				.map((c) => String(c.args?.data ?? ''))
				.join(''),
		);
	}

	test('@smoke a modifier-click on a link opens it and is not reported to the program', async ({
		page,
	}) => {
		const host = await openPane(page);
		await print(page, `${MOUSE_REPORTING_ON}src/deep.ts:300:5 - error TS2322\r\n`);

		const link = await hoverLink(host, 'src/deep.ts:300:5');
		await link.click({ modifiers: ['ControlOrMeta'] });

		await expect(page.getByTestId('file-viewer')).toBeVisible();
		expect(await written(page)).not.toContain(SGR_REPORT);
	});

	/**
	 * The two URL paths, which are what #80 was about. A URL leaves through the
	 * shell plugin, which this lane does not have, so only the half that
	 * caused the second tab is asserted: the program is never told.
	 */
	const URL_CASES = [
		{
			kind: 'a URL found in the text',
			out: 'see https://example.com/docs for more\r\n',
			label: 'https://example.com/docs',
		},
		{
			// How Claude Code prints its own links.
			kind: 'an OSC 8 link the program declared',
			out: '\x1b]8;;https://example.com/docs\x1b\\open the docs\x1b]8;;\x1b\\\r\n',
			label: 'open the docs',
		},
	];

	for (const { kind, out, label } of URL_CASES) {
		test(`@smoke a modifier-click on ${kind} is not reported to the program`, async ({ page }) => {
			const host = await openPane(page);
			await print(page, `${MOUSE_REPORTING_ON}${out}`);

			const link = await hoverLink(host, label);
			await link.click({ modifiers: ['ControlOrMeta'] });
			// Then a plain click on it, which must be reported: proof that
			// reporting is live, and that the press above was held back rather
			// than lost.
			await link.click();

			// One press and one release, both the plain click's. Counted rather
			// than matched on the modifier bits: xterm encodes Ctrl as 16 but does
			// not encode Cmd at all, so on macOS a leaked Cmd-click would read like
			// a plain one.
			await expect.poll(() => written(page)).toContain(`${SGR_REPORT}0;`);
			expect((await written(page)).split(SGR_REPORT).length - 1).toBe(2);
		});
	}

	test('@smoke a plain click on the same link still reaches the program', async ({ page }) => {
		// The control: reporting is live in this terminal, so the absence above is
		// the guard and not a program that was never listening.
		const host = await openPane(page);
		await print(page, `${MOUSE_REPORTING_ON}src/deep.ts:300:5 - error TS2322\r\n`);

		const link = await hoverLink(host, 'src/deep.ts:300:5');
		await link.click();

		await expect.poll(() => written(page)).toContain(`${SGR_REPORT}0;`);
		await expect(page.getByTestId('file-viewer')).toHaveCount(0);
	});
});
