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
	show: () => void;
	setOpen: (open: boolean) => void;
}

export const usePaletteStore = create<PaletteState>()((set) => ({
	open: false,
	returnFocus: null,
	show: () =>
		set((s) =>
			s.open
				? s
				: {
						open: true,
						returnFocus:
							document.activeElement instanceof HTMLElement ? document.activeElement : null,
					},
		),
	setOpen: (open) => set({ open }),
}));
