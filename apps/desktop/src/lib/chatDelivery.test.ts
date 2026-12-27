import type { ChatQueue } from '@factorai/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatQueueStore } from '@store/chatQueueStore';
import { useTerminalStore } from '@store/terminalStore';
import { deliverCard, onQueueEnd, watchQueues } from './chatDelivery';
import { toastFailure } from './errorToast';
import { mockChatQueue } from './mockChatQueue';
import { cmd } from './tauri';

const { pool, call } = vi.hoisted(() => ({
	pool: new Map<string, unknown>(),
	call: { run: (_name: string, _args: Record<string, unknown>) => {} },
}));
vi.mock('@components/terminal/Terminal', () => ({ pooledTerminal: (id: string) => pool.get(id) }));
vi.mock('./errorToast', () => ({ toastFailure: vi.fn() }));
vi.mock('./tauri', () => {
	const run = async (name: string, args: Record<string, unknown>) => call.run(name, args);
	return {
		cmd: {
			sendChat: vi.fn(async () => {}),
			claimQueuedChat: vi.fn((id: string, cardId: string, byHand: boolean) =>
				run('claim_queued_chat', { id, cardId, byHand }),
			),
			settleQueuedChat: vi.fn((cardId: string, error: string | null) =>
				run('settle_queued_chat', { cardId, error }),
			),
		},
		terminalDelivery: {},
	};
});

let queues: ChatQueue[];
let stop: () => void;

function addTerminal(session: string, terminal: string) {
	const rows = ['─'.repeat(40), '❯ '];
	const term = {
		modes: { bracketedPasteMode: true },
		onWriteParsed: () => ({ dispose() {} }),
		buffer: {
			active: {
				baseY: 0,
				cursorY: 1,
				cursorX: 2,
				getLine: (y: number) => ({ translateToString: () => rows[y] }),
			},
		},
	};
	pool.set(session, { term, terminalId: () => terminal });
	useTerminalStore.getState().attach(session, terminal, 'p');
}
const status = (terminal: string, ready: boolean) =>
	useTerminalStore
		.getState()
		.setStatus(
			terminal,
			ready ? 'waiting_input' : 'working',
			null,
			ready ? 'done' : null,
			0,
			ready,
		);
function enqueue(sessionId: string, terminalId: string, texts: string[]) {
	const queue: ChatQueue = {
		sessionId,
		terminalId,
		paused: null,
		cards: texts.map((text) => ({ id: text, text, mentions: [], state: 'waiting', error: null })),
	};
	queues.push(queue);
	useChatQueueStore.getState().apply(structuredClone(queue));
}
const sent = () => vi.mocked(cmd.sendChat).mock.calls.map(([, , text]) => text);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('delivering the Chat queue (F3, ADR-0112)', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		vi.stubGlobal('window', globalThis);
		vi.clearAllMocks();
		pool.clear();
		queues = [];
		call.run = (name, args) => {
			mockChatQueue(name, args, { chatQueues: queues }, useChatQueueStore.getState().apply);
		};
		useChatQueueStore.setState({ queues: {} });
		useTerminalStore.setState({ bySession: {}, tabs: [] });
		addTerminal('s', 'pty');
		stop = watchQueues();
	});
	afterEach(async () => {
		// Let a delivery that still waits for its turn end.
		await pass(5000);
		stop();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('sends one card a turn, in order, however often the prompt is reported', async () => {
		enqueue('s', 'pty', ['one', 'two']);
		status('pty', false);
		await pass(5000);
		expect(sent()).toEqual([]);
		status('pty', true);
		status('pty', true);
		await pass(1000);
		expect(sent()).toEqual(['one']);
		status('pty', true);
		await pass(1000);
		expect(sent()).toEqual(['one']);
		status('pty', false);
		await pass(1000);
		status('pty', true);
		await pass(1000);
		expect(sent()).toEqual(['one', 'two']);
		expect(useChatQueueStore.getState().queues.s.cards).toEqual([]);
	});

	it('goes on after a command that starts no turn', async () => {
		enqueue('s', 'pty', ['/clear', 'next']);
		status('pty', true);
		await pass(700);
		expect(sent()).toEqual(['/clear']);
		await pass(4000);
		expect(sent()).toEqual(['/clear', 'next']);
	});

	it('never types a card into what a command opened', async () => {
		const entry = pool.get('s') as {
			term: { buffer: { active: { getLine: (y: number) => object } } };
		};
		const { active } = entry.term.buffer;
		const prompt = active.getLine;
		enqueue('s', 'pty', ['/model', 'Fix the tests']);
		status('pty', true);
		await pass(700);
		const picker = ['    1. Opus', '  ❯ 2. Sonnet'];
		active.getLine = (y) => ({ translateToString: () => picker[y] });
		await pass(10_000);
		expect(sent()).toEqual(['/model']);
		expect(queues[0].cards[0].error).toContain('Close what is open in Terminal');
		active.getLine = prompt;
		void deliverCard('s', 'Fix the tests', true);
		await pass(0);
		expect(sent()).toEqual(['/model', 'Fix the tests']);
	});

	it('says when a queue ends on a message that starts no turn', async () => {
		const ended = vi.fn();
		const off = onQueueEnd(ended);
		enqueue('s', 'pty', ['one', '/clear']);
		status('pty', true);
		await pass(700);
		status('pty', false);
		await pass(1000);
		status('pty', true);
		await pass(1000);
		expect(ended).not.toHaveBeenCalled();
		await pass(4000);
		expect(ended.mock.calls).toEqual([['s']]);
		off();
	});

	it('leaves a card sent by hand in line when the turn before it has started', async () => {
		enqueue('s', 'pty', ['one', 'two']);
		status('pty', true);
		await pass(700);
		void deliverCard('s', 'two', true);
		status('pty', false);
		await pass(5000);
		expect(sent()).toEqual(['one']);
		expect(queues[0].cards).toMatchObject([{ id: 'two', state: 'waiting' }]);
	});

	it('lets a prompt that closes again pass', async () => {
		enqueue('s', 'pty', ['one']);
		status('pty', true);
		await pass(300);
		status('pty', false);
		await pass(5000);
		expect(sent()).toEqual([]);
	});

	it('serves sessions side by side', async () => {
		addTerminal('t', 'pty-2');
		enqueue('s', 'pty', ['one']);
		enqueue('t', 'pty-2', ['uno']);
		status('pty', true);
		status('pty-2', true);
		await pass(700);
		expect(sent()).toEqual(['one', 'uno']);
	});

	it('keeps a card that failed, sends nothing past it, and retries it by hand', async () => {
		vi.mocked(cmd.sendChat).mockRejectedValueOnce({ kind: 'InvalidInput', message: 'Not now.' });
		enqueue('s', 'pty', ['one', 'two']);
		status('pty', true);
		await pass(10_000);
		expect(sent()).toEqual(['one']);
		expect(queues[0].cards[0]).toMatchObject({ state: 'failed', error: 'Not now.' });
		const retry = deliverCard('s', 'one', true);
		await pass(0);
		expect(sent()).toEqual(['one', 'one']);
		status('pty', false);
		await retry;
		expect(queues[0].cards.map((c) => c.id)).toEqual(['two']);
	});

	it('writes nothing when Rust refuses the card', async () => {
		enqueue('s', 'pty', ['one']);
		queues[0].paused = 'interrupted';
		status('pty', true);
		await pass(5000);
		expect(cmd.claimQueuedChat).toHaveBeenCalledTimes(1);
		expect(sent()).toEqual([]);
		expect(toastFailure).not.toHaveBeenCalled();
	});

	it('refuses to add a card to text the CLI put back in its prompt', async () => {
		const entry = pool.get('s') as { term: { buffer: { active: { cursorX: number } } } };
		entry.term.buffer.active.cursorX = 14;
		enqueue('s', 'pty', ['one']);
		status('pty', true);
		await pass(5000);
		expect(sent()).toEqual([]);
		expect(queues[0].cards[0].error).toContain('already has text');
	});

	it('writes under the id a Codex took while it waited', async () => {
		enqueue('s', 'pty', ['one']);
		status('pty', true);
		await pass(300);
		useTerminalStore.getState().rebindSession('s', 'thread');
		pool.set('thread', pool.get('s'));
		queues[0].sessionId = 'thread';
		useChatQueueStore.getState().apply(structuredClone(queues[0]));
		await pass(1000);
		expect(cmd.sendChat).toHaveBeenCalledWith('pty', 'thread', 'one', []);
	});
});
