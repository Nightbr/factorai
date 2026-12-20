import { expect, test } from '@playwright/test';
import {
	FOO_ID,
	ZULU_ID,
	fixtureOneProjectOneSession,
	installMockBridge,
	routineFixture,
	routineRunFixture,
	type TestFixture,
	zuluProject,
} from './fixtures';

/**
 * The global Routines page (specs/05-features.md F22, ADR-0080): every
 * project's routines in one place, reached from the sidebar, and the sessions
 * they started.
 *
 * The per-project tab has its own spec (`routines.spec.ts`); this one covers
 * what only the global page does — the grouping, the Project select, and the
 * Runs tab with its filters, its paging and its two-way links.
 */
const NIGHTLY = routineFixture();
const DIGEST = routineFixture({
	id: 'routine-0000-4000-8000-000000000002',
	projectId: ZULU_ID,
	name: 'Weekly digest',
	cron: '0 9 * * 1',
});

const HOUR = 3_600_000;

const run = routineRunFixture;

function world(extraFooRuns: ReturnType<typeof run>[] = []): TestFixture {
	const base = fixtureOneProjectOneSession();
	const zulu = zuluProject();
	const now = Date.now();
	return {
		...base,
		projects: [...(base.projects ?? []), zulu],
		sessionsByProject: {
			[FOO_ID]: [
				...(base.sessionsByProject?.[FOO_ID] ?? []),
				run('run-foo-1', FOO_ID, NIGHTLY, now - 2 * HOUR, 'Triaged two flaky tests'),
				// A routine deleted since: the link is nulled, the run stays.
				run('run-foo-old', FOO_ID, null, now - 30 * HOUR, 'Old cleanup'),
				...extraFooRuns,
			],
			[ZULU_ID]: [run('run-zulu-1', ZULU_ID, DIGEST, now - HOUR, 'Wrote the weekly digest')],
		},
		routinesByProject: { [FOO_ID]: [NIGHTLY], [ZULU_ID]: [DIGEST] },
	};
}

test.describe('the sidebar entry', () => {
	test('@smoke `Routines` sits above PROJECTS and opens the page', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/');
		const entry = page.getByTestId('sidebar-routines');
		await expect(entry).toBeVisible();
		await entry.click();
		await expect(page).toHaveURL(/#\/routines/);
		await expect(page.getByRole('heading', { name: 'Routines' })).toBeVisible();
		// Highlighted while you are on it, and only then.
		await expect(entry).toHaveAttribute('data-status', 'active');
		await page.goto('/#/');
		await expect(entry).not.toHaveAttribute('data-status', 'active');
	});

	test('@smoke the collapsed rail routes to the same page', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/');
		await page.getByRole('button', { name: 'Collapse sidebar' }).click();
		await page.getByTestId('rail-routines').click();
		await expect(page).toHaveURL(/#\/routines/);
	});
});

test.describe('the Routines tab', () => {
	test('@smoke `New routine` starts in the project you came from', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto(`/#/projects/${ZULU_ID}`);
		await page.getByTestId('sidebar-routines').click();
		await page.getByTestId('new-routine').click();
		await expect(page.getByTestId('routine-project')).toContainText('zulu');
	});

	test('@smoke a routine in a project whose folder is gone can still be edited', async ({
		page,
	}) => {
		const w = world();
		await installMockBridge(page, {
			...w,
			projects: (w.projects ?? []).map((p) => (p.id === ZULU_ID ? { ...p, missing: true } : p)),
		});
		await page.goto('/#/routines');
		await page.getByRole('button', { name: 'Edit Weekly digest' }).click();
		await expect(page.getByTestId('routine-project')).toBeDisabled();
		await expect(page.getByTestId('routine-project')).toContainText('zulu');
	});

	test('@smoke one section per project, each with its own routines', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/routines');
		await expect(page.getByTestId('routines-tab-routines')).toHaveAttribute(
			'aria-selected',
			'true',
		);
		const foo = page.getByTestId(`routines-section-${FOO_ID}`);
		const zulu = page.getByTestId(`routines-section-${ZULU_ID}`);
		await expect(foo.getByText('Nightly triage')).toBeVisible();
		await expect(zulu.getByText('Weekly digest')).toBeVisible();
		await expect(foo.getByText('Weekly digest')).toBeHidden();
	});

	test('@smoke no routine anywhere gets the hero', async ({ page }) => {
		await installMockBridge(page, { ...world(), routinesByProject: {} });
		await page.goto('/#/routines');
		await expect(page.getByText('No routines yet')).toBeVisible();
		await expect(page.getByTestId('new-routine-empty')).toBeVisible();
	});

	test('@smoke `New routine` asks which project, and the routine lands there', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/routines');
		await page.getByTestId('new-routine').click();
		await page.getByTestId('routine-project').click();
		await page.getByRole('option', { name: 'zulu' }).click();
		await page.getByTestId('routine-name').fill('Dependency audit');
		await page.getByTestId('routine-prompt').fill('Check for outdated dependencies.');
		await page.getByTestId('routine-save').click();
		await expect(page.getByTestId('routine-editor')).toBeHidden();
		await expect(
			page.getByTestId(`routines-section-${ZULU_ID}`).getByText('Dependency audit'),
		).toBeVisible();
	});

	test('@smoke editing keeps the routine in its project', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/routines');
		await page.getByRole('button', { name: 'Edit Weekly digest' }).click();
		await expect(page.getByTestId('routine-project')).toBeDisabled();
		await expect(page.getByTestId('routine-project')).toContainText('zulu');
	});

	test('@smoke `View runs` lands on Runs, filtered to that routine', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/routines');
		await page.getByTestId(`routine-view-runs-${NIGHTLY.id}`).click();
		await expect(page).toHaveURL(/tab=runs/);
		await expect(page.getByTestId('run-run-foo-1')).toBeVisible();
		await expect(page.getByTestId('run-run-zulu-1')).toBeHidden();
	});
});

test.describe('the Runs tab', () => {
	test('@smoke every project, newest first, human sessions left out', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/routines?tab=runs');
		const rows = page.getByTestId('routine-runs').locator('li');
		await expect(rows).toHaveCount(3);
		await expect(rows.nth(0)).toContainText('Wrote the weekly digest');
		await expect(rows.nth(1)).toContainText('Triaged two flaky tests');
		await expect(rows.nth(2)).toContainText('Old cleanup');
		await expect(page.getByText('Refactor the auth middleware')).toBeHidden();
	});

	test('@smoke a run whose routine was deleted says so, and still opens', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/routines?tab=runs');
		const row = page.getByTestId('run-run-foo-old');
		await expect(row).toContainText('Deleted routine');
		await row.getByText('Old cleanup').click();
		await expect(page).toHaveURL(new RegExp(`/projects/${FOO_ID}/sessions/run-foo-old`));
	});

	test('@smoke filters by project, and by deleted routines', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/routines?tab=runs');

		await page.getByTestId('runs-filter-project').click();
		await page.getByRole('option', { name: 'zulu' }).click();
		await expect(page).toHaveURL(new RegExp(`project=${ZULU_ID}`));
		await expect(page.getByTestId('routine-runs').locator('li')).toHaveCount(1);
		await expect(page.getByTestId('run-run-zulu-1')).toBeVisible();

		await page.getByTestId('runs-filter-project').click();
		await page.getByRole('option', { name: 'All projects' }).click();
		await page.getByTestId('runs-filter-routine').click();
		await page.getByRole('option', { name: 'Deleted routines' }).click();
		await expect(page.getByTestId('routine-runs').locator('li')).toHaveCount(1);
		await expect(page.getByTestId('run-run-foo-old')).toBeVisible();
	});

	test('@smoke a run opens its session, and its routine name goes back to it', async ({ page }) => {
		await installMockBridge(page, world());
		await page.goto('/#/routines?tab=runs');
		await page.getByTestId(`run-routine-run-zulu-1`).click();
		await expect(page).toHaveURL(/tab=routines/);
		await expect(page.getByTestId(`routine-${DIGEST.id}`)).toHaveAttribute(
			'data-highlighted',
			'true',
		);

		await page.getByTestId('routines-tab-runs').click();
		await page.getByText('Wrote the weekly digest').click();
		await expect(page).toHaveURL(new RegExp(`/projects/${ZULU_ID}/sessions/run-zulu-1`));
	});

	test('@smoke a hundred at a time, and `Show more` loads the rest', async ({ page }) => {
		const now = Date.now();
		const many = Array.from({ length: 105 }, (_, i) =>
			run(`bulk-${String(i).padStart(3, '0')}`, FOO_ID, NIGHTLY, now - (3 + i) * HOUR, `Bulk ${i}`),
		);
		await installMockBridge(page, world(many));
		await page.goto(`/#/routines?tab=runs&routine=${NIGHTLY.id}`);
		const rows = page.getByTestId('routine-runs').locator('li');
		await expect(rows).toHaveCount(100);
		await page.getByTestId('runs-more').click();
		await expect(rows).toHaveCount(106);
		await expect(page.getByTestId('runs-more')).toBeHidden();
	});

	test('@smoke a live run the index has not seen comes first, under its routine and time', async ({
		page,
	}) => {
		const live = 'ffffffff-0000-4000-8000-00000000000f';
		await installMockBridge(page, {
			...world(),
			pendingRoutineFires: [
				{
					routineId: NIGHTLY.id,
					routineName: NIGHTLY.name,
					projectId: FOO_ID,
					sessionId: live,
					prompt: NIGHTLY.prompt,
					cwd: '/home/alice/code/foo',
					openTab: false,
				},
			],
		});
		await page.goto('/#/routines?tab=runs');
		const rows = page.getByTestId('routine-runs').locator('li');
		await expect(rows).toHaveCount(4);
		await expect(rows.nth(0)).toHaveAttribute('data-testid', `run-${live}`);
		await expect(rows.nth(0)).toContainText(`${NIGHTLY.name} ·`);

		// Filters apply to it as to any run.
		await page.getByTestId('runs-filter-project').click();
		await page.getByRole('option', { name: 'zulu' }).click();
		await expect(page.getByTestId(`run-${live}`)).toBeHidden();
		await page.getByTestId('runs-filter-project').click();
		await page.getByRole('option', { name: 'All projects' }).click();
		await page.getByTestId('runs-filter-routine').click();
		await page.getByRole('option', { name: 'Deleted routines' }).click();
		await expect(page.getByTestId(`run-${live}`)).toBeHidden();
	});

	test('@smoke an untitled run of a deleted routine is named for when it ran, not its id', async ({
		page,
	}) => {
		await installMockBridge(
			page,
			world([run('run-foo-untitled', FOO_ID, null, Date.now() - 40 * HOUR)]),
		);
		await page.goto('/#/routines?tab=runs');
		const row = page.getByTestId('run-run-foo-untitled');
		await expect(row).toContainText('Deleted routine ·');
		await expect(row).not.toContainText('run-foo-untitled');
	});

	test('@smoke a failed read says so rather than claiming nothing ran', async ({ page }) => {
		await installMockBridge(page, {
			...world(),
			routineRunsFail: { kind: 'Db', message: 'disk I/O error' },
		});
		await page.goto('/#/routines?tab=runs');
		// TanStack Query retries a failed read three times with backoff (about
		// seven seconds) before it reports the error, so this waits past that.
		await expect(page.getByTestId('runs-error')).toContainText('disk I/O error', {
			timeout: 15_000,
		});
		await expect(page.getByText('No runs yet')).toBeHidden();
	});
});
