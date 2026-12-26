import { SurfaceBoundary } from '@components/layout/SurfaceBoundary';
import { UpdateBadge } from '@components/layout/UpdateBadge';
import { ZoomControls } from '@components/layout/ZoomControls';
import { useIndexerStore } from '@store/indexerStore';

/**
 * The strip along the bottom of the file panel: indexing or the updater, and
 * the zoom controls (specs/05-features.md F12, F14, F15).
 *
 * It goes with the panel. Closed, an update is still in Settings, About (F29),
 * and the zoom level still applies (`useWebviewZoom`).
 *
 * **A fixed height, not `py-*`.** The updater's badge is 24px tall and
 * everything else in this row is 18px or less, so a footer that hugged its
 * content grew by 6px the moment an update staged itself — the whole column
 * shifting under you to announce something the badge was already announcing.
 * `h-9` is the panel header's height, and the shell footer's it sits level with
 * (`DESIGN.md` § "Chrome heights are explicit").
 */
export function PanelFooter() {
	return (
		<footer
			data-testid="panel-footer"
			className="flex h-9 shrink-0 items-center gap-2 border-t border-border pr-1.5 pl-3 text-muted-foreground text-xs"
		>
			{/* The strip is the shell's and its contents are the boundary's, so a crash
			    in either control costs 36px and not the window (F17, ADR-0093). */}
			<SurfaceBoundary name="The panel footer" compact className="mt-0">
				<FooterContents />
			</SurfaceBoundary>
		</footer>
	);
}

function FooterContents() {
	const progress = useIndexerStore((s) => s.progress);
	return (
		<>
			{/* Indexing is transient and worth saying; "Idle" was a label for the
			    absence of news. In its place, the updater — the one background
			    thing whose state you might actually want to poke. */}
			<span className="min-w-0 flex-1 truncate">
				{progress && progress.phase !== 'idle' ? (
					`Indexing… ${progress.processed}/${progress.total}`
				) : (
					<UpdateBadge />
				)}
			</span>
			<ZoomControls />
		</>
	);
}
