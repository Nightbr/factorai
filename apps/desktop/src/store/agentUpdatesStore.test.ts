import type { AgentUpdateCheck } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { withLastAnswer } from './agentUpdatesStore';

function check(over: Partial<AgentUpdateCheck> = {}, version = '2.1.0'): AgentUpdateCheck {
	return {
		status: { installed: true, binaryPath: '/bin/claude', version },
		owner: 'native',
		command: 'claude update',
		state: 'unanswered',
		latest: null,
		updater: null,
		restartsServer: false,
		...over,
	};
}

describe('an update check that gets no answer', () => {
	const found = check({ state: 'available', latest: '2.3.0', updater: 'ready' });

	it('keeps the version found before, and that it can be updated to', () => {
		expect(withLastAnswer(found, check())).toEqual(found);
	});

	it('drops it once another version or another install is there', () => {
		const updated = check({}, '2.3.0');
		expect(withLastAnswer(found, updated)).toBe(updated);
		const moved = check({ owner: 'homebrew' });
		expect(withLastAnswer(found, moved)).toBe(moved);
	});

	it('has nothing to keep the first time', () => {
		const first = check();
		expect(withLastAnswer(undefined, first)).toBe(first);
	});

	it('is the only one that keeps anything', () => {
		const current = check({ state: 'current' });
		expect(withLastAnswer(found, current)).toBe(current);
	});
});
