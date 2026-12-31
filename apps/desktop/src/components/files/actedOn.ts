import type { DirEntry } from '@factorai/types';
import { isWithin, outermost } from '@lib/paths';
import { usePanelStore } from '@store/panelStore';

/**
 * What an action on this row is about (F12): the whole selection when the row is
 * part of one, or the row. A folder stands for what is selected inside it.
 *
 * Never anything outside the checkout, `root`: an action takes only what the tree
 * shows. The checkout's own folder is left out, unless the action is one that
 * changes nothing in it and this is its row: selected along with others, it would
 * stand for everything while the menu names one file.
 */
export function actedOn(entry: DirEntry, root: string | null, withRoot = false): string[] {
	if (root === null) return [];
	const { selectedPaths } = usePanelStore.getState();
	const picked = selectedPaths.has(entry.path) ? [...selectedPaths] : [entry.path];
	return outermost(
		picked.filter(
			(path) => isWithin(path, root) && (path !== root || (withRoot && entry.path === root)),
		),
	);
}
