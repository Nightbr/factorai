import { create } from 'zustand';
import { SHORTCUT_SPECS, type ShortcutAction } from '@lib/keymap';

type Runner = () => void;

interface ActionRunnerState {
	/** What each action does right now: the handler of whoever claimed it. An
	 *  absent action has no owner on screen, so there is nothing to run. */
	runners: Partial<Record<ShortcutAction, Runner>>;
	/** Claim `action`. Returns the release, which only removes this claim: a
	 *  later owner that took the action over keeps it. */
	register: (action: ShortcutAction, run: Runner) => () => void;
}

/**
 * Which of a `useShortcuts` call's claimed actions the palette may run (F32,
 * ADR-0087). Bound or not: an action with no chord is still one the palette can
 * run. Never a claim scoped to a `target` — that one means "while this has
 * focus", and once the palette is open nothing in it does — and nothing while
 * the claim is switched off. The digit row is a family of chords, not one
 * action, so it is never a palette row.
 */
export function paletteClaims(
	claimed: readonly string[],
	options: { enabled?: boolean; target?: unknown },
): ShortcutAction[] {
	if (options.enabled === false || options.target !== undefined) return [];
	return SHORTCUT_SPECS.filter((spec) => spec.digits !== true && claimed.includes(spec.action)).map(
		(spec) => spec.action,
	);
}

/**
 * The actions that can run, and how (F32, ADR-0087).
 *
 * `useShortcuts` fills it from the same handlers it binds to chords, so the
 * command palette runs exactly what the chord would, and an action whose owner
 * is not mounted (the session tab strip, the project's shell footer) is simply
 * not here. Handlers are not React state: they never render anything, and
 * only which actions are present does.
 */
export const useActionRunnerStore = create<ActionRunnerState>((set, get) => ({
	runners: {},
	register: (action, run) => {
		set((s) => ({ runners: { ...s.runners, [action]: run } }));
		return () => {
			if (get().runners[action] !== run) return;
			set((s) => {
				const runners = { ...s.runners };
				delete runners[action];
				return { runners };
			});
		};
	},
}));
