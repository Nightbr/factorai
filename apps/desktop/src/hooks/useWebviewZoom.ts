import { useEffect } from 'react';
import { isTauri, recordMockCall } from '@lib/tauri';
import { useZoomStore } from '@store/zoomStore';

/**
 * Apply the zoom level to the webview (specs/05-features.md F15).
 *
 * **Mounted once by `AppShell`, not by the controls.** The controls live in the
 * file panel's footer and the panel is closed by default, so a level applied
 * there would not come back on launch until someone opened the panel.
 *
 * The **webview**, not CSS: the embedded terminal draws to a canvas sized from
 * its container, so webview zoom reflows it properly (the container's
 * ResizeObserver refits and the new cols/rows reach the PTY), whereas a CSS
 * transform would scale a bitmap and blur the text.
 */
export function useWebviewZoom() {
	const zoom = useZoomStore((s) => s.zoom);

	// Lazy import: browser-only dev has no webview to zoom, and this keeps the
	// API out of that bundle path.
	useEffect(() => {
		if (!isTauri()) {
			recordMockCall('set_webview_zoom', { zoom });
			return;
		}
		void (async () => {
			const { getCurrentWebview } = await import('@tauri-apps/api/webview');
			await getCurrentWebview().setZoom(zoom);
		})();
	}, [zoom]);
}
