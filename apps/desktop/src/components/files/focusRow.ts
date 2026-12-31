/** Give focus to the tree row of `path`, if it is drawn. Found in the document
 *  because the tree is recursive, and nothing holds a list of its rows. */
export function focusRow(path: string): void {
	document.querySelector<HTMLElement>(`[data-tree-row="${CSS.escape(path)}"]`)?.focus();
}
