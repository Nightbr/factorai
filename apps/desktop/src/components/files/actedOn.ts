import type { DirEntry } from '@factorai/types';
import { isWithin, outermost } from '@lib/paths';
import { usePanelStore } from '@store/panelStore';

/**
 * What an action on this row is about (F12): the whole selection when the row is
 * part of one, or the row. A folder stands for what is selected inside it.
 *
 * Never the checkout's own folder, `root`, and never anything outside it: an
 * action takes only what the tree shows.
 */
export function actedOn(entry: DirEntry, root: string | null): string[] {
	const { selectedPaths } = usePanelStore.getState();
	const picked = selectedPaths.has(entry.path) ? [...selectedPaths] : [entry.path];
	return outermost(picked.filter((path) => root !== null && path !== root && isWithin(path, root)));
}
