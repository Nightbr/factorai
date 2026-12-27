import { recentCommandFailures } from '@lib/commandFailures';
import { type BuildContext, type CrashContext, pageShape, type Situation } from '@lib/crashReport';
import { stackOf } from '@lib/errors';
import { usePanelStore } from '@store/panelStore';
import { useSidebarStore } from '@store/sidebarStore';
import { useUpdaterStore } from '@store/updaterStore';
import { useZoomStore } from '@store/zoomStore';

/**
 * Everything a report needs that is not the error: the build, its channel, the
 * webview, and what the app was doing.
 *
 * Beside `crashReport` rather than in it, because that file is pure and says so.
 * Nothing here goes through the Tauri bridge, which may be what broke.
 */
export function buildContext(situation: Situation): BuildContext {
	return {
		version: __APP_VERSION__,
		channel: useUpdaterStore.getState().channel,
		userAgent: navigator.userAgent,
		situation,
	};
}

/**
 * What the app is doing now. Read when the error arrives and kept until the
 * report is copied, which may be an hour and three pages later.
 */
export function currentSituation(): Situation {
	const { hash } = window.location;
	const query = new URLSearchParams(hash.split('?')[1]);
	const panel = usePanelStore.getState();
	return {
		at: Date.now(),
		upMs: performance.now(),
		page: pageShape(hash),
		onScreen: [
			...(useSidebarStore.getState().collapsed ? ['collapsed sidebar'] : []),
			...(query.has('file') ? ['file viewer'] : []),
			...(panel.open ? [`file panel (${panel.tab})`] : []),
			...(query.has('settings') ? ['settings'] : []),
		],
		width: window.innerWidth,
		height: window.innerHeight,
		pixelRatio: window.devicePixelRatio,
		zoom: useZoomStore.getState().zoom,
		commandFailures: recentCommandFailures(),
	};
}

/** The same, with the error a boundary caught. */
export function crashContext(
	error: Error,
	componentStack: string | null,
	situation: Situation,
): CrashContext {
	return {
		name: error.name,
		message: error.message,
		stack: stackOf(error),
		componentStack,
		...buildContext(situation),
	};
}
