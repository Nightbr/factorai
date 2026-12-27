import { expect, test } from '@playwright/test';
import { FOO_ID, fixtureOneProjectOneSession, installMockBridge } from './fixtures';

/**
 * Window-level error handling (specs/05-features.md F17, "The window-level
 * half").
 *
 * The bug these guard: `main.tsx` carried an M0 scaffold that set
 * `root.innerHTML` on **any** unhandled rejection, which unmounts the React
 * tree and every live xterm in it. Monaco rejects with a `CancellationError`
 * every time a diff editor is disposed with a worker diff in flight — normal,
 * and something Monaco's own handler ignores — so clicking through commits in
 * the Graph tab blanked the app.
 *
 * These dispatch the events directly rather than trying to provoke Monaco,
 * because the contract under test is the *classification*, not Monaco's
 * timing. Provoking it needs a race; asserting it needs determinism.
 */

/** Exactly what `new CancellationError()` produces: name and message both set
 *  to `Canceled`. Built in the page so it is a real `Error` there. */
async function rejectWithCancellation(page: import('@playwright/test').Page) {
	await page.evaluate(() => {
		const err = new Error('Canceled');
		err.name = 'Canceled';
		const p = Promise.reject(err);
		p.catch(() => {}); // keep the browser's own handler quiet
		window.dispatchEvent(
			new PromiseRejectionEvent('unhandledrejection', { promise: p, reason: err }),
		);
	});
}

/** Reject with `new TypeError(message)`, `times` over, uncaught. The error is
 *  one object, so its stack is one stack: repeats of the same failure. */
async function rejectUncaught(page: import('@playwright/test').Page, message: string, times = 1) {
	await page.evaluate(
		([text, n]) => {
			const err = new TypeError(text as string);
			for (let i = 0; i < (n as number); i++) {
				const p = Promise.reject(err);
				p.catch(() => {});
				window.dispatchEvent(
					new PromiseRejectionEvent('unhandledrejection', { promise: p, reason: err }),
				);
			}
		},
		[message, times] as const,
	);
}

/** Both ways a report can appear: the toast, and the raw card behind it. */
const REPORTS = '[data-sonner-toast], #factorai-error-notice';

test.describe('window-level errors', () => {
	test('@smoke a cancelled Monaco request neither blanks the app nor shows anything', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.locator('aside').getByText('foo')).toBeVisible();

		await rejectWithCancellation(page);

		// The app is still there — this is the assertion the old handler failed.
		await expect(page.locator('aside').getByText('foo')).toBeVisible();
		// And nothing was reported, because it is not an error.
		await expect(page.locator(REPORTS)).toHaveCount(0);
	});

	test('@smoke the disposed-diff race is ignored the same way a cancellation is', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.locator('aside').getByText('foo')).toBeVisible();

		// The bare Error Monaco's diff provider throws when the worker no longer
		// holds one of the two models — the same teardown as above, losing the
		// race with its own cancellation token by a tick.
		await page.evaluate(() => {
			const err = new Error('no diff result available');
			const p = Promise.reject(err);
			p.catch(() => {});
			window.dispatchEvent(
				new PromiseRejectionEvent('unhandledrejection', { promise: p, reason: err }),
			);
		});

		await expect(page.locator('aside').getByText('foo')).toBeVisible();
		await expect(page.locator(REPORTS)).toHaveCount(0);
	});

	test('@smoke a resize the browser put off to the next frame is not reported', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.locator('aside').getByText('foo')).toBeVisible();

		// The browser's own notice, not a copy of it: an observer that resizes what
		// it observes is all it takes.
		const messages = await page.evaluate(async () => {
			const seen: string[] = [];
			window.addEventListener('error', (e) => seen.push(e.message));
			const box = document.createElement('div');
			box.style.width = '100px';
			document.body.append(box);
			let grown = 0;
			new ResizeObserver(() => {
				if (grown < 3) box.style.width = `${100 + ++grown}px`;
			}).observe(box);
			while (box.offsetWidth < 103) await new Promise(requestAnimationFrame);
			await new Promise(requestAnimationFrame);
			return seen;
		});
		expect(messages).toContain('ResizeObserver loop completed with undelivered notifications.');

		// An error raised after it is the only one on screen.
		await rejectUncaught(page, 'something actually broke');
		await expect(page.locator(REPORTS)).toHaveCount(1);
		await expect(page.locator(REPORTS)).toContainText('something actually broke');
	});

	test('@smoke a real rejection is a toast, and the app is still there', async ({
		page,
		context,
	}) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.locator('aside').getByText('foo')).toBeVisible();

		await rejectUncaught(page, 'something actually broke');

		const toast = page.locator('[data-sonner-toast]');
		await expect(toast).toContainText('Unexpected error');
		await expect(toast).toContainText('TypeError: something actually broke');
		await expect(page.locator('#factorai-error-notice')).toHaveCount(0);
		// The whole point: reported *and* still usable.
		await expect(page.locator('aside').getByText('foo')).toBeVisible();

		// One line on screen, the stack and the build on the clipboard.
		await toast.getByRole('button', { name: 'Copy details' }).click();
		await expect
			.poll(() => page.evaluate(() => navigator.clipboard.readText()))
			.toMatch(/TypeError: something actually broke\n\s+at [\s\S]*- factorai [\s\S]*- channel: /);

		await toast.getByRole('button', { name: 'Close toast' }).click();
		await expect(toast).toHaveCount(0);
	});

	test('@smoke Copy details says where the app was when the error came, and names nothing of yours', async ({
		page,
		context,
	}) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto(`/#/projects/${FOO_ID}`);
		await expect(page.getByTestId('shell-footer')).toBeVisible();

		await rejectUncaught(page, 'something actually broke', 2);
		// Copied from another page, after the fact.
		await page.goto('/#/routines');
		await page.locator('[data-sonner-toast]').getByRole('button', { name: 'Copy details' }).click();

		const copied = () => page.evaluate(() => navigator.clipboard.readText());
		await expect.poll(copied).toContain('- page: /projects/:id');
		const report = await copied();
		expect(report).toContain('- window: 1440x900 at 1x, zoom 100%');
		expect(report).toMatch(/- at \d{4}-\d\d-\d\dT[\d:.]+Z, .+ after the window loaded/);
		expect(report).toContain('- seen 2 times');
		expect(report).not.toContain(FOO_ID);
	});

	test('@smoke an error the browser raised without a script does not put the page’s address in the report', async ({
		page,
		context,
	}) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto(`/#/projects/${FOO_ID}`);
		await expect(page.getByTestId('shell-footer')).toBeVisible();

		await page.evaluate(() =>
			window.dispatchEvent(
				new ErrorEvent('error', { message: 'a notice', filename: location.href, lineno: 0 }),
			),
		);
		await page.locator('[data-sonner-toast]').getByRole('button', { name: 'Copy details' }).click();

		const copied = () => page.evaluate(() => navigator.clipboard.readText());
		await expect.poll(copied).toContain('(no stack: the browser gave a message only)');
		expect(await copied()).not.toContain(FOO_ID);
	});

	test('@smoke repeats count up on one toast rather than stacking', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.locator('aside').getByText('foo')).toBeVisible();

		await rejectUncaught(page, 'same failure every time', 3);

		const toast = page.locator('[data-sonner-toast]');
		// One toast, not three — twenty identical ones is worse than a count.
		await expect(toast).toHaveCount(1);
		await expect(toast).toContainText('×3');
	});

	test('@smoke an open dialog neither blocks the toast nor closes when it is used', async ({
		page,
	}) => {
		// A modal turns pointer events off on the page behind it, and a toast that
		// stays until it is closed has to be closable there too.
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=about');
		await expect(page.getByTestId('settings-modal')).toBeVisible();

		await rejectUncaught(page, 'broke behind the dialog');
		const toast = page.locator('[data-sonner-toast]');
		await toast.getByRole('button', { name: 'Close toast' }).click();
		await expect(toast).toHaveCount(0);
		await expect(page.getByTestId('settings-modal')).toBeVisible();
	});

	test('@smoke nor does the command palette', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.locator('aside').getByText('foo')).toBeVisible();
		await rejectUncaught(page, 'broke behind the palette');
		await page.keyboard.press('ControlOrMeta+k');
		await expect(page.getByRole('dialog')).toBeVisible();

		const toast = page.locator('[data-sonner-toast]');
		await toast.getByRole('button', { name: 'Close toast' }).click();
		await expect(toast).toHaveCount(0);
		await expect(page.getByRole('dialog')).toBeVisible();
	});

	test('@smoke a toast behind another keeps its contents to itself', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.locator('aside').getByText('foo')).toBeVisible();
		await rejectUncaught(page, 'first');
		await rejectUncaught(page, 'second');
		const rear = page.locator('[data-sonner-toast][data-front=false]');
		await expect(rear.locator('[data-content]')).toHaveCSS('opacity', '0');
		// And hovering the pile brings them all back.
		await page.locator('[data-sonner-toast][data-front=true]').hover();
		await expect(rear.locator('[data-content]')).toHaveCSS('opacity', '1');
	});

	test('@smoke with no toaster on the page, the raw card says it instead', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.locator('aside').getByText('foo')).toBeVisible();
		// What the full crash screen leaves behind: the app gone, its toaster too.
		await page.evaluate(() =>
			document.querySelector('[data-toaster]')?.removeAttribute('data-toaster'),
		);

		await rejectUncaught(page, 'nobody to toast it', 3);

		const card = page.locator('#factorai-error-notice');
		await expect(card.locator('[data-notice]')).toHaveCount(1);
		await expect(card).toContainText('nobody to toast it');
		await expect(card).toContainText('×3');
		await card.getByRole('button', { name: 'Dismiss' }).click();
		await expect(card).toHaveCount(0);
	});

	test('@smoke a web process crash is announced after the reload', async ({ page }) => {
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			webviewCrashNotice: 'Your sessions kept running.',
		});
		await page.goto('/');
		const toast = page.locator('[data-sonner-toast]');
		await expect(toast).toContainText('The window was reloaded');
		await expect(toast).toContainText('Your sessions kept running.');
	});
});
