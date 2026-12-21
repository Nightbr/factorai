import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type CrashContext, crashReport, errorReport, issueUrl } from './crashReport';

function ctx(over: Partial<CrashContext> = {}): CrashContext {
	return {
		name: 'TypeError',
		message: "Cannot read properties of undefined (reading 'status')",
		componentStack: '\n    at SessionHeader (session.tsx:118)\n    at Shell\n',
		version: '0.1.0',
		channel: 'alpha',
		userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15',
		...over,
	};
}

describe('crashReport', () => {
	it('carries what is needed to place the crash', () => {
		const body = crashReport(ctx());
		expect(body).toContain('TypeError: Cannot read properties of undefined');
		expect(body).toContain('at SessionHeader (session.tsx:118)');
		expect(body).toContain('factorai 0.1.0');
		expect(body).toContain('channel: alpha');
		expect(body).toContain('AppleWebKit');
	});

	it('names the channel as unknown when no update check ran', () => {
		expect(crashReport(ctx({ channel: null }))).toContain('channel: unknown');
	});

	it('says so rather than leaving a blank block when React gave no stack', () => {
		expect(crashReport(ctx({ componentStack: null }))).toContain('(unavailable)');
		// An all-whitespace stack is the same nothing, and must not produce an
		// empty fence either.
		expect(crashReport(ctx({ componentStack: '   \n  ' }))).toContain('(unavailable)');
	});
});

describe('issueUrl', () => {
	/** The rule the shell scope in tauri.conf.json enforces:
	 *  `https?://\w[^\s]*`. A single raw space and the click does nothing. */
	const SHELL_SCOPE = /^((mailto:|tel:)[\w+][^\s]*|https?:\/\/\w[^\s]*|\/[\w.][^\n]*)$/;

	it('produces a url the shell open scope accepts', () => {
		expect(issueUrl(ctx())).toMatch(SHELL_SCOPE);
	});

	it('survives the characters that would otherwise break the scope', () => {
		// Newlines, spaces, quotes, `#`, `&` — everything a real stack contains.
		const nasty = issueUrl(
			ctx({
				message: 'a "quoted" thing & a #hash',
				componentStack: 'line one\n    line two\n\ttabbed',
			}),
		);
		expect(nasty).toMatch(SHELL_SCOPE);
		expect(nasty).not.toMatch(/\s/);
	});

	it('opens the bug form and fills the fields it has', () => {
		const params = new URL(issueUrl(ctx())).searchParams;
		expect(issueUrl(ctx())).toContain('https://github.com/Nightbr/factorai/issues/new?');
		// Blank issues are off, so without a template the report is dropped.
		expect(params.get('template')).toBe('bug.yml');
		expect(params.get('title')).toMatch(/^Crash: /);
		expect(params.get('version')).toBe(ctx().version);
		expect(params.get('what-happened')).toBe(crashReport(ctx()));
		expect(params.has('body')).toBe(false);
	});

	it('names fields the bug form actually has', () => {
		const form = readFileSync(
			join(import.meta.dirname, '../../../../.github/ISSUE_TEMPLATE/bug.yml'),
			'utf8',
		);
		for (const id of ['version', 'what-happened']) {
			expect(form).toMatch(new RegExp(`^\\s+id: ${id}$`, 'm'));
		}
	});

	it('caps a runaway title', () => {
		const url = issueUrl(ctx({ message: 'x'.repeat(500) }));
		const title = new URL(url).searchParams.get('title') ?? '';
		expect(title.length).toBeLessThanOrEqual(120);
		// The report is not capped — that is where the detail belongs.
		expect((new URL(url).searchParams.get('what-happened') ?? '').length).toBeGreaterThan(120);
	});
});

describe('errorReport', () => {
	it('carries the whole error and the build, and claims no component stack', () => {
		const body = errorReport('TypeError: boom\n    at tick (poll.ts:4)', ctx());
		expect(body).toContain('TypeError: boom\n    at tick (poll.ts:4)');
		expect(body).toContain('- factorai 0.1.0');
		expect(body).toContain('- channel: alpha');
		expect(body).not.toContain('Component stack');
	});
});
