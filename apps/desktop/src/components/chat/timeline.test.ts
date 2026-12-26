import type { ChatPage, ChatRow } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { joinPage, prependPage } from './timeline';

const row = (n: number): ChatRow => ({
	key: `${n}:0`,
	kind: 'assistant',
	text: `Reply ${n}`,
	timestamp: null,
	name: null,
	callId: null,
	failed: false,
	truncated: false,
});
const page = (from: number, to: number, before: number | null = from): ChatPage => ({
	rows: Array.from({ length: to - from }, (_, i) => row(from + i)),
	before,
	skipped: false,
});
const keys = (p: ChatPage) => p.rows.map((r) => Number.parseInt(r.key, 10));

describe('joinPage', () => {
	it('keeps the rows the latest page moved past', () => {
		const held = page(10, 14);
		const joined = joinPage(held, page(12, 16));
		expect(keys(joined)).toEqual([10, 11, 12, 13, 14, 15]);
		expect(joined.before).toBe(10);
		// The same objects, so a row that did not change does not render again.
		expect(joined.rows[0]).toBe(held.rows[0]);
		expect(joined.rows[3]).toBe(held.rows[3]);
	});

	it('returns what it holds when nothing changed', () => {
		const held = page(10, 14);
		expect(joinPage(held, page(10, 14))).toBe(held);
	});

	it('starts again when the pages do not meet', () => {
		const next = page(20, 24);
		expect(joinPage(page(10, 14), next)).toBe(next);
		expect(joinPage(undefined, next)).toBe(next);
		const empty = page(0, 0, null);
		expect(joinPage(page(10, 14), empty)).toBe(empty);
	});

	it('does not grow for ever', () => {
		const next = page(5000, 5010);
		expect(joinPage(page(0, 5005, null), next)).toBe(next);
	});
});

describe('prependPage', () => {
	it('moves the boundary back and survives the next refresh', () => {
		const held = prependPage(page(10, 14), page(6, 10, null));
		expect(keys(held)).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
		expect(held.before).toBeNull();
		expect(joinPage(page(10, 14), held)).toBe(held);
		const later = joinPage(held, page(11, 15));
		expect(keys(later)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14]);
		expect(later.before).toBeNull();
	});
});
