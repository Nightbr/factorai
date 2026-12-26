import { describe, expect, it } from 'vitest';
import { diffSpans } from './diffSpans';

const classes = (source: string) => diffSpans(source).map((span) => span.className);

describe('diffSpans', () => {
	it('gives the source back unchanged, tabs and last newline included', () => {
		for (const source of ['', '\n', '-\told\n+\tnew\n\n context', 'a\r\n+b\r\n'])
			expect(
				diffSpans(source)
					.map((span) => span.text)
					.join(''),
			).toBe(source);
	});

	it('mutes headers and takes the git hues for changed lines', () => {
		expect(classes('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same\n')).toEqual([
			'text-muted-foreground',
			'text-muted-foreground',
			'text-muted-foreground',
			'text-git-deleted',
			'text-git-added',
			'text-secondary-foreground',
		]);
	});

	it('reads a removed SQL comment as removed, not as a file header', () => {
		expect(classes('--- drop the column\n+select 1;')).toEqual([
			'text-git-deleted',
			'text-git-added',
		]);
	});

	it('reads the patch format of apply_patch', () => {
		expect(classes('*** Begin Patch\n*** Update File: a.ts\n-old\n+new\n*** End Patch')).toEqual([
			'text-muted-foreground',
			'text-muted-foreground',
			'text-git-deleted',
			'text-git-added',
			'text-muted-foreground',
		]);
	});
});
