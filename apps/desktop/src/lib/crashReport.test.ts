import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	type CrashContext,
	crashReport,
	errorReport,
	issueUrl,
	pageShape,
	type Situation,
} from './crashReport';

const AT = Date.UTC(2026, 11, 27, 19, 43, 34);

function situation(over: Partial<Situation> = {}): Situation {
	return {
		at: AT,
		upMs: 8_000_000,
		page: '/projects/:id',
		onScreen: ['file viewer', 'file panel (graph)'],
		width: 1440,
		height: 900,
		pixelRatio: 2,
		zoom: 1.1,
		commandFailures: [],
		...over,
	};
}

function ctx(over: Partial<CrashContext> = {}): CrashContext {
	return {
		name: 'TypeError',
		message: "Cannot read properties of undefined (reading 'status')",
		stack: '    at badge (status.ts:12)',
		componentStack: '\n    at SessionHeader (session.tsx:118)\n    at Shell\n',
		situation: situation(),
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
		// Both stacks: the frame that threw, and the component it was drawing.
		expect(body).toContain('at badge (status.ts:12)');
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

describe('what the app was doing', () => {
	const lines = (over: Partial<Situation> = {}) =>
		errorReport('boom', ctx({ situation: situation(over) })).split('\n');

	it('has the page, the surfaces, the window and the moment', () => {
		expect(lines()).toEqual(
			expect.arrayContaining([
				'- page: /projects/:id, file viewer, file panel (graph)',
				'- window: 1440x900 at 2x, zoom 110%',
				'- at 2026-12-27T19:43:34.000Z, 2 h 13 min after the window loaded',
			]),
		);
	});

	it('names the commands that failed just before, and when', () => {
		const commandFailures = [
			{ command: 'git_status', kind: 'Git', at: AT - 12_300 },
			{ command: 'read_dir', kind: 'NotFound', at: AT - 40 },
		];
		expect(lines({ commandFailures })).toEqual(
			expect.arrayContaining([
				'- failed 12 s before: git_status (Git)',
				'- failed 40 ms before: read_dir (NotFound)',
			]),
		);
	});

	it('says how often the error came, once it has come twice', () => {
		expect(errorReport('boom', ctx(), 3)).toContain('- seen 3 times');
		expect(errorReport('boom', ctx())).not.toContain('seen');
	});
});

describe('pageShape', () => {
	it.each([
		['', '/'],
		['#/', '/'],
		['#/routines', '/routines'],
		['#/projects/8f2c/sessions/a1b2', '/projects/:id/sessions/:id'],
	])('%s is %s', (hash, shape) => {
		expect(pageShape(hash)).toBe(shape);
	});

	it('leaves out what a report may not name: a path, a search, a page it does not know', () => {
		expect(pageShape('#/projects/8f2c?file=/home/alice/secret.ts')).toBe('/projects/:id');
		expect(pageShape('#/search?q=acme')).toBe('/search');
		expect(pageShape('#/acme/roadmap')).toBe('/:id/:id');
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

	it('loses the last frames of long stacks rather than outgrow what GitHub takes', () => {
		const long = (name: string) =>
			Array.from({ length: 200 }, (_, i) => `    at ${name}${i} (index-BxYz.js:12:${i})`).join(
				'\n',
			);
		const url = issueUrl(ctx({ stack: long('frame'), componentStack: long('Part') }));
		expect(url.length).toBeLessThanOrEqual(8000);
		const report = new URL(url).searchParams.get('what-happened') ?? '';
		expect(report).toContain('at frame0 ');
		expect(report).toContain('at Part0 ');
		expect(report).toMatch(/\(\d+ more\)/);
		// The environment comes after the stacks, and is not what goes.
		expect(report).toContain('- channel: alpha');
	});

	it('still fits when the message alone is too long', () => {
		const url = issueUrl(ctx({ message: 'é'.repeat(20_000), stack: 'x'.repeat(20_000) }));
		expect(url.length).toBeLessThanOrEqual(8000);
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
