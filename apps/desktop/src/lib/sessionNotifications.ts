import { requestText } from './sessionIndicator';
import type {
	TerminalAttention,
	TerminalId,
	TerminalSignal,
	TerminalStatus,
} from '@factorai/types';
import { COALESCE_MS, type Notice, type NotificationKind } from '@lib/notifications';

/**
 * Sessions as a source of notifications (F31, ADR-0079): which status change is
 * worth telling the human about, and what the notice says.
 *
 * The first source, and only a source: the switches, the coalescing and the
 * banner are `lib/notifications`, which knows nothing of sessions.
 * `useSessionNotifications` owns the listeners; this file does the thinking.
 */

/** The session kinds, a subset of the table in `lib/notifications`. */
type SessionKind = Extract<
	NotificationKind,
	'session-blocked' | 'session-needs-input' | 'session-exited' | 'session-awaiting-process'
>;

/**
 * What a session asks of the human. Claude and Codex report a reason (ADR-0082,
 * ADR-0099). A Codex that sends no report has only its title, which says that an
 * action is required and not which (ADR-0097), and that is `action`.
 */
type RequestReason = TerminalAttention | 'action';

/** What a live session is asking, or null. */
function requestOf(live: Pick<LiveEntry, 'attention' | 'signal'>): RequestReason | null {
	return live.attention ?? (live.signal === 'action_required' ? 'action' : null);
}

/**
 * How long a session's **first** `working` spell must have lasted before the
 * edge out of it counts.
 *
 * A PTY is `working` from spawn until its first title (F10), and Claude's first
 * title is the idle one. That edge is the program booting, not a turn ending,
 * and without this every session started in the background would announce that
 * it is waiting for you before you had asked it anything.
 *
 * **Ten seconds, which is generous on purpose.** `scripts/qa/osc-probe.sh`
 * records the idle title about two seconds after launch on a warm machine, and
 * a boot is slower cold. The cost of generous is narrow: a first turn that both
 * began with the spinner as the very first title and finished inside ten
 * seconds of the spawn goes unannounced. The cost of tight is a false "waiting
 * for input" for every routine on a slow morning, which is the banner that
 * teaches people to ignore the rest.
 */
export const BOOT_GRACE_MS = 10_000;

/** What the tracker remembers about one live terminal. */
interface Tracked {
	sessionId: string;
	projectId: string;
	status: TerminalStatus;
	request: RequestReason | null;
	/** Codex asked a question without stopping, its banner had time to go out,
	 *  and nothing has settled it since (ADR-0099). An approval can cover it and
	 *  give way to it again. */
	asked: boolean;
	/** When `status` began, as far as this window saw. */
	since: number;
	/** True while the status is the seed a fresh spawn starts with, which
	 *  nothing reported: until the first change this window watches. Never true
	 *  for a terminal adopted on a reload, whose first status is Rust's. */
	seeded: boolean;
}

/**
 * The kind a status change is worth, or null.
 *
 * - `working` or `awaiting_process` to `waiting_input`: its turn is over.
 * - `working` to `awaiting_process`: the agent parked on a script of its own.
 *
 * Nothing else. A decision it is blocked on is not a status and never gets here
 * (`requestOf`). In particular `waiting_input` to `awaiting_process` is the
 * idle watch changing its mind about an idle session, not news; and `stopped`
 * is the exit's business, which has the one fact this cannot see, whether
 * factorai did the killing.
 */
export function statusEdge(
	prev: Pick<Tracked, 'status' | 'since' | 'seeded'>,
	next: TerminalStatus,
	now: number,
): SessionKind | null {
	if (prev.status !== 'working' && prev.status !== 'awaiting_process') return null;
	const booting = prev.seeded && prev.status === 'working' && now - prev.since < BOOT_GRACE_MS;
	if (booting) return null;
	if (next === 'waiting_input') return 'session-needs-input';
	if (next === 'awaiting_process' && prev.status === 'working') return 'session-awaiting-process';
	return null;
}

/** Something a session did that may become a notice. */
export interface SessionEvent {
	kind: SessionKind;
	/** Set on `session-blocked`, and only there. */
	request?: { terminalId: TerminalId; reason: RequestReason };
	sessionId: string;
	projectId: string;
}

/** The slice of a live terminal the tracker reads. Structural, so this file
 *  does not import the store. */
interface LiveEntry {
	terminalId: TerminalId;
	projectId: string;
	status: TerminalStatus;
	attention?: TerminalAttention | null;
	signal?: TerminalSignal | null;
	/** Found already running on a reload, not spawned by this window. */
	adopted?: boolean;
}

/** How long a terminal that left the store is remembered, so its exit event
 *  can still be matched to a session. The store drops the entry on the same
 *  event this needs it for, and listeners run in no promised order. */
const GONE_TTL_MS = 10_000;

/**
 * Watches `terminalStore.bySession` and reports the edges worth a notice.
 *
 * **Keyed by terminal, fed with the whole map.** The map is the one record of
 * every live session, with or without a tab, which is the requirement a
 * routine's session puts on this feature (F22, ADR-0026): nothing here may be
 * driven off the tab strip. Keying by terminal id rather than session id is
 * what keeps a session that adopts its agent's id (ADR-0062) one terminal with
 * one history, instead of a disappearance and a fresh boot.
 *
 * A terminal seen for the first time is recorded and reports nothing: there is
 * no edge without a before. That covers a spawn, and it covers a reloaded
 * window adopting terminals that were already running. The two differ in what
 * comes next: a spawn's first status is a seed and its first edge may be a
 * boot, while an adopted terminal's is what Rust reported, so its next change
 * is announced however soon it comes.
 */
export function createStatusTracker(): {
	observe: (bySession: Record<string, LiveEntry>, now: number) => SessionEvent[];
	exited: (terminalId: TerminalId, killed: boolean) => SessionEvent | null;
} {
	const live = new Map<TerminalId, Tracked>();
	const gone = new Map<TerminalId, { sessionId: string; projectId: string; at: number }>();

	return {
		observe(bySession, now) {
			const events: SessionEvent[] = [];
			const seen = new Set<TerminalId>();
			for (const [sessionId, entry] of Object.entries(bySession)) {
				seen.add(entry.terminalId);
				const request = requestOf(entry);
				const asks = request === 'question' && entry.status === 'working';
				const prev = live.get(entry.terminalId);
				if (!prev) {
					live.set(entry.terminalId, {
						sessionId,
						projectId: entry.projectId,
						status: entry.status,
						request,
						asked: asks,
						since: now,
						seeded: !entry.adopted,
					});
					continue;
				}
				// The id a session answers to can change under a live terminal
				// (ADR-0062). A request still held for its banner names the old one,
				// which no longer answers, so it is announced again under the new.
				const renamed = prev.sessionId !== sessionId && now - prev.since < COALESCE_MS;
				prev.sessionId = sessionId;
				const unchanged = prev.status === entry.status && prev.request === request;
				if (unchanged && !(request && renamed)) continue;
				// ADR-0082. A request can arrive during boot or over an unchanged
				// shell. A shell changing under it, or dismissal alone, is quiet.
				if (request) {
					// Covered within the window, the question lost its banner to the
					// approval, so its return is news.
					const wasAsking = prev.request === 'question' && prev.status === 'working';
					prev.asked ||= wasAsking && now - prev.since >= COALESCE_MS;
					const returned = asks && prev.asked;
					if ((request !== prev.request && !returned) || renamed) {
						events.push({
							kind: 'session-blocked',
							sessionId,
							projectId: entry.projectId,
							request: { terminalId: entry.terminalId, reason: request },
						});
					}
				} else if (prev.request === 'action' && entry.status === 'waiting_input') {
					// With only its title to go by, Codex reads as waiting while it works
					// on past a question, so this is the end of that turn (ADR-0097).
					events.push({ kind: 'session-needs-input', sessionId, projectId: entry.projectId });
				} else if (!prev.request || prev.status === 'working') {
					// A request over `working` is a question Codex asked without
					// stopping (ADR-0099). Its turn can still end.
					const kind = statusEdge(prev, entry.status, now);
					if (kind) events.push({ kind, sessionId, projectId: entry.projectId });
				}
				prev.request = request;
				if (!request) prev.asked = false;
				prev.status = entry.status;
				if (!unchanged) prev.since = now;
				prev.seeded = false;
			}
			for (const [terminalId, tracked] of live) {
				if (seen.has(terminalId)) continue;
				live.delete(terminalId);
				gone.set(terminalId, {
					sessionId: tracked.sessionId,
					projectId: tracked.projectId,
					at: now,
				});
			}
			for (const [terminalId, entry] of gone) {
				if (now - entry.at > GONE_TTL_MS) gone.delete(terminalId);
			}
			return events;
		},

		/**
		 * A `terminal:exit`. Worth a notice only when the process ended **by
		 * itself**: `killed` is Rust saying factorai did it, which is a close, a
		 * restart, a delete or the quit, and every one of those is something you
		 * just did. A terminal this never tracked is a footer shell, which has no
		 * session to open.
		 */
		exited(terminalId, killed) {
			const known = live.get(terminalId) ?? gone.get(terminalId);
			live.delete(terminalId);
			gone.delete(terminalId);
			if (!known || killed) return null;
			return { kind: 'session-exited', sessionId: known.sessionId, projectId: known.projectId };
		},
	};
}

const KIND_TEXT: Record<SessionKind, string> = {
	'session-blocked': 'Decision needed',
	'session-needs-input': 'Waiting for input',
	'session-exited': 'Session ended',
	// The wording the status dot's tooltip already uses (ADR-0077).
	'session-awaiting-process': 'Waiting on a background process',
};

/** The status a kind claims the session is in. `session-exited` claims none:
 *  its terminal is gone. */
const KIND_STATUS: Partial<Record<SessionKind, TerminalStatus>> = {
	'session-needs-input': 'waiting_input',
	'session-awaiting-process': 'awaiting_process',
};

/** What the window can say about a session when a notice is checked. */
export interface SessionNoticeContext {
	/** The session's status now, or undefined when it has no live terminal. */
	live: (sessionId: string) => LiveEntry | undefined;
	/** The window has focus **and** this session is the one it shows. */
	isOnScreen: (sessionId: string) => boolean;
	sessionLabel: (event: SessionEvent) => string;
	projectLabel: (projectId: string) => string;
}

/**
 * A session event as a notice.
 *
 * It stops being relevant when the session has moved on (it reported
 * `waiting_input` and is `working` again: nothing is being asked of you any
 * more), or when you are looking at it, which is the one case the whole
 * feature is not for.
 */
export function sessionNotice(event: SessionEvent, ctx: SessionNoticeContext): Notice {
	const session = ctx.sessionLabel(event);
	const project = ctx.projectLabel(event.projectId);
	const reason = event.request?.reason;
	const what = reason && reason !== 'action' ? requestText[reason] : KIND_TEXT[event.kind];
	return {
		kind: event.kind,
		needsDecision: Boolean(event.request),
		subject: `session:${event.sessionId}`,
		title: session,
		body: `${what} · ${project}`,
		summary: `${project} · ${session}: ${what}`,
		target: { type: 'session', sessionId: event.sessionId, projectId: event.projectId },
		stillRelevant: () => {
			if (ctx.isOnScreen(event.sessionId)) return false;
			const current = ctx.live(event.sessionId);
			if (event.request) {
				return (
					current?.terminalId === event.request.terminalId &&
					requestOf(current) === event.request.reason
				);
			}
			const claimed = KIND_STATUS[event.kind];
			return !claimed || (current?.status === claimed && !requestOf(current));
		},
	};
}
