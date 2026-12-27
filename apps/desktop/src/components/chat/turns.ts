import type { ChatRow } from '@factorai/types';
import type { ToolEntry } from './ToolActivity';
import { describeCall } from './tools';

/** A message, or the calls between two messages. A question is a decision, and
 *  the output of the human's own command is not the agent's work, so each
 *  stands on its own (F3). */
export type Block =
	| { key: string; entries: ToolEntry[]; question: boolean; alone: boolean }
	| { key: string; message: ChatRow };

/** What the agent did between two moments it stopped (F3, ADR-0111). */
export interface Turn {
	/** Its first row on the page. */
	key: string;
	/** Its last row once it has ended, which no earlier page changes. */
	id: string;
	rows: ChatRow[];
	blocks: Block[];
	/** Where the agent starts in `blocks`, or -1 when it said and did nothing. */
	first: number;
	/** What still shows when the turn is folded. */
	kept: ReadonlySet<Block>;
	/** A fold would hide something. */
	foldable: boolean;
	state: 'open' | 'worked' | 'interrupted';
	/** How long it took once it ended: the CLI's count, or the span of its records. */
	ms: number | null;
	/** When the agent started on it. */
	startedAt: string | null;
	/** When the turn itself started, or null when that row is not on the page. */
	since: number | null;
}

interface Draft {
	rows: ChatRow[];
	blocks: Block[];
	/** Its first row is on the page. */
	whole: boolean;
	/** The human spoke into a turn the agent was working on, and this is the
	 *  rest of it. The CLI counts from the first prompt, so its count is the
	 *  time of neither part (ADR-0111). */
	steered: boolean;
}

function time(row: ChatRow | undefined): number | null {
	const ms = Date.parse(row?.timestamp ?? '');
	return Number.isFinite(ms) ? ms : null;
}

/** When the last of these rows that says when was written. */
function lastTime(rows: ChatRow[]): number | null {
	for (let i = rows.length - 1; i >= 0; i--) {
		const ms = time(rows[i]);
		if (ms !== null) return ms;
	}
	return null;
}

const spoke = (block: Block | undefined) =>
	block !== undefined && 'message' in block && block.message.kind === 'assistant';

/** The agent said or did this. A result with no call is what the human's own
 *  command printed. */
const byAgent = (block: Block) =>
	'message' in block ? spoke(block) : block.question || !block.alone;

/** A folded turn keeps what the human wrote and decided, what they are told,
 *  and the agent's closing reply: every remark after its last call, or its
 *  last remark when the turn ended on a call. */
function keptOf(blocks: Block[], first: number): Set<Block> {
	const kept = new Set<Block>();
	let lastWork = -1;
	let lastWords: Block | undefined;
	for (const [i, block] of blocks.entries()) {
		if (first < 0 || i < first) kept.add(block);
		else if ('message' in block) {
			if (spoke(block)) lastWords = block;
			else kept.add(block);
		} else {
			if (block.alone) kept.add(block);
			// The words that led into a question are what the human answered.
			if (block.question && spoke(blocks[i - 1])) kept.add(blocks[i - 1]);
			if (byAgent(block)) lastWork = i;
		}
	}
	const closing = blocks.filter((block, i) => i > lastWork && i >= first && spoke(block));
	if (!closing.length && lastWords) closing.push(lastWords);
	for (const block of closing) kept.add(block);
	return kept;
}

function finish(draft: Draft, state: Turn['state'], end?: ChatRow): Turn {
	const { rows, blocks } = draft;
	if (end) rows.push(end);
	const start = draft.whole ? time(rows[0]) : null;
	const stop = lastTime(rows);
	const span = start !== null && stop !== null ? Math.max(0, stop - start) : null;
	const first = blocks.findIndex(byAgent);
	const kept = keptOf(blocks, first);
	const opener = blocks[first];
	return {
		key: rows[0].key,
		id: (state === 'open' ? rows[0] : (rows.at(-1) ?? rows[0])).key,
		rows,
		blocks,
		first,
		kept,
		foldable: first >= 0 && blocks.some((block, i) => i >= first && !kept.has(block)),
		state,
		ms: state === 'open' ? null : draft.steered ? span : (end?.durationMs ?? span),
		startedAt:
			(opener && ('message' in opener ? opener.message : opener.entries[0].row).timestamp) ?? null,
		since: start,
	};
}

/** Group a page's rows into turns. A turn opens at a message of the human, or
 *  after the turn before it ended, which is how a background task wakes the
 *  agent. It closes at the record of its end, or at the human's next message
 *  when the CLI wrote none (ADR-0111). Each result joins its call, and the
 *  calls between two messages join each other. */
export function toTurns(rows: ChatRow[]): Turn[] {
	const turns: Turn[] = [];
	const calls = new Map<string, ToolEntry>();
	let open: Draft | null = null;
	let afterEnd = false;
	let steered = false;
	for (const row of rows) {
		if (row.kind === 'end') {
			// An end with no turn before it on the page closes nothing.
			if (open) turns.push(finish(open, row.interrupted ? 'interrupted' : 'worked', row));
			open = null;
			afterEnd = true;
			continue;
		}
		if (row.kind === 'user' && open) {
			const before = finish(open, 'worked');
			turns.push(before);
			steered = before.first >= 0;
			open = null;
		}
		open ??= { rows: [], blocks: [], whole: row.kind === 'user' || afterEnd, steered };
		steered = false;
		afterEnd = false;
		open.rows.push(row);
		if (row.kind !== 'call' && row.kind !== 'result') {
			open.blocks.push({ key: row.key, message: row });
			continue;
		}
		const match = row.kind === 'result' && row.callId && calls.get(row.callId);
		if (match && !match.result) {
			match.result = row;
			continue;
		}
		const entry: ToolEntry = { row };
		if (row.kind === 'call' && row.callId) calls.set(row.callId, entry);
		const question = describeCall(row).kind === 'question';
		const alone = question || (row.kind === 'result' && !row.callId);
		const last = open.blocks.at(-1);
		if (last && 'entries' in last && !last.alone && !alone) last.entries.push(entry);
		else open.blocks.push({ key: row.key, entries: [entry], question, alone });
	}
	if (open) turns.push(finish(open, 'open'));
	return turns;
}

/** `42s`, `2m 17s`, `1h 3m 5s`. */
export function formatDuration(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const [hours, minutes, seconds] = [
		Math.floor(total / 3600),
		Math.floor(total / 60) % 60,
		total % 60,
	];
	if (hours) return `${hours}h ${minutes}m ${seconds}s`;
	return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`;
}
