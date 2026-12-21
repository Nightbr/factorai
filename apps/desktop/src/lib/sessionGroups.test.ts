import type { SessionSummary, TerminalStatus } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import {
	compareSessions,
	groupSessions,
	orderGroups,
	openSessions,
	pendingSessions,
	projectStatus,
	sessionMarks,
	tabsInKnownProjects,
} from './sessionGroups';

function session(id: string, subagentOf: string | null = null): SessionSummary {
	return {
		id,
		projectId: 'p1',
		title: id,
		createdAt: 0,
		updatedAt: 0,
		turnCount: 1,
		cwd: null,
		subagentOf,
		worktree: null,
		lastCwd: null,
		touchedPaths: [],
		routineId: null,
		routineName: null,
		routineStartedAt: null,
		pinned: false,
		profileName: null,
		agent: 'claude',
	};
}

describe('groupSessions', () => {
	it('nests agents under the parent that spawned them', () => {
		const groups = groupSessions([
			session('s1'),
			session('a1', 's1'),
			session('a2', 's1'),
			session('s2'),
		]);

		expect(groups.map((g) => g.session.id)).toEqual(['s1', 's2']);
		expect(groups[0].agents.map((a) => a.id)).toEqual(['a1', 'a2']);
		expect(groups[1].agents).toEqual([]);
	});

	it('keeps nested Codex children visible under the root even when indexed first', () => {
		const groups = groupSessions([
			session('grandchild', 'child'),
			session('root'),
			session('child', 'root'),
		]);
		expect(groups.map((g) => g.session.id)).toEqual(['root']);
		expect(groups[0].agents.map((a) => a.id)).toEqual(['grandchild', 'child']);
	});

	it('keeps the order the backend returned', () => {
		const groups = groupSessions([session('s2'), session('a1', 's2'), session('s1')]);
		expect(groups.map((g) => g.session.id)).toEqual(['s2', 's1']);
	});

	it('promotes an orphan to its own row rather than losing it', () => {
		// The parent transcript was deleted; the agent's own is still on disk and
		// still readable. Filing it under a parent that is not in the list would
		// hide it completely.
		const groups = groupSessions([session('s1'), session('a1', 'gone-parent')]);

		expect(groups.map((g) => g.session.id)).toEqual(['s1', 'a1']);
		expect(groups[1].session.subagentOf).toBe('gone-parent');
	});

	it('nests an agent that arrives before its parent', () => {
		// The backend orders parent-first, but nothing in this function should
		// depend on that — a single-pass version drops this agent silently.
		const groups = groupSessions([session('a1', 's1'), session('s1')]);

		expect(groups.map((g) => g.session.id)).toEqual(['s1']);
		expect(groups[0].agents.map((a) => a.id)).toEqual(['a1']);
	});

	it('handles an empty list', () => {
		expect(groupSessions([])).toEqual([]);
	});
});

describe('pendingSessions', () => {
	const live = {
		'live-1': { projectId: 'p1', status: 'working' as const },
		'live-2': { projectId: 'p2', status: 'waiting_input' as const },
	};

	it('returns the live sessions this project has no row for', () => {
		expect(pendingSessions(live, 'p1', [])).toEqual([{ sessionId: 'live-1', status: 'working' }]);
	});

	it('drops a live session once the index has caught up with it', () => {
		// The watcher indexed the transcript, so the real row is about to render
		// with its title — showing both would be the same session twice.
		expect(pendingSessions(live, 'p1', [session('live-1')])).toEqual([]);
	});

	it('ignores live sessions in other projects', () => {
		expect(pendingSessions(live, 'p3', [])).toEqual([]);
	});

	it('says nothing while the list is still loading', () => {
		// `undefined` is "not fetched yet", not "nothing indexed": treating them
		// alike flashes every live session as a new one on first paint.
		expect(pendingSessions(live, 'p1', undefined)).toEqual([]);
	});

	it('carries the status through, so the row can show its dot', () => {
		const stopped = { 'live-3': { projectId: 'p1', status: 'stopped' as const } };
		expect(pendingSessions(stopped, 'p1', [])).toEqual([
			{ sessionId: 'live-3', status: 'stopped' },
		]);
	});
});

describe('projectStatus', () => {
	it('rolls up a request ahead of waiting and unknown, on a tab or a routine', () => {
		const decision = {
			projectId: 'p1',
			status: 'awaiting_process',
			attention: 'question',
		} as const;
		const live = {
			u: { projectId: 'p1', status: 'unknown' },
			idle: { projectId: 'p1', status: 'waiting_input' },
			r: decision,
		} as const;
		const label = { status: 'awaiting_process', attention: 'question' };
		for (const tabs of [[], [{ sessionId: 'r', projectId: 'p1' }]]) {
			const marks = sessionMarks(tabs, live);
			expect(marks.r.status).toEqual(label);
			expect(projectStatus(marks, 'p1')).toEqual(label);
			expect(projectStatus(marks, 'p2')).toBeUndefined();
		}
		expect(pendingSessions({ r: decision }, 'p1', [])).toEqual([{ sessionId: 'r', status: label }]);
	});

	const live = (pairs: [string, string, TerminalStatus][]) =>
		Object.fromEntries(pairs.map(([id, projectId, status]) => [id, { projectId, status }]));

	it('is undefined for a project with nothing live', () => {
		// The absence of a state, not a state: renders as no dot rather than a
		// grey one, so the sidebar isn't a wall of dots for every project you
		// have ever opened.
		expect(projectStatus(live([['s1', 'p1', 'working']]), 'p2')).toBeUndefined();
	});

	it('surfaces the session that wants you over the one that is busy', () => {
		// Attention first: a working session resolves itself, a waiting one does
		// not, so the dot points at the one you have to do something about.
		expect(
			projectStatus(
				live([
					['s1', 'p1', 'working'],
					['s2', 'p1', 'waiting_input'],
				]),
				'p1',
			),
		).toBe('waiting_input');
		// waiting_input outranks stopped: it is the one that wants you.
		expect(
			projectStatus(
				live([
					['s1', 'p1', 'stopped'],
					['s2', 'p1', 'waiting_input'],
				]),
				'p1',
			),
		).toBe('waiting_input');
	});

	it('ranks a session waiting on its own script between yours and busy', () => {
		// ADR-0077: a real "your move" still wins…
		expect(
			projectStatus(
				live([
					['s1', 'p1', 'awaiting_process'],
					['s2', 'p1', 'waiting_input'],
				]),
				'p1',
			),
		).toBe('waiting_input');
		// …and it beats working, because it turns into your move by itself.
		const pairs: [string, string, 'working' | 'awaiting_process' | 'stopped'][] = [
			['s1', 'p1', 'working'],
			['s2', 'p1', 'awaiting_process'],
			['s3', 'p1', 'stopped'],
		];
		expect(projectStatus(live(pairs), 'p1')).toBe('awaiting_process');
		expect(projectStatus(live([...pairs].reverse()), 'p1')).toBe('awaiting_process');
	});

	it("does not let another project's sessions decide this one", () => {
		expect(
			projectStatus(
				live([
					['s1', 'p1', 'waiting_input'],
					['s2', 'p2', 'working'],
				]),
				'p1',
			),
		).toBe('waiting_input');
	});

	it('is order-independent', () => {
		// A fixture that happens to be sorted would pass even if the rank
		// comparison were dropped for "first one wins".
		const pairs: [string, string, 'working' | 'waiting_input' | 'stopped'][] = [
			['s1', 'p1', 'stopped'],
			['s2', 'p1', 'working'],
			['s3', 'p1', 'waiting_input'],
		];
		expect(projectStatus(live(pairs), 'p1')).toBe('waiting_input');
		expect(projectStatus(live([...pairs].reverse()), 'p1')).toBe('waiting_input');
	});
});

describe('openSessions', () => {
	const tabs = [
		{ sessionId: 'a', projectId: 'p1' },
		{ sessionId: 'b', projectId: 'p2' },
	];

	it('calls a session with no live PTY stopped', () => {
		// The whole of the restore rule: a rehydrated store has an empty
		// `bySession`, so every restored tab comes out stopped by construction.
		expect(openSessions(tabs, {})).toEqual({
			a: { projectId: 'p1', status: 'stopped' },
			b: { projectId: 'p2', status: 'stopped' },
		});
	});

	it('takes the live status where there is one', () => {
		const out = openSessions(tabs, { a: { projectId: 'p1', status: 'working' } });
		expect(out.a.status).toBe('working');
		expect(out.b.status).toBe('stopped');
	});

	it('is a projection of the tabs, so a PTY with no tab is not open', () => {
		// Cannot happen through the reducers — `attach` writes both — but the
		// direction matters: `tabs` decides membership, `bySession` only colours.
		const out = openSessions([], { ghost: { projectId: 'p1', status: 'working' } });
		expect(out).toEqual({});
	});

	it('drops in where bySession did, so projectStatus needs no new signature', () => {
		const open = openSessions(tabs, { a: { projectId: 'p1', status: 'waiting_input' } });
		expect(projectStatus(open, 'p1')).toBe('waiting_input');
		expect(projectStatus(open, 'p2')).toBe('stopped');
	});
});

describe('tabsInKnownProjects', () => {
	const tabs = [
		{ sessionId: 'a', projectId: 'p1' },
		{ sessionId: 'b', projectId: 'gone' },
	];

	it('drops a tab whose project no longer exists, silently', () => {
		expect(tabsInKnownProjects(tabs, [{ id: 'p1' }])).toEqual([
			{ sessionId: 'a', projectId: 'p1' },
		]);
	});

	it('yields nothing until the project list has been fetched', () => {
		// `undefined` is "not asked yet", not "no projects" — painting first and
		// filtering after would show a stale tab and then take it away.
		expect(tabsInKnownProjects(tabs, undefined)).toEqual([]);
	});

	it('keeps order, since it is the order the tabs were dragged into', () => {
		const many = [
			{ sessionId: 'c', projectId: 'p2' },
			{ sessionId: 'a', projectId: 'p1' },
		];
		expect(tabsInKnownProjects(many, [{ id: 'p1' }, { id: 'p2' }]).map((t) => t.sessionId)).toEqual(
			['c', 'a'],
		);
	});
});

describe('sessionMarks (F22)', () => {
	it('marks a live session with no tab as background', () => {
		// A routine's session: spawned, live, deliberately tabless. Under the old
		// tab-strip projection it had no dot in any list at all.
		const marks = sessionMarks([{ sessionId: 'open-one', projectId: 'p1' }], {
			'open-one': { projectId: 'p1', status: 'working' },
			'routine-one': { projectId: 'p1', status: 'working' },
		});
		expect(marks['open-one']).toEqual({
			projectId: 'p1',
			status: 'working',
			background: false,
			tabIndex: 0,
		});
		expect(marks['routine-one']).toEqual({
			projectId: 'p1',
			status: 'working',
			background: true,
		});
	});

	it('stops calling it background the moment it has a tab', () => {
		const marks = sessionMarks([{ sessionId: 'routine-one', projectId: 'p1' }], {
			'routine-one': { projectId: 'p1', status: 'working' },
		});
		expect(marks['routine-one'].background).toBe(false);
	});

	it('keeps a stopped tab, which has no live process at all', () => {
		const marks = sessionMarks([{ sessionId: 'a', projectId: 'p1' }], {});
		expect(marks.a).toEqual({ projectId: 'p1', status: 'stopped', background: false, tabIndex: 0 });
	});
});

describe('compareSessions', () => {
	const at = (id: string, updatedAt: number, pinned = false): SessionSummary => ({
		...session(id),
		updatedAt,
		pinned,
	});
	const ids = (list: SessionSummary[]) => list.map((s) => s.id);

	it('keeps tab order, then tabless starts and then history even after a refetch', () => {
		const open = sessionMarks(
			[
				{ sessionId: 'b', projectId: 'p1' },
				{ sessionId: 'a', projectId: 'p1' },
			],
			{
				r1: { projectId: 'p1', status: 'working' },
				r2: { projectId: 'p1', status: 'working' },
			},
		);
		const rows = [
			at('z', 999),
			at('a', 1),
			at('b', 900),
			{ ...at('r1', 970), createdAt: 1 },
			{ ...at('r2', 100), createdAt: 2 },
			at('y', 999),
		];
		const expected = ['b', 'a', 'r2', 'r1', 'y', 'z'];
		expect(ids([...rows].sort(compareSessions(open)))).toEqual(expected);
		expect(
			orderGroups(
				groupSessions(
					[...rows].reverse().map((s) => (s.id === 'a' ? { ...s, updatedAt: 1234 } : s)),
				),
				open,
			).map((g) => g.session.id),
		).toEqual(expected);
	});

	it('ranks newest first when nothing is pinned or live', () => {
		const sorted = [at('old', 100), at('new', 300), at('mid', 200)].sort(compareSessions({}));
		expect(ids(sorted)).toEqual(['new', 'mid', 'old']);
	});

	it('ranks a live session above an idle one that is newer', () => {
		const sorted = [at('idle', 900), at('running', 100)].sort(
			compareSessions({ running: { background: true } }),
		);
		expect(ids(sorted)).toEqual(['running', 'idle']);
	});

	it('keeps a pinned, idle session above a live one', () => {
		const sorted = [at('running', 900), at('pinned', 1, true)].sort(
			compareSessions({ running: {} }),
		);
		expect(ids(sorted)).toEqual(['pinned', 'running']);
	});

	it('orders pinned rows among themselves by the same two keys', () => {
		const sorted = [at('p-new', 300, true), at('p-old-live', 100, true)].sort(
			compareSessions({ 'p-old-live': {} }),
		);
		expect(ids(sorted)).toEqual(['p-old-live', 'p-new']);
	});
});

describe('orderGroups', () => {
	it('moves a running parent up with its sub-agents still under it', () => {
		const groups = groupSessions([
			{ ...session('idle'), updatedAt: 900 },
			{ ...session('running'), updatedAt: 100 },
			{ ...session('agent', 'running'), updatedAt: 950 },
		]);
		const ordered = orderGroups(groups, { running: {} });
		expect(ordered.map((g) => g.session.id)).toEqual(['running', 'idle']);
		expect(ordered[0]?.agents.map((a) => a.id)).toEqual(['agent']);
	});

	it('does not reorder the array it was given', () => {
		const groups = groupSessions([
			{ ...session('idle'), updatedAt: 900 },
			{ ...session('running'), updatedAt: 100 },
		]);
		orderGroups(groups, { running: {} });
		expect(groups.map((g) => g.session.id)).toEqual(['idle', 'running']);
	});
});
