import { Button, cn, Popover, PopoverContent, PopoverTrigger } from '@factorai/ui';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import { requestRestart } from '@components/layout/RestartConfirm';
import { UpdateList } from '@components/layout/UpdateList';
import { reviewAgentUpdates, useAgentUpdates } from '@hooks/useAgentUpdates';
import { updateLabel, useUpdater } from '@hooks/useUpdater';
import { distro } from '@lib/wsl';
import { isWindows } from '@lib/platform';
import { countsAsWorking, needsQuitConfirm } from '@lib/quitConfirm';
import { useTerminalStore } from '@store/terminalStore';

const QUIET =
	'truncate text-muted-foreground/60 text-xs transition-colors hover:text-foreground disabled:hover:text-muted-foreground/60';
const READY =
	'inline-flex h-6 max-w-full items-center gap-1.5 rounded border border-primary/40 bg-primary/10 px-2 text-primary text-xs transition-colors hover:bg-primary/20';

/**
 * The updater's surface in the file panel's footer (specs/05-features.md F14).
 *
 * At rest it is a quiet "Check for updates" — a label that happens to be
 * clickable, so the updater is observable rather than a thing that silently
 * might be working. Checking and downloading stay understated; only a staged
 * version earns the accent.
 *
 * An agent with a newer release turns it into the button of a list (F30). A
 * newer agent alone is said in the quiet tone: nothing waits on it.
 *
 * **It owns nothing.** The phase, the poll and the one-install-per-run guard
 * live in `updaterStore` (ADR-0050), and the restart confirmation is
 * `RestartConfirm`, shared with the About section's copy of this control (F29).
 * This component unmounts with the panel, so a check it started itself would
 * run again, with a fresh guard, every time the panel opened.
 */
export function UpdateBadge() {
	const { state, checkNow } = useUpdater();
	const updates = useAgentUpdates();
	const client = useQueryClient();
	const [open, setOpen] = useState(false);
	// Closed to go somewhere else, which takes focus itself: a dialog, or the settings.
	const left = useRef(false);
	// Two primitive selectors rather than one derived object: each is a number,
	// so neither re-renders the footer on an unrelated store write.
	const live = useTerminalStore((s) => Object.keys(s.bySession).length);
	const working = useTerminalStore(
		(s) => Object.values(s.bySession).filter((t) => countsAsWorking(t.status)).length,
	);

	// factorai's own update is the Windows window's. Here only a newer agent has
	// something to say (F14).
	if (distro && updates.length === 0 && !open) return null;

	const restart = () => requestRestart(needsQuitConfirm({ live, working }));

	// An open list stays when its last row goes, and is closed by whoever opened it.
	// Taken away open, it would come back open with the next update.
	if (updates.length > 0 || open) {
		const ready = state.phase === 'ready';
		const versions = updates.map(({ name, from, to }) => `${name} ${from} → ${to}`);
		if (ready) versions.unshift(`factorai ${state.version}`);
		return (
			<Popover
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					if (next) void reviewAgentUpdates(client, updates);
				}}
			>
				<PopoverTrigger asChild>
					<Button
						variant="quiet"
						data-testid="update-list-trigger"
						title={versions.join(' · ') || undefined}
						className={cn(
							'h-auto justify-start p-0 font-normal',
							// No ring, as on the usage button: closing the list gives this one focus
							// back, and a box in the strip would stay (DESIGN.md, Usage).
							'focus-visible:ring-0 focus-visible:ring-offset-0',
							ready
								? [READY, 'focus-visible:bg-primary/20']
								: [QUIET, 'focus-visible:text-foreground'],
						)}
					>
						{ready && <RefreshCw className="size-3 shrink-0" />}
						<span className={ready ? 'truncate font-medium' : 'truncate'}>
							{ready
								? 'Update ready'
								: updates.length > 0 || distro
									? 'Agent update'
									: updateLabel('idle')}
						</span>
					</Button>
				</PopoverTrigger>
				<PopoverContent
					side="top"
					aria-label="Updates"
					className="w-80"
					onCloseAutoFocus={(e) => {
						if (left.current) e.preventDefault();
						left.current = false;
					}}
				>
					<UpdateList
						updates={updates}
						onRestart={restart}
						onLeave={() => {
							left.current = true;
							setOpen(false);
						}}
					/>
				</PopoverContent>
			</Popover>
		);
	}
	if (state.phase !== 'ready') {
		return (
			<button
				type="button"
				data-testid="update-check"
				className={QUIET}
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
			onClick={restart}
			className={READY}
		>
			<RefreshCw className="size-3 shrink-0" />
			<span className="truncate font-medium">Update ready</span>
		</button>
	);
}
