import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { checkAgentUpdates } from '@hooks/useAgentUpdates';
import { formatError } from '@lib/errors';
import { toastFailure } from '@lib/errorToast';
import {
	cmd,
	isTauri,
	mockFoundUpdate,
	mockStagedUpdate,
	mockUpdateFailure,
	recordMockCall,
} from '@lib/tauri';
import { stageUpdate } from '@lib/updateInstall';
import { distro } from '@lib/wsl';
import { type UpdatePhase, useUpdaterStore } from '@store/updaterStore';

/** How often to look for a new release while the app is open.
 *
 *  factorai is meant to sit open for days beside running agents, so a
 *  launch-only check would rarely fire. One request for a static JSON. */
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** How long "Up to date" lingers before the control goes quiet again. */
const UP_TO_DATE_MS = 4000;

// The pending plugin resource outlives the badge that displays it (ADR-0050).
let applyUpdate: (() => Promise<void>) | null = null;

/**
 * Auto-update against the GitHub release manifest (specs/05-features.md F14).
 *
 * Checking and staging are quiet. On Windows the installer waits for the
 * restart guard (ADR-0098). Nothing is ever restarted for you — an agent may
 * be mid-run in the terminal below, and losing that to a version bump would be
 * a far worse bug than being one release behind.
 *
 * **The state lives in `updaterStore` and the behaviour lives here**
 * (ADR-0050). This module owns the timer, the plugin imports and the
 * one-install-per-run guard; `useUpdaterRuntime` is mounted exactly once, by
 * `AppShell`. Everything else — the badge in the file panel's footer, the About
 * section — subscribes through `useUpdater` and starts nothing by rendering.
 *
 * Everything is imported lazily so the browser-only dev loop (and Playwright)
 * never loads the plugin: outside Tauri this reports `idle` and consults the
 * fixture instead.
 */
async function check(manual = false): Promise<void> {
	const { installed, setInstalled, setState, setChannel } = useUpdaterStore.getState();
	if (distro || installed) return;
	if (manual) setState({ phase: 'checking' });
	if (!isTauri()) {
		// Browser-only dev and the Playwright lane: the plugin isn't there to
		// talk to, so the badge is driven from the fixture instead.
		const failure = mockUpdateFailure();
		if (failure) {
			reportFailure(failure.message, manual, failure.version ?? null);
			return;
		}
		const found = mockFoundUpdate();
		if (found && manual) {
			await new Promise((r) => setTimeout(r, found.checkMs ?? 600));
			setState({ phase: 'downloading', version: found.version });
			await new Promise((r) => setTimeout(r, found.downloadMs ?? 1500));
			setInstalled(true);
			setState({ phase: 'ready', version: found.version });
			return;
		}
		const staged = mockStagedUpdate();
		if (staged) {
			setInstalled(true);
			setState({ phase: 'ready', version: staged });
		} else if (manual) {
			setState({ phase: 'upToDate' });
		}
		return;
	}
	// Inside a real webview — but never in a dev build. `pnpm dev` runs an
	// unpackaged binary whose version (the next stable's, in tauri.conf) sorts
	// below that stable's own alphas, so the updater finds an "update" on each launch, downloads
	// ~80MB, and offers to restart the developer into a release build of the
	// code they are editing. Checked *after* the browser-only branch above:
	// the Playwright lane is also a dev build, and its fixture-driven badge
	// must keep working.
	if (import.meta.env.DEV) {
		// Or a check by hand, which the list of agent updates offers in a dev build
		// too, would say `Checking…` for good.
		if (manual) setState({ phase: 'idle' });
		return;
	}
	/** Whether the failure below was the lookup or the install — see the toast. */
	let found: string | null = null;
	try {
		// The check is Rust's, because only Rust can point the updater at the
		// channel's endpoint; what comes back is the plugin's own resource, so
		// the download and install below are the plugin's as before (ADR-0064).
		const { Update } = await import('@tauri-apps/plugin-updater');
		const answer = await cmd.checkUpdate();
		setChannel(answer.channel);
		if (!answer.update) {
			if (manual) setState({ phase: 'upToDate' });
			return;
		}
		const update = new Update(answer.update);
		found = update.version;

		setInstalled(true);
		setState({ phase: 'downloading', version: update.version });
		applyUpdate = await stageUpdate(update, answer.installOnRestart);
		setState({ phase: 'ready', version: update.version });
	} catch (e) {
		// An update that can't be fetched is not worth a modal: the app works,
		// it's just not the newest. Logged for diagnosis, toasted only when
		// someone is waiting on it (see `reportFailure`).
		console.error('update check failed', e);
		// `formatError`, not `String(e)`: the check rejects with an `AppError`,
		// which is a plain object and would read `[object Object]`.
		reportFailure(formatError(e), manual, found);
	}
}

/** The one way a failed check or install is reported, from either branch. */
function reportFailure(message: string, manual: boolean, found: string | null): void {
	const { setInstalled, setState } = useUpdaterStore.getState();
	setInstalled(false);
	setState({ phase: 'error', message });
	// **Said out loud when someone is waiting on it** (F14, ADR-0065): a
	// check you asked for, or an update that was found and then could not be
	// installed. A background lookup that fails — offline, a GitHub blip —
	// stays quiet and retries on the next poll, because a toast every six
	// hours while on a train is noise. The alpha pointer that 404'd every
	// download on 2026-09-25 was the second kind and said nothing at all.
	if (manual || found) {
		toastFailure(found ? `Could not install ${found}` : 'Could not check for updates', message);
	}
}

/** Check for factorai's own update now rather than waiting for the poll. */
function checkApp(): void {
	void check(true);
}

/**
 * Relaunch into the staged version.
 *
 * **Never call this without `needsQuitConfirm` first** — `relaunch()` tears the
 * process down and takes every live PTY with it, and it never fires
 * `CloseRequested`, so the quit guard does not see it (ADR-0005, ADR-0020).
 * `RestartConfirm` is the component that owns that question for both doors.
 */
export function restart(): void {
	if (!isTauri()) {
		recordMockCall('relaunch');
		return;
	}
	const apply = applyUpdate;
	if (!apply) return;
	applyUpdate = null;
	void apply().catch((error: unknown) => {
		// A second host window can veto the update. Keep the download ready.
		applyUpdate = apply;
		useUpdaterStore.getState().setConfirming(false);
		toastFailure('Could not restart to update', error);
	});
}

/**
 * The updater itself: the launch check, the six-hour poll and the "Up to date"
 * fade. The agents' versions are asked for on the same clock (F30, ADR-0128), in a
 * WSL window as well, where factorai's own is not.
 * **Mounted once, by `AppShell`** — mounting a second one would double the
 * poll, which is the bug ADR-0050 exists to end.
 */
export function useUpdaterRuntime(): void {
	const phase = useUpdaterStore((s) => s.state.phase);
	const client = useQueryClient();

	useEffect(() => {
		const checkAll = () => {
			void check();
			void checkAgentUpdates(client);
		};
		checkAll();
		const timer = setInterval(checkAll, UPDATE_CHECK_INTERVAL_MS);
		return () => clearInterval(timer);
	}, [client]);

	// "Up to date" is an acknowledgement, not a state worth keeping: let it fade
	// so the control settles back to its quiet label.
	useEffect(() => {
		if (phase !== 'upToDate') return;
		const timer = setTimeout(
			() => useUpdaterStore.getState().setState({ phase: 'idle' }),
			UP_TO_DATE_MS,
		);
		return () => clearTimeout(timer);
	}, [phase]);
}

/**
 * The quiet label for every phase but `ready`, which is a badge rather than a
 * label. Shared by the footer badge and the About row so the two cannot word
 * the same state differently (F29).
 */
export function updateLabel(phase: UpdatePhase['phase']): string {
	switch (phase) {
		case 'checking':
			return 'Checking…';
		case 'upToDate':
			return 'Up to date';
		case 'downloading':
			return 'Downloading update…';
		// `error` deliberately falls through to the idle label: a failed check
		// means the app is simply not the newest, which is not worth a red line
		// in the footer forever.
		default:
			return 'Check for updates';
	}
}

/** What a surface showing the updater needs: the phase, and the two things a
 *  human can do about it. Subscribing costs nothing and starts nothing. */
export function useUpdater(): {
	state: UpdatePhase;
	/** Check for every update, factorai's and the agents'. Surfaced in the footer and
	 *  in About so the updater is observable at all — otherwise its only visible
	 *  state is the badge that appears hours later. */
	checkNow: () => void;
	/** Only factorai's, for a change of its channel. */
	checkApp: () => void;
	restart: () => void;
} {
	const state = useUpdaterStore((s) => s.state);
	const client = useQueryClient();
	const checkNow = useCallback(() => {
		checkApp();
		void checkAgentUpdates(client);
	}, [client]);
	return { state, checkNow, checkApp, restart };
}
