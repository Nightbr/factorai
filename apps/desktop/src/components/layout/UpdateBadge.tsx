import { RefreshCw } from 'lucide-react';
import { requestRestart } from '@components/layout/RestartConfirm';
import { updateLabel, useUpdater } from '@hooks/useUpdater';
import { distro } from '@lib/wsl';
import { isWindows } from '@lib/platform';
import { countsAsWorking, needsQuitConfirm } from '@lib/quitConfirm';
import { useTerminalStore } from '@store/terminalStore';

/**
 * The updater's surface in the file panel's footer (specs/05-features.md F14).
 *
 * At rest it is a quiet "Check for updates" — a label that happens to be
 * clickable, so the updater is observable rather than a thing that silently
 * might be working. Checking and downloading stay understated; only a staged
 * version earns the accent.
 *
 * **It owns nothing.** The phase, the poll and the one-install-per-run guard
 * live in `updaterStore` (ADR-0050), and the restart confirmation is
 * `RestartConfirm`, shared with the About section's copy of this control (F29).
 * This component unmounts with the panel, so a check it started itself would
 * run again, with a fresh guard, every time the panel opened.
 */
export function UpdateBadge() {
	const { state, checkNow } = useUpdater();
	// Two primitive selectors rather than one derived object: each is a number,
	// so neither re-renders the footer on an unrelated store write.
	const live = useTerminalStore((s) => Object.keys(s.bySession).length);
	const working = useTerminalStore(
		(s) => Object.values(s.bySession).filter((t) => countsAsWorking(t.status)).length,
	);

	if (distro) return null;
	if (state.phase !== 'ready') {
		return (
			<button
				type="button"
				data-testid="update-check"
				className="truncate text-muted-foreground/60 text-xs transition-colors hover:text-foreground disabled:hover:text-muted-foreground/60"
				disabled={state.phase === 'checking' || state.phase === 'downloading'}
				title="Check for updates now"
				onClick={checkNow}
			>
				{updateLabel(state.phase)}
			</button>
		);
	}

	/**
	 * **The label is `Update ready`; the version is in the tooltip**, where it
	 * cannot set a min-content width the footer has no room for, and where a
	 * channel suffix (`v0.10.0-alpha.2`) costs nothing (F14). It fits beside
	 * `ZoomControls` at the panel's 256px floor. `inline-flex` + `max-w-full` +
	 * `truncate` are for a font wide enough that it does not: the badge shortens
	 * instead of running under its neighbour.
	 */
	return (
		<button
			type="button"
			data-testid="update-badge"
			title={
				isWindows()
					? `Version ${state.version} is ready — click to install and restart`
					: `Version ${state.version} is installed and starts on the next launch — click to restart`
			}
			onClick={() => requestRestart(needsQuitConfirm({ live, working }))}
			className="inline-flex h-6 max-w-full items-center gap-1.5 rounded border border-primary/40 bg-primary/10 px-2 text-primary text-xs transition-colors hover:bg-primary/20"
		>
			<RefreshCw className="size-3 shrink-0" />
			<span className="truncate font-medium">Update ready</span>
		</button>
	);
}
