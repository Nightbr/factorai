import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// PERF-04 in specs/10-performance.md. The published JS is a single minified
// line. Patch only the pinned bundle, in both the dev prebundle and release.
// Recheck the upstream selection and pause paths when upgrading xterm.
export function xtermPatch() {
	const require = createRequire(import.meta.url);
	const entry = require.resolve('@xterm/xterm');
	const version = require('@xterm/xterm/package.json').version;
	const code = readFileSync(entry, 'utf8');
	const selection = 'handleSelectionChanged(e,t,i){this._selectionState.start=e';
	const refresh = 'refresh(e,t){this._verifyIntegers(e,t),this._core.refresh(e,t)}';
	if (version !== '5.5.0' || [selection, refresh].some((s) => code.split(s).length !== 2)) {
		throw new Error('Review the xterm patch for PERF-04');
	}

	// RenderService receives selection refreshes on scroll even while paused.
	// Keep the first clear after a selection. Skipping it leaves stale highlights.
	const patched = code.replace(
		selection,
		`handleSelectionChanged(e,t,i){
		if (this._isPaused && !e && !t && !this._selectionState.start && !this._selectionState.end) return;
		this._selectionState.start=e`,
	);

	// A full public refresh from showOnly must beat the first visible frame.
	// Flush pending work as on intersection, drawing synchronously this once.
	// Internal writes still go through the normal paused refreshRows path.
	const source = patched.replace(
		refresh,
		`refresh(e,t){
		this._verifyIntegers(e,t);
		const service = this._core._renderService;
		if (service?._isPaused && service._needsFullRefresh && e === 0 && t === this.rows - 1) {
			service._pausedResizeTask.flush();
			service._needsFullRefresh = false;
			service._isNextRenderRedrawOnly = false;
			service._renderRows(e,t);
			return;
		}
		this._core.refresh(e,t);
	}`,
	);

	return {
		name: 'factorai-xterm-pool',
		enforce: 'pre' as const,
		load(id: string) {
			if (id === entry) return source;
		},
	};
}
