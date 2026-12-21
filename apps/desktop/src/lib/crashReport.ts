/**
 * The text of a crash report, and the prefilled issue URL that carries it.
 *
 * Pure and in `lib/` rather than inside `ErrorBoundary.tsx` for one reason:
 * these are the only parts of the crash path with anything to get wrong, and
 * this way they are testable in the node environment without rendering a
 * broken React tree or pulling in Monaco's neighbours. Everything the
 * functions need is a parameter — nothing reads `navigator` or a build global.
 */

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
}

export interface CrashContext extends BuildContext {
	name: string;
	message: string;
	/** React's `ErrorInfo.componentStack`. Null when React did not supply one. */
	componentStack: string | null;
}

/**
 * The report body, as markdown.
 *
 * Deliberately small: what broke, where, and enough about the build to place
 * it. Nothing is collected that the user has not already read on screen — this
 * project ships no telemetry, and this is not an exception to it. The user reads
 * this, edits it, and sends it by hand, or does not send it.
 */
export function crashReport(ctx: CrashContext): string {
	return [
		'**What happened**',
		'',
		'```',
		`${ctx.name}: ${ctx.message}`,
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
 * of it, and this is where the rest goes.
 */
export function errorReport(text: string, build: BuildContext): string {
	return ['**What happened**', '', '```', text.trim(), '```', '', ...environment(build)].join('\n');
}

function environment(build: BuildContext): string[] {
	return [
		'**Environment**',
		'',
		`- factorai ${build.version}`,
		`- channel: ${build.channel ?? 'unknown'}`,
		`- ${build.userAgent}`,
	];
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
 */
export function issueUrl(ctx: CrashContext): string {
	const title = encodeURIComponent(`Crash: ${ctx.name}: ${ctx.message}`.slice(0, MAX_TITLE));
	const version = encodeURIComponent(ctx.version);
	const report = encodeURIComponent(crashReport(ctx));
	return `${ISSUES_URL}?template=${BUG_FORM}&title=${title}&${FIELD_VERSION}=${version}&${FIELD_WHAT_HAPPENED}=${report}`;
}
