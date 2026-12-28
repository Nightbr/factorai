import { expect, test } from '@playwright/test';
import { installMockBridge, type TestFixture } from '../smoke/fixtures';
import { around, shot } from './capture';
import { world } from './world';

type Period = NonNullable<TestFixture['usageHistory']>[string][number];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How much of each agent's plan is used (guide: agents.md, F36). */
test('usage: the popover with a weekly limit open', async ({ page }) => {
	await page.setViewportSize({ width: 1100, height: 800 });
	const fx = world();
	const resets = Date.now() + 2.5 * DAY;
	/** `ago` weeks back, with an answer every half day. */
	const week = (ago: number, days: number, last: number, bend: number): Period => {
		const resetsAt = resets - ago * 7 * DAY;
		const startsAt = resetsAt - 7 * DAY;
		const points = Array.from({ length: days * 2 }, (_, i) => ({
			at: startsAt + (i + 1) * 12 * HOUR,
			percent: Math.round(last * ((i + 1) / (days * 2)) ** bend),
		}));
		return { startsAt, resetsAt, points };
	};
	await installMockBridge(page, {
		...fx,
		usageHistory: {
			'profile-claude:10080': [
				week(3, 7, 64, 1.1),
				week(2, 7, 91, 0.8),
				week(1, 7, 73, 1.4),
				week(0, 4, 58, 1.05),
			],
		},
	});
	await page.goto('/');
	await expect(page.getByTestId('usage-claude')).toHaveText('58%');
	await page.getByTestId('sidebar-usage').click();
	await page
		.getByTestId('usage-profile-profile-claude')
		.getByRole('button', { name: /^Weekly limit/ })
		.click();
	await expect(page.getByTestId('usage-chart')).toContainText('At this pace');
	await page.mouse.move(-10, -10);
	await page.waitForTimeout(400);
	await shot(
		page,
		'agents-usage',
		await around([page.getByTestId('usage-popover'), page.getByTestId('sidebar-usage')], 12),
	);
});
