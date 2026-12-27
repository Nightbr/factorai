import { expect, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge } from './fixtures';

/**
 * The settings modal (specs/05-features.md F11).
 *
 * **Few tests, deliberately.** The suite is already at 130-odd and E1 says
 * everything else goes to the future regression lane: what is here is the way
 * in (the gear, and a deep link), the thing an explicit Save makes
 * load-bearing (Save persists, Cancel discards), and the theme, whose whole
 * effect is an attribute no unit test can see the document take. The dirty-diffing itself is
 * unit-tested in `settingsDraft.test.ts`, where it belongs.
 */
test.describe('settings', () => {
	test('@smoke the gear opens it and ?settings= deep-links a section', async ({ page }) => {
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			claudeCli: { installed: true, binaryPath: '/opt/homebrew/bin/claude', version: '0.2.34' },
		});
		await page.goto('/');

		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
		await page.getByTestId('open-settings').click();

		const modal = page.getByTestId('settings-modal');
		await expect(modal).toBeVisible();
		// Opens on Agents, whose Claude card is collapsed to its badge and version
		// and, expanded, reports the detected binary (F11, F30).
		await expect(modal.getByTestId('settings-agent-claude-badge')).toHaveText(/active/i);
		await modal.getByTestId('settings-agent-claude-toggle').click();
		await expect(modal.getByText('/opt/homebrew/bin/claude')).toBeVisible();
		// The state is in the URL, which is what gives deep links and back-closes.
		await expect(page).toHaveURL(/[?&]settings=agents/);

		// Esc dismisses, silently — it is a deliberate gesture that already means
		// "back out".
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
		await expect(page).not.toHaveURL(/settings=/);

		// And a hand-written URL opens the section it names, on reload as well as
		// on navigation — the whole reason the param exists.
		await page.goto('/?settings=editor');
		await expect(page.getByTestId('settings-modal')).toBeVisible();
		await expect(page.getByTestId('settings-diff-inline')).toBeVisible();
		await expect(page.getByTestId('settings-frontmatter-open')).toBeVisible();
		await expect(page.getByTestId('settings-nav-editor')).toHaveAttribute('aria-current', 'page');

		// A section nobody has built is not a section: the param is validated on
		// the root route exactly as `?file=`'s diff mode is. `appearance` was the
		// example until 2026-08-29 and `advanced` until 2026-09-23, when each got
		// its content.
		await page.goto('/?settings=network');
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
	});

	test('@smoke the update channel saves under Advanced and About names it', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		// Unset is stable (ADR-0064), and About says so before anything is chosen.
		await page.goto('/?settings=about');
		await expect(page.getByTestId('settings-about-channel')).toHaveText('Stable');

		await page.getByTestId('settings-nav-advanced').click();
		const channel = page.getByTestId('settings-update-channel');
		await expect(channel).toHaveText(/Stable/);
		await channel.click();
		await page.getByTestId('settings-update-channel-alpha').click();
		await expect(page.getByTestId('settings-dirty-advanced')).toBeVisible();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		// Reopened in place rather than by URL: a navigation reloads the mock
		// bridge's fixture, and the setting was written into this page's copy.
		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-about').click();
		await expect(page.getByTestId('settings-about-channel')).toHaveText('Alpha');
	});

	test('@smoke the confirmations copy says when each one asks', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=confirmations');
		// `needsQuitConfirm` asks only while an agent is working (ADR-0020), so the
		// note must not promise it always does.
		const note = page.getByTestId('settings-quit-note');
		await expect(note).toContainText('whenever an agent is working');
		await expect(note).not.toContainText('always');
		// And the close switch names no one agent: Codex sessions ask too (F30).
		await expect(page.getByText('Only while its agent is working')).toBeVisible();
		await expect(page.getByTestId('settings-modal')).not.toContainText('Claude is working');
	});

	test('@smoke Save persists and Cancel discards', async ({ page }) => {
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			claudeCli: { installed: true, binaryPath: '/opt/homebrew/bin/claude', version: '0.2.34' },
		});
		await page.goto('/?settings=confirmations');

		const save = page.getByTestId('settings-save');
		// Save *is* the unsaved-changes indicator, so it starts disabled.
		await expect(save).toBeDisabled();

		const confirmClose = page.getByTestId('settings-confirm-close');
		await expect(confirmClose).toHaveAttribute('aria-checked', 'true');
		await confirmClose.click();

		// A dot says *which* section holds the edit — with one Save button and four
		// sections, "something is unsaved" without "where" makes you hunt.
		await expect(page.getByTestId('settings-dirty-confirmations')).toBeVisible();
		await expect(save).toBeEnabled();

		// Cancel discards in silence, and reopening shows the stored value.
		await page.getByRole('button', { name: 'Cancel' }).click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
		await page.goto('/?settings=confirmations');
		await expect(page.getByTestId('settings-confirm-close')).toHaveAttribute(
			'aria-checked',
			'true',
		);

		// Now the same edit, saved.
		await page.getByTestId('settings-confirm-close').click();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		// Persisted, so it survives a full reload rather than living in React
		// state — `prefsStore` is on localStorage for exactly this.
		await page.reload();
		await page.goto('/?settings=confirmations');
		await expect(page.getByTestId('settings-confirm-close')).toHaveAttribute(
			'aria-checked',
			'false',
		);
		// …and the switch it does not share a row with is untouched.
		await expect(page.getByTestId('settings-confirm-middle-click')).toHaveAttribute(
			'aria-checked',
			'true',
		);
	});

	test('@smoke the theme follows the system until one is chosen', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		const html = page.locator('html');

		// `system` by default, and it moves with the OS appearance without a reload.
		await page.emulateMedia({ colorScheme: 'light' });
		await page.goto('/');
		await expect(html).toHaveAttribute('data-theme', 'light');
		await page.emulateMedia({ colorScheme: 'dark' });
		await expect(html).toHaveAttribute('data-theme', 'dark');

		// A choice holds against the OS, and survives a reload: it is applied
		// before the first render, from the stored preference.
		await page.goto('/?settings=appearance');
		await page.getByTestId('settings-theme').click();
		await page.getByTestId('settings-theme-light').click();
		await page.getByTestId('settings-save').click();
		await expect(html).toHaveAttribute('data-theme', 'light');
		await page.reload();
		await expect(html).toHaveAttribute('data-theme', 'light');
	});

	test('@smoke Chat width starts boxed and saves under Appearance', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=appearance');
		const width = page.getByTestId('settings-chat-width');
		const chooseExpanded = async () => {
			await expect(width).toHaveText('Boxed');
			await width.click();
			await page.getByTestId('settings-chat-width-expanded').click();
			await expect(page.getByTestId('settings-dirty-appearance')).toBeVisible();
		};

		// Boxed is what Chat did before the choice existed, so it is the default.
		await chooseExpanded();
		await page.getByRole('button', { name: 'Cancel' }).click();
		await page.goto('/?settings=appearance');
		await chooseExpanded();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		await page.reload();
		await page.goto('/?settings=appearance');
		await expect(width).toHaveText('Expanded');
	});

	test('@smoke Save keeps a chat width switched from the palette while Settings is open', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=appearance');
		const width = page.getByTestId('settings-chat-width');
		await expect(width).toHaveText('Boxed');

		// The palette opens over the modal, and its action writes the preference at
		// once. The draft was taken before that and still says Boxed.
		await page.keyboard.press('ControlOrMeta+k');
		await page.getByTestId('palette-input').fill('chat width');
		await page.getByTestId('palette-action-switchChatWidth').click();
		await expect(page.getByTestId('palette-input')).toHaveCount(0);
		await expect(page.getByTestId('settings-dirty-appearance')).toHaveCount(0);

		// A Save about another row is not about the width, so it leaves it alone.
		await page.getByTestId('settings-clock24').click();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		await page.reload();
		await page.goto('/?settings=appearance');
		await expect(width).toHaveText('Expanded');
		await expect(page.getByTestId('settings-clock24')).toHaveAttribute('aria-checked', 'false');
	});

	test('@smoke preferences stored without a chat width, or with one this build does not know, read as Boxed', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.emulateMedia({ colorScheme: 'light' });
		// What an install from before the preference existed has stored, then a
		// value a later build might have written.
		for (const state of [{ theme: 'dark' }, { theme: 'dark', chatWidth: 'wide' }]) {
			await page.goto('/');
			await page.evaluate(
				(stored) => localStorage.setItem('factorai.prefs', JSON.stringify(stored)),
				{ state, version: 1 },
			);
			await page.goto('/?settings=appearance');
			// The stored preferences were read: the theme is theirs, not the system's.
			await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
			await expect(page.getByTestId('settings-chat-width')).toHaveText('Boxed');
		}
	});

	test('@smoke the tab digits are one row that refuses to be split', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=keyboard');
		const modal = page.getByTestId('settings-modal');

		const mac = process.platform === 'darwin';
		const defaultDigits = mac ? '⌘ 1–9' : 'Ctrl+1–9';
		const digits = modal.getByTestId('shortcut-switchToTab');
		await expect(digits).toHaveText(defaultDigits);

		// Another row recorded onto one of the nine is refused, not stolen
		// (ADR-0074): the run would be left with a hole in it.
		await modal.getByTestId('shortcut-newSession').click();
		await page.keyboard.press('ControlOrMeta+3');
		await expect(modal.getByTestId('shortcut-refusal-newSession')).toContainText(
			'Switch to tab 1–9',
		);
		await expect(modal.getByTestId('shortcut-newSession')).toHaveText(mac ? '⌘ N' : 'Ctrl+N');
		await expect(digits).toHaveText(defaultDigits);

		// Recording the row with any digit keeps that chord's modifier for all nine.
		await digits.click();
		await page.keyboard.press('Alt+4');
		if (mac) {
			// Option alone types characters on many Mac layouts (ADR-0075).
			await expect(modal.getByTestId('shortcut-refusal-switchToTab')).toContainText(
				'Option with a digit',
			);
			await expect(digits).toHaveText(defaultDigits);
			await digits.click();
			await page.keyboard.press('Control+4');
		}
		await expect(digits).toHaveText(mac ? '⌃ 1–9' : 'Alt+1–9');
	});
});
