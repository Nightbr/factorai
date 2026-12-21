import type { BuildContext, CrashContext } from '@lib/crashReport';
import { useUpdaterStore } from '@store/updaterStore';

/**
 * Everything a report needs that is not the error: the build, its channel and
 * the webview.
 *
 * Beside `crashReport` rather than in it, because that file is pure and says so.
 * Nothing here goes through the Tauri bridge, which may be what broke.
 */
export function buildContext(): BuildContext {
	return {
		version: __APP_VERSION__,
		channel: useUpdaterStore.getState().channel,
		userAgent: navigator.userAgent,
	};
}

/** The same, with the error a boundary caught. */
export function crashContext(error: Error, componentStack: string | null): CrashContext {
	return { name: error.name, message: error.message, componentStack, ...buildContext() };
}
