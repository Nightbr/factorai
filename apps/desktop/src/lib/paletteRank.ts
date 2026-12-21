import type { AttentionTarget } from './attention';
import type { PaletteRoutine, PaletteSession, Project } from '@factorai/types';

/**
 * What the command palette shows for a query (F32, ADR-0081).
 *
 * Pure, so the ranking is tested here rather than through cmdk, whose own
 * filter is switched off: it would score every session in the workspace and
 * render each as a DOM row, where this caps every group before React sees it.
 */

/** Sessions shown under the ones waiting on you, with an empty field. */
export const EMPTY_RECENT_SESSIONS = 8;
/** Projects shown with an empty field. */
const EMPTY_PROJECTS = 8;
/** The most rows a group draws while typing. A query that matches more is a
 *  query to make longer, not a list to scroll. */
const TYPED_SESSIONS = 50;
/** Of those, the most found only by what was said in them. */
const CONTENT_SESSIONS = 20;
const TYPED_PROJECTS = 10;
const TYPED_ROUTINES = 10;
const TYPED_ACTIONS = 10;

/** The project fields the palette reads. A `Project` fits. */
type PaletteProject = Pick<Project, 'id' | 'displayName' | 'lastSessionAt'>;

export interface PaletteInput {
	query: string;
	sessions: readonly PaletteSession[];
	projects: readonly PaletteProject[];
	routines: readonly PaletteRoutine[];
	/** Already ordered by F28. May include a session with no transcript yet. */
	attention: readonly AttentionTarget[];
	routineOrigins?: Readonly<Record<string, { routineName: string }>>;
	/**
	 * What the full-text index found for the query, best first (F4): sessions
	 * whose conversation matches. Shown as sessions — the palette finds a
	 * session whether its title or what was said in it matched (ADR-0081).
	 */
	contentHits: readonly PaletteContentHit[];
	/**
	 * The actions that can run right now, in registry order (F32, ADR-0087).
	 * `onEmpty` marks the few the empty field offers after projects.
	 */
	actions: readonly PaletteActionInput[];
}

interface PaletteActionInput {
	id: string;
	label: string;
	onEmpty: boolean;
}

/** An action as the palette lists it. */
interface PaletteAction {
	id: string;
	label: string;
}

/** The palette's groups, in the order they are drawn. */
export type PaletteGroup = 'sessions' | 'projects' | 'routines' | 'actions';

/** The order with an empty field, and the tie-break while typing. */
const GROUP_ORDER: readonly PaletteGroup[] = ['sessions', 'projects', 'routines', 'actions'];

/** One full-text hit: the session and the excerpt that matched. */
interface PaletteContentHit {
	sessionId: string;
	snippet: string;
}

export interface PaletteEntry {
	id: string;
	projectId: string;
	label: string;
	/** The project's name, for a session or a routine. Empty for a project. */
	detail: string;
	target?: AttentionTarget;
	/** False only for a routine that is switched off. */
	enabled: boolean;
	/** What was said that matched, for a session found by its conversation
	 *  rather than its title. */
	snippet?: string;
}

interface PaletteResult {
	sessions: PaletteEntry[];
	projects: PaletteEntry[];
	routines: PaletteEntry[];
	actions: PaletteAction[];
	/** Which group is drawn first, second and so on. */
	order: readonly PaletteGroup[];
}

/** A session's name in a list: its title, or its short id while untitled —
 *  what the sidebar row shows, so the two read the same. */
export function sessionLabel(session: Pick<PaletteSession, 'id' | 'title'>): string {
	return session.title.trim() || session.id.slice(0, 8);
}

const WORD_START_BONUS = 3;
const RUN_BONUS = 5;
const TEXT_START_BONUS = 2;
const GAP_PENALTY = 0.1;
const LEADING_GAP_PENALTY = 0.05;

function isWordStart(text: string, at: number): boolean {
	if (at === 0) return true;
	return !/[\p{L}\p{N}]/u.test(text[at - 1] ?? '');
}

/** One alignment: `query` matched greedily in `text` from `start`. */
function scoreFrom(query: string, text: string, start: number): number | null {
	let score = 0;
	let prev = -1;
	let at = start;
	for (const ch of query) {
		const found = text.indexOf(ch, at);
		if (found < 0) return null;
		score += 1;
		if (prev >= 0 && found === prev + 1) score += RUN_BONUS;
		else if (isWordStart(text, found)) score += WORD_START_BONUS;
		if (prev >= 0) score -= GAP_PENALTY * (found - prev - 1);
		else {
			score -= LEADING_GAP_PENALTY * found;
			if (found === 0) score += TEXT_START_BONUS;
		}
		prev = found;
		at = found + 1;
	}
	return score;
}

/**
 * How well `query` matches `text`, or `null` when it does not.
 *
 * A match is every character of the query, in order, ignoring case. Among
 * matches, contiguous runs beat scattered letters, word starts beat letters
 * inside words, and the start of the text beats the middle. Every place the
 * first character occurs is tried as a start, so a greedy early match cannot
 * hide a better one later in the text.
 */
export function fuzzyScore(query: string, text: string): number | null {
	const q = query.toLowerCase();
	const t = text.toLowerCase();
	if (q.length === 0) return 0;
	const first = q[0] ?? '';
	let best: number | null = null;
	for (let at = t.indexOf(first); at >= 0; at = t.indexOf(first, at + 1)) {
		const score = scoreFrom(q, t, at);
		if (score !== null && (best === null || score > best)) best = score;
	}
	return best;
}

/**
 * Every word of the query must match the label or, at half the weight, the
 * detail — so "site fix" finds *Fix the header* in the `website` project.
 */
function entryScore(words: readonly string[], label: string, detail: string): number | null {
	let total = 0;
	for (const word of words) {
		const own = fuzzyScore(word, label);
		if (own !== null) {
			total += own;
			continue;
		}
		const other = detail ? fuzzyScore(word, detail) : null;
		if (other === null) return null;
		total += other / 2;
	}
	return total;
}

interface Scored {
	entry: PaletteEntry;
	score: number;
	recency: number;
}

function best(scored: Scored[], cap: number): PaletteEntry[] {
	// Equal scores: the more recent first, then the shorter label, which the
	// query covers more of — "new session in" means *New session in…* before
	// *New session in the active project*.
	return scored
		.sort(
			(a, b) =>
				b.score - a.score || b.recency - a.recency || a.entry.label.length - b.entry.label.length,
		)
		.slice(0, cap)
		.map((s) => s.entry);
}

/** The highest score among a group's matches, or -Infinity when it has none. */
function top(scored: readonly Scored[]): number {
	return scored.reduce((m, s) => Math.max(m, s.score), Number.NEGATIVE_INFINITY);
}

/** The palette's groups for one query. */
export function rankPalette(input: PaletteInput): PaletteResult {
	const names = new Map(input.projects.map((p) => [p.id, p.displayName]));

	// A session or routine whose project left the workspace has nowhere to
	// open: its route would find no project.
	const sessions = input.sessions.flatMap((s) => {
		const detail = names.get(s.projectId);
		if (detail === undefined) return [];
		const entry: PaletteEntry = {
			id: s.id,
			projectId: s.projectId,
			label: sessionLabel(s),
			detail,
			enabled: true,
		};
		return [{ entry, recency: s.updatedAt }];
	});
	const projects = input.projects.map((p) => ({
		entry: {
			id: p.id,
			projectId: p.id,
			label: p.displayName,
			detail: '',
			enabled: true,
		} satisfies PaletteEntry,
		recency: p.lastSessionAt ?? 0,
	}));
	const routines = input.routines.flatMap((r) => {
		const detail = names.get(r.projectId);
		if (detail === undefined) return [];
		const entry: PaletteEntry = {
			id: r.id,
			projectId: r.projectId,
			label: r.name,
			detail,
			enabled: r.enabled,
		};
		return [{ entry, recency: 0 }];
	});

	const words = input.query.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) {
		const indexed = new Map(sessions.map((s) => [s.entry.id, s.entry]));
		const promoted = new Set(input.attention.map((t) => t.id));
		const waiting = input.attention.flatMap((target) => {
			const detail = names.get(target.projectId);
			if (detail === undefined) return [];
			const { id, projectId } = target;
			const label =
				indexed.get(id)?.label ?? input.routineOrigins?.[id]?.routineName ?? id.slice(0, 8);
			return [{ id, projectId, label, detail, enabled: true, target }];
		});
		const recent = sessions
			.filter((s) => !promoted.has(s.entry.id))
			.sort((a, b) => b.recency - a.recency)
			.slice(0, EMPTY_RECENT_SESSIONS)
			.map((s) => s.entry);
		return {
			sessions: [...waiting, ...recent],
			projects: [...projects]
				.sort((a, b) => b.recency - a.recency)
				.slice(0, EMPTY_PROJECTS)
				.map((p) => p.entry),
			routines: [],
			// A short group after the projects: the list you open on is about
			// your work, and these are the ways to start more of it (F32).
			actions: input.actions.filter((a) => a.onEmpty).map(({ id, label }) => ({ id, label })),
			order: GROUP_ORDER,
		};
	}

	const score = <T extends { entry: PaletteEntry; recency: number }>(items: T[]): Scored[] =>
		items.flatMap((item) => {
			const s = entryScore(words, item.entry.label, item.entry.detail);
			return s === null ? [] : [{ ...item, score: s }];
		});

	// Title matches first: a name you typed is a stronger signal than a word
	// somebody said. Then the sessions the index found and the titles did not,
	// in the index's own order (bm25), each once.
	const scoredSessions = score(sessions);
	const scoredProjects = score(projects);
	const scoredRoutines = score(routines);
	const scoredActions = input.actions.flatMap((a) => {
		const s = entryScore(words, a.label, '');
		if (s === null) return [];
		const entry: PaletteEntry = {
			id: a.id,
			projectId: '',
			label: a.label,
			detail: '',
			enabled: true,
		};
		return [{ entry, recency: 0, score: s }];
	});

	const byTitle = best(scoredSessions, TYPED_SESSIONS);
	const shown = new Set(byTitle.map((e) => e.id));
	const placed = new Map(sessions.map((s) => [s.entry.id, s.entry]));
	const bySaid: PaletteEntry[] = [];
	for (const hit of input.contentHits) {
		if (bySaid.length >= CONTENT_SESSIONS) break;
		const entry = placed.get(hit.sessionId);
		if (!entry || shown.has(hit.sessionId)) continue;
		shown.add(hit.sessionId);
		bySaid.push({ ...entry, snippet: hit.snippet });
	}

	// **The group holding the best match leads** (ADR-0087), so "sett" puts
	// Open settings first and a session's own title puts its session first.
	// Every group is scored the same way, so the comparison is fair; a session
	// found only by what was said has no title score and does not pull its
	// group up. Ties keep the fixed order.
	const lead: Record<PaletteGroup, number> = {
		sessions: top(scoredSessions),
		projects: top(scoredProjects),
		routines: top(scoredRoutines),
		actions: top(scoredActions),
	};
	const order = [...GROUP_ORDER].sort((a, b) => lead[b] - lead[a] || 0);

	return {
		sessions: [...byTitle, ...bySaid].slice(0, TYPED_SESSIONS),
		projects: best(scoredProjects, TYPED_PROJECTS),
		routines: best(scoredRoutines, TYPED_ROUTINES),
		actions: best(scoredActions, TYPED_ACTIONS).map(({ id, label }) => ({ id, label })),
		order,
	};
}

/**
 * The project step of "New session in…" (F32): every project by recent
 * activity with an empty field, the name matches while typing. Uncapped: a
 * workspace's projects are a list you scroll, not thousands of sessions.
 */
export function rankProjects(query: string, projects: readonly PaletteProject[]): PaletteEntry[] {
	const entries = projects.map((p) => ({
		entry: {
			id: p.id,
			projectId: p.id,
			label: p.displayName,
			detail: '',
			enabled: true,
		} satisfies PaletteEntry,
		recency: p.lastSessionAt ?? 0,
	}));
	const words = query.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) {
		return entries.sort((a, b) => b.recency - a.recency).map((e) => e.entry);
	}
	return best(
		entries.flatMap((e) => {
			const s = entryScore(words, e.entry.label, '');
			return s === null ? [] : [{ ...e, score: s }];
		}),
		entries.length,
	);
}
