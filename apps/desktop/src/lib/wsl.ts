import { isWindows } from '@lib/platform';

/** The shell sets these before imports so persisted tabs hydrate from the
 *  selected distribution, even on the first frame (ADR-0087). */
declare global {
	interface Window {
		__FACTORAI_DISTRO__?: string;
		__FACTORAI_PROJECT__?: string | null;
	}
}

export const distro = typeof window === 'undefined' ? null : (window.__FACTORAI_DISTRO__ ?? null);

/** A WSL window uses Windows shortcuts but runs Linux executables (ADR-0087). */
export const windowsHost = isWindows() && !distro;

export function binaryPathExample(binary: string): string {
	return windowsHost ? `C:\\Tools\\${binary}.exe` : `/path/to/${binary}`;
}

export function storageKey(key: string): string {
	return distro ? `${key}.wsl.${distro.toLowerCase()}` : key;
}

export interface WslFolder {
	distro: string;
	path: string;
}

/** File Explorer accepts both names. A picker can return a verbatim UNC path. */
export function wslFolder(picked: string): WslFolder | null {
	const match = /^\\\\(?:\?\\UNC\\)?wsl(?:\.localhost|\$)\\([^\\]+)(\\.*)?$/i.exec(
		picked.replaceAll('/', '\\'),
	);
	if (!match) return null;
	return { distro: match[1], path: (match[2] ?? '\\').replaceAll('\\', '/') };
}

export function desktopPath(path: string): string {
	if (!distro || !path.startsWith('/')) return path;
	return `\\\\wsl.localhost\\${distro}${path.replaceAll('/', '\\')}`;
}

/** The Windows dialog is used in both windows. Keep config paths and project
 *  folders on the selected host, with one exception for a cross-host add (F1). */
export function hostFolder(picked: string, project: false): string;
export function hostFolder(picked: string, project: true): string | WslFolder;
export function hostFolder(picked: string, project: boolean): string | WslFolder {
	const folder = wslFolder(picked);
	if (distro) {
		if (folder?.distro.toLowerCase() !== distro.toLowerCase()) {
			throw new Error(`Choose a folder in ${desktopPath('/')} for this workspace.`);
		}
		return folder.path;
	}
	if (!folder) return picked;
	if (project) return folder;
	throw new Error(`Open the ${folder.distro} workspace to use this profile folder.`);
}
