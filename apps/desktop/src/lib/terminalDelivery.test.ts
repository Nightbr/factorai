import type { TerminalDataEvent, TerminalExitEvent } from '@factorai/types';
import { afterEach, expect, it, vi } from 'vitest';
import { createTerminalDelivery } from './terminalDelivery';

function setup() {
	let data: (e: TerminalDataEvent) => void = () => {
		throw new Error('No data listener');
	};
	let exit: (e: TerminalExitEvent) => void = () => {
		throw new Error('No exit listener');
	};
	const off = vi.fn();
	const bridge = {
		ack: vi.fn(async (_batch: import('@factorai/types').TerminalOutputAck[]) => {}),
		resume: vi.fn(async (_ids: string[], _epoch: string) => {}),
		data: vi.fn(async (receive: typeof data) => {
			data = receive;
			return off;
		}),
		exit: vi.fn(async (receive: typeof exit) => {
			exit = receive;
			return off;
		}),
		kill: vi.fn(async (_id: string) => {}),
	};
	return {
		...createTerminalDelivery(bridge),
		bridge,
		off,
		data: (id: string, bytesB64 = 'YQ==') => data({ id, bytesB64, epoch: id, through: 1 }),
		exit: (id: string) => exit({ id, code: 1, killed: false }),
	};
}

function sink() {
	return { data: vi.fn(), exit: vi.fn(), ready: vi.fn(), failed: vi.fn() };
}

afterEach(() => vi.useRealTimers());

it('routes split bytes and exit during simultaneous launches before either promise settles', async () => {
	const bus = setup();
	const log: string[] = [];
	const observer = await bus.onExit(({ id }) => log.push(`observer ${id}`));
	const a = sink();
	const b = sink();
	a.data.mockImplementation((bytes: string) => log.push(bytes));
	a.exit.mockImplementation(() => log.push('marker'));
	bus.connect('a', a, async () => {
		bus.data('a', '4g==');
		bus.data('b');
		bus.data('a', 'gqw=');
		bus.exit('a');
		return () => log.push('attached a');
	});
	const detach = bus.connect('b', b, async () => () => {});
	await vi.waitFor(() => expect(b.ready).toHaveBeenCalledOnce());
	expect(log).toEqual(['4g==', 'gqw=', 'marker', 'attached a', 'observer a']);
	expect(a.ready).not.toHaveBeenCalled();
	expect(b.data).toHaveBeenCalledExactlyOnceWith('YQ==', expect.any(Function));
	expect(b.exit).not.toHaveBeenCalled();
	bus.data('a');
	bus.exit('a');
	expect(a.data).toHaveBeenCalledTimes(2);
	expect(a.exit).toHaveBeenCalledOnce();
	observer();
	detach();
});

it('installs both listeners before launch and retries a partial registration', async () => {
	const bus = setup();
	bus.bridge.exit.mockRejectedValueOnce(new Error('bridge'));
	const first = sink();
	const launch = vi.fn(async () => {
		bus.data('a');
		bus.exit('a');
		return () => {};
	});
	bus.connect('a', first, launch);
	await vi.waitFor(() => expect(first.failed).toHaveBeenCalledOnce());
	expect(launch).not.toHaveBeenCalled();
	expect(bus.off).toHaveBeenCalledOnce();
	const retry = sink();
	bus.connect('a', retry, launch);
	await vi.waitFor(() => expect(retry.exit).toHaveBeenCalledOnce());
	expect(retry.data).toHaveBeenCalledOnce();
});

it('keeps one primary callback per chunk, including reattachment and stale disposal', async () => {
	const bus = setup();
	const observer = vi.fn();
	await bus.onExit(observer);
	const terms = Array.from({ length: 100 }, () => sink());
	const cleanup = terms.map((term, i) => bus.connect(String(i), term));
	cleanup[5]();
	const replacement = sink();
	bus.connect('5', replacement);
	cleanup[5]();
	bus.data('5');
	bus.data('unknown');
	expect(terms.reduce((n, t) => n + t.data.mock.calls.length, 0)).toBe(0);
	expect(replacement.data).toHaveBeenCalledOnce();
	expect(bus.bridge.data).toHaveBeenCalledOnce();
	expect(bus.bridge.exit).toHaveBeenCalledOnce();
	bus.exit('unmounted');
	expect(observer).toHaveBeenCalledExactlyOnceWith({ id: 'unmounted', code: 1, killed: false });
});

it('does not publish an abandoned launch over its restart or retain a failed route', async () => {
	const bus = setup();
	await bus.onExit(vi.fn());
	const publish = vi.fn();
	const old = sink();
	const launch = vi.fn(async () => publish);
	const dispose = bus.connect('old', old, launch);
	await Promise.resolve();
	expect(launch).toHaveBeenCalledOnce();
	dispose();
	const restart = sink();
	bus.connect('new', restart, async () => () => {});
	const failed = sink();
	bus.connect('failed', failed, async () => {
		throw new Error('missing CLI');
	});
	await vi.waitFor(() => expect(failed.failed).toHaveBeenCalledOnce());
	bus.data('old');
	bus.data('new');
	bus.data('failed');
	expect(old.data).not.toHaveBeenCalled();
	expect(failed.data).not.toHaveBeenCalled();
	expect(restart.data).toHaveBeenCalledOnce();
	expect(publish).not.toHaveBeenCalled();
	expect(bus.bridge.kill).toHaveBeenCalledExactlyOnceWith('old');
});

it('bounds concurrent starts and frees timed-out slots without buffering stray data', async () => {
	vi.useFakeTimers();
	const bus = setup();
	await bus.onExit(vi.fn());
	const stuck = sink();
	for (let i = 0; i < 64; i++) bus.connect(String(i), stuck, () => new Promise(() => {}));
	const next = sink();
	const launch = vi.fn(async () => () => {});
	bus.connect('next', next, launch);
	expect(next.failed).toHaveBeenCalledOnce();
	expect(launch).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(30_000);
	expect(stuck.failed).toHaveBeenCalledTimes(64);
	bus.data('0');
	bus.data('next');
	bus.connect('next', next, launch);
	await vi.advanceTimersByTimeAsync(1);
	expect(stuck.data).not.toHaveBeenCalled();
	expect(next.data).not.toHaveBeenCalled();
	expect(next.ready).toHaveBeenCalledOnce();
});
