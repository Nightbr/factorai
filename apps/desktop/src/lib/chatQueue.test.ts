import type { ChatQueue, QueuedCard } from '@factorai/types';
import type { LiveTerminal } from '@store/terminalStore';
import { describe, expect, it } from 'vitest';
import {
	cardChips,
	cardText,
	nextCard,
	queueComesFirst,
	queueHeader,
	queueStuck,
} from './chatQueue';

const card = (id: string, patch: Partial<QueuedCard> = {}): QueuedCard => ({
	id,
	text: id,
	mentions: [],
	state: 'waiting',
	error: null,
	...patch,
});
const queue = (cards: QueuedCard[], patch: Partial<ChatQueue> = {}): ChatQueue => ({
	sessionId: 's',
	terminalId: 'pty',
	paused: null,
	cards,
	...patch,
});
const live = (patch: Partial<LiveTerminal> = {}): LiveTerminal => ({
	terminalId: 'pty',
	projectId: 'p',
	status: 'waiting_input',
	promptReady: true,
	...patch,
});

describe('the Chat queue (F3, ADR-0112)', () => {
	it('sends its first card, in its own terminal, unless something stopped it', () => {
		const cards = [card('one'), card('two')];
		expect(nextCard(queue(cards), live())?.id).toBe('one');
		expect(nextCard(queue([]), live())).toBeNull();
		expect(nextCard(queue(cards, { paused: 'interrupted' }), live())).toBeNull();
		expect(nextCard(queue(cards), live({ terminalId: 'restarted' }))).toBeNull();
		expect(nextCard(queue(cards), undefined)).toBeNull();
		for (const state of ['sending', 'failed'] as const)
			expect(nextCard(queue([card('one', { state }), card('two')]), live())).toBeNull();
	});

	it('goes before a new message only while it moves by itself', () => {
		expect(queueComesFirst(undefined, live())).toBe(false);
		expect(queueComesFirst(queue([card('one')]), live())).toBe(true);
		expect(queueComesFirst(queue([card('one')], { paused: 'failed' }), live())).toBe(false);
		expect(queueComesFirst(queue([card('one')], { terminalId: 'old' }), live())).toBe(false);
		expect(queueComesFirst(queue([card('one', { state: 'failed' })]), live())).toBe(false);
		const sending = queue([card('one', { state: 'sending' })], { paused: 'failed' });
		expect(queueComesFirst(sending, live())).toBe(true);
	});

	it('says what it waits for', () => {
		const two = [card('one'), card('two')];
		const header = (q: ChatQueue, l?: LiveTerminal) => Object.values(queueHeader(q, l)).join(' | ');
		expect(header(queue(two), live({ status: 'working', promptReady: false }))).toBe(
			'Queued · 2 | One per turn, in order',
		);
		expect(header(queue(two), live({ attention: 'permission', promptReady: false }))).toContain(
			'Waits for your answer to the permission',
		);
		expect(header(queue(two), live({ promptReady: false }))).toContain('the prompt in Terminal');
		expect(header(queue(two), live({ promptReady: false, signal: 'done' }))).toContain(
			'the unsent input in Terminal',
		);
		expect(header(queue(two, { paused: 'interrupted' }), live())).toBe(
			'Paused · interrupted | 2 held',
		);
		expect(header(queue(two), live({ terminalId: 'new' }))).toBe('Held · restarted | 2 held');
		expect(header(queue(two))).toBe('Held · session stopped | 2 held');
	});

	it('tells a card that just failed from one that had', () => {
		const failed = queue([card('one', { state: 'failed' })]);
		expect(queueStuck(queue([card('one', { state: 'sending' })]), failed)).toBe(true);
		expect(queueStuck(failed, failed)).toBe(false);
		expect(queueStuck(undefined, failed)).toBe(false);
	});

	it('shows a card on one line, with what it carries', () => {
		const files = card('x', {
			text: 'Look\n at these',
			mentions: [{ path: '/repo/a.ts' }, { path: '/repo/src' }, { path: '/tmp/b.png' }],
		});
		expect(cardText(files)).toBe('Look at these');
		expect(cardChips(files, 'claude')).toEqual(['2 files', '1 image']);
		const bare = card('x', { text: ' ', mentions: [{ path: '/repo/a.ts' }] });
		expect(cardText(bare)).toBe('a.ts');
		expect(cardChips(bare, 'claude')).toEqual(['a.ts']);
		const chips = (text: string) => cardChips(card('x', { text }), 'claude');
		expect(chips('/code-review the diff')).toEqual(['skill']);
		expect(chips('/compact')).toEqual([]);
		expect(chips('/home/alice is mine')).toEqual([]);
	});
});
