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
		data: (id: string, bytesB64 = 'YQ==', through = 1, epoch = id) =>
			data({ id, bytesB64, epoch, through }),
		exit: (id: string) => exit({ id, code: 1, killed: false }),
	};
}

function sink() {
	return { data: vi.fn(), exit: vi.fn(), ready: vi.fn(), failed: vi.fn() };
}

afterEach(() => vi.useRealTimers());

it('matches only parsed output from a live route, independent of receipt batching', async () => {
	const bus = setup();
	const view = sink();
	const off = bus.connect('a', view, async () => () => {});
	await vi.waitFor(() => expect(view.ready).toHaveBeenCalledOnce());
	bus.data('a');
	expect(bus.parsed('a')).toBeUndefined();
	view.data.mock.calls[0][1]();
	expect(bus.parsed('a')).toEqual({ id: 'a', epoch: 'a', through: 1 });
	bus.data('a', 'YQ==', 2, 'old');
	expect(view.data).toHaveBeenCalledOnce();
	off();
	expect(bus.parsed('a')).toBeUndefined();
});

it('routes split bytes and exit during simultaneous launches before either promise settles', async () => {
	const bus = setup();
	const log: string[] = [];
	const observer = await bus.onExit(({ id }) => log.push(`observer ${id}`));
	const a = sink();
	const b = sink();
	a.data.mockImplementation((bytes: Uint8Array) => log.push(bytes.join(',')));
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
	expect(log).toEqual(['226', '130,172', 'marker', 'attached a', 'observer a']);
	expect(a.ready).not.toHaveBeenCalled();
	expect(b.data).toHaveBeenCalledExactlyOnceWith(new Uint8Array([97]), expect.any(Function));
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

it('batches only consumed work and resends a newer cumulative offset on a lost receipt', async () => {
	vi.useFakeTimers();
	const bus = setup();
	const view = sink();
	await bus.ready();
	bus.connect('a', view);
	bus.bridge.ack.mockImplementationOnce(() => new Promise(() => {}));
	bus.data('a');
	await vi.advanceTimersByTimeAsync(50);
	expect(bus.bridge.ack).not.toHaveBeenCalled();
	view.data.mock.calls[0][1]();
	await vi.advanceTimersByTimeAsync(8);
	expect(bus.bridge.ack).toHaveBeenCalledWith([{ id: 'a', epoch: 'a', through: 1 }]);
	bus.data('a', 'Yg==', 2);
	bus.data('a', 'Yw==', 3);
	view.data.mock.calls[1][1]();
	view.data.mock.calls[2][1]();
	await vi.advanceTimersByTimeAsync(1000);
	expect(bus.bridge.ack).toHaveBeenLastCalledWith([{ id: 'a', epoch: 'a', through: 3 }]);
	await vi.advanceTimersByTimeAsync(1000);
	expect(bus.bridge.ack).toHaveBeenCalledTimes(2);
});

it('ignores callbacks after disposal, retries rejected batches and isolates the next renderer', async () => {
	vi.useFakeTimers();
	const bus = setup();
	const view = sink();
	await bus.ready();
	const dispose = bus.connect('original', view);
	bus.data('original');
	dispose();
	view.data.mock.calls[0][1]();
	const restored = sink();
	const attach = vi.fn((id: string) => bus.connect(id, restored));
	bus.restore(['live'], attach);
	const epoch = bus.bridge.resume.mock.calls[0][1];
	bus.data('live');
	expect(attach).not.toHaveBeenCalled();
	bus.data('live', 'Yg==', 4, epoch);
	bus.data('live', 'Yw==', 5, epoch);
	expect(attach).toHaveBeenCalledOnce();
	bus.bridge.ack.mockRejectedValueOnce(new Error('IPC'));
	restored.data.mock.calls[0][1]();
	restored.data.mock.calls[1][1]();
	await vi.advanceTimersByTimeAsync(1010);
	expect(bus.bridge.ack).toHaveBeenCalledTimes(2);
	expect(bus.bridge.ack).toHaveBeenLastCalledWith([{ id: 'live', epoch, through: 5 }]);
});

it('recovers a late live ID once without rebasing a local launch or replaying a stale event', async () => {
	vi.useFakeTimers();
	const bus = setup();
	const list = vi.fn(async () => [{ id: 'local' }]);
	const view = sink();
	const attach = vi.fn((id: string) => bus.connect(id, view));
	bus.connect('local', sink(), async () => () => {});
	const stop = bus.watchLive(list, (live) =>
		bus.restore(
			live.map((t) => t.id),
			attach,
		),
	);
	await vi.advanceTimersByTimeAsync(1);
	expect(bus.bridge.resume).not.toHaveBeenCalled();
	list.mockResolvedValue([{ id: 'local' }, { id: 'late' }]);
	bus.bridge.resume.mockRejectedValueOnce(new Error('interrupted'));
	bus.data('late');
	bus.data('gone');
	await vi.advanceTimersByTimeAsync(1100);
	expect(list).toHaveBeenCalledTimes(2);
	expect(bus.bridge.resume).toHaveBeenCalledTimes(2);
	const epoch = bus.bridge.resume.mock.calls[0][1];
	expect(bus.bridge.resume).toHaveBeenLastCalledWith(['late'], epoch);
	expect(attach).not.toHaveBeenCalled();
	bus.data('late', 'YQ==', 1, epoch);
	expect(view.data).toHaveBeenCalledOnce();
	stop();
	bus.data('other');
	await vi.advanceTimersByTimeAsync(1200);
	expect(list).toHaveBeenCalledTimes(2);
});

it('stops receipt, resume and snapshot retries when the workspace loses its host', async () => {
	vi.useFakeTimers();
	const bus = setup();
	const view = sink();
	const list = vi.fn(async () => [{ id: 'old' }]);
	bus.bridge.ack.mockRejectedValueOnce(new Error('lost receipt'));
	bus.bridge.resume.mockRejectedValueOnce(new Error('lost reply'));
	const stop = bus.watchLive(list, () => bus.restore(['old'], (id) => bus.connect(id, view)));
	await vi.advanceTimersByTimeAsync(1);
	const epoch = bus.bridge.resume.mock.calls[0][1];
	bus.data('old', 'YQ==', 1, epoch);
	view.data.mock.calls[0][1]();
	await vi.advanceTimersByTimeAsync(8);
	bus.data('old', 'Yg==', 2, epoch);
	bus.data('unknown');
	const launch = vi.fn(async () => () => {});
	bus.connect('starting', sink(), launch);
	bus.disconnect();
	view.data.mock.calls[1][1]();
	await vi.advanceTimersByTimeAsync(3000);
	expect(launch).not.toHaveBeenCalled();
	expect(bus.bridge.ack).toHaveBeenCalledOnce();
	expect(bus.bridge.resume).toHaveBeenCalledOnce();
	expect(list).toHaveBeenCalledOnce();
	stop();
});
