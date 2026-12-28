/**
 * The release process's decisions, as pure functions (ADR-0064).
 *
 * Everything the workflows decide — which alpha number is next, whether a push
 * changed the app, what the notes say, which alphas to prune — lives here so it
 * can be tested with `node --test` rather than discovered on a release. The
 * workflows call these through `cli.mjs` and do no arithmetic of their own.
 */

/**
 * `v0.49.0-alpha.3` or `0.49.0` as parts, or null for anything else — including
 * `alpha-channel`, the pointer release's tag, which is not a version.
 */
export function parseVersion(text) {
	const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?$/.exec(text);
	if (!m) return null;
	return {
		major: Number(m[1]),
		minor: Number(m[2]),
		patch: Number(m[3]),
		alpha: m[4] === undefined ? null : Number(m[4]),
	};
}

/** `0.49.0` for `v0.49.0-alpha.3` — the stable an alpha is heading for. */
export function baseOf(text) {
	const v = parseVersion(text);
	if (!v) throw new Error(`not a version: ${text}`);
	return `${v.major}.${v.minor}.${v.patch}`;
}

/**
 * SemVer order for the two shapes this repo tags. An alpha sorts below the
 * stable of the same base, which is what keeps `0.50.0` an update for a
 * `0.50.0-alpha.2` install (ADR-0064 consequence 1).
 */
export function compareVersions(a, b) {
	const x = parseVersion(a);
	const y = parseVersion(b);
	if (!x || !y) throw new Error(`cannot compare ${a} and ${b}`);
	for (const key of ['major', 'minor', 'patch']) {
		if (x[key] !== y[key]) return x[key] - y[key];
	}
	if (x.alpha === y.alpha) return 0;
	if (x.alpha === null) return 1;
	if (y.alpha === null) return -1;
	return x.alpha - y.alpha;
}

export function isAlpha(tag) {
	return parseVersion(tag)?.alpha != null;
}

function isStable(tag) {
	const v = parseVersion(tag);
	return v !== null && v.alpha === null;
}

/** The newest tag of one kind, or null. Tags that are not versions are ignored. */
export function newest(tags, kind) {
	const keep = kind === 'alpha' ? isAlpha : isStable;
	const matching = tags.filter(keep);
	if (matching.length === 0) return null;
	return matching.reduce((best, tag) => (compareVersions(tag, best) > 0 ? tag : best));
}

/**
 * The next alpha of `base`: one past the highest `v<base>-alpha.N` already
 * tagged, starting at 1. Counted from the tags rather than a run number, so a
 * re-run or a pruned history can never reuse or skip a number that shipped.
 */
export function nextAlpha(base, tags) {
	let highest = 0;
	for (const tag of tags) {
		const v = parseVersion(tag);
		if (v?.alpha == null) continue;
		if (`${v.major}.${v.minor}.${v.patch}` !== base) continue;
		highest = Math.max(highest, v.alpha);
	}
	return `${base}-alpha.${highest + 1}`;
}

/** What `main` holds after `version` is promoted: the next minor. Patch
 *  versions are unused while hotfixes go forward only (ADR-0064 consequence 2). */
export function nextMinor(version) {
	const v = parseVersion(version);
	if (!v) throw new Error(`not a version: ${version}`);
	return `${v.major}.${v.minor + 1}.0`;
}

/**
 * Paths whose change is never worth an alpha: the specs, the site and prose.
 * The site has its own deployment (`pages.yml`); an alpha built for a roadmap
 * edit would be an 80MB download that changes nothing.
 */
const NOT_THE_APP = [/^specs\//, /^apps\/docs\//, /\.md$/];

export function touchesTheApp(paths) {
	return paths.some((path) => path !== '' && !NOT_THE_APP.some((re) => re.test(path)));
}

/**
 * `feat: x` / `fix(scope)!: y` as a section and a line, or null for every other
 * prefix — refactors, tests, docs and chores are not what a user reads notes for.
 */
function classify(subject) {
	const m = /^(feat|fix)(?:\([^)]*\))?!?:\s*(.+)$/.exec(subject.trim());
	if (!m) return null;
	return { section: m[1], text: m[2].trim() };
}

/** The site the What's new pages are on. */
const SITE = 'https://factorai.build';

/**
 * Where the What's new page of `version` lives, in the repo and on the site
 * (ADR-0123). One page per minor, so a patch would share its minor's.
 */
export function whatsNew(version) {
	const v = parseVersion(version);
	if (!v) throw new Error(`not a version: ${version}`);
	const id = `v${v.major}-${v.minor}`;
	return {
		name: `${v.major}.${v.minor}`,
		file: `apps/docs/docs/releases/${id}.mdx`,
		url: `${SITE}/docs/releases/${id}`,
	};
}

/**
 * The paragraph above a stable's notes: the page's own `description`, or
 * `override`, then the link to the page. Written once, on the page, so the
 * GitHub release, `CHANGELOG.md` and the site open with the same sentence
 * (ADR-0123).
 */
export function releaseHeadline({ version, page, override }) {
	const { name, file, url } = whatsNew(version);
	const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(page)?.[1] ?? '';
	const raw = /^description:[ \t]*(.+)$/m.exec(frontmatter)?.[1].trim() ?? '';
	const description = raw.replace(/^(['"])(.*)\1$/, '$2');
	const lead = override?.trim() || description;
	if (!lead) throw new Error(`${file} has no description to use as the headline`);
	return `${lead}\n\nThe highlights, with pictures: [What's new in ${name}](${url}).`;
}

/**
 * The release notes: an optional headline, then Features and Fixes from the
 * commit subjects since the previous release on the same channel. Written once
 * here and used for both the GitHub release and `CHANGELOG.md`, so nothing is
 * written twice (roadmap item 31a).
 */
export function releaseNotes({ subjects, headline }) {
	const features = [];
	const fixes = [];
	// `git log` lists newest first; notes read in the order things landed.
	for (const subject of [...subjects].reverse()) {
		const entry = classify(subject);
		if (!entry) continue;
		(entry.section === 'feat' ? features : fixes).push(`- ${entry.text}`);
	}
	const parts = [];
	const lead = headline?.trim();
	if (lead) parts.push(lead);
	if (features.length) parts.push(['### Features', '', ...features].join('\n'));
	if (fixes.length) parts.push(['### Fixes', '', ...fixes].join('\n'));
	if (!features.length && !fixes.length) parts.push('No user-facing changes.');
	return `${parts.join('\n\n')}\n`;
}

/**
 * `CHANGELOG.md` with one stable's notes added above the previous stable. The
 * file's preamble — everything before the first `## ` entry — stays on top.
 * Stable only: alphas' notes live on their prereleases and never enter the
 * file (ADR-0064).
 */
export function prependChangelog(existing, { version, date, notes }) {
	const entry = `## ${version} — ${date}\n\n${notes.trim()}\n`;
	const text = existing.trim() === '' ? '# Changelog\n' : existing;
	const first = text.search(/^## /m);
	if (first === -1) return `${text.trimEnd()}\n\n${entry}`;
	return `${text.slice(0, first)}${entry}\n${text.slice(first)}`;
}

/**
 * The alpha tags to delete once `promoted` ships: every alpha whose base is
 * older than the two newest cycles at or below it. Keeping the cycle just
 * promoted and the one before leaves enough to bisect a regression (ADR-0064
 * consequence 3).
 */
export function alphasToPrune(tags, promoted) {
	const atOrBelow = (tag) => compareVersions(baseOf(tag), promoted) <= 0;
	const candidates = tags.filter((tag) => isAlpha(tag) && atOrBelow(tag));
	const bases = [...new Set(candidates.map(baseOf))].sort(compareVersions);
	const kept = new Set(bases.slice(-2));
	return candidates.filter((tag) => !kept.has(baseOf(tag)));
}

/** The first run and two more. v0.58.0-alpha.41, the one alpha re-run by hand
 * before this existed, got no macOS runner twice and built on the third. */
const ALPHA_ATTEMPTS = 3;

/**
 * Whether a failed alpha run is run again without a person (ADR-0113), and why
 * or why not. `alpha-retry.yml` prints the reason either way.
 *
 * Only a run that failed because a hosted runner never picked a job up: GitHub
 * cancels such a job after 15 minutes with no runner and no steps, and the
 * build it never started cannot have been wrong. Anything a job actually ran
 * and failed is left for a person to read.
 *
 * `tags` are the repository's tags and `tag` is this run's. A newer alpha tag
 * means a newer build has started, and publishing this one after it would point
 * the alpha channel backwards.
 */
export function alphaRetry({ attempt, jobs, tag, tags, othersActive }) {
	const no = (reason) => ({ retry: false, reason });
	const failed = jobs.filter((job) => job.conclusion === 'failure').map((job) => job.name);
	if (failed.length) return no(`${failed.join(', ')} failed, which a person has to read`);
	const starved = jobs
		.filter((job) => job.conclusion === 'cancelled' && !job.runner_id && !job.steps?.length)
		.map((job) => job.name);
	if (!starved.length) return no('no job was left without a runner');
	if (attempt >= ALPHA_ATTEMPTS) return no(`${starved.join(', ')} got no runner ${attempt} times`);
	if (!tag) return no('the run tagged no alpha');
	const latest = newest(tags, 'alpha');
	if (latest !== tag) return no(`${latest} is newer than ${tag}`);
	if (othersActive) return no('another alpha run is under way');
	return { retry: true, reason: `${starved.join(', ')} got no runner on attempt ${attempt}` };
}

/** ADR-0098. The updater can choose either key, so a valid generic key
 * cannot compensate for a broken installer-specific one. */
export function assertWindowsUpdate({ manifest, names, version, signature }) {
	const installer = `factorai_${version}_x64-setup.exe`;
	if (
		manifest.version !== version ||
		!names.includes(installer) ||
		!names.includes(`${installer}.sig`) ||
		!signature.trim()
	) {
		throw new Error(`Missing signed Windows installer for ${version}`);
	}
	for (const key of ['windows-x86_64', 'windows-x86_64-nsis']) {
		const item = manifest.platforms[key];
		if (!item?.url?.endsWith(`/${installer}`) || item.signature !== signature) {
			throw new Error(`latest.json entry ${key} must name ${installer} and its signature`);
		}
	}
}
