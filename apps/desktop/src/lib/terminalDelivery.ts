import type {
	TerminalDataEvent,
	TerminalExitEvent,
	TerminalId,
	TerminalOutputAck,
} from '@factorai/types';
import { base64ToBytes } from './base64';
import { terminalReceipts } from './terminalReceipts';

type Off = () => void;
type ExitListener = (event: TerminalExitEvent) => void;

type Output = TerminalDataEvent | (TerminalOutputAck & { bytes: Uint8Array });

interface Bridge {
	ack: (batch: TerminalOutputAck[]) => Promise<void>;
	resume: (ids: TerminalId[], epoch: string) => Promise<void>;
	data: (receive: (event: Output) => void) => Promise<Off>;
	exit: (receive: ExitListener) => Promise<Off>;
	kill: (id: TerminalId) => Promise<void>;
}

interface Route {
	parsed?: TerminalOutputAck;
	data: (bytes: Uint8Array, consumed: () => void) => void;
	exit: ExitListener;
	ready: () => void;
	failed: (error: unknown) => void;
}

const MAX_STARTING = 64;
const START_TIMEOUT_MS = 30_000;

/** One pair of bridge listeners for the renderer (ADR-0085). Only an exit
 * can wait for a spawn result. Bytes always go straight to their owner. */
export function createTerminalDelivery(bridge: Bridge) {
	const routes = new Map<TerminalId, Route>();
	const receipts = terminalReceipts(bridge.ack);
	const restored = new Map<TerminalId, () => void>();
	const epoch = crypto.randomUUID();
	let onUnbound: (() => void) | undefined;
	let disconnected = false;

	/** A definitive host loss ends this renderer's delivery epoch (ADR-0098).
	 * Keep the visible terminals intact. Reconnect reloads the window. */
	function disconnect() {
		disconnected = true;
		restored.clear();
		for (const id of routes.keys()) receipts.forget(id);
	}

	function unbound(id: TerminalId) {
		return !routes.has(id) && !restored.has(id);
	}

	function release(id: TerminalId) {
		routes.delete(id);
		restored.delete(id);
		receipts.forget(id);
	}

	function receive(event: Output) {
		if (disconnected) return;
		const { id, epoch: source, through } = event;
		// A previous renderer's pending launch can miss the live snapshot.
		// Rust retains its bytes. Verify ownership before requesting a replay.
		if (source && unbound(id)) {
			onUnbound?.();
			return;
		}
		// A mock event without accounting still exercises the same xterm.
		if (source && source !== (restored.has(id) ? epoch : id)) return;
		if (!routes.has(id)) restored.get(id)?.();
		const route = routes.get(id);
		if (!route) return;
		route.data('bytes' in event ? event.bytes : base64ToBytes(event.bytesB64), () => {
			if (!disconnected && source && routes.get(id) === route) {
				const ack = { id, epoch: source, through };
				if ((route.parsed?.through ?? 0) < through) route.parsed = ack;
				receipts.consumed(ack);
			}
		});
	}

	/** Rebuild a hidden xterm only when its first unconfirmed bytes arrive. */
	function restore(ids: TerminalId[], attach: (id: TerminalId) => void) {
		if (disconnected) return;
		const live = ids.filter(unbound);
		for (const id of live) restored.set(id, () => attach(id));
		if (live.length) resume(live);
	}

	function resume(ids: TerminalId[]) {
		const retry = setTimeout(() => {
			const pending = ids.filter((id) => restored.has(id));
			if (pending.length) resume(pending);
		}, 1000);
		void bridge.resume(ids, epoch).then(
			() => clearTimeout(retry),
			() => {
				// A retry uses the same epoch, so a lost reply cannot duplicate output.
			},
		);
	}

	/** One initial snapshot and a coalesced recheck if an unbound PTY
	 * writes. A launch bound in this renderer always keeps its own route. */
	function watchLive<T extends { id: TerminalId }>(
		list: () => Promise<T[]>,
		adopt: (live: T[]) => void,
	): Off {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let disposed = false;
		function schedule(delay = 100) {
			timer ??= setTimeout(refresh, delay);
		}
		async function refresh() {
			timer = undefined;
			try {
				await ready();
				if (disposed || disconnected) return;
				const snapshot = await list();
				if (disposed || disconnected) return;
				const missing = snapshot.filter((t) => unbound(t.id));
				adopt(missing);
			} catch (error) {
				if (disposed || disconnected) return;
				console.error('Restoring live terminals failed', error);
				schedule(1000);
			}
		}
		onUnbound = schedule;
		void refresh();
		return () => {
			disposed = true;
			clearTimeout(timer);
			if (onUnbound === schedule) onUnbound = undefined;
		};
	}

	const observers = new Set<ExitListener>();
	let listening: Promise<void> | undefined;
	let starting = 0;

	function notify(event: TerminalExitEvent) {
		for (const observer of observers) observer(event);
	}

	async function listen() {
		const off = await bridge.data(receive);
		try {
			await bridge.exit((event) => {
				const route = routes.get(event.id);
				if (route) route.exit(event);
				else {
					release(event.id);
					notify(event);
				}
			});
		} catch (error) {
			off();
			throw error;
		}
	}

	function ready() {
		return (listening ??= listen().catch((error) => {
			listening = undefined;
			throw error;
		}));
	}

	async function onExit(observer: ExitListener): Promise<Off> {
		observers.add(observer);
		try {
			await ready();
		} catch (error) {
			observers.delete(observer);
			throw error;
		}
		return () => observers.delete(observer);
	}

	/** A launch returns the store update separately so a stale result can
	 * never attach to a replacement. A reload binds an existing ID directly. */
	function connect(id: TerminalId, sink: Route, launch?: () => Promise<() => void>): Off {
		if (routes.has(id) || (launch && starting >= MAX_STARTING)) {
			sink.failed(
				new Error(
					routes.has(id) ? 'Terminal already attached' : 'Too many terminals starting. Try again.',
				),
			);
			return () => {};
		}
		let pending = Boolean(launch);
		let earlyExit: TerminalExitEvent | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const route: Route = {
			...sink,
			exit(event) {
				if (earlyExit) return;
				if (pending) earlyExit = event;
				else release(id);
				sink.exit(event);
				if (!pending) notify(event);
			},
		};
		routes.set(id, route);

		function finish() {
			if (!pending) return;
			pending = false;
			starting--;
			clearTimeout(timer);
			if (earlyExit) {
				release(id);
				notify(earlyExit);
			}
		}

		function dispose() {
			if (routes.get(id) !== route) return;
			release(id);
			finish();
		}

		function fail(error: unknown) {
			if (routes.get(id) !== route) return;
			dispose();
			sink.failed(error);
		}

		if (launch) {
			starting++;
			timer = setTimeout(
				() => fail(new Error('Terminal startup timed out. Try again.')),
				START_TIMEOUT_MS,
			);
		}
		void ready()
			.then(async () => {
				if (routes.get(id) !== route) return;
				if (disconnected) throw new Error('Reconnect to the workspace to start a terminal.');
				if (launch) {
					const publish = await launch();
					if (routes.get(id) !== route) {
						if (!earlyExit) await bridge.kill(id);
						return;
					}
					publish();
					finish();
				}
				if (routes.get(id) === route) sink.ready();
			})
			.catch(fail);
		return dispose;
	}

	// Only xterm's completion callback advances this position (ADR-0102).
	function parsed(id: TerminalId) {
		return disconnected ? undefined : routes.get(id)?.parsed;
	}

	return { connect, disconnect, onExit, restore, ready, watchLive, parsed };
}
