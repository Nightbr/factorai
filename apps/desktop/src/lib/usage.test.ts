import type { Profile, UsageLimit } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import type { LiveTerminal } from '@store/terminalStore';
import {
	closestLimit,
	endedTurns,
	isNearlyUsed,
	isUsageDue,
	limitName,
	resetTime,
	usageProfile,
} from '@lib/usage';

function profile(id: string, agent: Profile['agent'], isDefault = false): Profile {
	return {
		id,
		agent,
		name: id,
		configDir: `/home/me/.${id}`,
		isDefault,
		isAppDefault: false,
		missing: false,
		createdAt: 0,
	};
}

function limit(percent: number, windowMinutes: number | null = 300, scope: string | null = null) {
	return { percent, windowMinutes, scope, resetsAt: null } satisfies UsageLimit;
}

describe('usageProfile', () => {
	const profiles = [
		profile('home', 'claude', true),
		profile('work', 'claude'),
		profile('codex', 'codex', true),
	];

	it("is the open project's for the agent it runs, and the default for the other", () => {
		const project = { profileId: 'work' };
		expect(usageProfile('claude', project, profiles)?.id).toBe('work');
		expect(usageProfile('codex', project, profiles)?.id).toBe('codex');
	});

	it('is the default with no project, no assignment, or one that is gone', () => {
		for (const project of [undefined, { profileId: null }, { profileId: 'deleted' }])
			expect(usageProfile('claude', project, profiles)?.id).toBe('home');
		expect(usageProfile('codex', undefined, [])).toBeUndefined();
	});
});

describe('the limit that is shown', () => {
	it('is the one with the most used', () => {
		expect(closestLimit([limit(12), limit(63, 10080, 'Opus'), limit(41, 10080)])?.scope).toBe(
			'Opus',
		);
		expect(closestLimit([])).toBeUndefined();
	});

	it('turns red from 90%', () => {
		expect([89, 90, 100].map((p) => isNearlyUsed(limit(p)))).toEqual([false, true, true]);
	});

	it('is named by how long it counts for, and by its model when it has one', () => {
		expect(limitName(limit(1))).toBe('5-hour limit');
		expect(limitName(limit(1, 10080, 'Opus'))).toBe('Weekly limit, Opus');
		expect(limitName(limit(1, 30 * 24 * 60))).toBe('30-day limit');
		expect(limitName(limit(1, 90))).toBe('90-minute limit');
		expect(limitName(limit(1, null))).toBe('Limit');
	});
});

describe('resetTime', () => {
	it('reads inside a sentence', () => {
		const now = new Date(2026, 11, 27, 15, 0);
		const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).getTime();
		expect(resetTime(at(27, 18), true, now)).toBe('today 18:05');
		expect(resetTime(at(28, 9), true, now)).toMatch(/^tomorrow 0?9:05$/);
		expect(resetTime(at(29, 20), true, now)).toBe('Tue 20:05');
	});
});

describe('isUsageDue', () => {
	const at = 1_000_000;

	it('asks again after five minutes', () => {
		expect(isUsageDue(at, undefined, at + 299_999)).toBe(false);
		expect(isUsageDue(at, undefined, at + 300_000)).toBe(true);
	});

	it('asks after a turn, and at most once a minute', () => {
		expect(isUsageDue(at, at + 10_000, at + 20_000)).toBe(false);
		expect(isUsageDue(at, at + 10_000, at + 60_000)).toBe(true);
		// The turn was already counted by the last answer.
		expect(isUsageDue(at, at - 1, at + 60_000)).toBe(false);
	});
});

describe('endedTurns', () => {
	const live = (status: LiveTerminal['status']): LiveTerminal => ({
		terminalId: 't',
		projectId: 'p',
		status,
	});

	it('is a session that stopped working, whatever it does next', () => {
		const before = { a: live('working'), b: live('working'), c: live('working') };
		const after = { a: live('waiting_input'), b: live('working') };
		expect(endedTurns(before, after)).toEqual(['a', 'c']);
		expect(endedTurns({ a: live('waiting_input') }, {})).toEqual([]);
	});
});
