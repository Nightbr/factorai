import { type UseHotkeyDefinition, useHotkeys } from '@tanstack/react-hotkeys';
import { useEffect, useMemo, useRef } from 'react';
import {
	type Keymap,
	type ShortcutAction,
	SHORTCUT_SPECS,
	displayChord,
	mergeKeymap,
	tabDigitOf,
} from '@lib/keymap';
import { isMacOS } from '@lib/platform';
import { useActionRunnerStore } from '@store/actionRunnerStore';
import { usePrefsStore } from '@store/prefsStore';
import { useRecordingStore } from '@store/recordingStore';

/** The bindings in force: what the app ships, with the user's overrides
 *  applied (F28). Every call site reads this rather than a literal chord, which
 *  is what makes a rebind take effect everywhere at once. */
export function useKeymap(): Keymap {
	const overrides = usePrefsStore((s) => s.keymapOverrides);
	return useMemo(() => mergeKeymap(overrides), [overrides]);
}

/** What a call site does when its action fires. Absent means "not mine" — a
 *  handler map is a subset, so the shell and the tab strip can each claim the
 *  actions they own without knowing about the other's. */
type ShortcutHandlers = Partial<Record<ShortcutAction, (digit?: number) => void>>;

interface ShortcutOptions {
	/** Only fire while this element, or something inside it, has focus. How a
	 *  context-dependent binding is expressed — the library has no named scopes
	 *  (ADR-0046). */
	target?: React.RefObject<HTMLElement | null>;
	/** Registered but suppressed while false. The registration stays, so
	 *  toggling this does not churn the manager. */
	enabled?: boolean;
}

/**
 * Register the actions this component owns, at the bindings currently in force.
 *
 * **Unbound actions are simply not registered.** An action the user cleared has
 * no chord to register, and there is no sentinel standing in for one.
 *
 * `ignoreInputs` comes from the action's own `overTerminal`, so the rule that
 * protects typing to Claude is declared once, in the map, and read here and by
 * xterm's pass-through alike. `conflictBehavior: 'error'` is about a different
 * conflict than the user's: two call sites claiming one chord is a programming
 * mistake, and it should be loud rather than a console warning (ADR-0046).
 */
export function useShortcuts(handlers: ShortcutHandlers, options: ShortcutOptions = {}): void {
	const keymap = useKeymap();
	const mac = isMacOS();
	const { target, enabled } = options;
	// Nothing fires while the settings section is capturing a chord: the
	// recorder needs the raw keystroke, and `Mod+W` on its way into a row must
	// not close the tab behind the modal.
	const recording = useRecordingStore((s) => s.active);

	// The handlers object is a fresh literal at every call site on every render.
	// Rebuilding the definitions from it would re-register the lot each time, so
	// the callbacks go through a ref and the list is rebuilt only when the
	// bindings or the set of claimed actions actually change.
	const handlersRef = useRef(handlers);
	handlersRef.current = handlers;
	const claimed = Object.keys(handlers).sort().join(',');

	const definitions = useMemo<UseHotkeyDefinition[]>(() => {
		const owned = new Set(claimed.split(','));
		const defs: UseHotkeyDefinition[] = [];
		for (const spec of SHORTCUT_SPECS) {
			if (!owned.has(spec.action)) continue;
			// macOS takes Quit from the app menu, before the webview sees the key.
			if (spec.linuxOnly === true && mac) continue;
			// A digit row is matched by physical key below, not by the library.
			if (spec.digits === true) continue;
			const hotkey = keymap[spec.action];
			if (!hotkey) continue;
			defs.push({
				hotkey,
				callback: () => handlersRef.current[spec.action]?.(),
				options: { ignoreInputs: !spec.overTerminal },
			});
		}
		return defs;
	}, [claimed, keymap, mac]);

	useHotkeys(definitions, {
		conflictBehavior: 'error',
		...(target ? { target } : {}),
		enabled: enabled !== false && !recording,
	});

	// **The same handlers, for the command palette** (F32, ADR-0087). Bound or
	// not: an action with no chord is still one the palette can run. Not a
	// target-scoped claim — that one means "while this has focus", and once the
	// palette is open nothing in it does — and not while switched off.
	const register = useActionRunnerStore((s) => s.register);
	const runnable = enabled !== false && target === undefined;
	useEffect(() => {
		if (!runnable || claimed === '') return;
		const releases = claimed
			.split(',')
			.filter((action): action is ShortcutAction =>
				SHORTCUT_SPECS.some((spec) => spec.action === action && spec.digits !== true),
			)
			.map((action) => register(action, () => handlersRef.current[action]?.()));
		return () => {
			for (const release of releases) release();
		};
	}, [claimed, runnable, register]);

	// **Digit rows listen for themselves** (ADR-0074). The library matches by
	// character and falls back to the physical key only when the character is
	// not a letter, so on AZERTY — whose digit row types `é`, `è`, `ç`, `à` —
	// `Ctrl+2` would never fire. Matching on `KeyboardEvent.code` works on every
	// layout. Every digit row is over-terminal and global, so there is no
	// `ignoreInputs` or `target` to reproduce here.
	const digitAction = SHORTCUT_SPECS.find(
		(s) => s.digits === true && claimed.split(',').includes(s.action),
	)?.action;
	const digitHotkey = digitAction ? keymap[digitAction] : null;
	const live = enabled !== false && !recording && target === undefined;
	useEffect(() => {
		if (!digitAction || !digitHotkey || !live) return;
		const platform = mac ? 'mac' : 'linux';
		const onKeyDown = (event: KeyboardEvent) => {
			const digit = tabDigitOf(digitHotkey, event, platform);
			if (digit === null) return;
			event.preventDefault();
			event.stopPropagation();
			handlersRef.current[digitAction]?.(digit);
		};
		document.addEventListener('keydown', onKeyDown);
		return () => document.removeEventListener('keydown', onKeyDown);
	}, [digitAction, digitHotkey, live, mac]);
}

/**
 * A control's tooltip with its chord appended — "Settings (⌘,)".
 *
 * Reads the same map the binding does, so a rebind shows up on the button at
 * once. It is also how anybody finds out the key exists: nobody opens settings
 * to learn a shortcut is there. An unbound action gets the plain title back,
 * with no empty brackets.
 */
export function useChordTitle(title: string, action: ShortcutAction): string {
	const keymap = useKeymap();
	const mac = isMacOS();
	const hotkey = keymap[action];
	if (!hotkey) return title;
	return `${title} (${displayChord(action, hotkey, mac ? 'mac' : 'linux')})`;
}

/**
 * An action's chord as the platform writes it — "⌘K", "Ctrl+K" — or `null`
 * while it is unbound. For a control that shows its key beside its label
 * rather than in a tooltip, as the sidebar's Search does (F32).
 */
export function useChord(action: ShortcutAction): string | null {
	const keymap = useKeymap();
	const hotkey = keymap[action];
	if (!hotkey) return null;
	return displayChord(action, hotkey, isMacOS() ? 'mac' : 'linux');
}
