import type { TerminalStatus } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import {
	BOOT_GRACE_MS,
	createStatusTracker,
	type SessionEvent,
	sessionNotice,
	type SessionNoticeContext,
	statusEdge,
} from './sessionNotifications';

const live = (status: TerminalStatus, terminalId = 't1', projectId = 'p1') => ({
	terminalId,
	projectId,
	status,
});

describe('statusEdge', () => {
	const settled = (status: TerminalStatus) => ({ status, since: 0, seeded: false });

	it('reports needsInput when a working session hands back', () => {
		expect(statusEdge(settled('working'), 'waiting_input', 10)).toBe('session-needs-input');
	});

	it('reports needsInput when the background script a session waited on ends', () => {
		expect(statusEdge(settled('awaiting_process'), 'waiting_input', 10)).toBe(
			'session-needs-input',
		);
	});

	it('reports awaitingProcess when a working session parks on its own script', () => {
		expect(statusEdge(settled('working'), 'awaiting_process', 10)).toBe('session-awaiting-process');
	});

	it('reports nothing for an idle session the idle watch reclassifies', () => {
		expect(statusEdge(settled('waiting_input'), 'awaiting_process', 10)).toBeNull();
	});

	it('reports nothing for a session going back to work or stopping', () => {
		expect(statusEdge(settled('waiting_input'), 'working', 10)).toBeNull();
		expect(statusEdge(settled('working'), 'stopped', 10)).toBeNull();
		expect(statusEdge(settled('unknown'), 'waiting_input', 10)).toBeNull();
	});

	it('ignores the edge out of the spawn seed while the agent is booting', () => {
		const seed = { status: 'working' as const, since: 1000, seeded: true };
		expect(statusEdge(seed, 'waiting_input', 1000 + BOOT_GRACE_MS - 1)).toBeNull();
	});

	it('counts the edge out of the seed once it has outlasted a boot', () => {
		// A routine whose first title was already the spinner: the seed spell is
		// its whole first turn.
		const seed = { status: 'working' as const, since: 1000, seeded: true };
		expect(statusEdge(seed, 'waiting_input', 1000 + BOOT_GRACE_MS)).toBe('session-needs-input');
	});
});

describe('createStatusTracker', () => {
	it('reports nothing for a terminal it sees for the first time', () => {
		const tracker = createStatusTracker();
		expect(tracker.observe({ s1: live('waiting_input') }, 0)).toEqual([]);
	});

	it('announces an explicit request through boot and a shell without announcing its dismissal', () => {
		const tracker = createStatusTracker();
		const entry = live('awaiting_process');
		const blocked = { ...entry, attention: 'permission' as const };
		tracker.observe({ s1: live('working') }, 0);
		expect(tracker.observe({ s1: blocked }, 100)).toEqual([
			{
				kind: 'session-blocked',
				sessionId: 's1',
				projectId: 'p1',
				request: { terminalId: 't1', reason: 'permission' },
			},
		]);
		expect(tracker.observe({ s1: blocked }, 200)).toEqual([]);
		expect(tracker.observe({ s1: { ...blocked, status: 'waiting_input' } }, 300)).toEqual([]);
		expect(tracker.observe({ s1: { ...blocked, attention: 'question' } }, 400)).toMatchObject([
			{ request: { reason: 'question' } },
		]);
		expect(tracker.observe({ s1: entry }, 500)).toEqual([]);
		expect(tracker.observe({ s1: live('waiting_input') }, 600)).toEqual([
			{ kind: 'session-needs-input', sessionId: 's1', projectId: 'p1' },
		]);
	});

	it('announces a Codex request from its signal, and the turn that ends after it', () => {
		const tracker = createStatusTracker();
		const asking = { ...live('waiting_input'), signal: 'action_required' as const };
		tracker.observe({ s1: live('unknown') }, 0);
		tracker.observe({ s1: live('working') }, 800);
		const request = { kind: 'session-blocked', request: { terminalId: 't1', reason: 'action' } };
		expect(tracker.observe({ s1: asking }, 3000)).toMatchObject([request]);
		// The title blinks and the idle watch may find a shell: the same request.
		expect(tracker.observe({ s1: { ...asking } }, 3500)).toEqual([]);
		expect(tracker.observe({ s1: { ...asking, status: 'awaiting_process' } }, 4000)).toEqual([]);
		expect(tracker.observe({ s1: live('working') }, 5000)).toEqual([]);
		expect(tracker.observe({ s1: live('waiting_input') }, 6000)).toEqual([
			{ kind: 'session-needs-input', sessionId: 's1', projectId: 'p1' },
		]);
	});

	it('announces a Codex turn that ends on a question nobody answered', () => {
		// `request_user_input_async` keeps the title while Codex works on, and the
		// pending question is dropped with the turn.
		const tracker = createStatusTracker();
		tracker.observe({ s1: live('working') }, 0);
		tracker.observe({ s1: { ...live('waiting_input'), signal: 'action_required' } }, 1000);
		expect(tracker.observe({ s1: live('waiting_input') }, 60_000)).toEqual([
			{ kind: 'session-needs-input', sessionId: 's1', projectId: 'p1' },
		]);
	});

	it('announces a question Codex asks while working once, then what blocks it', () => {
		// ADR-0099: the session is still `working` while the question waits.
		const tracker = createStatusTracker();
		const asked = { ...live('working'), attention: 'question' as const };
		tracker.observe({ s1: live('unknown') }, 0);
		tracker.observe({ s1: live('working') }, 1000);
		expect(tracker.observe({ s1: asked }, 5000)).toMatchObject([
			{ kind: 'session-blocked', request: { reason: 'question' } },
		]);
		const approval = { ...live('waiting_input'), attention: 'permission' as const };
		expect(tracker.observe({ s1: approval }, 9000)).toMatchObject([
			{ kind: 'session-blocked', request: { reason: 'permission' } },
		]);
		// Allowed: the same question is still there, and still the same news.
		expect(tracker.observe({ s1: asked }, 12_000)).toEqual([]);
		expect(tracker.observe({ s1: approval }, 15_000)).toHaveLength(1);
		expect(tracker.observe({ s1: asked }, 18_000)).toEqual([]);
		// Answered. The next question is another one.
		expect(tracker.observe({ s1: live('working') }, 20_000)).toEqual([]);
		expect(tracker.observe({ s1: asked }, 24_000)).toMatchObject([
			{ kind: 'session-blocked', request: { reason: 'question' } },
		]);
	});

	it('announces a question whose banner an approval took', () => {
		const tracker = createStatusTracker();
		const asked = { ...live('working'), attention: 'question' as const };
		tracker.observe({ s1: live('working') }, 0);
		tracker.observe({ s1: asked }, 5000);
		tracker.observe({ s1: { ...live('waiting_input'), attention: 'permission' } }, 6100);
		expect(tracker.observe({ s1: asked }, 15_000)).toMatchObject([
			{ kind: 'session-blocked', request: { reason: 'question' } },
		]);
	});

	it('does not repeat a question when it becomes what Codex waits for', () => {
		const tracker = createStatusTracker();
		tracker.observe({ s1: { ...live('working'), attention: 'question' } }, 0);
		const stopped = { ...live('waiting_input'), attention: 'question' as const };
		expect(tracker.observe({ s1: stopped }, 9000)).toEqual([]);
	});

	it('announces the end of a turn that left its question unanswered', () => {
		const tracker = createStatusTracker();
		tracker.observe({ s1: live('working') }, 0);
		tracker.observe({ s1: { ...live('working'), attention: 'question' } }, 5000);
		expect(tracker.observe({ s1: { ...live('waiting_input'), signal: 'done' } }, 9000)).toEqual([
			{ kind: 'session-needs-input', sessionId: 's1', projectId: 'p1' },
		]);
		// Answered instead: Codex works on, and nothing ended.
		tracker.observe({ s1: { ...live('working'), attention: 'question' } }, 20_000);
		expect(tracker.observe({ s1: live('working') }, 25_000)).toEqual([]);
	});

	it('announces a Codex request that is its first title', () => {
		const tracker = createStatusTracker();
		tracker.observe({ s1: live('unknown') }, 0);
		const asking = { ...live('waiting_input'), signal: 'action_required' as const };
		expect(tracker.observe({ s1: asking }, 500)).toMatchObject([{ kind: 'session-blocked' }]);
	});

	it('announces a request again when its session is renamed before the banner', () => {
		const tracker = createStatusTracker();
		const asking = { ...live('waiting_input'), signal: 'action_required' as const };
		tracker.observe({ provisional: live('working') }, 0);
		tracker.observe({ provisional: asking }, 5000);
		expect(tracker.observe({ adopted: asking }, 5500)).toMatchObject([
			{ kind: 'session-blocked', sessionId: 'adopted' },
		]);
		// Once the banner is out, a rename is not news.
		expect(tracker.observe({ again: asking }, 9000)).toEqual([]);
	});

	it('does not take Claude’s done and idle signals for a request', () => {
		const tracker = createStatusTracker();
		tracker.observe({ s1: { ...live('working'), adopted: true } }, 0);
		expect(tracker.observe({ s1: { ...live('waiting_input'), signal: 'done' } }, 10)).toEqual([
			{ kind: 'session-needs-input', sessionId: 's1', projectId: 'p1' },
		]);
		expect(tracker.observe({ s1: { ...live('waiting_input'), signal: 'idle' } }, 20)).toEqual([]);
	});

	it('keeps an adopted question quiet while its shell exits', () => {
		const tracker = createStatusTracker();
		const seen = { ...live('awaiting_process'), adopted: true, attention: 'question' as const };
		expect(tracker.observe({ s1: seen }, 0)).toEqual([]);
		expect(tracker.observe({ s1: { ...seen, status: 'waiting_input' } }, 10)).toEqual([]);
		expect(tracker.observe({ s1: live('waiting_input') }, 20)).toEqual([]);
	});

	it('reports the turn that ends after the boot edge, not the boot edge', () => {
		const tracker = createStatusTracker();
		tracker.observe({ s1: live('working') }, 0);
		expect(tracker.observe({ s1: live('waiting_input') }, 300)).toEqual([]);
		expect(tracker.observe({ s1: live('working') }, 5000)).toEqual([]);
		expect(tracker.observe({ s1: live('waiting_input') }, 5400)).toEqual([
			{ kind: 'session-needs-input', sessionId: 's1', projectId: 'p1' },
		]);
	});

	it('reports a session with no tab: the map is all it reads', () => {
		const tracker = createStatusTracker();
		tracker.observe({ routine: live('working', 't9', 'p2') }, 0);
		expect(tracker.observe({ routine: live('waiting_input', 't9', 'p2') }, 60_000)).toEqual([
			{ kind: 'session-needs-input', sessionId: 'routine', projectId: 'p2' },
		]);
	});

	it('keeps one history for a terminal whose session id changes', () => {
		const tracker = createStatusTracker();
		tracker.observe({ provisional: live('working') }, 0);
		// Well past a boot: were the adopted id a new terminal, its clock would
		// restart here and the edge below would be swallowed as one.
		tracker.observe({ adopted: live('working') }, BOOT_GRACE_MS + 1000);
		expect(tracker.observe({ adopted: live('waiting_input') }, BOOT_GRACE_MS + 1100)).toEqual([
			{ kind: 'session-needs-input', sessionId: 'adopted', projectId: 'p1' },
		]);
	});

	it('announces the next change of a terminal adopted on a reload, however soon', () => {
		// Working for five minutes when the window reloaded (ADR-0059), and the
		// turn ends six seconds later. That is not a boot: the status came from
		// Rust, not from a spawn's seed.
		const tracker = createStatusTracker();
		const adopted = (status: TerminalStatus) => ({ s1: { ...live(status), adopted: true } });
		expect(tracker.observe(adopted('working'), 1000)).toEqual([]);
		expect(tracker.observe(adopted('waiting_input'), 7000)).toEqual([
			{ kind: 'session-needs-input', sessionId: 's1', projectId: 'p1' },
		]);
	});

	it('announces a Codex turn ending, and stays quiet through its boot', () => {
		// F30: seeded `unknown`, then the title says `Ready`, `Working`, `Ready`.
		// `unknown` is never an edge, so the boot needs no duration rule.
		const tracker = createStatusTracker();
		expect(tracker.observe({ s1: live('unknown') }, 0)).toEqual([]);
		expect(tracker.observe({ s1: live('waiting_input') }, 800)).toEqual([]);
		expect(tracker.observe({ s1: live('working') }, 3000)).toEqual([]);
		expect(tracker.observe({ s1: live('waiting_input') }, 5000)).toEqual([
			{ kind: 'session-needs-input', sessionId: 's1', projectId: 'p1' },
		]);
	});

	it('treats a restart of the same session as a new terminal', () => {
		const tracker = createStatusTracker();
		tracker.observe({ s1: live('working', 't1') }, 0);
		tracker.observe({ s1: live('working', 't2') }, 60_000);
		expect(tracker.observe({ s1: live('waiting_input', 't2') }, 60_300)).toEqual([]);
	});

	describe('exited', () => {
		it('reports a process that ended by itself', () => {
			const tracker = createStatusTracker();
			tracker.observe({ s1: live('working') }, 0);
			expect(tracker.exited('t1', false)).toEqual({
				kind: 'session-exited',
				sessionId: 's1',
				projectId: 'p1',
			});
		});

		it('still knows the session after the store dropped its terminal', () => {
			const tracker = createStatusTracker();
			tracker.observe({ s1: live('working') }, 0);
			tracker.observe({}, 100);
			expect(tracker.exited('t1', false)?.sessionId).toBe('s1');
		});

		it('reports nothing for a process factorai killed', () => {
			const tracker = createStatusTracker();
			tracker.observe({ s1: live('working') }, 0);
			expect(tracker.exited('t1', true)).toBeNull();
		});

		it('reports nothing for a terminal that was never a session', () => {
			expect(createStatusTracker().exited('shell-1', false)).toBeNull();
		});

		it('reports an exit once', () => {
			const tracker = createStatusTracker();
			tracker.observe({ s1: live('working') }, 0);
			tracker.exited('t1', false);
			expect(tracker.exited('t1', false)).toBeNull();
		});
	});
});

describe('sessionNotice', () => {
	const ctx = (over: Partial<SessionNoticeContext> = {}): SessionNoticeContext => ({
		live: () => live('waiting_input'),
		isOnScreen: () => false,
		sessionLabel: (event) => `title of ${event.sessionId}`,
		projectLabel: (projectId) => `project ${projectId}`,
		...over,
	});
	const needsInput: SessionEvent = {
		kind: 'session-needs-input',
		sessionId: 's1',
		projectId: 'p1',
	};

	it('checks the request and its PTY again when the batch closes', () => {
		const event: SessionEvent = {
			...needsInput,
			kind: 'session-blocked',
			request: { terminalId: 't1', reason: 'permission' },
		};
		const check = (terminalId: string, attention: 'permission' | 'question' | null) =>
			sessionNotice(
				event,
				ctx({ live: () => ({ ...live('awaiting_process', terminalId), attention }) }),
			);
		expect(check('t1', 'permission').body).toBe('Permission needed · project p1');
		expect(check('t1', 'permission').stillRelevant()).toBe(true);
		expect(check('t1', null).stillRelevant()).toBe(false);
		expect(check('t1', 'question').stillRelevant()).toBe(false);
		expect(check('t2', 'permission').stillRelevant()).toBe(false);
	});

	it('says a decision is needed when Codex gives no reason', () => {
		const event: SessionEvent = {
			...needsInput,
			kind: 'session-blocked',
			request: { terminalId: 't1', reason: 'action' },
		};
		const asking = { ...live('waiting_input'), signal: 'action_required' as const };
		const notice = sessionNotice(event, ctx({ live: () => asking }));
		expect(notice).toMatchObject({ body: 'Decision needed · project p1', needsDecision: true });
		expect(notice.stillRelevant()).toBe(true);
		expect(sessionNotice(event, ctx()).stillRelevant()).toBe(false);
	});

	it('names the session, and says what happened and where', () => {
		const notice = sessionNotice(needsInput, ctx());
		expect(notice).toMatchObject({
			kind: 'session-needs-input',
			subject: 'session:s1',
			title: 'title of s1',
			body: 'Waiting for input · project p1',
			summary: 'project p1 · title of s1: Waiting for input',
			target: { type: 'session', sessionId: 's1', projectId: 'p1' },
		});
		expect(notice.stillRelevant()).toBe(true);
	});

	it('is not relevant for the session on screen', () => {
		expect(sessionNotice(needsInput, ctx({ isOnScreen: () => true })).stillRelevant()).toBe(false);
	});

	it('is not relevant once the session went back to work', () => {
		expect(sessionNotice(needsInput, ctx({ live: () => live('working') })).stillRelevant()).toBe(
			false,
		);
	});

	it('asks at the moment it is checked, not when it was made', () => {
		let status: TerminalStatus = 'waiting_input';
		const notice = sessionNotice(needsInput, ctx({ live: () => live(status) }));
		status = 'working';
		expect(notice.stillRelevant()).toBe(false);
	});

	it('holds a parked session to the status it claims', () => {
		const parked: SessionEvent = { ...needsInput, kind: 'session-awaiting-process' };
		expect(
			sessionNotice(parked, ctx({ live: () => live('awaiting_process') })).stillRelevant(),
		).toBe(true);
		expect(sessionNotice(parked, ctx()).stillRelevant()).toBe(false);
	});

	it('announces an exit without asking for a status the session no longer has', () => {
		const ended: SessionEvent = { ...needsInput, kind: 'session-exited' };
		const notice = sessionNotice(ended, ctx({ live: () => undefined }));
		expect(notice.body).toBe('Session ended · project p1');
		expect(notice.stillRelevant()).toBe(true);
	});

	it('does not announce an exit you watched happen', () => {
		const ended: SessionEvent = { ...needsInput, kind: 'session-exited' };
		expect(sessionNotice(ended, ctx({ isOnScreen: () => true })).stillRelevant()).toBe(false);
	});
});
