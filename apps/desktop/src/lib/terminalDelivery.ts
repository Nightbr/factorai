import type { TerminalDataEvent, TerminalExitEvent, TerminalId } from '@factorai/types';

type Off = () => void;
type ExitListener = (event: TerminalExitEvent) => void;

interface Bridge {
	data: (receive: (event: TerminalDataEvent) => void) => Promise<Off>;
	exit: (receive: ExitListener) => Promise<Off>;
	kill: (id: TerminalId) => Promise<void>;
}

interface Route {
	data: (bytesB64: string) => void;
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
	const observers = new Set<ExitListener>();
	let listening: Promise<void> | undefined;
	let starting = 0;

	function notify(event: TerminalExitEvent) {
		for (const observer of observers) observer(event);
	}

	async function listen() {
		const off = await bridge.data(({ id, bytesB64 }) => routes.get(id)?.data(bytesB64));
		try {
			await bridge.exit((event) => {
				const route = routes.get(event.id);
				if (route) route.exit(event);
				else notify(event);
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
				else routes.delete(id);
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
				routes.delete(id);
				notify(earlyExit);
			}
		}

		function dispose() {
			if (routes.get(id) !== route) return;
			routes.delete(id);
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

	return { connect, onExit };
}
