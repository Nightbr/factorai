/**
 * Windows installer smoke test (ADR-0082). The app and its WebView2 profile
 * belong to this runner. Only the test process gets a loopback debugging port.
 */
import { chromium, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const port = Number(process.argv[2]);
if (process.platform !== 'win32' || !process.env.RUNNER_TEMP || !Number.isInteger(port)) {
	throw new Error('Run through test-installer.ps1 on a Windows runner');
}

const endpoint = `http://127.0.0.1:${port}`;
for (let i = 0; i < 60; i++) {
	if (
		await fetch(`${endpoint}/json/version`).then(
			(res) => res.ok,
			() => false,
		)
	)
		break;
	await delay(500);
}
const browser = await chromium.connectOverCDP(endpoint, { timeout: 15_000 });
const screenshot = join(process.env.RUNNER_TEMP, 'windows.png');
let page;
try {
	const context = browser.contexts()[0];
	page = context.pages()[0] ?? (await context.waitForEvent('page', { timeout: 15_000 }));
	page.on('pageerror', (error) => console.error(error));
	await page.waitForURL(/^https?:\/\/tauri\.localhost\//, { timeout: 30_000 });
	await page.getByTestId('empty-add-project').waitFor({ timeout: 30_000 });

	// Only the folder dialog lives outside the webview. Add a fabricated
	// project through the same command, then reopen it from the real database.
	const path = join(process.env.RUNNER_TEMP, 'harbor');
	await mkdir(path, { recursive: true });
	await writeFile(join(path, 'README.md'), '# Harbor\n');
	await page.evaluate((path) => window.__TAURI_INTERNALS__.invoke('add_project', { path }), path);
	await page.reload();
	await page.getByTestId('sidebar').getByRole('link', { name: 'harbor' }).click();
	await page.getByTestId('shell-footer').getByRole('button', { name: 'Terminal' }).click();

	const shell = page.getByTestId('shell-pane-host');
	const rows = shell.locator('.xterm-rows');
	await expect(rows).toContainText(/harbor>/i, { timeout: 30_000 });
	await shell.locator('.xterm-screen').click();
	await page.keyboard.type('Write-Output (12340+5)');
	await page.keyboard.press('Enter');
	await expect(rows).toContainText('12345', { timeout: 15_000 });
	await page.getByRole('button', { name: 'Windows', exact: true }).click();
	await expect(page.getByText('New WSL window')).toBeVisible();
	await expect(page.getByText('Looking for distributions…')).toHaveCount(0, { timeout: 15_000 });
	await page.screenshot({ path: screenshot });
} catch (error) {
	if (page && /^https?:\/\/tauri\.localhost\//.test(page.url())) {
		await page.screenshot({ path: screenshot }).catch(() => {});
	}
	throw error;
} finally {
	await browser.close();
}
