import { type ShortcutAction, SHORTCUT_SPECS, mergeKeymap } from '@lib/keymap';
import { sameKindSwitches } from '@lib/notifications';
import type { Prefs } from '@store/prefsStore';
import type { TrackerChoice, UpdateChannel } from '@factorai/types';

/**
 * The settings modal's draft, and what is different about it (F11).
 *
 * Pure on purpose. An explicit Save makes two things load-bearing — the button
 * is the unsaved-changes indicator, and a dot marks which nav section holds an
 * edit — and both are answers to "how does this draft differ from what is
 * saved". That question is worth pinning in vitest rather than discovering in a
 * browser, so the modal keeps the state and this file does the thinking.
 */

/** The nav, in order. **Appearance arrived 2026-08-29 with the clock setting**,
 *  which is what the "absent until it has content" rule was waiting for; the
 *  theme joined it with item 32 (#28). **Advanced arrived 2026-09-23 with the update
 *  channel** (ADR-0064), for the same reason. */
export const SETTINGS_SECTIONS = [
	'appearance',
	// After Appearance because both are app-wide chrome you set once, and before
	// the sections that are about the agent (F28).
	'keyboard',
	// Was `claude` until F30 made it one card per agent; `?settings=claude`
	// still resolves here — see `settingsSectionOf`.
	'agents',
	'profiles',
	'editor',
	'confirmations',
	'sessions',
	// Directly after Sessions: it is about the same unit of work, and what it
	// configures is how a session reaches you when you are elsewhere (F31).
	'notifications',
	// Beside the two about a session: it is another way to write to one (F35).
	'dictation',
	'routines',
	// After the sections about the agent and its runs, and before Advanced:
	// what the forge CLIs need to read a session's pull requests (F33).
	'integrations',
	// After everything about daily use and before About: the update channel is
	// set once, if ever, and About is where its effect is read.
	'advanced',
	// **Last, and it edits nothing** (F29). Like `profiles` it holds no value in
	// `SettingsValues`, so it is absent from `SECTION_FOR`, can never be dirty
	// and never shows a dot — and a table of contents puts the section that sets
	// nothing at the bottom.
	'about',
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Validates `?settings=`, so a hand-edited URL cannot open a section that
 *  doesn't exist — the same rule `?file=`'s `diff` mode follows. */
export function isSettingsSection(value: unknown): value is SettingsSection {
	return typeof value === 'string' && SETTINGS_SECTIONS.includes(value as SettingsSection);
}

/** `?settings=` as a section, honouring the one alias: `claude` was the
 *  section's name before F30 and every link that used it still opens the
 *  agents cards rather than falling back to the first section. */
export function settingsSectionOf(value: unknown): SettingsSection | undefined {
	if (value === 'claude') return 'agents';
	return isSettingsSection(value) ? value : undefined;
}

/**
 * Everything the modal edits: the renderer's preferences plus the one value
 * that lives in SQLite because Rust reads it.
 *
 * `claudeBinary` is the text field verbatim, empty for "no override" — see
 * `binaryOverride` for why empty is not the same as a value.
 */
export interface SettingsValues extends Prefs {
	claudeBinary: string;
	/** The same for `codex` (F30). One field per agent, like one `SettingKey`
	 *  variant per agent. */
	codexBinary: string;
	/** Both are SQLite settings for the same reason the binary path is: **Rust**
	 *  reads them — `RoutineRunner` does, on every tick (F22, ADR-0013). Held as
	 *  the text of their fields, so a half-typed number is a draft rather than a
	 *  parse failure, and normalised on the way out. */
	routinesCatchupHours: string;
	routinesMaxConcurrent: string;
	/** Whether a routine's session opens in a tab unless the routine says
	 *  otherwise (ADR-0076). SQLite for the same reason: the runner resolves
	 *  it into each fire. */
	routinesOpenTab: boolean;
	/** The update channel (F14, ADR-0064). SQLite for the same reason: the
	 *  update check runs in Rust and reads it there. */
	updateChannel: UpdateChannel;
	/** The `gh` override's text, verbatim (F33, ADR-0082). SQLite, because Rust
	 *  spawns `gh`; empty means keep probing, as for the agents. */
	ghBinary: string;
	/** The `glab` override's text, verbatim, for the same reason. */
	glabBinary: string;
	/** The tracker of a project that chose none (F34), or null while nobody has
	 *  chosen this either and it follows the connection. */
	defaultTracker: TrackerChoice | null;
}

/** Every choice, in the order Settings lists them. */
export const TRACKER_CHOICES: readonly TrackerChoice[] = [
	'linear',
	'github',
	'gitlab',
	'remote',
	'none',
];

/** The stored choice, by the rule Rust's `TrackerChoice::parse` applies. */
export function trackerOf(value: string | null | undefined): TrackerChoice | null {
	return TRACKER_CHOICES.find((choice) => choice === value) ?? null;
}

/** A stored channel as a channel: anything but `alpha` is stable, the rule
 *  Rust's `Channel::parse` applies to the same row. */
export function channelOf(value: string | null | undefined): UpdateChannel {
	return value === 'alpha' ? 'alpha' : 'stable';
}

/** The row to write for a channel: stable is the absence of one, so an install
 *  that switches back leaves the table as it was before it ever switched. */
export function channelSetting(channel: UpdateChannel): string | null {
	return channel === 'alpha' ? 'alpha' : null;
}

/** **`profiles` holds no value in `SettingsValues`, deliberately.** It is the one
 *  section that writes as you click rather than into the draft, so it can never
 *  be dirty and never has a dot — see `ProfilesSection`. `dirtySections` is a
 *  function of the draft, so a section absent from `SECTION_FOR` simply never
 *  appears in its answer. */

/** Which section each value belongs to. A `Record` over the keys rather than a
 *  list per section, so a preference added to `SettingsValues` and not placed
 *  in a section is a type error rather than a row nobody can find. */
export const SECTION_FOR: Record<keyof SettingsValues, SettingsSection> = {
	claudeBinary: 'agents',
	codexBinary: 'agents',
	showUsage: 'agents',
	usageDisplay: 'agents',
	diffInline: 'editor',
	frontmatterOpen: 'editor',
	confirmCloseSession: 'confirmations',
	confirmCloseMiddleClick: 'confirmations',
	defaultSessionView: 'sessions',
	restoreTabs: 'sessions',
	notifyEnabled: 'notifications',
	notifyKinds: 'notifications',
	routinesCatchupHours: 'routines',
	routinesMaxConcurrent: 'routines',
	routinesOpenTab: 'routines',
	updateChannel: 'advanced',
	clock24: 'appearance',
	theme: 'appearance',
	chatWidth: 'appearance',
	keymapOverrides: 'keyboard',
	ghBinary: 'integrations',
	glabBinary: 'integrations',
	showPullRequests: 'integrations',
	defaultTracker: 'integrations',
	dictationEnabled: 'dictation',
	dictationModel: 'dictation',
	dictationLanguage: 'dictation',
	dictationMicrophone: 'dictation',
};

/**
 * What the override field means once the whitespace is taken off: a path, or
 * `null` for "keep probing".
 *
 * **`null` rather than `''`**, because that is the distinction `set_setting`
 * turns into a deleted row. An empty string would be a *set* value that happens
 * to be empty, and the three-tier probe would never run again.
 */
export function binaryOverride(text: string): string | null {
	const trimmed = text.trim();
	return trimmed === '' ? null : trimmed;
}

/**
 * A numeric settings field on its way to the table: the digits, or `null` for
 * "unset, use the default".
 *
 * Same distinction `binaryOverride` draws and for the same reason — `null` is
 * what `set_setting` turns into a deleted row, and an empty string would be a
 * *set* value that parses as nothing. Anything that is not a whole number in
 * range is treated as unset rather than written, so a stray keystroke cannot
 * turn the concurrency cap into `NaN`.
 */
function numericSetting(text: string, min: number, max: number): string | null {
	const trimmed = text.trim();
	if (trimmed === '') return null;
	const n = Number(trimmed);
	if (!Number.isInteger(n) || n < min || n > max) return null;
	return String(n);
}

/**
 * The sections holding an edit, in nav order.
 *
 * The override is compared **normalised**, so trailing whitespace in a text
 * field is not a change — otherwise a cursor left in the wrong place enables
 * Save and writes a path with a space on the end.
 */
export function dirtySections(
	saved: SettingsValues,
	draft: SettingsValues,
): readonly SettingsSection[] {
	const dirty = new Set<SettingsSection>();
	for (const key of Object.keys(SECTION_FOR) as (keyof SettingsValues)[]) {
		if (!sameValue(saved, draft, key)) dirty.add(SECTION_FOR[key]);
	}
	return SETTINGS_SECTIONS.filter((section) => dirty.has(section));
}

/** Anything at all changed — what enables Save, and what makes click-outside
 *  refuse to dismiss. */
export function isDirty(saved: SettingsValues, draft: SettingsValues): boolean {
	return dirtySections(saved, draft).length > 0;
}

/**
 * What Save writes to the preference store: the rows this draft changed, over
 * what is stored at that moment (specs/04-frontend.md § prefsStore).
 *
 * Not the whole draft. The draft is a snapshot from when the modal opened, and a
 * preference can change behind it: **Switch theme** and **Switch chat width**
 * run from the palette, or from a shortcut, with the modal open. Writing every
 * key would put those back without anybody having touched their row.
 */
export function prefsToSave(saved: SettingsValues, draft: SettingsValues, current: Prefs): Prefs {
	const next = { ...current };
	const take = <K extends keyof Prefs>(key: K) => {
		if (!sameValue(saved, draft, key)) next[key] = draft[key];
	};
	for (const key of Object.keys(current) as (keyof Prefs)[]) take(key);
	return next;
}

/** The routines-open-a-tab row as a switch: only `true` is on, the rule Rust's
 *  `default_open_tab` applies to the same row. */
export function openTabOf(value: string | null | undefined): boolean {
	return value === 'true';
}

/** The row to write for the switch: off is the absence of one, as stable is
 *  for the update channel. */
export function openTabSetting(on: boolean): string | null {
	return on ? 'true' : null;
}

/** The two routine settings' bounds, in one place because the modal writes
 *  them and this file compares them. Zero hours means "never run late"; one is
 *  the smallest cap that is still a cap. */
export const CATCHUP = (text: string) => numericSetting(text, 0, 168);
export const CONCURRENT = (text: string) => numericSetting(text, 1, 16);

function sameValue(
	saved: SettingsValues,
	draft: SettingsValues,
	key: keyof SettingsValues,
): boolean {
	if (
		key === 'claudeBinary' ||
		key === 'codexBinary' ||
		key === 'ghBinary' ||
		key === 'glabBinary'
	) {
		return binaryOverride(saved[key]) === binaryOverride(draft[key]);
	}
	// Normalised for the same reason: `6 ` and `6` are the same setting, and a
	// cursor left in the wrong place must not enable Save.
	if (key === 'routinesCatchupHours') {
		return CATCHUP(saved.routinesCatchupHours) === CATCHUP(draft.routinesCatchupHours);
	}
	if (key === 'routinesMaxConcurrent') {
		return CONCURRENT(saved.routinesMaxConcurrent) === CONCURRENT(draft.routinesMaxConcurrent);
	}
	// Compared as the map each side *produces*, not as two objects: a row set
	// back to the chord it already had is not an edit, and neither is the same
	// override written twice. Object identity would mark the section dirty the
	// moment the draft was copied.
	if (key === 'keymapOverrides') {
		const a = mergeKeymap(saved.keymapOverrides);
		const b = mergeKeymap(draft.keymapOverrides);
		return SHORTCUT_SPECS.every((spec: { action: ShortcutAction }) => {
			return a[spec.action] === b[spec.action];
		});
	}
	// The same rule for the same shape: a kind switched back to its default is
	// not an edit, whether or not an override is still spelled out for it.
	if (key === 'notifyKinds') return sameKindSwitches(saved.notifyKinds, draft.notifyKinds);
	// The list is read again each time it opens, so the same one is a new object.
	if (key === 'dictationMicrophone') return saved[key]?.id === draft[key]?.id;
	return saved[key] === draft[key];
}
