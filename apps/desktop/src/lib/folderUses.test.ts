import type { GitWorktree, SessionSummary, TerminalStatusDto } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { folderUses } from './folderUses';

const terminal = (over: Partial<TerminalStatusDto>) =>
	({ sessionId: 's1', status: 'waiting_input', cwd: '/p', ...over }) as TerminalStatusDto;
const session = (over: Partial<SessionSummary>) =>
	({ id: 's1', title: 'Fix the parser', lastCwd: null, ...over }) as SessionSummary;
const worktree = (over: Partial<GitWorktree>) =>
	({ path: '/p/wt/x', name: 'x', isMain: false, exists: true, ...over }) as GitWorktree;

describe('folderUses', () => {
	it('names a running session that was started in the folder, or below it', () => {
		const uses = folderUses('/p/app', [terminal({ cwd: '/p/app/src' })], [session({})], []);
		expect(uses).toEqual([{ kind: 'session', name: 'Fix the parser' }]);
	});

	it('names a session that moved into the folder after its start', () => {
		const moved = session({ lastCwd: '/p/app' });
		expect(folderUses('/p/app', [terminal({})], [moved], [])).toHaveLength(1);
	});

	it('leaves out a session beside the folder, one that stopped, and a shell', () => {
		const terminals = [
			terminal({ cwd: '/p/app-old' }),
			terminal({ cwd: '/p/app', status: 'stopped' }),
			terminal({ cwd: '/p/app', sessionId: null }),
		];
		expect(folderUses('/p/app', terminals, [session({})], [])).toEqual([]);
	});

	it('still names a session the index has not seen', () => {
		const uses = folderUses('/p/app', [terminal({ cwd: '/p/app' })], [], []);
		expect(uses).toEqual([{ kind: 'session', name: 'New session' }]);
	});

	it('names a linked worktree, and not the main checkout or one that has gone', () => {
		const worktrees = [
			worktree({}),
			worktree({ path: '/p/wt/main', isMain: true }),
			worktree({ path: '/p/wt/gone', exists: false }),
			worktree({ path: '/elsewhere/y', name: 'y' }),
		];
		expect(folderUses('/p/wt', [], [], worktrees)).toEqual([{ kind: 'worktree', name: 'x' }]);
	});
});
