import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	alphaRetry,
	alphasToPrune,
	assertWindowsUpdate,
	baseOf,
	compareVersions,
	newest,
	nextAlpha,
	nextMinor,
	parseVersion,
	prependChangelog,
	releaseHeadline,
	releaseNotes,
	touchesTheApp,
	whatsNew,
} from './lib.mjs';

describe('versions', () => {
	it('reads the two shapes this repo tags and nothing else', () => {
		assert.deepEqual(parseVersion('v0.49.0-alpha.3'), { major: 0, minor: 49, patch: 0, alpha: 3 });
		assert.deepEqual(parseVersion('0.48.2'), { major: 0, minor: 48, patch: 2, alpha: null });
		assert.equal(parseVersion('alpha-channel'), null);
		assert.equal(parseVersion('v0.49.0-beta.1'), null);
	});

	it('sorts an alpha below its own stable and above the previous one', () => {
		assert.ok(compareVersions('0.49.0-alpha.1', '0.48.2') > 0);
		assert.ok(compareVersions('0.49.0-alpha.9', '0.49.0') < 0);
		assert.ok(compareVersions('0.49.0-alpha.10', '0.49.0-alpha.9') > 0);
		assert.equal(compareVersions('v0.49.0', '0.49.0'), 0);
	});

	it('finds the newest of a kind, ignoring the pointer tag', () => {
		const tags = ['v0.48.2', 'v0.49.0-alpha.2', 'alpha-channel', 'v0.49.0-alpha.10', 'v0.48.10'];
		assert.equal(newest(tags, 'alpha'), 'v0.49.0-alpha.10');
		assert.equal(newest(tags, 'stable'), 'v0.48.10');
		assert.equal(newest(['v0.48.2'], 'alpha'), null);
	});

	it('numbers alphas from the tags of the same base', () => {
		assert.equal(nextAlpha('0.49.0', []), '0.49.0-alpha.1');
		assert.equal(
			nextAlpha('0.49.0', ['v0.49.0-alpha.1', 'v0.49.0-alpha.4', 'v0.48.0-alpha.9']),
			'0.49.0-alpha.5',
		);
	});

	it('bumps main to the next minor after a promote', () => {
		assert.equal(nextMinor('0.49.0'), '0.50.0');
		assert.equal(baseOf('v0.49.0-alpha.3'), '0.49.0');
	});
});

describe('touchesTheApp', () => {
	it('skips a push that only moved specs, the site or prose', () => {
		assert.equal(
			touchesTheApp(['specs/roadmap/TODO.md', 'apps/docs/docs/intro.mdx', 'README.md']),
			false,
		);
		assert.equal(touchesTheApp([]), false);
	});

	it('builds for anything else', () => {
		assert.equal(touchesTheApp(['specs/05-features.md', 'apps/desktop/src/App.tsx']), true);
		assert.equal(touchesTheApp(['.github/workflows/release.yml']), true);
	});
});

describe('releaseNotes', () => {
	const subjects = [
		'fix: wait for Codex version probe to exit cleanly',
		'docs: roadmap',
		'feat(site): the site counts page views',
		'refactor: tidy',
		'fix!: a Codex session keeps taking keystrokes',
	];

	it('groups feat and fix in landing order and drops the rest', () => {
		assert.equal(
			releaseNotes({ subjects }),
			[
				'### Features',
				'',
				'- the site counts page views',
				'',
				'### Fixes',
				'',
				'- a Codex session keeps taking keystrokes',
				'- wait for Codex version probe to exit cleanly',
				'',
			].join('\n'),
		);
	});

	it('puts a headline on top and says when nothing user-facing changed', () => {
		assert.equal(
			releaseNotes({ subjects: ['chore: x'], headline: '  Channels. ' }),
			'Channels.\n\nNo user-facing changes.\n',
		);
	});
});

describe("the What's new page", () => {
	const page = (description) =>
		`---\nid: v0-59\n${description}\n---\n\ndescription: not this one\n`;
	const link =
		"The highlights, with pictures: [What's new in 0.59](https://factorai.build/docs/releases/v0-59).";

	it('is one page per minor', () => {
		assert.deepEqual(whatsNew('0.59.0'), {
			name: '0.59',
			file: 'apps/docs/docs/releases/v0-59.mdx',
			url: 'https://factorai.build/docs/releases/v0-59',
		});
		assert.throws(() => whatsNew('alpha-channel'), /not a version/);
	});

	it('gives the notes its description and its link', () => {
		const version = '0.59.0';
		assert.equal(
			releaseHeadline({ version, page: page('description: Chat, and usage.') }),
			`Chat, and usage.\n\n${link}`,
		);
		assert.equal(
			releaseHeadline({ version, page: page('description: "Chat: an agent\'s other view."') }),
			`Chat: an agent's other view.\n\n${link}`,
		);
	});

	it('lets a typed headline replace the description, and a blank one not', () => {
		const args = { version: '0.59.0', page: page('description: Chat.') };
		assert.equal(releaseHeadline({ ...args, override: 'Typed.' }), `Typed.\n\n${link}`);
		assert.equal(releaseHeadline({ ...args, override: ' ' }), `Chat.\n\n${link}`);
	});

	it('refuses a page with no description', () => {
		assert.throws(
			() => releaseHeadline({ version: '0.59.0', page: page('title: x') }),
			/v0-59\.mdx has no description/,
		);
	});
});

describe('prependChangelog', () => {
	it('starts the file and then adds each stable on top of the last', () => {
		const first = prependChangelog('', { version: '0.49.0', date: '2026-09-23', notes: 'A.' });
		assert.equal(first, '# Changelog\n\n## 0.49.0 — 2026-09-23\n\nA.\n');
		const second = prependChangelog(first, {
			version: '0.50.0',
			date: '2026-10-01',
			notes: 'B.\n',
		});
		assert.equal(
			second,
			'# Changelog\n\n## 0.50.0 — 2026-10-01\n\nB.\n\n## 0.49.0 — 2026-09-23\n\nA.\n',
		);
	});

	it('keeps the preamble above the entries', () => {
		const seeded = '# Changelog\n\nIntro.\n';
		const once = prependChangelog(seeded, { version: '0.49.0', date: 'd1', notes: 'A.' });
		assert.equal(once, '# Changelog\n\nIntro.\n\n## 0.49.0 — d1\n\nA.\n');
		const twice = prependChangelog(once, { version: '0.50.0', date: 'd2', notes: 'B.' });
		assert.equal(twice, '# Changelog\n\nIntro.\n\n## 0.50.0 — d2\n\nB.\n\n## 0.49.0 — d1\n\nA.\n');
	});
});

describe('alphasToPrune', () => {
	it('keeps the promoted cycle and the one before, and no stable or pointer tag', () => {
		const tags = [
			'v0.47.0-alpha.1',
			'v0.48.0-alpha.1',
			'v0.48.0-alpha.2',
			'v0.49.0-alpha.1',
			'v0.49.0',
			'alpha-channel',
			'v0.48.0',
		];
		assert.deepEqual(alphasToPrune(tags, '0.49.0'), ['v0.47.0-alpha.1']);
		assert.deepEqual(alphasToPrune(tags.slice(3), '0.49.0'), []);
	});

	it('never prunes an alpha newer than what was promoted', () => {
		assert.deepEqual(
			alphasToPrune(['v0.48.0-alpha.1', 'v0.49.0-alpha.1', 'v0.50.0-alpha.1'], '0.49.0'),
			[],
		);
	});
});

describe('the Windows updater release gate', () => {
	function draft(version = '0.58.0-alpha.3') {
		const installer = `factorai_${version}_x64-setup.exe`;
		const signature = 'signed';
		const update = { signature, url: `https://example.org/download/${installer}` };
		return {
			version,
			signature,
			names: [installer, `${installer}.sig`],
			manifest: {
				version,
				platforms: {
					'windows-x86_64': { ...update },
					'windows-x86_64-nsis': { ...update },
				},
			},
		};
	}

	it('accepts a consistent installer and manifest for either channel', () => {
		for (const version of ['0.58.0-alpha.3', '0.58.0']) {
			assert.doesNotThrow(() => assertWindowsUpdate(draft(version)));
		}
	});

	it('rejects a bootstrapper, a missing signature or a missing platform', () => {
		const release = draft();
		assert.throws(() => assertWindowsUpdate({ ...release, names: ['factorai-setup.exe'] }));
		assert.throws(() => assertWindowsUpdate({ ...release, signature: '' }));
		delete release.manifest.platforms['windows-x86_64'];
		assert.throws(() => assertWindowsUpdate(release));
	});

	it('refuses to publish a stale NSIS entry even when the generic key is right', () => {
		const release = draft();
		release.manifest.platforms['windows-x86_64-nsis'].signature = 'previous signature';
		assert.throws(() => assertWindowsUpdate(release));
	});
});

describe('retrying an alpha', () => {
	const ran = (name, conclusion) => ({ name, conclusion, runner_id: 1000003518, steps: [{}] });
	// What the API returns for a job no runner picked up, read from run 52134697198.
	const starved = (name) => ({ name, conclusion: 'cancelled', runner_id: 0, steps: [] });
	const tags = ['v0.58.0', 'v0.59.0-alpha.14', 'v0.59.0-alpha.15', 'alpha-channel'];
	const run = (over = {}) => ({
		attempt: 1,
		tag: 'v0.59.0-alpha.15',
		tags,
		othersActive: false,
		jobs: [
			ran('Release / Linux (x86_64)', 'success'),
			ran('Release / Windows (x86_64)', 'success'),
			starved('Release / macOS (universal)'),
			{ name: 'Release / Publish the release', conclusion: 'skipped', runner_id: null, steps: [] },
		],
		...over,
	});

	it('retries the newest alpha when a job got no runner', () => {
		assert.deepEqual(alphaRetry(run()), {
			retry: true,
			reason: 'Release / macOS (universal) got no runner on attempt 1',
		});
		assert.equal(alphaRetry(run({ attempt: 2 })).retry, true);
	});

	it('gives up after the third attempt', () => {
		assert.equal(alphaRetry(run({ attempt: 3 })).retry, false);
	});

	it('leaves a build that ran and failed for a person', () => {
		const jobs = [
			ran('Release / macOS (universal)', 'failure'),
			starved('Release / Windows (x86_64)'),
		];
		const verdict = alphaRetry(run({ jobs }));
		assert.equal(verdict.retry, false);
		assert.match(verdict.reason, /macOS \(universal\) failed/);
	});

	it('leaves a job a person or a newer run cancelled part-way', () => {
		const jobs = [ran('Release / macOS (universal)', 'cancelled')];
		assert.equal(alphaRetry(run({ jobs })).retry, false);
	});

	it('never publishes an alpha behind a newer one', () => {
		assert.equal(alphaRetry(run({ tag: 'v0.59.0-alpha.14' })).retry, false);
		assert.equal(alphaRetry(run({ othersActive: true })).retry, false);
		assert.equal(alphaRetry(run({ tag: null })).retry, false);
	});
});
