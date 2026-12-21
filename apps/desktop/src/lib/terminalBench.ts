/** Native release workload (specs/10-performance.md P9). Only the QA build imports this. */
import { pooledTerminal, type PooledTerm } from '@components/terminal/Terminal';
import { useTerminalStore } from '@store/terminalStore';
import type { QueryClient } from '@tanstack/react-query';
import type { RegisteredRouter } from '@tanstack/react-router';
import { emit } from '@tauri-apps/api/event';
import { getIdentifier } from '@tauri-apps/api/app';
import { cmd, homeDir, terminalDelivery } from './tauri';
import { received } from './terminalBenchTransport';
import { queryKeys } from './queryKeys';

const now = () => performance.now();
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

async function until(test: () => boolean, label: string) {
	const deadline = now() + 15000;
	while (!test()) {
		if (now() > deadline) throw new Error(`Timeout: ${label}`);
		await sleep(10);
	}
}

// Time the first rendering opportunity with the expected DOM, not physical presentation.
async function rendered(test: () => boolean) {
	const deadline = now() + 5000;
	do {
		await frame();
		if (test()) {
			await sleep(0);
			return now();
		}
	} while (now() < deadline);
	throw new Error('No matching frame');
}

let pending = 0;
let peak = 0;
let phase = 'setup';
let drift: number[] = [];
let gaps: [number, number][] = [];
const sample = (name: string, data: Record<string, unknown> = {}) => {
	const result = emit('qa:terminal-sample', {
		phase: name,
		at: now(),
		drift,
		gaps,
		peak,
		...received,
		...data,
	});
	drift = [];
	gaps = [];
	peak = pending;
	phase = name;
	return result;
};

class Feed {
	bytes = 0;
	writes = 0;
	consumed = 0;
	hash = 2166136261;
	tail = '';
	receivedAt = 0;
	consumedAt = 0;
	private held: Array<() => void> | null = null;

	hold() {
		this.held = [];
	}
	release() {
		const held = this.held;
		this.held = null;
		for (const write of held ?? []) write();
	}

	constructor(
		readonly sessionId: string,
		readonly entry: PooledTerm,
	) {
		// Observe the existing delivery path, after terminal ID dispatch.
		const write = entry.term.write.bind(entry.term);
		entry.term.write = (data, callback) => {
			if (typeof data === 'string') return write(data, callback);
			this.receivedAt = now();
			this.writes++;
			this.bytes += data.length;
			pending += data.length;
			peak = Math.max(peak, pending);
			for (let i = 0; i < data.length; i++)
				this.hash = Math.imul(this.hash ^ data[i], 16777619) >>> 0;
			const suffix = String.fromCharCode(...data.subarray(-32));
			const deliver = () =>
				write(data, () => {
					this.consumedAt = now();
					this.consumed += data.length;
					this.tail = (this.tail + suffix).slice(-32);
					pending -= data.length;
					callback?.();
				});
			if (this.held) this.held.push(deliver);
			else deliver();
		};
	}
	input(text: string) {
		this.entry.term.input(text, true);
	}
	totals() {
		return {
			bytes: this.bytes,
			writes: this.writes,
			consumed: this.consumed,
			hash: this.hash,
			tail: this.tail,
		};
	}
}

async function observe(id: string) {
	await until(() => Boolean(pooledTerminal(id)?.terminalId()), 'PTY attach');
	const entry = pooledTerminal(id);
	if (!entry) throw new Error('Missing pooled terminal');
	const feed = new Feed(id, entry);
	// Allow the local CLI to set raw mode.
	await sleep(300);
	feed.input('?');
	await until(() => feed.tail.endsWith('OK\r\n'), 'producer handshake');
	return feed;
}

async function typeSamples(active: Feed, peers: Feed[]) {
	const samples = [];
	const draws = [];
	let hiddenRenders = 0;
	const listeners = peers.map((peer) => peer.entry.term.onRender(() => hiddenRenders++));
	try {
		for (let i = 0; i < 30; i++) {
			const key = String.fromCharCode(97 + (i % 26));
			const marker = `#${active.bytes}=${key}`;
			const matches = () =>
				active.tail.endsWith(`${marker}\r\n`) &&
				Boolean(active.entry.host.querySelector('.xterm-rows')?.textContent?.includes(marker));
			let drawn: number | undefined;
			// P9's existing requestAnimationFrame can run before xterm's callback
			// in the same frame. Observe the first matching draw independently.
			const listener = active.entry.term.onRender(() => {
				if (drawn === undefined && matches()) drawn = now();
			});
			try {
				let seen = 0;
				const start = now();
				active.input(key);
				const visible = await rendered(() => {
					if (!matches()) return false;
					seen = now();
					return true;
				});
				if (drawn === undefined) throw new Error('Missing matching xterm draw');
				samples.push([active.receivedAt - start, active.consumedAt - start, visible - start]);
				draws.push({ start, drawMs: drawn - start, seenMs: seen - start });
			} finally {
				listener.dispose();
			}
			await sleep(50);
		}
		return { samples, draws, hiddenRenders };
	} finally {
		for (const listener of listeners) listener.dispose();
	}
}

async function shortProcess(projectId: string, cwd: string) {
	// No other PTYs exist yet. Subscribe before spawn to include both sides of the race.
	const order: string[] = [];
	let text = '';
	const terminalId = crypto.randomUUID();
	let failure: unknown;
	const off = terminalDelivery.connect(
		terminalId,
		{
			data(bytes, consumed) {
				text += String.fromCharCode(...bytes);
				order.push('data');
				consumed();
			},
			exit: (e) => order.push(`exit:${String(e.code)}`),
			ready: () => {},
			failed: (error) => {
				failure = error;
			},
		},
		async () => {
			await cmd.terminalSpawn({
				terminalId,
				sessionId: crypto.randomUUID(),
				projectId,
				cwd,
				cols: 80,
				rows: 24,
				initialPrompt: 'short',
			});
			order.push('spawn');
			return () => {};
		},
	);
	try {
		await until(() => failure !== undefined || order.includes('spawn'), 'short spawn');
		if (failure) throw failure;
		await until(() => text.length > 0 && order.some((s) => s.startsWith('exit:')), 'short process');
		await sample('short', { order, text });
	} finally {
		off();
	}
}

async function workload(router: RegisteredRouter, query: QueryClient) {
	const home = await homeDir();
	if (!home || !home.includes('factorai-bench-'))
		throw new Error('Expected isolated benchmark home');
	const root = home.replace(/\/$/, '');
	await cmd.setSetting('claudeBinaryPath', `${root}/producer`);
	const project = await cmd.addProject(`${root}/checkout`);
	const projectId = project.id;
	await query.invalidateQueries({ queryKey: queryKeys.projects() });
	await shortProcess(projectId, project.realPath);
	const open = (sessionId: string) =>
		router.navigate({
			to: '/projects/$projectId/sessions/$sessionId',
			params: { projectId, sessionId },
			search: (prev) => prev,
		});
	const tabs: Feed[] = [];
	for (let i = 0; i < 9; i++) {
		const id = crypto.randomUUID();
		await open(id);
		tabs.push(await observe(id));
	}
	const routine = await cmd.createRoutine({
		projectId,
		name: 'Benchmark',
		cron: '0 0 1 1 *',
		prompt: 'routine',
		enabled: false,
		catchupHours: null,
		openTab: false,
	});
	const fire = await cmd.runRoutineNow(routine.id);
	if (!fire.sessionId) throw new Error(fire.message ?? 'Routine failed');
	const background = [...tabs.slice(0, 8), await observe(fire.sessionId)];
	const active = tabs[8];
	const check = async () => {
		const live = await cmd.terminalList();
		if (
			live.length !== 10 ||
			useTerminalStore.getState().tabs.length !== 9 ||
			live.some((t) => t.cwd !== project.realPath || t.status === 'stopped') ||
			useTerminalStore.getState().tabs.some((t) => t.sessionId === fire.sessionId) ||
			![active, ...background].every(
				(f) =>
					f.entry.host.isConnected &&
					pooledTerminal(f.sessionId) === f.entry &&
					live.some((t) => t.id === f.entry.terminalId()),
			)
		)
			throw new Error('Expected nine pooled tabs and one live tabless routine in one checkout');
	};
	await check();
	await sample('ready', {
		viewport: [innerWidth, innerHeight, devicePixelRatio],
		grid: [active.entry.term.cols, active.entry.term.rows],
		engine: navigator.userAgent,
	});
	await sleep(2000);
	await sample('idle');
	const quiet = await typeSamples(active, background);
	await sample('quiet', quiet);
	const switches = [];
	for (let i = 0; i < 18; i++) {
		const target = tabs[i % tabs.length];
		const start = now();
		await open(target.sessionId);
		const shown = await rendered(
			() =>
				target.entry.host.isConnected &&
				target.entry.host.style.visibility !== 'hidden' &&
				Boolean(document.querySelector(`header [title="${target.sessionId}"]`)),
		);
		switches.push(shown - start);
		await sleep(80);
	}
	await sample('switches', { switches });
	for (const feed of background) feed.input('>');
	await until(() => background.every((f) => f.consumed > 4096), 'nine streams');
	const before = background.map((f) => f.consumed);
	console.timeStamp?.('p9-load-start');
	const loadStart = now();
	const loaded = await typeSamples(active, background);
	const loadMs = now() - loadStart;
	console.timeStamp?.('p9-load-end');
	const during = background.map((f, i) => f.consumed - before[i]);
	for (const feed of background) feed.input('<');
	await until(() => background.every((f) => f.tail.endsWith('END\r\n')), 'stream drain');
	await sample('loaded', {
		...loaded,
		replayId: active.entry.terminalId(),
		loadMs,
		during,
		streams: background.map((f) => f.totals()),
		foreground: active.totals(),
	});
	const start = now();
	active.input('!');
	await until(() => active.tail.endsWith('1000000\r\n'), 'seq');
	const busyMs = active.consumedAt - start;
	await check();
	await sample('busy', { busyMs, foreground: active.totals(), pending });

	// After P9's comparable timings, stall only the nine hidden consumers.
	// Their PTYs outproduce the shared limit, leaving room for a focused echo.
	await sleep(100);
	for (const feed of background) {
		feed.hold();
		feed.input('~');
	}
	await until(() => pending >= 1536 * 1024 - 8192, 'shared high water');
	await sleep(150);
	const blocked = pending;
	const echoStart = now();
	active.input('?');
	await until(() => active.tail.endsWith('OK\r\n'), 'focused echo under pressure');
	const echoMs = active.consumedAt - echoStart;
	await sample('pressure', { blocked, echoMs });
	// F5. With the new burst held, the last consumed line is the previous
	// stream's numbered END. A later write must not mask a stale first frame.
	const { host } = tabs[0].entry;
	const lastLine = tabs[0].tail.match(/\d{6} END\r\n$/)?.[0].trimEnd();
	let atReveal: string | undefined;
	const reveal = new MutationObserver(() => {
		if (host.style.visibility !== 'hidden') {
			atReveal ??= host.querySelector('.xterm-rows')?.textContent ?? '';
		}
	});
	reveal.observe(host, { attributes: true, attributeFilter: ['style'] });
	try {
		await open(tabs[0].sessionId);
		await until(() => host.contains(document.activeElement), 'focus switch');
		if (!lastLine || !atReveal?.includes(lastLine)) {
			throw new Error('Stale rows on terminal return');
		}
	} finally {
		reveal.disconnect();
	}
	for (const feed of background) feed.release();
	await until(() => background.every((f) => f.tail.endsWith('DRAINED\r\n')), 'pressure drain');
	await check();
	await sleep(100);
	await sample('drained', {
		pending,
		streams: background.map((f) => f.totals()),
		foreground: active.totals(),
	});
	await beforeReload(projectId, project.realPath);
}

// Exercise a real renderer reload after the comparable P9 timings. The shell
// writes each fragment only when asked, so separate deliveries are guaranteed.
const reloadKey = 'qa-shell';
async function beforeReload(projectId: string, cwd: string) {
	const terminalId = crypto.randomUUID();
	const clientKey = `shell:${crypto.randomUUID()}`;
	let text = '';
	let held = false;
	let failure: unknown;
	const off = terminalDelivery.connect(
		terminalId,
		{
			data(bytes, consumed) {
				text += String.fromCharCode(...bytes);
				if (!held) consumed();
			},
			exit: () => {
				failure = new Error('Shell exited before reload');
			},
			ready: () => {},
			failed: (error) => {
				failure = error;
			},
		},
		async () => {
			await cmd.shellSpawn({ terminalId, clientKey, projectId, cwd, cols: 80, rows: 24 });
			await cmd.terminalWrite(terminalId, 'exec ../producer footer\r');
			return () => {};
		},
	);
	try {
		await until(() => failure !== undefined || text.endsWith('READY\r\n'), 'footer shell');
		if (failure) throw failure;
		await sleep(100);
		held = true;
		text = '';
		let expected = '';
		for (const fragment of ['\xe2', '\x82\xac\x1b]0;ben', 'ch\x07replayed\r\n']) {
			expected += fragment;
			await cmd.terminalWrite(terminalId, '+');
			await until(() => text.length >= expected.length, 'split shell output');
			if (text !== expected) throw new Error('Corrupt shell output');
		}
		await sample('held', { bytes: text.length });
		sessionStorage.setItem(reloadKey, clientKey);
	} finally {
		off();
	}
}

async function afterReload(key: string) {
	const firstLine = () =>
		pooledTerminal(key)?.term.buffer.active.getLine(0)?.translateToString(true);
	await until(() => firstLine() === '\u20acreplayed', 'unconfirmed shell suffix');
	const shell = pooledTerminal(key);
	const id = shell?.terminalId();
	if (!shell || !id) throw new Error('Missing restored shell');
	const feed = new Feed(key, shell);
	feed.hold();
	let cancelled = false;
	const off = await terminalDelivery.onExit((e) => {
		if (e.id === id) cancelled = e.killed;
	});
	try {
		await cmd.terminalWrite(id, '?');
		await until(() => feed.bytes === 4, 'unacknowledged shell output');
		await cmd.terminalKill(id);
		await until(() => cancelled, 'cancel with held receipt');
		await sample('complete', { cancelled });
	} finally {
		off();
	}
}

export async function run(router: RegisteredRouter, query: QueryClient) {
	if ((await getIdentifier()) !== 'dev.factorai.bench') return;
	let previous = now();
	const timer = setInterval(() => {
		const t = now();
		drift.push(Math.max(0, t - previous - 16));
		if (t - previous >= 50) gaps.push([previous, t]);
		previous = t;
	}, 16);
	try {
		await sleep(800);
		const shell = sessionStorage.getItem(reloadKey);
		if (shell) await afterReload(shell);
		else {
			await workload(router, query);
			window.location.reload();
			return;
		}
	} catch (e) {
		await sample('error', { after: phase, message: String(e) });
	} finally {
		clearInterval(timer);
	}
	await cmd.appQuitConfirmed();
}
