import { toastFailure } from '@lib/errorToast';
import { isWindowsPath } from '@lib/paths';
import { cmd, openExternally } from '@lib/tauri';

/**
 * Hand a file or a link to the desktop, and say so when it would not take it.
 *
 * The one to call from a control. `openExternally` rejects when there is no
 * application for the file or the shell scope refuses the URL, and a click that
 * did nothing visible is a click you repeat (specs/05-features.md § "Error UX").
 *
 * `failure` is for a control that calls it something else than opening.
 */
export function openOutside(target: string, failure?: string): void {
	const title =
		failure ??
		(target.startsWith('/') || isWindowsPath(target)
			? 'Could not open it in another app'
			: 'Could not open the link');
	openExternally(target).catch((err: unknown) => toastFailure(title, err));
}

/**
 * Show a file or a folder selected in the file manager (F7, ADR-0033), and say so when that
 * failed: the file was deleted while it was on screen, or the desktop has no
 * file manager at all. Neither looks different from a dead control.
 */
export function revealFile(path: string): void {
	cmd
		.revealInFileManager(path)
		.catch((err: unknown) => toastFailure('Could not reveal it in the file manager', err));
}
