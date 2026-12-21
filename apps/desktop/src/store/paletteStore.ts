import { create } from 'zustand';

/**
 * Whether the command palette is open (F32, ADR-0081).
 *
 * A store rather than component state because three things open it — `Mod+K`,
 * the sidebar's Search trigger and the rail's search icon — and none of them
 * renders it. Not persisted: a palette left open across a launch is a palette
 * nobody asked for.
 */
interface PaletteState {
	open: boolean;
	/**
	 * What had focus when the palette opened, for Escape to hand it back to —
	 * the terminal's hidden textarea, usually.
	 *
	 * Recorded here, at the request, rather than by the dialog: Radix's dialog
	 * returns focus to its `Trigger`, and the palette has none, and by the time
	 * any effect of the dialog's runs, its field has already taken focus.
	 */
	returnFocus: HTMLElement | null;
	/** Which list the palette shows: the search, or the projects of "New
	 *  session in…" (F32). */
	step: PaletteStep;
	show: (step?: PaletteStep) => void;
	setStep: (step: PaletteStep) => void;
	setOpen: (open: boolean) => void;
}

type PaletteStep = 'root' | 'newSessionIn';

export const usePaletteStore = create<PaletteState>()((set) => ({
	open: false,
	returnFocus: null,
	step: 'root',
	show: (step = 'root') =>
		set((s) =>
			s.open
				? { step }
				: {
						open: true,
						step,
						returnFocus:
							document.activeElement instanceof HTMLElement ? document.activeElement : null,
					},
		),
	setStep: (step) => set({ step }),
	// The step is left as it is on close: the dialog is still mounted while it
	// animates out, and resetting here would mount the search behind it for a
	// frame. `show` sets the step on every open.
	setOpen: (open) => set({ open }),
}));
