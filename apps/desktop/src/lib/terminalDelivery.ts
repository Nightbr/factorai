import type {
	TerminalDataEvent,
	TerminalExitEvent,
	TerminalId,
	TerminalOutputAck,
} from '@factorai/types';
import { terminalReceipts } from './terminalReceipts';

type Off = () => void;
type ExitListener = (event: TerminalExitEvent) => void;

interface Bridge {
	ack: (batch: TerminalOutputAck[]) => Promise<void>;
	resume: (ids: TerminalId[], epoch: string) => Promise<void>;
	data: (receive: (event: TerminalDataEvent) => void) => Promise<Off>;
	exit: (receive: ExitListener) => Promise<Off>;
	kill: (id: TerminalId) => Promise<void>;
}

interface Route {
	data: (bytesB64: string, consumed: () => void) => void;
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

	function release(id: TerminalId) {
		routes.delete(id);
		restored.delete(id);
		receipts.forget(id);
	}

	function receive({ id, epoch: source, through, bytesB64 }: TerminalDataEvent) {
		// A mock event without accounting still exercises the same xterm.
		if (source && source !== (restored.has(id) ? epoch : id)) return;
		if (!routes.has(id)) restored.get(id)?.();
		const route = routes.get(id);
		if (!route) return;
		route.data(bytesB64, () => {
			if (source && routes.get(id) === route) receipts.consumed({ id, epoch: source, through });
		});
	}

	/** Rebuild a hidden xterm only when its first unconfirmed bytes arrive. */
	async function restore(ids: TerminalId[], attach: (id: TerminalId) => void) {
		await ready();
		const live = ids.filter((id) => !restored.has(id));
		for (const id of live) restored.set(id, () => attach(id));
		if (live.length) await bridge.resume(live, epoch);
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

	return { connect, onExit, restore, ready };
}
