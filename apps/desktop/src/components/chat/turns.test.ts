import type { ChatRow } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { type Block, formatDuration, toTurns } from './turns';

let next = 0;
const row = (kind: ChatRow['kind'], more: Partial<ChatRow> = {}): ChatRow => ({
	key: `${next++}:0`,
	kind,
	text: kind,
	timestamp: null,
	name: null,
	callId: null,
	failed: false,
	truncated: false,
	...more,
});
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, seconds)).toISOString();
const said = (text: string, seconds?: number) =>
	row('assistant', { text, timestamp: seconds === undefined ? null : at(seconds) });
const call = (id: string, name = 'Bash') => row('call', { name, callId: id, text: '{}' });
const result = (id: string) => row('result', { callId: id });
/** What a block shows, for a readable assertion. */
const text = (block: Block) =>
	'message' in block
		? block.message.text
		: block.entries.map((e) => e.row.name ?? e.row.text).join('+');
const kept = (rows: ChatRow[]) =>
	toTurns(rows).map((turn) => turn.blocks.filter((b) => turn.kept.has(b)).map(text));

describe('toTurns', () => {
	it('opens a turn at a message of the human and closes it at the record of its end', () => {
		const end = row('end', { durationMs: 137_000 });
		const turns = toTurns([
			row('user', { timestamp: at(0) }),
			said('Looking', 2),
			call('a'),
			result('a'),
			said('Done', 9),
			end,
			row('user'),
			said('Again'),
		]);
		expect(turns.map((t) => [t.state, t.ms, t.rows.length])).toEqual([
			['worked', 137_000, 6],
			['open', null, 2],
		]);
		// The end row names the turn, whatever loads above it later.
		expect(turns[0].id).toBe(end.key);
		expect(turns[0].first).toBe(1);
		expect(turns[0].startedAt).toBe(at(2));
		expect(turns[1].since).toBeNull();
	});

	it('times a turn the next message closed from its records', () => {
		const last = said('So far', 40);
		const [turn, open] = toTurns([
			row('user', { timestamp: at(0) }),
			said('Reading', 5),
			last,
			row('user', { timestamp: at(60) }),
		]);
		expect([turn.state, turn.ms, turn.id]).toEqual(['worked', 40_000, last.key]);
		expect([open.state, open.first, open.since]).toEqual(['open', -1, Date.parse(at(60))]);
	});

	it('times each part of a turn the human spoke into from its own records', () => {
		// The CLI counts from the first prompt, so its count belongs to neither.
		const turns = toTurns([
			row('user', { timestamp: at(0) }),
			said('On it', 2),
			call('a'),
			row('user', { timestamp: at(100) }),
			result('a'),
			said('Changed course', 120),
			row('end', { durationMs: 130_000, timestamp: at(130) }),
		]);
		expect(turns.map((t) => [t.state, t.ms])).toEqual([
			['worked', 2000],
			['worked', 30_000],
		]);
		// A message sent before the agent had done anything splits nothing.
		const queued = toTurns([
			row('user', { timestamp: at(0) }),
			row('user', { timestamp: at(5) }),
			said('Both read', 20),
			row('end', { durationMs: 21_000, timestamp: at(21) }),
		]);
		expect(queued.map((t) => t.ms)).toEqual([0, 21_000]);
	});

	it('times an interruption from its records and keeps the notice', () => {
		const rows = [
			row('user', { timestamp: at(0) }),
			call('a'),
			row('notice', { text: 'Turn interrupted', timestamp: at(41) }),
			row('end', { interrupted: true, timestamp: at(41) }),
		];
		const [turn] = toTurns(rows);
		expect([turn.state, turn.ms, turn.foldable]).toEqual(['interrupted', 41_000, true]);
		expect(kept(rows)).toEqual([['user', 'Turn interrupted']]);
	});

	it('starts a turn after an end when a background task wakes the agent', () => {
		const turns = toTurns([
			row('user'),
			said('Started it'),
			row('end', { durationMs: 1000 }),
			row('notice', { task: 'completed', text: 'Task done', timestamp: at(30) }),
			said('It passed', 31),
			row('end', { durationMs: 2000, timestamp: at(33) }),
		]);
		expect(turns.map((t) => [t.state, t.ms, t.first])).toEqual([
			['worked', 1000, 1],
			['worked', 2000, 1],
		]);
		expect(turns[1].since).toBe(Date.parse(at(30)));
	});

	it('gives a turn cut by the top of the page only the time its CLI counted', () => {
		const cut = (end: Partial<ChatRow>) =>
			toTurns([said('Tail', 50), row('end', { timestamp: at(55), ...end })])[0];
		expect(cut({ interrupted: true }).ms).toBeNull();
		expect(cut({ durationMs: 9000 }).ms).toBe(9000);
		expect(cut({}).since).toBeNull();
	});

	it('ignores an end that closes nothing', () => {
		const turns = toTurns([
			row('end', { durationMs: 1 }),
			row('user'),
			said('Hello'),
			row('end', { interrupted: true }),
			row('end', { durationMs: 2 }),
		]);
		expect(turns.map((t) => [t.state, t.rows.length])).toEqual([['interrupted', 3]]);
	});

	it('joins a result to its call and a run of calls to each other', () => {
		const [turn] = toTurns([row('user'), call('a'), call('b'), result('a'), result('b')]);
		expect(turn.blocks.map(text)).toEqual(['user', 'Bash+Bash']);
		const run = turn.blocks[1];
		expect('entries' in run && run.entries.every((e) => e.result)).toBe(true);
	});
});

describe('what a folded turn keeps', () => {
	it('keeps the closing reply, a question with the words before it, and notices', () => {
		const rows = [
			row('user'),
			said('I will look'),
			call('a'),
			result('a'),
			said('Two ways to do it'),
			call('q', 'AskUserQuestion'),
			result('q'),
			said('Going with the first'),
			row('notice', { task: 'completed', text: 'Build done' }),
			call('b'),
			result('b'),
			said('It is in'),
			said('Tests pass'),
			row('end', { durationMs: 5 }),
		];
		expect(kept(rows)).toEqual([
			['user', 'Two ways to do it', 'AskUserQuestion', 'Build done', 'It is in', 'Tests pass'],
		]);
		expect(toTurns(rows)[0].foldable).toBe(true);
	});

	it('keeps the last remark of a turn that ends on a tool call', () => {
		const rows = [row('user'), said('First'), said('Then this'), call('a'), row('user')];
		expect(kept(rows)[0]).toEqual(['user', 'Then this']);
	});

	it('keeps what the command of the human printed', () => {
		const rows = [
			row('user'),
			said('Hm'),
			call('a'),
			row('result', { text: 'printed' }),
			row('user'),
		];
		expect(kept(rows)[0]).toEqual(['user', 'Hm', 'printed']);
	});

	it('has nothing to fold in a plain answer', () => {
		const [turn] = toTurns([row('user'), said('Yes'), row('end', { durationMs: 3000 })]);
		expect(turn.foldable).toBe(false);
	});
});

describe('formatDuration', () => {
	it('reads as seconds, then minutes, then hours', () => {
		expect(formatDuration(0)).toBe('0s');
		expect(formatDuration(42_900)).toBe('42s');
		expect(formatDuration(137_000)).toBe('2m 17s');
		expect(formatDuration(3_785_000)).toBe('1h 3m 5s');
	});
});
