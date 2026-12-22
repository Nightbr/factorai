import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	COALESCE_MS,
	composeBanner,
	createBatcher,
	kindEnabled,
	kindSwitch,
	NOTIFICATION_KINDS,
	type Notice,
	type NotificationPrefs,
	sameKindSwitches,
	targetOf,
	withKindSwitch,
} from './notifications';

const PREFS: NotificationPrefs = { notifyEnabled: true, notifyKinds: {} };

const notice = (subject: string, over: Partial<Notice> = {}): Notice => ({
	kind: 'session-blocked',
	subject,
	title: `title of ${subject}`,
	body: `body of ${subject}`,
	summary: `line of ${subject}`,
	target: { type: 'session', sessionId: subject, projectId: 'p1' },
	stillRelevant: () => true,
	...over,
});

describe('NOTIFICATION_KINDS', () => {
	it('gives every kind a distinct id', () => {
		const ids = NOTIFICATION_KINDS.map((k) => k.id);
		expect(new Set(ids).size).toBe(ids.length);
	});
});

describe('kindSwitch', () => {
	it('is the table’s default for a kind nobody set', () => {
		expect(kindSwitch({}, 'session-blocked')).toBe(true);
		expect(kindSwitch({}, 'session-exited')).toBe(true);
		expect(kindSwitch({}, 'session-needs-input')).toBe(false);
		expect(kindSwitch({}, 'session-awaiting-process')).toBe(false);
	});

	it('is the override where there is one', () => {
		expect(kindSwitch({ 'session-blocked': false }, 'session-blocked')).toBe(false);
		expect(kindSwitch({ 'session-awaiting-process': true }, 'session-awaiting-process')).toBe(true);
	});
});

describe('kindEnabled', () => {
	it('follows each kind’s own switch while notifications are on', () => {
		expect(kindEnabled(PREFS, 'session-blocked')).toBe(true);
		expect(kindEnabled(PREFS, 'session-awaiting-process')).toBe(false);
	});

	it('is off for every kind when the master switch is off', () => {
		const off: NotificationPrefs = {
			notifyEnabled: false,
			notifyKinds: { 'session-awaiting-process': true },
		};
		for (const { id } of NOTIFICATION_KINDS) expect(kindEnabled(off, id)).toBe(false);
	});
});

describe('withKindSwitch', () => {
	it('stores a switch that differs from the default', () => {
		expect(withKindSwitch({}, 'session-exited', false)).toEqual({ 'session-exited': false });
	});

	it('removes an override set back to the default, rather than storing it', () => {
		expect(withKindSwitch({ 'session-exited': false }, 'session-exited', true)).toEqual({});
	});

	it('keeps a finished turn off for whoever had switched it off when it was on by default', () => {
		const stored = { 'session-needs-input': false } as const;
		expect(kindSwitch(stored, 'session-needs-input')).toBe(false);
		expect(kindSwitch(stored, 'session-blocked')).toBe(true);
		expect(sameKindSwitches(stored, {})).toBe(true);
	});

	it('leaves the other kinds alone', () => {
		const before = { 'session-exited': false } as const;
		expect(withKindSwitch(before, 'session-awaiting-process', true)).toEqual({
			'session-exited': false,
			'session-awaiting-process': true,
		});
	});
});

describe('sameKindSwitches', () => {
	it('treats an override equal to the default as no override', () => {
		expect(sameKindSwitches({}, { 'session-blocked': true })).toBe(true);
	});

	it('sees a kind switched the other way', () => {
		expect(sameKindSwitches({}, { 'session-blocked': false })).toBe(false);
	});
});

describe('targetOf', () => {
	it('reads a session target back out of a notification’s extra', () => {
		expect(targetOf({ type: 'session', sessionId: 's1', projectId: 'p1' })).toEqual({
			type: 'session',
			sessionId: 's1',
			projectId: 'p1',
		});
	});

	it('is null for a summary, which carries nothing', () => {
		expect(targetOf({})).toBeNull();
		expect(targetOf(undefined)).toBeNull();
	});

	it('is null for a target it does not know, or one missing a field', () => {
		expect(targetOf({ type: 'elsewhere', sessionId: 's1', projectId: 'p1' })).toBeNull();
		expect(targetOf({ type: 'session', sessionId: 's1' })).toBeNull();
	});
});

describe('createBatcher', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('hands over everything that arrived inside one window, together', () => {
		const flush = vi.fn();
		const batcher = createBatcher(flush);
		const [a, b] = [notice('a'), notice('b')];
		batcher.push(a);
		vi.advanceTimersByTime(COALESCE_MS - 1);
		batcher.push(b);
		expect(flush).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(flush).toHaveBeenCalledExactlyOnceWith([a, b]);
	});

	it('does not let a later notice postpone the window', () => {
		const flush = vi.fn();
		const batcher = createBatcher(flush);
		batcher.push(notice('a'));
		vi.advanceTimersByTime(COALESCE_MS - 1);
		batcher.push(notice('b'));
		vi.advanceTimersByTime(1);
		expect(flush).toHaveBeenCalledTimes(1);
	});

	it('keeps the latest notice per subject, in the order the news arrived', () => {
		const flush = vi.fn();
		const batcher = createBatcher(flush);
		const b = notice('b');
		const later = notice('a', { kind: 'session-exited' });
		batcher.push(notice('a'));
		batcher.push(b);
		batcher.push(later);
		vi.advanceTimersByTime(COALESCE_MS);
		expect(flush).toHaveBeenCalledWith([b, later]);
	});

	it('opens a new window for a notice after a flush', () => {
		const flush = vi.fn();
		const batcher = createBatcher(flush);
		const b = notice('b');
		batcher.push(notice('a'));
		vi.advanceTimersByTime(COALESCE_MS);
		batcher.push(b);
		vi.advanceTimersByTime(COALESCE_MS);
		expect(flush).toHaveBeenNthCalledWith(2, [b]);
	});

	it('drops what it holds when cancelled', () => {
		const flush = vi.fn();
		const batcher = createBatcher(flush);
		batcher.push(notice('a'));
		batcher.cancel();
		vi.advanceTimersByTime(COALESCE_MS);
		expect(flush).not.toHaveBeenCalled();
	});
});

describe('composeBanner', () => {
	it('puts explicit decisions before the four-line cutoff', () => {
		const ordinary = ['a', 'b', 'c', 'd'].map((id) => notice(id));
		const banner = composeBanner([...ordinary, notice('e', { needsDecision: true })], PREFS);
		expect(banner?.body.split('\n')).toEqual([
			'line of e',
			'line of a',
			'line of b',
			'line of c',
			'and 1 more',
		]);
	});

	it('is the notice itself when there is one', () => {
		expect(composeBanner([notice('a')], PREFS)).toEqual({
			title: 'title of a',
			body: 'body of a',
			target: { type: 'session', sessionId: 'a', projectId: 'p1' },
		});
	});

	it('drops a notice that is no longer relevant', () => {
		expect(composeBanner([notice('a', { stillRelevant: () => false })], PREFS)).toBeNull();
	});

	it('drops a kind that is switched off', () => {
		expect(composeBanner([notice('a', { kind: 'session-awaiting-process' })], PREFS)).toBeNull();
	});

	it('drops everything when notifications are off', () => {
		expect(composeBanner([notice('a')], { ...PREFS, notifyEnabled: false })).toBeNull();
	});

	it('folds several into one summary that opens none of them', () => {
		expect(composeBanner([notice('a'), notice('b')], PREFS)).toEqual({
			title: '2 sessions want you',
			body: 'line of a\nline of b',
			target: null,
		});
	});

	it('is a single banner again when only one of several survives', () => {
		const banner = composeBanner([notice('a', { stillRelevant: () => false }), notice('b')], PREFS);
		expect(banner?.title).toBe('title of b');
		expect(banner?.target).not.toBeNull();
	});

	it('names four and counts the rest', () => {
		const banner = composeBanner(
			['a', 'b', 'c', 'd', 'e', 'f'].map((s) => notice(s)),
			PREFS,
		);
		expect(banner?.title).toBe('6 sessions want you');
		expect(banner?.body.split('\n')).toEqual([
			'line of a',
			'line of b',
			'line of c',
			'line of d',
			'and 2 more',
		]);
	});
});
