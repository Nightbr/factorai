import type { Microphone, SpeechModelId } from '@factorai/types';
import type { ChatWidth } from '@lib/chatWidth';
import type { KeymapOverrides } from '@lib/keymap';
import type { NotificationKindOverrides } from '@lib/notifications';
import type { ThemePref } from '@lib/theme';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { legacyDiffInline } from '@store/diffInlineHandover';
import { deferredLocalStorage } from '@lib/persistStorage';

/**
 * User preferences the **renderer alone** reads (F11, ADR-0013).
 *
 * Three stores, split by who reads a value and how fast it is needed:
 * layout state (`panelStore`, `sidebarStore`, `zoomStore`) is dragged rather
 * than set, anything **Rust** must read goes in the SQLite `settings` table,
 * and everything left is here.
 *
 * **localStorage, synchronously.** An async store would hydrate a tick after
 * first paint, so every preference would show its default for a frame — which
 * for a switch is a lie on screen and for a width is a visible jump. That is
 * the whole reason `tauri-plugin-store` was removed rather than finally used.
 *
 * **This is not a merger of the other three.** Nobody sets a panel width in a
 * settings page, and keeping them apart means a future "reset settings" does
 * not also reset your window layout.
 */
interface PrefsState {
	/** Diff viewer: inline (unified) rather than side-by-side (F13).
	 *
	 *  Lived in `panelStore` until F11, for want of anywhere better. It arrives
	 *  here through a one-time read-across (`diffInlineHandover`), because a
	 *  preference that silently resets is worse than one that never moved. */
	diffInline: boolean;
	/** Ask before closing a live session with the `X` — the tab's and the
	 *  session header's, which are one gesture (F10, F16).
	 *
	 *  **On by default**, and only ever consulted while Claude is working:
	 *  `needsCloseConfirm` owns that half. Turning it off is the human setting
	 *  the rules agents run under (`00-overview.md` § "The operating model"),
	 *  not the app deciding an irreversible act isn't worth an ask. */
	confirmCloseSession: boolean;
	/** Ask before closing a live session by **middle-clicking** its tab.
	 *
	 *  A second switch rather than a row of the one above, because middle-click
	 *  has no aim to it: somebody who finds the question tedious on a deliberate
	 *  `×` may still want it on a stray wheel-click. No master switch — that
	 *  would produce a matrix with a dead cell and a UI that greys rows out to
	 *  explain itself. */
	confirmCloseMiddleClick: boolean;
	/** Start a markdown document's frontmatter panel open rather than collapsed
	 *  (F7).
	 *
	 *  **On by default**, for the same reason `restoreTabs` is: the fields were
	 *  already on screen before there was a panel to put them in — badly, as one
	 *  run-together paragraph — so a switch arriving after the behaviour must not
	 *  quietly take information away. It sets the state each document *opens* in;
	 *  the panel's own chevron is a peek and is deliberately not written back. */
	frontmatterOpen: boolean;
	/** Initial view for each agent tab. A tab's own switch is local (F3, F11). */
	defaultSessionView: 'terminal' | 'chat';
	/** Reopen the session tabs you had on launch (F16).
	 *
	 *  **On by default, and that default is settled by history rather than
	 *  taste**: restore shipped unconditionally because this surface did not
	 *  exist yet, so the switch arrives after the behaviour and must not
	 *  silently change what people already have. */
	restoreTabs: boolean;
	/** Show times on a 24-hour clock rather than with AM/PM.
	 *
	 *  **A display rule, not a locale.** The browser's own locale decides how
	 *  `toLocaleString` and a native `<input type="time">` render, and those two
	 *  disagreed with the app's own 24-hour text — a routine's editor could show
	 *  `09:00 AM` in the field and `Next: today 9:00` under it. So the app states
	 *  the rule once and every surface that prints a clock reads it, including
	 *  the routine editor's time field, which is why that field is ours rather
	 *  than the native control (F22). */
	clock24: boolean;
	/** Light, dark, or whatever the OS appearance is (roadmap item 32 (#28)).
	 *
	 *  **`system` by default.** The dark theme is the product's identity
	 *  (`DESIGN.md`), but somebody who runs their desktop light has said what
	 *  they want to look at, and the light palette is a translation of the dark
	 *  one rather than a lesser copy of it. `lib/theme.ts` resolves and applies
	 *  it. */
	theme: ThemePref;
	/** Whether Chat keeps a centred reading column or takes the session pane's
	 *  whole width (F3, F11).
	 *
	 *  **`boxed` by default**, which is what Chat did before the choice existed:
	 *  the setting arrives after the behaviour, so it must not move anybody's
	 *  conversation until they ask. App-wide rather than per session — it is a
	 *  taste about reading, not a fact about one conversation. */
	chatWidth: ChatWidth;
	/** The keyboard bindings the user has changed, and **only** those (F28).
	 *
	 *  The whole table is not stored: what is saved is the difference from the
	 *  shipped map, so a default we change in a later release still reaches
	 *  somebody who pressed Save once. A key present with a `null` value means
	 *  deliberately unbound, which is a different state from absent. See
	 *  `lib/keymap.ts` for the merge. */
	keymapOverrides: KeymapOverrides;
	/** Send desktop notifications at all (F31, ADR-0079). The master switch
	 *  over every kind in `NOTIFICATION_KINDS`.
	 *
	 *  **On by default**: the feature is for the moment you are in another
	 *  window, which is also the moment you are least likely to go looking for
	 *  a switch. Here rather than in SQLite because the renderer sends them and
	 *  nothing in Rust reads this (ADR-0013). */
	notifyEnabled: boolean;
	/** The notification kinds switched away from their default, and **only**
	 *  those (F31).
	 *
	 *  The shape `keymapOverrides` has, for the reason it has it: a kind added
	 *  in a later release needs no key here, and starts at its own default for
	 *  somebody who pressed Save long before it existed. See
	 *  `lib/notifications.ts` for the table and the merge. */
	notifyKinds: NotificationKindOverrides;
	/** Show pull requests on sessions (F33): the panel's PR tab, and later the
	 *  chips. **On by default**: with `gh` missing or signed out nothing is
	 *  queried anyway, and the tab explains why. Renderer-only, since only the
	 *  renderer decides whether to ask (ADR-0013). */
	showPullRequests: boolean;
	/** Show how much of each agent's plan is used, at the foot of the sidebar
	 *  (F36). **On by default.** Off, no CLI is started to ask. */
	showUsage: boolean;
	/** What the sidebar's footer shows for each agent (F36): the figure, or a
	 *  ring that fills around its mark. */
	usageDisplay: 'percentage' | 'circle';
	/** Offer dictation in Chat (F35): the microphone button and its shortcut.
	 *  **On by default**: nothing listens, and nothing is downloaded, before the
	 *  human asks. Rust is handed the three below with each dictation. */
	dictationEnabled: boolean;
	dictationModel: SpeechModelId;
	/** The language spoken, as Whisper codes it. Null lets the model tell. */
	dictationLanguage: string | null;
	/** Null for the system's default. With its name, so that Settings can still
	 *  say which one it was while it is unplugged. */
	dictationMicrophone: Microphone | null;

	/** The diff footer's own toggle (F13), which sets the same value the Editor
	 *  section defaults: flipping it there is a choice about how you read diffs,
	 *  and it would be strange for the two to disagree about what "default"
	 *  means. The modal reads saved preferences when it opens, so a toggle made
	 *  behind it is picked up next time rather than fighting an open draft. */
	setDiffInline: (inline: boolean) => void;
	/** Replace every preference at once — what the settings modal's Save does.
	 *  One call rather than a setter per field, so a Save is one store write and
	 *  therefore one localStorage write, and a half-applied save cannot exist. */
	applyPrefs: (next: Prefs) => void;
}

/** The values, without the action. What Save hands in and what the draft
 *  diffing in `lib/settingsDraft.ts` compares. */
export type Prefs = Omit<PrefsState, 'applyPrefs' | 'setDiffInline'>;

/** The shipped defaults. Not exported: every reader wants the *current*
 *  preferences, and a second door onto the defaults is how a surface ends up
 *  showing one while the store holds the other. */
const DEFAULT_PREFS: Prefs = {
	diffInline: false,
	confirmCloseSession: true,
	confirmCloseMiddleClick: true,
	frontmatterOpen: true,
	defaultSessionView: 'terminal',
	restoreTabs: true,
	// 24-hour by default: this app is a developer tool, and every timestamp it
	// already prints beside a clock — a commit, a log line — is unambiguous.
	clock24: true,
	theme: 'system',
	chatWidth: 'boxed',
	// Nothing overridden: the shipped map is `SHORTCUT_SPECS`, and an empty
	// object here is what makes "reset all" a deletion rather than a copy of a
	// table that would go stale.
	keymapOverrides: {},
	notifyEnabled: true,
	// Nothing overridden: each kind's default is its row in `NOTIFICATION_KINDS`.
	notifyKinds: {},
	showPullRequests: true,
	showUsage: true,
	usageDisplay: 'percentage',
	dictationEnabled: true,
	dictationModel: 'parakeet',
	dictationLanguage: null,
	dictationMicrophone: null,
};

export const usePrefsStore = create<PrefsState>()(
	persist(
		(set) => ({
			...DEFAULT_PREFS,
			// The handover, read before anything writes: see `diffInlineHandover`.
			// `persist` overwrites this with the stored value once there is one, so
			// it only decides the very first launch after the move.
			diffInline: legacyDiffInline() ?? DEFAULT_PREFS.diffInline,
			setDiffInline: (diffInline) => set({ diffInline }),
			applyPrefs: (next) => set({ ...next }),
		}),
		{
			name: 'factorai.prefs',
			// Deferred rather than written on every `set` (PERF-12) — see
			// `lib/persistStorage`.
			storage: deferredLocalStorage(),
			version: 1,
			// Named `Prefs` rather than spelled out, so a preference added to the
			// interface and not to storage is a type error rather than a value that
			// quietly stops persisting.
			partialize: (s): Prefs => ({
				diffInline: s.diffInline,
				confirmCloseSession: s.confirmCloseSession,
				confirmCloseMiddleClick: s.confirmCloseMiddleClick,
				frontmatterOpen: s.frontmatterOpen,
				defaultSessionView: s.defaultSessionView,
				restoreTabs: s.restoreTabs,
				clock24: s.clock24,
				theme: s.theme,
				chatWidth: s.chatWidth,
				keymapOverrides: s.keymapOverrides,
				notifyEnabled: s.notifyEnabled,
				notifyKinds: s.notifyKinds,
				showPullRequests: s.showPullRequests,
				showUsage: s.showUsage,
				usageDisplay: s.usageDisplay,
				dictationEnabled: s.dictationEnabled,
				dictationModel: s.dictationModel,
				dictationLanguage: s.dictationLanguage,
				dictationMicrophone: s.dictationMicrophone,
			}),
		},
	),
);

/** The saved preferences as a plain object — what the settings modal opens its
 *  draft from, and what `settingsDraft` diffs against. */
export function currentPrefs(): Prefs {
	const s = usePrefsStore.getState();
	return {
		diffInline: s.diffInline,
		confirmCloseSession: s.confirmCloseSession,
		confirmCloseMiddleClick: s.confirmCloseMiddleClick,
		frontmatterOpen: s.frontmatterOpen,
		defaultSessionView: s.defaultSessionView,
		restoreTabs: s.restoreTabs,
		clock24: s.clock24,
		theme: s.theme,
		chatWidth: s.chatWidth,
		keymapOverrides: s.keymapOverrides,
		notifyEnabled: s.notifyEnabled,
		notifyKinds: s.notifyKinds,
		showPullRequests: s.showPullRequests,
		showUsage: s.showUsage,
		usageDisplay: s.usageDisplay,
		dictationEnabled: s.dictationEnabled,
		dictationModel: s.dictationModel,
		dictationLanguage: s.dictationLanguage,
		dictationMicrophone: s.dictationMicrophone,
	};
}
