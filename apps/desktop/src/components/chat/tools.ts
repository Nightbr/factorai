import type { ChatRow } from '@factorai/types';
import { basename } from '@lib/paths';

/**
 * What a tool call did, in words a reader can scan (specs/05-features.md F3).
 *
 * Both CLIs record a name and an input. This turns the ones we know into a verb
 * and a target, and leaves the rest as the name and its input. A tool's schema
 * belongs to the CLI, so every field is optional here: a changed shape costs a
 * better sentence, never the row.
 */
export type ToolKind =
	| 'command'
	| 'read'
	| 'edit'
	| 'search'
	| 'list'
	| 'fetch'
	| 'web'
	| 'agent'
	| 'plan'
	| 'skill'
	| 'question'
	| 'other';

/** The verb before it happens or when it failed, while it runs, and after. */
type Verb = readonly [base: string, live: string, done: string];

export interface PlanStep {
	/** Its place in the plan. Two steps can share their words. */
	id: number;
	text: string;
	status: 'pending' | 'in_progress' | 'completed';
}

export interface Code {
	source: string;
	/** A fence label for `HighlightedCode`, or null for plain text. */
	language: string | null;
	/** The number of the first line, when the tool numbered its output. */
	firstLine?: number;
}

export interface ToolCall {
	kind: ToolKind;
	verb: Verb;
	target: string;
	/** `target` is literal text: a command, a pattern, a name. */
	literal: boolean;
	/** Quieter words after the target. */
	note: string;
	/** The one file the call is about, and where in it. */
	file: string | null;
	line?: number;
	steps: PlanStep[];
	/** What the row's words leave out, or null when they say it all. */
	input: Code | null;
}

const VERBS: Record<ToolKind, Verb> = {
	command: ['Run', 'Running', 'Ran'],
	read: ['Read', 'Reading', 'Read'],
	edit: ['Edit', 'Editing', 'Edited'],
	search: ['Search for', 'Searching for', 'Searched for'],
	list: ['List', 'Listing', 'Listed'],
	fetch: ['Fetch', 'Fetching', 'Fetched'],
	web: ['Search the web for', 'Searching the web for', 'Searched the web for'],
	agent: ['Run sub-agent', 'Running sub-agent', 'Ran sub-agent'],
	plan: ['Update the plan', 'Updating the plan', 'Updated the plan'],
	skill: ['Load skill', 'Loading skill', 'Loaded skill'],
	question: ['Question', 'Question', 'Question'],
	other: ['Call', 'Calling', 'Called'],
};
const WRITE: Verb = ['Write', 'Writing', 'Wrote'];
const UNSAID: Verb = ['', 'Running', ''];
const DELETE: Verb = ['Delete', 'Deleting', 'Deleted'];

const KINDS = new Map<string, ToolKind>([
	['Bash', 'command'],
	['shell', 'command'],
	['shell_command', 'command'],
	['local_shell', 'command'],
	['exec_command', 'command'],
	['exec', 'command'],
	['Read', 'read'],
	['view_image', 'read'],
	['Edit', 'edit'],
	['MultiEdit', 'edit'],
	['Write', 'edit'],
	['NotebookEdit', 'edit'],
	['apply_patch', 'edit'],
	['Grep', 'search'],
	['Glob', 'search'],
	['LS', 'list'],
	['WebFetch', 'fetch'],
	['WebSearch', 'web'],
	['web_search', 'web'],
	['Agent', 'agent'],
	['Task', 'agent'],
	['spawn_agent', 'agent'],
	['TodoWrite', 'plan'],
	['TaskCreate', 'plan'],
	['TaskUpdate', 'plan'],
	['update_plan', 'plan'],
	['Skill', 'skill'],
	['AskUserQuestion', 'question'],
	['request_user_input', 'question'],
	['request_user_input_async', 'question'],
]);

type Input = Record<string, unknown>;

function parse(text: string): Input | null {
	if (!text.startsWith('{')) return null;
	try {
		return JSON.parse(text) as Input;
	} catch {
		return null;
	}
}

/** The first of `keys` that holds text. */
function field(input: Input | null, ...keys: string[]): string {
	for (const key of keys) {
		const value = input?.[key];
		if (typeof value === 'string' && value.trim()) return value;
	}
	return '';
}

function number(input: Input | null, key: string): number | undefined {
	const value = input?.[key];
	return typeof value === 'number' && value > 0 ? value : undefined;
}

function objects(value: unknown): Input[] {
	return Array.isArray(value)
		? value.filter((item): item is Input => !!item && typeof item === 'object')
		: [];
}

function firstLine(text: string): string {
	return text.trim().split('\n', 1)[0];
}

/** What to call a file's language: its extension, or its whole name. */
function fileLanguage(path: string): string {
	const name = basename(path).toLowerCase();
	return name.slice(name.lastIndexOf('.') + 1);
}

function json(text: string): Code {
	const input = parse(text);
	// Reprinting a longer integer would round it, and it is usually an id.
	if (input && /\d{16}/.test(text)) return { source: text, language: 'json' };
	return input
		? { source: JSON.stringify(input, null, 2), language: 'json' }
		: { source: text, language: null };
}

const EXEC =
	/\btools\.exec_command\(\s*\{\s*"?cmd"?\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\$]|\\.)*)`)/;

/** Codex can wrap its calls in a script. Name the command only when it is the
 *  script's one call and written out, so the row never says less than ran. */
function scriptedCommand(script: string): string {
	if (script.split(/\btools\.\w/).length !== 2) return '';
	const match = EXEC.exec(script);
	const literal = match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
	return literal.replace(/\\(.)/gs, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
}

function command(name: string, text: string, input: Input | null): Partial<ToolCall> {
	if (name === 'exec' && !input) {
		const run = scriptedCommand(text);
		return {
			target: firstLine(run) || 'a script',
			literal: !!run,
			note: run ? '' : firstLine(text),
			input: { source: text, language: 'javascript' },
		};
	}
	const argv = input?.command;
	const parts = Array.isArray(argv) ? argv.filter((s) => typeof s === 'string') : [];
	const wrapped = parts.length === 3 && /^-\w*c$/.test(parts[1]);
	const run = parts.length
		? wrapped
			? parts[2]
			: parts.join(' ')
		: field(input, 'command', 'cmd') || (input ? '' : text);
	const said = field(input, 'description');
	return {
		// A description is already a sentence: "Ran Run the tests" is not one.
		...(said && { verb: UNSAID }),
		target: said || firstLine(run),
		literal: !said,
		// What the agent says a command does is not what it ran. Show both.
		note: said ? firstLine(run) : '',
		input: { source: run, language: 'shell' },
	};
}

const PATCH = '*** Begin Patch';

function patched(patch: string): Partial<ToolCall> {
	const files = [...patch.matchAll(/^\*\*\* (Add|Update|Delete) File: (.+)$/gm)];
	const [only] = files;
	if (files.length !== 1) return { target: files.length ? `${files.length} files` : 'files' };
	return {
		verb: only[1] === 'Add' ? WRITE : only[1] === 'Delete' ? DELETE : VERBS.edit,
		target: basename(only[2]),
		file: only[1] === 'Delete' ? null : only[2],
	};
}

function planSteps(input: Input | null): PlanStep[] {
	return objects(input?.todos ?? input?.plan).flatMap((item, id) => {
		const text = field(item, 'content', 'step');
		const status =
			item.status === 'completed' || item.status === 'in_progress' ? item.status : null;
		return text ? [{ id, text, status: status ?? 'pending' }] : [];
	});
}

function plan(name: string, input: Input | null): Partial<ToolCall> {
	const steps = planSteps(input);
	if (steps.length) {
		const done = steps.filter((s) => s.status === 'completed').length;
		return {
			steps,
			target: `${done} of ${steps.length} done`,
			note: steps.find((s) => s.status === 'in_progress')?.text ?? '',
		};
	}
	if (name === 'TaskCreate')
		return { verb: ['Add task', 'Adding task', 'Added task'], target: field(input, 'subject') };
	if (name !== 'TaskUpdate') return {};
	return {
		verb: ['Update task', 'Updating task', 'Updated task'],
		target: field(input, 'subject') || `#${field(input, 'taskId')}`,
		note: field(input, 'status').replaceAll('_', ' '),
	};
}

function describe(kind: ToolKind, name: string, text: string): Partial<ToolCall> {
	const input = parse(text);
	const file = field(input, 'file_path', 'notebook_path', 'path');
	switch (kind) {
		case 'command':
			return command(name, text, input);
		case 'read': {
			const line = number(input, 'offset');
			const limit = number(input, 'limit');
			const last = limit && (line ?? 1) + limit - 1;
			return {
				target: file ? basename(file) : 'a file',
				file: file || null,
				line,
				note: last ? `lines ${line ?? 1}–${last}` : line ? `from line ${line}` : '',
				input: null,
			};
		}
		case 'edit': {
			const patch = input ? field(input, 'input', 'patch') : text;
			if (patch.startsWith(PATCH))
				return { ...patched(patch), input: { source: patch, language: 'diff' } };
			return {
				verb: name === 'Write' ? WRITE : VERBS.edit,
				target: file ? basename(file) : 'a file',
				file: file || null,
				input: editInput(input, file) ?? json(text),
			};
		}
		case 'search': {
			const pattern = field(input, 'pattern');
			const where = [field(input, 'path'), field(input, 'glob')].filter(Boolean).join(' ');
			return {
				target: pattern,
				literal: true,
				note: where && `in ${where}`,
				input: null,
			};
		}
		case 'list':
			return { target: file || 'files', literal: !!file, input: null };
		case 'fetch':
			return {
				target: field(input, 'url').replace(/^https?:\/\//, ''),
				input: { source: field(input, 'prompt'), language: null },
			};
		case 'web':
			return { target: field(input, 'query'), input: null };
		case 'agent':
			return {
				target: field(input, 'description', 'task_name'),
				note: field(input, 'subagent_type'),
				input: { source: field(input, 'prompt', 'message'), language: null },
			};
		case 'plan':
			return plan(name, input);
		case 'skill':
			return {
				target: field(input, 'skill'),
				note: firstLine(field(input, 'args')),
				input: field(input, 'args') ? json(text) : null,
			};
		case 'question':
			return { target: field(objects(input?.questions)[0] ?? null, 'question', 'title') };
		case 'other': {
			const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
			const about = field(input, 'query', 'description', 'path', 'file_path', 'url', 'command');
			return {
				target: tool ?? name,
				literal: true,
				note: [server?.replaceAll('_', ' '), firstLine(about)].filter(Boolean).join(' · '),
			};
		}
	}
}

/** An edit as the call wrote it, for one with no recorded hunks. */
function editInput(input: Input | null, file: string): Code | null {
	const content = field(input, 'content', 'new_source');
	if (content) return { source: content, language: fileLanguage(file) };
	const edits = input && 'edits' in input ? objects(input.edits) : input ? [input] : [];
	const lines = edits.flatMap((edit) => [
		...marked('-', field(edit, 'old_string')),
		...marked('+', field(edit, 'new_string')),
	]);
	return lines.length ? { source: `${lines.join('\n')}\n`, language: 'diff' } : null;
}

function marked(sign: string, text: string): string[] {
	return text
		? text
				.replace(/\n$/, '')
				.split('\n')
				.map((line) => sign + line)
		: [];
}

// Rows keep their identity across a refresh, so one parse serves the row, its
// run and every render of both.
const calls = new WeakMap<ChatRow, ToolCall>();

export function describeCall(row: ChatRow): ToolCall {
	const known = calls.get(row);
	if (known) return known;
	const name = row.name ?? '';
	const kind = KINDS.get(name) ?? 'other';
	const call: ToolCall = {
		kind,
		verb: VERBS[kind],
		target: '',
		literal: false,
		note: '',
		file: null,
		steps: [],
		...(row.kind === 'result'
			? {
					verb: ['Result', 'Result', 'Result'],
					input: null,
					// The human's own command is a message, so its output answers no call.
					...(row.callId
						? { target: 'of an earlier call' }
						: { target: 'of your command', kind: 'command' }),
				}
			: { input: json(row.text), ...describe(kind, name, row.text) }),
	};
	if (!call.input?.source) call.input = null;
	calls.set(row, call);
	return call;
}

type ToolState = 'live' | 'background' | 'done' | 'failed' | 'open';

/** What Claude records at once for a call it put in the background. It says the
 *  call started, never how it ended. */
const STARTED =
	/^(Async agent launched|Command running in background|Command was (moved to the background|manually backgrounded))/;

/** `open` is a call with no result that is not running: it waits for approval,
 *  was interrupted, or was answered on a later page. It never claims success. */
export function toolState(row: ChatRow, result: ChatRow | undefined, live: boolean): ToolState {
	if (row.failed || result?.failed) return 'failed';
	if (result && STARTED.test(result.text)) return 'background';
	if (result || row.kind === 'result') return 'done';
	return live ? 'live' : 'open';
}

export function verbFor(call: ToolCall, state: ToolState): string {
	if (state === 'background')
		return call.kind === 'agent' ? 'Started sub-agent' : call.verb[0] ? 'Started' : 'In background';
	return call.verb[state === 'done' ? 2 : state === 'live' ? 1 : 0];
}

/** The lines an edit added and removed. None for a clipped or unmade edit. */
export function editCounts(
	row: ChatRow,
	result: ChatRow | undefined,
): { added: number; removed: number } | null {
	const call = describeCall(row);
	if (call.kind !== 'edit' || row.truncated || result?.truncated || result?.failed) return null;
	const diff = result?.patch ?? (call.input?.language === 'diff' ? call.input.source : null);
	if (diff === null) {
		const text = row.name === 'Write' ? call.input?.source : null;
		return text ? { added: text.replace(/\n$/, '').split('\n').length, removed: 0 } : null;
	}
	return {
		added: diff.match(/^\+/gm)?.length ?? 0,
		removed: diff.match(/^-/gm)?.length ?? 0,
	};
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g');

/** Claude numbers the lines of a file it reads. Keep the numbers apart, so the
 *  code takes its colours and copies as code. */
function numbered(text: string): { source: string; firstLine: number } | null {
	const lines = text.replace(/\n$/, '').split('\n');
	const source: string[] = [];
	let first = 0;
	for (const [i, line] of lines.entries()) {
		const match = /^ *(\d+)[\t→](.*)$/s.exec(line);
		if (!match || (i > 0 && Number(match[1]) !== first + i)) return null;
		if (i === 0) first = Number(match[1]);
		source.push(match[2]);
	}
	return { source: source.join('\n'), firstLine: first };
}

/** What a call gave back, or null when the row has already said it. */
export function outputCode(row: ChatRow, result: ChatRow | undefined): Code | null {
	const item = result ?? (row.kind === 'result' ? row : undefined);
	if (!item) return null;
	const call = describeCall(row);
	// Claude answers an edit that worked with one line saying so.
	if (call.kind === 'edit' && !item.failed && row.name !== 'apply_patch') return null;
	// The note on a background sub-agent is for the model, and is not its report.
	if (call.kind === 'agent' && STARTED.test(item.text)) return null;
	const text = item.text.replace(ANSI, '');
	if (call.kind === 'read' && call.file) {
		const code = numbered(text);
		if (code) return { ...code, language: fileLanguage(call.file) };
	}
	if (text.startsWith('diff --git ')) return { source: text, language: 'diff' };
	// Only a tool's own reply is laid out. What a command printed stays as it was.
	return call.kind === 'other' && !item.truncated ? json(text) : { source: text, language: null };
}

const ONE: Record<ToolKind, string> = {
	command: 'ran a command',
	read: 'read a file',
	edit: 'edited a file',
	search: 'searched the files',
	list: 'listed files',
	fetch: 'fetched a page',
	web: 'searched the web',
	agent: 'started a sub-agent',
	plan: 'updated the plan',
	skill: 'loaded a skill',
	question: 'asked a question',
	other: 'called a tool',
};
const MANY: Partial<Record<ToolKind, (n: number) => string>> = {
	command: (n) => `ran ${n} commands`,
	read: (n) => `read ${n} files`,
	edit: (n) => `edited ${n} files`,
	fetch: (n) => `fetched ${n} pages`,
	agent: (n) => `started ${n} sub-agents`,
	skill: (n) => `loaded ${n} skills`,
	other: (n) => `called ${n} tools`,
};

/** One line for a run of calls, in the order the agent first did each thing.
 *  Files are counted once however often the agent came back to them. */
export function runSentence(rows: ChatRow[]): string {
	const seen = new Map<ToolKind, Set<string>>();
	for (const row of rows) {
		const { kind, file } = describeCall(row);
		const subjects = seen.get(kind) ?? new Set();
		seen.set(kind, subjects.add(file ?? row.key));
	}
	const parts = [...seen].map(([kind, { size }]) =>
		size === 1 ? ONE[kind] : (MANY[kind]?.(size) ?? ONE[kind]),
	);
	const text = parts.join(', ');
	return text.charAt(0).toUpperCase() + text.slice(1);
}
