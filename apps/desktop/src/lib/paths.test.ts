import { describe, expect, it } from 'vitest';
import { isWithin, outermost, parentPath, rebasePath, relativeToRoot } from './paths';

describe('relativeToRoot', () => {
	it('strips the root and its separator, with no leading ./', () => {
		expect(relativeToRoot('/home/a/code/foo/src/main.ts', '/home/a/code/foo')).toBe('src/main.ts');
		expect(relativeToRoot('/home/a/code/foo/README.md', '/home/a/code/foo')).toBe('README.md');
	});

	it('calls the root itself .', () => {
		expect(relativeToRoot('/home/a/code/foo', '/home/a/code/foo')).toBe('.');
	});

	it('tolerates a trailing slash on the root', () => {
		expect(relativeToRoot('/home/a/code/foo/src', '/home/a/code/foo/')).toBe('src');
	});

	it('leaves a path outside the root absolute rather than piling up ../', () => {
		// A symlink target elsewhere on disk. Relative would only resolve from one
		// working directory; absolute is true from anywhere.
		expect(relativeToRoot('/etc/hosts', '/home/a/code/foo')).toBe('/etc/hosts');
	});

	it('does not treat a sibling with a shared prefix as inside', () => {
		expect(relativeToRoot('/home/a/code/foobar/x.ts', '/home/a/code/foo')).toBe(
			'/home/a/code/foobar/x.ts',
		);
	});

	it('returns the path unchanged with no root', () => {
		expect(relativeToRoot('/home/a/x.ts', '')).toBe('/home/a/x.ts');
	});
});

describe('isWithin', () => {
	it('holds for a file under the root', () => {
		expect(isWithin('/home/a/code/foo/src/main.ts', '/home/a/code/foo')).toBe(true);
	});

	it('holds for the root itself', () => {
		expect(isWithin('/home/a/code/foo', '/home/a/code/foo')).toBe(true);
	});

	it('rejects a sibling with a shared prefix', () => {
		expect(isWithin('/home/a/code/foobar/x.ts', '/home/a/code/foo')).toBe(false);
	});

	it('tolerates a trailing slash on the root', () => {
		expect(isWithin('/home/a/code/foo/src', '/home/a/code/foo/')).toBe(true);
	});
});

describe('Windows path boundaries', () => {
	it('compares paths case-insensitively and preserves the copied path', () => {
		const path = 'D:\\Dev\\Lib\\src\\Index.ts';
		expect(isWithin(path, 'd:/dev/lib/')).toBe(true);
		expect(relativeToRoot(path, 'D:\\Dev\\Lib')).toBe('src\\Index.ts');
		expect(relativeToRoot(path, 'D:\\')).toBe('Dev\\Lib\\src\\Index.ts');
		expect(isWithin(path, 'D:\\Dev\\Li')).toBe(false);
		expect(isWithin(path, 'C:\\Dev\\Lib')).toBe(false);
		expect(isWithin('/src/Lib', '/src/lib')).toBe(false);
	});
});

describe('parentPath', () => {
	it('drops the last name, and stops at a root', () => {
		expect(parentPath('/home/a/foo.ts')).toBe('/home/a');
		expect(parentPath('/home/a/dir/')).toBe('/home/a');
		expect(parentPath('/home')).toBe('/');
		expect(parentPath('C:\\code\\foo.ts')).toBe('C:\\code');
		expect(parentPath('C:\\code')).toBe('C:\\');
	});
});

describe('rebasePath', () => {
	it('moves the path itself and what is under it, and nothing beside it', () => {
		expect(rebasePath('/p/src', '/p/src', '/p/app')).toBe('/p/app');
		expect(rebasePath('/p/src/a.ts', '/p/src', '/p/app')).toBe('/p/app/a.ts');
		expect(rebasePath('/p/src-old/a.ts', '/p/src', '/p/app')).toBe('/p/src-old/a.ts');
	});

	it('keeps the separators of a Windows path', () => {
		expect(rebasePath('C:\\p\\src\\a.ts', 'C:\\p\\src', 'C:\\p\\app')).toBe('C:\\p\\app\\a.ts');
	});
});

describe('outermost', () => {
	it('drops what a folder in the list takes along, whatever the order', () => {
		expect(outermost(['/p/src/a.ts', '/p/src', '/p/src-old/b.ts', '/p/c.ts'])).toEqual([
			'/p/src',
			'/p/src-old/b.ts',
			'/p/c.ts',
		]);
	});
});
