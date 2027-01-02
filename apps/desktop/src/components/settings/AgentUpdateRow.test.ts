import { describe as suite, expect, it } from 'vitest';
import { describe } from './AgentUpdateRow';

suite("what an agent's card says about updates", () => {
	const command = 'upgrade it';

	it('says the version is the latest only when a feed said so', () => {
		expect(describe('Codex', 'native', { state: 'current', command })).toBe(
			"This is the latest version. Installed with Codex's own installer. Its upgrade command is:",
		);
		for (const state of ['available', 'unanswered'] as const) {
			expect(describe('Codex', 'homebrew', { state, command })).toBe(
				'Installed with Homebrew. To upgrade, run this in a terminal:',
			);
		}
	});

	it('says which owners are not asked', () => {
		expect(describe('Claude Code', 'winget', { state: 'unchecked', command })).toContain(
			'factorai cannot ask WinGet for a newer version.',
		);
		expect(describe('Claude Code', 'asdf', { state: 'unchecked', command: null })).toMatch(
			/Upgrade it there\.$/,
		);
	});

	it('says what Update does to the sessions that run', () => {
		const ready = { state: 'available', command, updater: 'ready' } as const;
		expect(describe('Claude Code', 'native', { ...ready, restartsServer: false })).toBe(
			"Installed with Claude Code's own installer. Update runs this command. Running sessions are unaffected.",
		);
		const restarts = describe('Codex', 'native', { ...ready, restartsServer: true });
		expect(restarts).toContain("It also restarts Codex's background server");
		expect(restarts).not.toContain('unaffected');
	});

	it('says why factorai cannot run it, before the command', () => {
		const found = { state: 'available', command } as const;
		expect(describe('Codex', 'native', { ...found, updater: 'tooOld' })).toMatch(
			/This version cannot update itself\. To upgrade, run this in a terminal:$/,
		);
		expect(describe('Codex', 'native', { ...found, updater: 'notWritable' })).toMatch(
			/cannot write to its folder.* To upgrade, run this in a terminal:$/,
		);
	});

	it('gives the reason when there is nothing to run', () => {
		expect(describe('Claude Code', 'npm', { state: 'ahead', command: null })).toBe(
			'This is newer than the latest version of its release channel. Installed with npm.',
		);
		expect(describe('Claude Code', 'native', { state: 'held', command: null })).toBe(
			'There is a newer version, and your organization does not allow it yet.',
		);
		expect(describe('Claude Code', 'native', { state: 'off', command: null })).toBe(
			"Updates are turned off in Claude Code's settings.",
		);
		expect(describe('Codex', 'unknown', { state: 'unchecked', command: null })).toContain(
			'cannot tell what installed this',
		);
	});
});
