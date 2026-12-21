import { describe, expect, it } from 'vitest';
import {
	type PaletteInput,
	EMPTY_RECENT_SESSIONS,
	fuzzyScore,
	rankPalette,
	rankProjects,
	sessionLabel,
} from './paletteRank';

function input(overrides: Partial<PaletteInput> = {}): PaletteInput {
	return {
		query: '',
		sessions: [],
		projects: [],
		routines: [],
		attention: [],
		contentHits: [],
		actions: [],
		...overrides,
	};
}

const projects = [
	{ id: 'p-app', displayName: 'factorai', lastSessionAt: 300 },
	{ id: 'p-site', displayName: 'website', lastSessionAt: 500 },
	{ id: 'p-old', displayName: 'archive', lastSessionAt: null },
];

function session(id: string, title: string, updatedAt: number, projectId = 'p-app') {
	return { id, projectId, title, updatedAt };
}

describe('fuzzyScore', () => {
	it('matches a subsequence, ignoring case', () => {
		expect(fuzzyScore('fxt', 'Fix the test')).not.toBeNull();
		expect(fuzzyScore('FIX', 'fix the test')).not.toBeNull();
	});

	it('refuses text that does not hold every character in order', () => {
		expect(fuzzyScore('tfx', 'fix the test')).toBeNull();
		expect(fuzzyScore('fixz', 'fix the test')).toBeNull();
	});

	it('scores a prefix above the same letters mid-word', () => {
		const prefix = fuzzyScore('test', 'test the palette') ?? 0;
		const inside = fuzzyScore('test', 'contested palette') ?? 0;
		expect(prefix).toBeGreaterThan(inside);
	});

	it('scores a contiguous run above scattered letters', () => {
		const run = fuzzyScore('pal', 'command palette') ?? 0;
		const scattered = fuzzyScore('pal', 'pick a lane') ?? 0;
		expect(run).toBeGreaterThan(scattered);
	});

	it('scores word starts above letters inside words', () => {
		const starts = fuzzyScore('cp', 'command palette') ?? 0;
		const inside = fuzzyScore('cp', 'scope') ?? 0;
		expect(starts).toBeGreaterThan(inside);
	});
});

describe('sessionLabel', () => {
	it('falls back to the short id for an untitled session, as the sidebar does', () => {
		expect(sessionLabel({ id: 'abcdef1234', title: '  ' })).toBe('abcdef12');
		expect(sessionLabel({ id: 'abcdef1234', title: 'Fix it' })).toBe('Fix it');
	});
});

describe('rankPalette, empty field', () => {
	it('puts the sessions waiting on the human first, then the most recent', () => {
		const result = rankPalette(
			input({
				projects,
				sessions: [
					session('new', 'Newest', 900),
					session('mid', 'Middle', 500),
					session('ask', 'Asks', 100),
				],
				attention: [{ id: 'ask', projectId: 'p-app', reason: 'ready', at: 10 }],
			}),
		);
		expect(result.sessions.map((e) => e.id)).toEqual(['ask', 'new', 'mid']);
		expect(result.sessions[0]?.target?.reason).toBe('ready');
	});

	it('shows at most the recent cap besides the ones waiting on the human', () => {
		const many = Array.from({ length: 20 }, (_, i) => session(`s${i}`, `S${i}`, 1000 - i));
		const result = rankPalette(
			input({
				projects,
				sessions: many,
				attention: [{ id: 's19', projectId: 'p-app', reason: 'ready', at: 10 }],
			}),
		);
		expect(result.sessions).toHaveLength(EMPTY_RECENT_SESSIONS + 1);
		expect(result.sessions[0]?.id).toBe('s19');
		expect(result.sessions.at(-1)?.id).toBe(`s${EMPTY_RECENT_SESSIONS - 1}`);
	});

	it('promotes unindexed requests exactly once and leaves typed search alone', () => {
		const args = input({
			projects,
			sessions: [session('new', 'Task', 500), session('old', 'Task', 200)],
			attention: [
				{ id: 'pending', projectId: 'p-site', reason: 'permission', at: 1 },
				{ id: 'old', projectId: 'p-app', reason: 'error', at: 2 },
			],
			routineOrigins: { pending: { routineName: 'Nightly triage' } },
		});
		const empty = rankPalette(args);
		expect(empty.sessions.map((s) => s.id)).toEqual(['pending', 'old', 'new']);
		expect(empty.sessions[0]?.label).toBe('Nightly triage');
		const typed = rankPalette({ ...args, query: 'task' });
		expect(typed.sessions.map((s) => s.id)).toEqual(['new', 'old']);
		expect(typed.sessions.every((s) => !s.target)).toBe(true);
	});

	it('lists projects by recent activity and no routines', () => {
		const result = rankPalette(
			input({
				projects,
				routines: [{ id: 'r', projectId: 'p-app', name: 'Nightly', enabled: true }],
			}),
		);
		expect(result.projects.map((e) => e.id)).toEqual(['p-site', 'p-app', 'p-old']);
		expect(result.routines).toEqual([]);
	});

	it('names the project a session or routine belongs to', () => {
		const result = rankPalette(
			input({
				query: 'night',
				projects,
				sessions: [session('s', 'Nightly run', 1, 'p-site')],
				routines: [{ id: 'r', projectId: 'p-app', name: 'Nightly', enabled: true }],
			}),
		);
		expect(result.sessions[0]?.detail).toBe('website');
		expect(result.routines[0]?.detail).toBe('factorai');
	});
});

describe('rankPalette, typing', () => {
	it('matches every session, not only the recent ones', () => {
		const many = Array.from({ length: 50 }, (_, i) => session(`s${i}`, `Session ${i}`, 1000 - i));
		many.push(session('old', 'Rename the flaky test', 1));
		const result = rankPalette(input({ query: 'flaky', projects, sessions: many }));
		expect(result.sessions.map((e) => e.id)).toEqual(['old']);
	});

	it('ranks the better match first, and recency breaks a tie', () => {
		const result = rankPalette(
			input({
				query: 'palette',
				projects,
				sessions: [
					session('scattered', 'pick a lot of tests later', 900),
					session('older', 'palette ranking', 100),
					session('newer', 'palette keys', 200),
				],
			}),
		);
		expect(result.sessions.map((e) => e.id)).toEqual(['newer', 'older', 'scattered']);
	});

	it('requires every word, and a word may match the project name', () => {
		const result = rankPalette(
			input({
				query: 'site fix',
				projects,
				sessions: [
					session('a', 'Fix the header', 2, 'p-site'),
					session('b', 'Fix the header', 3, 'p-app'),
				],
			}),
		);
		expect(result.sessions.map((e) => e.id)).toEqual(['a']);
	});

	it('matches projects and routines by name', () => {
		const result = rankPalette(
			input({
				query: 'arch',
				projects,
				routines: [
					{ id: 'r1', projectId: 'p-app', name: 'Archive logs', enabled: false },
					{ id: 'r2', projectId: 'p-app', name: 'Nightly', enabled: true },
				],
			}),
		);
		expect(result.projects.map((e) => e.id)).toEqual(['p-old']);
		expect(result.routines.map((e) => e.id)).toEqual(['r1']);
	});

	it('caps each group so a big workspace never reaches the DOM whole', () => {
		const many = Array.from({ length: 500 }, (_, i) => session(`s${i}`, `fix ${i}`, i));
		const result = rankPalette(input({ query: 'fix', projects, sessions: many }));
		expect(result.sessions.length).toBeLessThanOrEqual(50);
	});

	it('leaves out a session whose project is no longer in the workspace', () => {
		const result = rankPalette(
			input({ query: 'fix', projects, sessions: [session('gone', 'fix', 1, 'p-removed')] }),
		);
		expect(result.sessions).toEqual([]);
	});

	it('treats a whitespace query as empty', () => {
		const result = rankPalette(input({ query: '   ', projects, sessions: [session('a', 'A', 1)] }));
		expect(result.sessions.map((e) => e.id)).toEqual(['a']);
	});

	it('adds sessions whose conversation matches, after the title matches', () => {
		const result = rankPalette(
			input({
				query: 'webhook',
				projects,
				sessions: [
					session('title', 'Webhook retries', 1),
					session('said', 'Fix checkout', 2),
					session('both', 'Webhook signature', 3),
				],
				contentHits: [
					{ sessionId: 'said', snippet: '…the webhook fires twice…' },
					{ sessionId: 'both', snippet: '…webhook secret…' },
				],
			}),
		);
		expect(result.sessions.map((e) => e.id)).toEqual(['both', 'title', 'said']);
		// A title match shows no snippet; a session found only by what was said does.
		expect(result.sessions[0]?.snippet).toBeUndefined();
		expect(result.sessions[2]?.snippet).toBe('…the webhook fires twice…');
	});

	it('keeps the search order of content matches and takes each session once', () => {
		const result = rankPalette(
			input({
				query: 'zzz',
				projects,
				sessions: [session('a', 'A', 9), session('b', 'B', 1)],
				contentHits: [
					{ sessionId: 'b', snippet: 'first' },
					{ sessionId: 'a', snippet: 'second' },
					{ sessionId: 'b', snippet: 'again' },
				],
			}),
		);
		expect(result.sessions.map((e) => [e.id, e.snippet])).toEqual([
			['b', 'first'],
			['a', 'second'],
		]);
	});

	it('drops a content match it cannot place: a sub-agent, or a removed project', () => {
		const result = rankPalette(
			input({
				query: 'zzz',
				projects,
				sessions: [session('gone', 'G', 1, 'p-removed')],
				contentHits: [
					{ sessionId: 'unknown', snippet: 'x' },
					{ sessionId: 'gone', snippet: 'y' },
				],
			}),
		);
		expect(result.sessions).toEqual([]);
	});

	it('ignores content matches with an empty field', () => {
		const result = rankPalette(
			input({
				projects,
				sessions: [session('a', 'A', 1)],
				contentHits: [{ sessionId: 'a', snippet: 'x' }],
			}),
		);
		expect(result.sessions[0]?.snippet).toBeUndefined();
	});
});

const actions = [
	{ id: 'newSession', label: 'New session in the active project', onEmpty: true },
	{ id: 'openSettings', label: 'Open settings', onEmpty: false },
	{ id: 'addProject', label: 'Add a project', onEmpty: true },
	{ id: 'toggleSidebar', label: 'Toggle the sidebar', onEmpty: false },
];

describe('rankPalette, actions', () => {
	it('matches actions by label, best first', () => {
		const result = rankPalette(input({ query: 'sett', projects, actions }));
		// Scattered letters still match, as they do for sessions; the run wins.
		expect(result.actions[0]).toEqual({ id: 'openSettings', label: 'Open settings' });
		expect(result.actions.map((a) => a.id)).not.toContain('toggleSidebar');
	});

	it('breaks a tie with the shorter label: the query covers more of it', () => {
		const result = rankPalette(
			input({
				query: 'new session in',
				projects,
				actions: [
					{ id: 'newSession', label: 'New session in the active project', onEmpty: true },
					{ id: 'newSessionIn', label: 'New session in…', onEmpty: true },
				],
			}),
		);
		expect(result.actions.map((a) => a.id)).toEqual(['newSessionIn', 'newSession']);
	});

	it('leads with the group holding the best match', () => {
		const result = rankPalette(
			input({
				query: 'sett',
				projects,
				actions,
				// A scattered match: s…e…t…t, weaker than "Open settings".
				sessions: [session('a', 'Speed up the tests', 1)],
			}),
		);
		expect(result.sessions.map((e) => e.id)).toEqual(['a']);
		expect(result.order[0]).toBe('actions');
		expect(result.order.indexOf('sessions')).toBeGreaterThan(0);
	});

	it('keeps sessions first when a session title is the better match', () => {
		const result = rankPalette(
			input({
				query: 'settings',
				projects,
				actions,
				sessions: [session('a', 'Settings', 1)],
			}),
		);
		expect(result.order[0]).toBe('sessions');
	});

	it('breaks a tie in the fixed order: sessions, projects, routines, actions', () => {
		const result = rankPalette(input({ query: 'zzz', projects, actions }));
		expect(result.order).toEqual(['sessions', 'projects', 'routines', 'actions']);
	});

	it('puts a group found only by content after the groups with a title match', () => {
		const result = rankPalette(
			input({
				query: 'sett',
				projects,
				actions,
				sessions: [session('said', 'Fix checkout', 1)],
				contentHits: [{ sessionId: 'said', snippet: 'the settings page' }],
			}),
		);
		expect(result.order.indexOf('actions')).toBeLessThan(result.order.indexOf('sessions'));
	});

	it('shows only the empty-state actions with an empty field, in registry order, last', () => {
		const result = rankPalette(input({ projects, actions }));
		expect(result.actions.map((a) => a.id)).toEqual(['newSession', 'addProject']);
		expect(result.order).toEqual(['sessions', 'projects', 'routines', 'actions']);
	});
});

describe('rankProjects', () => {
	it('lists every project by recent activity with an empty field', () => {
		expect(rankProjects('', projects).map((p) => p.id)).toEqual(['p-site', 'p-app', 'p-old']);
	});

	it('filters and ranks by name while typing', () => {
		expect(rankProjects('web', projects).map((p) => p.id)).toEqual(['p-site']);
		expect(rankProjects('qq', projects)).toEqual([]);
	});
});
