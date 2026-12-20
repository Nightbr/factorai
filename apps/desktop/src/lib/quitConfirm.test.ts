import { describe, expect, it } from 'vitest';
import { countsAsWorking, needsQuitConfirm, quitConfirmSentence } from './quitConfirm';

describe('countsAsWorking', () => {
	it('counts an agent at work and one waiting on its own script', () => {
		// ADR-0077: quitting or restarting kills the background script too.
		expect(countsAsWorking('working')).toBe(true);
		expect(countsAsWorking('awaiting_process')).toBe(true);
	});

	it('does not count a session that has handed back, stopped, or said nothing', () => {
		expect(countsAsWorking('waiting_input')).toBe(false);
		expect(countsAsWorking('stopped')).toBe(false);
		expect(countsAsWorking('unknown')).toBe(false);
	});
});

describe('needsQuitConfirm', () => {
	it('does not ask when nothing is working', () => {
		// The bug this rule exists for: four sessions open, all of them parked at
		// their prompt, and quitting stopped to warn about work that finished
		// hours ago.
		expect(needsQuitConfirm({ live: 4, working: 0 })).toBe(false);
	});

	it('does not ask when nothing is live either', () => {
		expect(needsQuitConfirm({ live: 0, working: 0 })).toBe(false);
	});

	it('asks as soon as one agent is working', () => {
		expect(needsQuitConfirm({ live: 4, working: 1 })).toBe(true);
	});
});

describe('quitConfirmSentence', () => {
	it('counts what dies, not what is working', () => {
		// The load-bearing assertion. Quitting here ends four processes; a
		// sentence built from `working` would say one and be believed.
		expect(quitConfirmSentence({ live: 4, working: 1 }, 'Quitting')).toBe(
			'An agent is working in 1 of 4 live sessions. Quitting terminates all 4 — work in progress is lost.',
		);
	});

	it('drops the "of N" clause when every live session is working', () => {
		expect(quitConfirmSentence({ live: 2, working: 2 }, 'Restarting')).toBe(
			'Agents are working in 2 sessions. Restarting terminates them — work in progress is lost.',
		);
	});

	it('says "it" for a single session', () => {
		expect(quitConfirmSentence({ live: 1, working: 1 }, 'Quitting')).toBe(
			'An agent is working in 1 session. Quitting terminates it — work in progress is lost.',
		);
	});
});

it('asks before quitting when the distribution cannot report session counts', () => {
	const counts = { live: null, working: null };
	expect(needsQuitConfirm(counts)).toBe(true);
	expect(quitConfirmSentence(counts, 'Quitting')).toBe(
		'WSL did not report session status. Quitting ends any sessions still running in this workspace and loses work in progress.',
	);
});
