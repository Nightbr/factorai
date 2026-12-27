import { createHash } from 'node:crypto';
import { defineConfig } from '@playwright/test';

/**
 * A port of this checkout's own, read off its path.
 *
 * The suite used to default to 1420, which is `pnpm dev`'s port and every other
 * worktree's default too, and `reuseExistingServer` attaches to whatever is
 * already listening. So a suite started beside a dev app timed out on every
 * test, and one started beside another worktree's suite tested that worktree's
 * renderer and said nothing. Sessions worked around it by picking a port by
 * hand on every run. A port per checkout leaves reuse meaning what it should:
 * this checkout's own server, when it is still up.
 *
 * 20000 to 29999 is below Linux's ephemeral range and clear of 1420 and of
 * `docs:shots` on 1440. `PLAYWRIGHT_PORT` still overrides it.
 */
function checkoutPort(): string {
	const hash = createHash('sha256').update(__dirname).digest().readUInt32BE(0);
	return String(20_000 + (hash % 10_000));
}

const PORT = process.env.PLAYWRIGHT_PORT ?? checkoutPort();
const BASE_URL = `http://localhost:${PORT}`;

/**
 * Playwright runs against the renderer in browser-only mode (`pnpm vite:dev`),
 * not against the Tauri shell.
 *
 * The renderer detects browser-only mode via `isTauri()` in `lib/tauri.ts`
 * and falls back to `mockInvoke()`. Tests can install richer mock data via
 * `installMockBridge(page, fixture)` (see `tests/smoke/fixtures.ts`).
 */
export default defineConfig({
	testDir: './tests/smoke',
	testMatch: '**/*.spec.ts',
	timeout: 30_000,
	expect: { timeout: 5_000 },
	fullyParallel: false,
	forbidOnly: !!process.env.CI,
	// One retry everywhere, not only in CI (2026-08-31). The failure it absorbs
	// is not the app's: Chromium aborts every in-flight request with
	// `net::ERR_NETWORK_CHANGED` when the kernel reports a network change, and it
	// watches netlink to find out. A machine running docker or tailscale produces
	// that constantly — `ip monitor all` on the machine this was diagnosed on
	// counted 177 events in 90 seconds, veths appearing and disappearing under a
	// compose bridge. In dev the renderer is some 800 module requests, so a burst
	// lands mid-load often enough to matter — react-dom among the casualties — and
	// the app then never mounts. What the test reports is a locator that never
	// resolves and thirty seconds of waiting, which reads exactly like a broken
	// selector.
	//
	// A retry tells the two apart rather than hiding one: a real break fails both
	// attempts, and `installMockBridge` prints the aborted requests either way
	// (see `tests/smoke/fixtures.ts`), so a flaky pass still says what happened.
	retries: 1,
	// A quarter of the cores (2026-12-27). One worker was the setting from the
	// first commit, when the suite was a handful of tests. At 554 tests one
	// worker took 21.6 minutes on a 16-core machine, and four take 6.8 with the
	// same 554 passing. `fullyParallel` stays off: the tests of a file still run
	// in order, in one worker, and only whole files run side by side.
	workers: '25%',
	reporter: process.env.CI ? 'github' : 'list',
	use: {
		baseURL: BASE_URL,
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
	},
	projects: [
		{
			name: 'chromium',
			// **The window the app actually opens at**, not Chrome's 1280×720 phone
			// of a desktop. `tauri.conf.json` asks for 1400×900 with a 1100
			// minimum, and since ADR-0037 the layout answers differently on either
			// side of a measured threshold — at 1280 every test would run in the
			// narrow host, which is not where a user starts. The narrow host has a
			// test of its own that shrinks the viewport itself.
			//
			// Keep Chromium's native user agent. The Desktop Chrome preset reports
			// Windows even on a Mac, so the app labels Mod as Ctrl while the hotkey
			// library reads navigator.platform and listens for Command (F28).
			use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } },
		},
	],
	webServer: {
		command: `pnpm --filter @factorai/desktop vite:dev --port ${PORT} --strictPort`,
		url: BASE_URL,
		reuseExistingServer: !process.env.CI,
		timeout: 60_000,
		stdout: 'ignore',
		stderr: 'pipe',
	},
});
