import type { DirEntry } from '@factorai/types';
import { expect, it } from 'vitest';
import { usePanelStore } from '@store/panelStore';
import { actedOn } from './actedOn';

const entry = (path: string) => ({ path }) as DirEntry;
const select = (...paths: string[]) => usePanelStore.setState({ selectedPaths: new Set(paths) });

it('is the row, or the selection it is part of', () => {
	select('/p/a.ts', '/p/src', '/p/src/b.ts');
	expect(actedOn(entry('/p/c.ts'), '/p')).toEqual(['/p/c.ts']);
	expect(actedOn(entry('/p/a.ts'), '/p')).toEqual(['/p/a.ts', '/p/src']);
});

it('is never the root, and never what another checkout has', () => {
	select('/p', '/other', '/other/x.ts', '/p-old/y.ts', '/p/a.ts');
	expect(actedOn(entry('/p/a.ts'), '/p')).toEqual(['/p/a.ts']);
	expect(actedOn(entry('/p'), '/p')).toEqual(['/p/a.ts']);
	select();
	expect(actedOn(entry('/p'), '/p')).toEqual([]);
	expect(actedOn(entry('/p'), '/p', true)).toEqual(['/p']);
	select('/p', '/p/a.ts');
	expect(actedOn(entry('/p'), '/p', true)).toEqual(['/p']);
	expect(actedOn(entry('/p/a.ts'), '/p', true)).toEqual(['/p/a.ts']);
});
