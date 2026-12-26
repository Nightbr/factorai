import type { ChatRow } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { describeCall, editCounts, outputCode, runSentence, toolState, verbFor } from './tools';

let next = 0;

function row(kind: 'call' | 'result', name: string | null, input: unknown): ChatRow {
	return {
		key: String(next++),
		kind,
		text: typeof input === 'string' ? input : JSON.stringify(input),
		timestamp: null,
		name,
		callId: 'c',
		failed: false,
		truncated: false,
	};
}
const call = (name: string, input: unknown) => row('call', name, input);
const result = (text: string, over: Partial<ChatRow> = {}) => ({
	...row('result', null, text),
	...over,
});
const words = (name: string, input: unknown) => {
	const item = describeCall(call(name, input));
	return [verbFor(item, 'done'), item.target, item.note].filter(Boolean).join(' | ');
};

describe('describeCall', () => {
	it('says what each Claude Code tool did', () => {
		expect(words('Bash', { command: 'pnpm test\npnpm lint' })).toBe('Ran | pnpm test');
		expect(words('Bash', { command: 'rm -rf out', description: 'Clean' })).toBe(
			'Clean | rm -rf out',
		);
		expect(words('Read', { file_path: '/repo/src/a.ts' })).toBe('Read | a.ts');
		expect(words('Read', { file_path: '/repo/a.ts', offset: 10, limit: 5 })).toBe(
			'Read | a.ts | lines 10–14',
		);
		expect(words('Edit', { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b' })).toBe(
			'Edited | a.ts',
		);
		expect(words('Write', { file_path: 'C:\\repo\\a.ts', content: 'x' })).toBe('Wrote | a.ts');
		expect(words('Grep', { pattern: 'ttl', path: 'src', glob: '*.ts' })).toBe(
			'Searched for | ttl | in src *.ts',
		);
		expect(words('WebFetch', { url: 'https://example.com/a', prompt: 'p' })).toBe(
			'Fetched | example.com/a',
		);
		expect(words('Agent', { description: 'Audit', prompt: 'p', subagent_type: 'Plan' })).toBe(
			'Ran sub-agent | Audit | Plan',
		);
		expect(words('mcp__claude_ai_Linear__SearchEntities', { query: 'chat' })).toBe(
			'Called | SearchEntities | claude ai Linear · chat',
		);
		expect(words('TaskUpdate', { taskId: '3', status: 'in_progress' })).toBe(
			'Updated task | #3 | in progress',
		);
	});

	it('says whose output has no call beside it', () => {
		const target = (item: ChatRow) => describeCall(item).target;
		expect(target(result('ok'))).toBe('of an earlier call');
		const printed = result('{"a":1}', { callId: null });
		expect(target(printed)).toBe('of your command');
		expect(outputCode(printed, undefined)?.source).toBe('{"a":1}');
	});

	it('says what each Codex tool did', () => {
		expect(words('exec_command', { cmd: 'git status' })).toBe('Ran | git status');
		expect(words('exec_command', 'ls')).toBe('Ran | ls');
		expect(words('shell', { command: ['bash', '-lc', 'ls -a'] })).toBe('Ran | ls -a');
		expect(words('shell', { command: ['git', 'status'] })).toBe('Ran | git status');
		const patch = (body: string) => `*** Begin Patch\n${body}\n*** End Patch`;
		expect(words('apply_patch', patch('*** Update File: src/a.ts\n-a\n+b'))).toBe('Edited | a.ts');
		expect(words('apply_patch', { input: patch('*** Add File: b.ts\n+b') })).toBe('Wrote | b.ts');
		const two = patch('*** Delete File: a.ts\n*** Update File: b.ts\n+b');
		expect(words('apply_patch', two)).toBe('Edited | 2 files');
	});

	it('names a scripted command only when it is all the script ran', () => {
		const one = 'const r = await tools.exec_command({cmd:"git log -1 \\"x\\"", workdir:"/r"});';
		expect(words('exec', one)).toBe('Ran | git log -1 "x"');
		expect(describeCall(call('exec', one)).input?.source).toBe(one);
		expect(words('exec', `${one}\nawait tools.apply_patch(p)`)).toBe(`Ran | a script | ${one}`);
		const built = 'await tools.exec_command({cmd:`git ${verb}`})';
		expect(words('exec', built)).toBe(`Ran | a script | ${built}`);
	});

	it('reads a question from either agent', () => {
		const ask = { questions: [{ question: 'Which one?', options: [] }] };
		expect(words('AskUserQuestion', ask)).toBe('Question | Which one?');
		const later = { questions: [{ title: 'Which one?', options: [] }] };
		expect(words('request_user_input_async', later)).toBe('Question | Which one?');
	});

	it('reads a plan from either agent', () => {
		const todos = [
			{ content: 'One', status: 'completed' },
			{ content: 'Two', status: 'in_progress' },
			{ content: 'Three', status: 'surprise' },
		];
		expect(words('TodoWrite', { todos })).toBe('Updated the plan | 1 of 3 done | Two');
		const plan = [{ step: 'One', status: 'completed' }];
		expect(words('update_plan', { plan })).toBe('Updated the plan | 1 of 1 done');
		expect(describeCall(call('TodoWrite', { todos })).steps[2].status).toBe('pending');
	});

	it('keeps a row for a tool, or an input, it does not know', () => {
		expect(words('Brand New', { a: 1 })).toBe('Called | Brand New');
		expect(describeCall(call('Brand New', { a: 1 })).input).toEqual({
			source: '{\n  "a": 1\n}',
			language: 'json',
		});
		for (const input of ['{"file_path":"/a', '', '[]', '{"file_path":4}', '{"todos":[null]}'])
			for (const name of ['Bash', 'Read', 'Edit', 'Grep', 'TodoWrite', 'Agent', 'exec', 'X', ''])
				expect(() => describeCall(call(name, input))).not.toThrow();
		expect(words('Edit', '{"edits":[{"old')).toBe('Edited | a file');
	});
});

describe('toolState', () => {
	it('never claims a call with no result succeeded', () => {
		const run = call('Bash', { command: 'ls' });
		const verb = (r: ChatRow | undefined, live: boolean) =>
			verbFor(describeCall(run), toolState(run, r, live));
		expect(verb(undefined, false)).toBe('Run');
		expect(verb(undefined, true)).toBe('Running');
		expect(verb(result('ok'), false)).toBe('Ran');
		expect(verb(result('no', { failed: true }), false)).toBe('Run');
	});

	it('says a background call started, never that it is done', () => {
		const note = result(
			'Command running in background with ID: b1. Output is being written to: /tmp/b1',
		);
		const says = (run: ChatRow, r: ChatRow) => verbFor(describeCall(run), toolState(run, r, true));
		expect(says(call('Bash', { command: 'pnpm dev' }), note)).toBe('Started');
		expect(says(call('Bash', { command: 'pnpm dev', description: 'Serve' }), note)).toBe(
			'In background',
		);
		const agent = call('Agent', { description: 'Audit', prompt: 'p' });
		const launched = result('Async agent launched successfully. (internal metadata)');
		expect(says(agent, launched)).toBe('Started sub-agent');
		expect(outputCode(agent, launched)).toBeNull();
		expect(outputCode(agent, result('Two callers.'))?.source).toBe('Two callers.');
	});
});

describe('editCounts', () => {
	const edit = call('Edit', { file_path: 'a', old_string: 'a\nb', new_string: 'c' });
	it('prefers what was applied to what was asked', () => {
		expect(editCounts(edit, undefined)).toEqual({ added: 1, removed: 2 });
		const patch = '@@ -1,1 +1,3 @@\n a\n+b\n+c\n';
		expect(editCounts(edit, result('ok', { patch }))).toEqual({ added: 2, removed: 0 });
		const write = call('Write', { file_path: 'a', content: 'a\nb\n' });
		expect(editCounts(write, result('ok'))).toEqual({ added: 2, removed: 0 });
	});
	it('gives no number it cannot stand behind', () => {
		expect(editCounts(edit, result('no', { failed: true }))).toBeNull();
		expect(editCounts({ ...edit, truncated: true }, undefined)).toBeNull();
		expect(editCounts(call('Bash', { command: 'ls' }), undefined)).toBeNull();
	});
});

describe('outputCode', () => {
	const read = call('Read', { file_path: '/repo/a.ts' });
	it('separates line numbers from the code of a file', () => {
		const code = { source: 'a\n\n\tb', firstLine: 9, language: 'ts' };
		expect(outputCode(read, result('9\ta\n10\t\n11\t\tb'))).toEqual(code);
		expect(outputCode(read, result('     9→a\n    10→\n    11→\tb\n'))).toEqual(code);
	});
	it('leaves text that is not numbered in order alone', () => {
		for (const text of ['1\ta\n3\tb', '1\ta\n<note>', 'File not found'])
			expect(outputCode(read, result(text))).toEqual({ source: text, language: null });
	});
	it('lays out a tool reply, and nothing a command printed or an id would lose', () => {
		const text = '{"a":1.0}';
		const tool = call('mcp__tracker__get', { id: 'A-1' });
		expect(outputCode(tool, result(text))?.source).toBe('{\n  "a": 1\n}');
		const id = '{"id":12345678901234567890}';
		expect(outputCode(tool, result(id))).toEqual({ source: id, language: 'json' });
		const run = call('Bash', { command: 'cat a.json' });
		expect(outputCode(run, result(text))).toEqual({ source: text, language: null });
	});
	it('drops colour codes and an edit that only says it worked', () => {
		const run = call('Bash', { command: 'ls' });
		expect(outputCode(run, result('\u001b[32mok\u001b[0m'))?.source).toBe('ok');
		const edit = call('Edit', { file_path: 'a', old_string: 'a', new_string: 'b' });
		expect(outputCode(edit, result('updated'))).toBeNull();
		expect(outputCode(edit, result('no match', { failed: true }))?.source).toBe('no match');
	});
});

describe('runSentence', () => {
	it('counts what was done in the order it was first done', () => {
		expect(
			runSentence([
				call('Read', { file_path: 'a' }),
				call('Bash', { command: 'ls' }),
				call('Read', { file_path: 'a' }),
				call('Read', { file_path: 'b' }),
				call('Bash', { command: 'ls' }),
				call('Grep', { pattern: 'x' }),
				call('Grep', { pattern: 'y' }),
				call('Edit', { file_path: 'a' }),
			]),
		).toBe('Read 2 files, ran 2 commands, searched the files, edited a file');
	});
});
