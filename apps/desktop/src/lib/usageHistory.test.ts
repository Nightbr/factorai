import type { UsageLimit, UsagePeriod } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import {
	hasHistory,
	momentText,
	paceText,
	percentAt,
	periodEnds,
	periodPath,
	progress,
} from '@lib/usageHistory';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-27T12:00:00');

/** A period of `hours`, `passed` of them gone by now, with an answer at each of
 *  `points`: hours into it, and percent. */
function period(hours: number, passed: number, ...points: [at: number, percent: number][]) {
	const startsAt = NOW.getTime() - passed * HOUR;
	return {
		startsAt,
		resetsAt: startsAt + hours * HOUR,
		points: points.map(([at, percent]) => ({ at: startsAt + at * HOUR, percent })),
	} satisfies UsagePeriod;
}

function pace(p: UsagePeriod) {
	return paceText(p, true, NOW);
}

describe('hasHistory', () => {
	const limit = (over: Partial<UsageLimit> = {}): UsageLimit => ({
		windowMinutes: 300,
		scope: null,
		percent: 5,
		resetsAt: 1,
		...over,
	});

	it('needs a length and a reset time', () => {
		for (const l of [limit({ windowMinutes: null }), limit({ resetsAt: null })])
			expect(hasHistory(l, [l])).toBe(false);
		expect(hasHistory(limit(), [limit()])).toBe(true);
	});

	it('is not for one of two that nothing tells apart', () => {
		const twins = [limit(), limit({ percent: 60 })];
		expect(twins.map((l) => hasHistory(l, twins))).toEqual([false, false]);
		const apart = [limit(), limit({ scope: 'Opus' }), limit({ windowMinutes: 10080 })];
		expect(apart.every((l) => hasHistory(l, apart))).toBe(true);
	});
});

describe('paceText', () => {
	it('says when the limit is full, if that is before it starts over', () => {
		expect(pace(period(168, 84, [84, 60]))).toBe('At this pace, full on Tue 20:00');
		expect(pace(period(5, 2, [2, 50]))).toBe('At this pace, full today 14:00');
		expect(pace(period(168, 100, [100, 80]))).toBe('At this pace, full tomorrow 13:00');
	});

	it('says how much is used at the reset, if it is not', () => {
		expect(pace(period(168, 84, [84, 20]))).toBe('At this pace, 40% at the reset');
	});

	it('goes by the last answer and not by the time since', () => {
		expect(pace(period(10, 5, [1, 2], [4, 20]))).toBe('At this pace, 50% at the reset');
	});

	it('says nothing where there is nothing to go by', () => {
		expect(pace(period(168, 10, [10, 9]))).toBeUndefined();
		expect(pace(period(5, 2, [2, 0]))).toBeUndefined();
		expect(pace(period(5, 2, [2, 100]))).toBeUndefined();
		// Over, and no newer answer yet.
		expect(pace(period(5, 6, [4, 50]))).toBeUndefined();
	});
});

describe('the line', () => {
	it('is read between two answers, and nowhere past them', () => {
		const p = period(10, 8, [2, 10], [6, 30]);
		expect([0.2, 0.4, 0.6].map((into) => percentAt(p, into))).toEqual([10, 20, 30]);
		expect([0.1, 0.7].map((into) => percentAt(p, into))).toEqual([undefined, undefined]);
	});

	it('goes through each answer, from the start on the left to the reset on the right', () => {
		expect(periodPath(period(10, 8, [0, 0], [5, 50], [8, 120]), 200, 50)).toBe(
			'M0 50L100 25L160 0',
		);
	});

	it('is a dot for a single answer', () => {
		expect(periodPath(period(10, 8, [5, 50]), 200, 50)).toBe('M100 25h0');
	});

	it('stays in the plot', () => {
		const p = period(10, 8, [5, 50]);
		expect([p.startsAt - HOUR, p.resetsAt + HOUR].map((at) => progress(p, at))).toEqual([0, 1]);
	});
});

describe('periodEnds', () => {
	it('tells the two ends of a week apart', () => {
		expect(periodEnds(period(168, 84), true, NOW)).toEqual(['24/12 0:00', '31/12 0:00']);
	});

	it('is a time of day in a shorter period', () => {
		expect(periodEnds(period(5, 2), true, NOW)).toEqual(['Today 10:00', 'Today 15:00']);
	});
});

describe('momentText', () => {
	it('is a weekday up to a week, and a date past it', () => {
		expect(momentText(period(168, 84), 0, true, NOW)).toBe('Thu 0:00');
		expect(momentText(period(5, 2), 0, true, NOW)).toBe('Today 10:00');
		expect(momentText(period(720, 360), 0, true, NOW)).toBe('12/12 12:00');
	});
});
