import { describe, expect, it } from 'vitest';
import type { FileContents } from '@factorai/types';
import {
	diffEditsWorktree,
	diffReadOnlyReason,
	dirtyCheck,
	eolOf,
	isPlanPath,
	readOnlyReason,
} from './editable';

function file(over: Partial<FileContents> = {}): FileContents {
	return {
		path: '/repo/a.ts',
		contents: 'x',
		size: 1,
		isBinary: false,
		truncated: false,
		lineCount: 1,
		lossy: false,
		sopsEncrypted: false,
		...over,
	};
}

describe('isPlanPath', () => {
	it('matches a plan in a project', () => {
		expect(isPlanPath('/repo/.claude/plans/refactor.md')).toBe(true);
	});

	it('does not match CLAUDE.md, which is the editable one', () => {
		expect(isPlanPath('/repo/CLAUDE.md')).toBe(false);
		expect(isPlanPath('/repo/.claude/settings.json')).toBe(false);
	});

	it('does not match a directory named like a plan, or a nested file', () => {
		expect(isPlanPath('/repo/.claude/plans')).toBe(false);
		expect(isPlanPath('/repo/.claude/plans/old/one.md')).toBe(false);
	});

	it('does not match a plans directory outside .claude', () => {
		expect(isPlanPath('/repo/docs/plans/roadmap.md')).toBe(false);
	});
});

describe('readOnlyReason', () => {
	it('lets an ordinary text file through', () => {
		expect(readOnlyReason(file(), '/repo/a.ts')).toBeNull();
	});

	it('refuses a truncated read, which is only a prefix', () => {
		expect(readOnlyReason(file({ truncated: true }), '/repo/a.ts')).toMatch(/truncated/);
	});

	it('refuses a lossy read, whose U+FFFD would be written back', () => {
		expect(readOnlyReason(file({ lossy: true }), '/repo/a.ts')).toMatch(/UTF-8/);
	});

	it('refuses a plan', () => {
		expect(readOnlyReason(file(), '/repo/.claude/plans/one.md')).toMatch(/plan/);
	});

	it('reports truncation first — it is the one that would delete content', () => {
		expect(readOnlyReason(file({ truncated: true, lossy: true }), '/repo/a.ts')).toMatch(
			/truncated/,
		);
	});

	it('refuses ciphertext, whose MAC any edit would invalidate', () => {
		expect(readOnlyReason(file({ sopsEncrypted: true }), '/repo/secrets.yaml')).toMatch(
			/encrypted \(SOPS\)/,
		);
	});

	it('reports encrypted before anything else — it is the reason with a way out', () => {
		// A big encrypted file is both truncated and encrypted. Labelling it
		// `truncated` would hide the Decrypt control's reason for being there.
		expect(
			readOnlyReason(file({ sopsEncrypted: true, truncated: true }), '/repo/secrets.yaml'),
		).toMatch(/encrypted \(SOPS\)/);
	});
});

describe('eolOf', () => {
	it('reads CRLF from the first line ending', () => {
		expect(eolOf('one\r\ntwo\r\n')).toBe('crlf');
	});

	it('reads LF', () => {
		expect(eolOf('one\ntwo\n')).toBe('lf');
	});

	it('calls a file with no ending at all LF', () => {
		expect(eolOf('one line, no newline')).toBe('lf');
	});

	it('takes the first ending in a mixed file rather than rewriting the other half', () => {
		expect(eolOf('one\ntwo\r\n')).toBe('lf');
		expect(eolOf('one\r\ntwo\n')).toBe('crlf');
	});
});

const SHA = 'a'.repeat(40);
const PARENT = 'b'.repeat(40);

describe('diffEditsWorktree', () => {
	it('puts the working tree on the right for the two modes that diff against disk', () => {
		expect(diffEditsWorktree('unstaged')).toBe(true);
		expect(diffEditsWorktree('head')).toBe(true);
	});

	it('does not for the index, which is a git object and not a file', () => {
		expect(diffEditsWorktree('staged')).toBe(false);
	});

	it('does not for a commit, nor for a root commit', () => {
		expect(diffEditsWorktree(`${PARENT}..${SHA}`)).toBe(false);
		expect(diffEditsWorktree(`..${SHA}`)).toBe(false);
	});
});

describe('diffReadOnlyReason', () => {
	it('lets the worktree side through, so uncommitted work is edited where it is reviewed', () => {
		expect(diffReadOnlyReason('unstaged')).toBeNull();
		expect(diffReadOnlyReason('head')).toBeNull();
	});

	it('names the index rather than saying read-only', () => {
		expect(diffReadOnlyReason('staged')).toBe('index — read-only');
	});

	it('names the commit, which is the case a reader arrives at from the graph', () => {
		expect(diffReadOnlyReason(`${PARENT}..${SHA}`)).toBe('commit — read-only');
		expect(diffReadOnlyReason(`..${SHA}`)).toBe('commit — read-only');
	});
});

it('also protects Claude plans on Windows', () => {
	expect(isPlanPath('C:\\Users\\Alice\\.claude\\plans\\one.md')).toBe(true);
});

describe('dirtyCheck', () => {
	const model = (text: string) => {
		const versions = [text];
		return {
			getValue: () => versions[versions.length - 1],
			getAlternativeVersionId: () => versions.length,
			type: (next: string) => versions.push(next),
			undo: () => versions.pop(),
		};
	};

	it('is clean again when undo leads back to the disk', () => {
		const m = model('disk');
		const isDirty = dirtyCheck(m, 'disk', 'disk');
		m.type('disk!');
		expect(isDirty()).toBe(true);
		m.undo();
		expect(isDirty()).toBe(false);
	});

	it('stays dirty when undo leads back to the edits of an earlier visit', () => {
		const m = model('edited');
		const isDirty = dirtyCheck(m, 'edited', 'disk');
		m.type('edited!');
		m.undo();
		expect(isDirty()).toBe(true);
		m.type('disk');
		expect(isDirty()).toBe(false);
	});

	// Monaco gives a file back with one kind of line ending and no byte order mark,
	// which is what the next editor of the same visit is created from.
	it.each([
		['mixed line endings', '# a\r\n\nb\n', '# a\r\n\r\nb\r\n'],
		['a byte order mark', '\uFEFF# a\n', '# a\n'],
	])('does not take %s for an edit', (_, disk, opened) => {
		const m = model(opened);
		const isDirty = dirtyCheck(m, opened, disk);
		m.type(`${opened}!`);
		m.undo();
		expect(isDirty()).toBe(false);
	});

	it('compares past the line endings when it opened on edits', () => {
		const m = model('edited\r\n');
		const isDirty = dirtyCheck(m, 'edited\r\n', 'disk\n');
		m.type('disk\r\n');
		expect(isDirty()).toBe(false);
	});
});
