import { IconButton } from '@factorai/ui';
import { Minus, Plus } from 'lucide-react';
import { DEFAULT_ZOOM, MAX_ZOOM, MIN_ZOOM, useZoomStore, zoomPercent } from '@store/zoomStore';

/**
 * Zoom controls in the file panel's footer (specs/05-features.md F15).
 *
 * They only set the level. `useWebviewZoom` applies it, from `AppShell`, because
 * this unmounts with the panel.
 */
export function ZoomControls() {
	const zoom = useZoomStore((s) => s.zoom);
	const zoomIn = useZoomStore((s) => s.zoomIn);
	const zoomOut = useZoomStore((s) => s.zoomOut);
	const resetZoom = useZoomStore((s) => s.resetZoom);

	return (
		<div className="flex items-center gap-0.5" data-testid="zoom-controls">
			<IconButton
				aria-label="Zoom out"
				title="Zoom out"
				disabled={zoom <= MIN_ZOOM}
				onClick={zoomOut}
			>
				<Minus />
			</IconButton>
			<button
				type="button"
				// Clicking the readout resets — the affordance every browser has, and
				// it saves a third button in a 256px footer.
				title={zoom === DEFAULT_ZOOM ? 'Zoom' : 'Reset zoom to 100%'}
				aria-label="Reset zoom"
				className="min-w-9 rounded px-1 text-center tabular-nums text-muted-foreground text-xs transition-colors hover:text-foreground"
				onClick={resetZoom}
			>
				{zoomPercent(zoom)}
			</button>
			<IconButton aria-label="Zoom in" title="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={zoomIn}>
				<Plus />
			</IconButton>
		</div>
	);
}
