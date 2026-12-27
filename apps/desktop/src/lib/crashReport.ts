/**
 * The text of a crash report, and the prefilled issue URL that carries it.
 *
 * Pure and in `lib/` rather than inside `ErrorBoundary.tsx` for one reason:
 * these are the only parts of the crash path with anything to get wrong, and
 * this way they are testable in the node environment without rendering a
 * broken React tree or pulling in Monaco's neighbours. Everything the
 * functions need is a parameter — nothing reads `navigator` or a build global.
 */

import type { CommandFailure } from '@lib/commandFailures';

/** Where `Report an issue` goes. The repo is public; the URL is prefilled and
 *  opened in the browser, never submitted for the user. */
const ISSUES_URL = 'https://github.com/Nightbr/factorai/issues/new';

/** The bug form in `.github/ISSUE_TEMPLATE/`. Blank issues are off
 *  (ADR-0070), so a bare `?body=` lands on the template chooser and drops the
 *  report; a form takes its fields by `id` instead. These two ids must match
 *  the form's. */
const BUG_FORM = 'bug.yml';
const FIELD_VERSION = 'version';
const FIELD_WHAT_HAPPENED = 'what-happened';

/** GitHub rejects a title over 256 chars; leave room and keep it scannable. */
const MAX_TITLE = 120;

/** GitHub answers a URL over about 8 KB with an error page and no form. */
const MAX_URL = 8000;

/** The words a page's address can hold in a report. An allowlist, so a route
 *  added later cannot put an id or a path in one. */
const PAGE_WORDS = new Set(['projects', 'sessions', 'routines', 'search']);

/** What the app was doing when the error came. Shapes, sizes and command names:
 *  nothing here may name a project, a path or a session. */
export interface Situation {
	/** `Date.now()`. */
	at: number;
	/** How long the page had been loaded. */
	upMs: number;
	/** From `pageShape`. */
	page: string;
	/** The surfaces that come and go, of those that were there. */
	onScreen: string[];
	width: number;
	height: number;
	pixelRatio: number;
	/** The app's own zoom (F15), 1 being 100%. */
	zoom: number;
	commandFailures: CommandFailure[];
}

/** What every report says about the build it came from. */
export interface BuildContext {
	/** The app version, from the build. */
	version: string;
	/** The update channel the last check asked (ADR-0064), or null when no
	 *  check ran — a dev build, or a crash before the first one. Read from
	 *  `updaterStore`, never from the bridge, which may be what broke. */
	channel: string | null;
	/** `navigator.userAgent` — tells a WebKitGTK bug from a macOS one. */
	userAgent: string;
	situation: Situation;
}

export interface CrashContext extends BuildContext {
	name: string;
	message: string;
	/** The error's own frames, from `stackOf`. */
	stack: string | null;
	/** React's `ErrorInfo.componentStack`. Null when React did not supply one. */
	componentStack: string | null;
}

/**
 * The report body, as markdown.
 *
 * What broke, where, and enough about the build and the moment to place it.
 * This project ships no telemetry, and this is not an exception to it: the user
 * reads this, edits it, and sends it by hand, or does not send it. It ends up in
 * a public issue, so what is added to the error names nothing of theirs.
 */
export function crashReport(ctx: CrashContext): string {
	return [
		'**What happened**',
		'',
		'```',
		`${ctx.name}: ${ctx.message}`,
		'```',
		'',
		'**Stack**',
		'',
		'```',
		// `stackOf` has trimmed it. The first frame keeps the indent the others have.
		ctx.stack ?? '(unavailable)',
		'```',
		'',
		'**Component stack**',
		'',
		'```',
		ctx.componentStack?.trim() || '(unavailable)',
		'```',
		'',
		...environment(ctx),
	].join('\n');
}

/**
 * The same report for an error no boundary caught (F17's window-level half).
 *
 * It has no component stack, because it was not thrown during a render. `text`
 * is the error as the console has it, stack included: the toast shows one line
 * of it, and this is where the rest goes. `count` is how often it has come.
 */
export function errorReport(text: string, build: BuildContext, count = 1): string {
	return [
		'**What happened**',
		'',
		'```',
		text.trim(),
		'```',
		'',
		...environment(build),
		...(count > 1 ? [`- seen ${count} times, this is the first`] : []),
	].join('\n');
}

function environment({ version, channel, userAgent, situation }: BuildContext): string[] {
	const { at, upMs, page, onScreen, width, height, pixelRatio, zoom, commandFailures } = situation;
	return [
		'**Environment**',
		'',
		`- factorai ${version}`,
		`- channel: ${channel ?? 'unknown'}`,
		`- ${userAgent}`,
		`- page: ${[page, ...onScreen].join(', ')}`,
		`- window: ${width}x${height} at ${pixelRatio}x, zoom ${Math.round(zoom * 100)}%`,
		`- at ${new Date(at).toISOString()}, ${span(upMs)} after the window loaded`,
		...commandFailures.map((f) => `- failed ${span(at - f.at)} before: ${f.command} (${f.kind})`),
	];
}

/** `40 ms`, `12 s`, `7 min`, `2 h 13 min`. */
function span(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60_000) return `${Math.floor(ms / 1000)} s`;
	const minutes = Math.floor(ms / 60_000);
	return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Which page an address is, without which project or session:
 *  `#/projects/8f2c…?file=…` is `/projects/:id`. */
export function pageShape(hash: string): string {
	const [path = ''] = hash.replace(/^#/, '').split('?');
	const words = path.split('/').filter(Boolean);
	return `/${words.map((word) => (PAGE_WORDS.has(word) ? word : ':id')).join('/')}`;
}

/**
 * The prefilled issue URL: the bug form, with the title, the version and the
 * report filled in.
 *
 * `encodeURIComponent` is load-bearing rather than tidiness: the shell scope in
 * `tauri.conf.json` is `https?://\w[^\s]*`, so a URL carrying a raw space or
 * newline fails the plugin's regex validation and the click silently does
 * nothing at all. Encoding turns them into `%20` / `%0A`. Both halves are
 * guarded — this function by `crashReport.test.ts`, the scope itself by
 * `src-tauri/tests/shell_open_scope.rs`.
 *
 * Two stacks can be more than a URL holds, so they lose their last frames until
 * it fits. Copy details has all of them.
 */
export function issueUrl(ctx: CrashContext): string {
	for (const frames of [60, 30, 15, 8]) {
		const url = urlFor({
			...ctx,
			stack: firstLines(ctx.stack, frames),
			componentStack: firstLines(ctx.componentStack, frames),
		});
		if (url.length <= MAX_URL) return url;
	}
	// What is left to be too long is the message, or a frame.
	return urlFor({
		...ctx,
		message: ctx.message.slice(0, 500),
		stack: '(too long for a link, Copy details has it)',
		componentStack: firstLines(ctx.componentStack, 8)?.slice(0, 1000) ?? null,
	});
}

function firstLines(text: string | null, count: number): string | null {
	const lines = text?.trimEnd().split('\n') ?? [];
	if (lines.length <= count) return text;
	return [...lines.slice(0, count), `(${lines.length - count} more)`].join('\n');
}

function urlFor(ctx: CrashContext): string {
	const title = encodeURIComponent(`Crash: ${ctx.name}: ${ctx.message}`.slice(0, MAX_TITLE));
	const version = encodeURIComponent(ctx.version);
	const report = encodeURIComponent(crashReport(ctx));
	return `${ISSUES_URL}?template=${BUG_FORM}&title=${title}&${FIELD_VERSION}=${version}&${FIELD_WHAT_HAPPENED}=${report}`;
}
