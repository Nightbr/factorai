// Platform UI follows the webview. A WSL window still runs in WebView2.
export function isMacOS(): boolean {
	if (typeof navigator === 'undefined') return false;
	return navigator.userAgent.includes('Mac OS X');
}

export function isWindows(): boolean {
	return typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows NT');
}

export type Platform = 'mac' | 'linux' | 'windows';

export function platform(): Platform {
	return isMacOS() ? 'mac' : isWindows() ? 'windows' : 'linux';
}

/// The menu label for `reveal_in_file_manager`, in the platform's own words:
/// a control named something other than the item a reader already knows from
/// their OS is one they have to read twice (specs/05-features.md F7).
export function revealLabel(): string {
	if (isWindows()) return 'Reveal in File Explorer';
	return isMacOS() ? 'Reveal in Finder' : 'Reveal in file manager';
}
