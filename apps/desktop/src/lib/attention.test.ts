import { describe, expect, it } from 'vitest';
import type { LiveTerminal } from '@store/terminalStore';
import { nextAttention, rankAttention } from './attention';

const projects = [{ id: 'p' }, { id: 'other' }];
const live = (over: Partial<LiveTerminal> = {}): LiveTerminal => ({
	terminalId: 't',
	projectId: 'p',
	status: 'waiting_input',
	lastActivity: 5,
	...over,
});
const reply = (sessionId: string, activityAt = 100) => ({
	sessionId,
	projectId: 'p',
	activityAt,
	activityTurn: 3,
});
const failures = { exited: { projectId: 'p', terminalId: 'gone', code: 2, at: 1 } };

describe('attention across projects (F28)', () => {
	it('takes the strongest evidence per session and keeps readiness last', () => {
		const bySession = {
			ready: live({ agent: 'codex' }),
			request: live({ agent: 'codex', signal: 'action_required' }),
			prompt: live({ attention: 'input', lastActivity: 4 }),
			auth: live({ attention: 'auth', lastActivity: 3 }),
			blocked: live({ attention: 'permission', status: 'awaiting_process', projectId: 'other' }),
			ask: live({ attention: 'question' }),
			error: live({ signal: 'error' }),
			done: live({ signal: 'done' }),
		};
		const unread = ['blocked', 'exited', 'done', 'offline', 'error'].map((id) => reply(id));
		const targets = rankAttention({ bySession, failures }, unread, projects);
		expect(targets.map((t) => t.id)).toEqual([
			'blocked',
			'ask',
			'request',
			'prompt',
			'auth',
			'error',
			'exited',
			'done',
			'offline',
			'ready',
		]);
		expect(targets.find((t) => t.id === 'exited')).toMatchObject({
			failure: failures.exited,
			reply: reply('exited'),
		});
		expect(targets.find((t) => t.id === 'offline')?.terminalId).toBeUndefined();
	});
	it('does not turn progress, background waits or known idle into requests', () => {
		const bySession = {
			idle: live({ signal: 'idle' }),
			done: live({ signal: 'done' }),
			active: live({ status: 'working' }),
			busy: live({ status: 'awaiting_process' }),
			boot: live({ status: 'unknown' }),
			gone: live({ projectId: 'removed', attention: 'question' }),
		};
		expect(
			rankAttention(
				{ bySession, failures: {} },
				['active', 'busy', 'boot'].map((id) => reply(id)),
				projects,
			),
		).toEqual([]);
	});
	it('uses newest evidence then id, skips the current session and wraps', () => {
		const sorted = rankAttention(
			{ bySession: {}, failures: {} },
			[reply('z'), reply('a'), reply('m', 200)],
			projects,
		);
		expect(sorted.map((t) => t.id)).toEqual(['m', 'a', 'z']);
		expect(nextAttention(sorted, 'elsewhere')?.id).toBe('m');
		expect(nextAttention(sorted, 'm')?.id).toBe('a');
		expect(nextAttention(sorted, 'z')?.id).toBe('m');
		expect(nextAttention(sorted.slice(0, 1), 'm')).toBeUndefined();
		expect(nextAttention([])).toBeUndefined();
	});
	it('keeps decisions after the text is read and drops a completed result', () => {
		const state = {
			bySession: { a: live({ attention: 'permission' }), b: live({ signal: 'done' }) },
			failures: {},
		};
		expect(rankAttention(state, [reply('a'), reply('b')], projects)).toHaveLength(2);
		expect(rankAttention(state, [], projects).map((t) => t.id)).toEqual(['a']);
	});
});
