import { describe, expect, it } from 'vitest';
import {
	binaryOverride,
	CATCHUP,
	channelOf,
	channelSetting,
	CONCURRENT,
	dirtySections,
	isDirty,
	isSettingsSection,
	openTabOf,
	openTabSetting,
	prefsToSave,
	settingsSectionOf,
	SECTION_FOR,
	SETTINGS_SECTIONS,
	type SettingsValues,
} from './settingsDraft';
import type { Prefs } from '@store/prefsStore';

const SAVED: SettingsValues = {
	claudeBinary: '',
	codexBinary: '',
	routinesCatchupHours: '',
	routinesMaxConcurrent: '',
	routinesOpenTab: false,
	updateChannel: 'stable',
	clock24: true,
	theme: 'system',
	chatWidth: 'boxed',
	diffInline: false,
	confirmCloseSession: true,
	confirmCloseMiddleClick: true,
	frontmatterOpen: true,
	defaultSessionView: 'terminal',
	restoreTabs: true,
	keymapOverrides: {},
	notifyEnabled: true,
	notifyKinds: {},
	ghBinary: '',
	glabBinary: '',
	defaultTracker: null,
	showPullRequests: true,
	showUsage: true,
	usageDisplay: 'percentage',
	dictationEnabled: true,
	dictationModel: 'parakeet',
	dictationLanguage: null,
	dictationMicrophone: null,
};

describe('isSettingsSection', () => {
	it('accepts every section in the nav', () => {
		for (const section of SETTINGS_SECTIONS) expect(isSettingsSection(section)).toBe(true);
	});

	it('resolves the old claude section to agents and nothing else', () => {
		// F30 renamed the section; links that say `?settings=claude` still open
		// the agents cards rather than falling back to the first section.
		expect(settingsSectionOf('claude')).toBe('agents');
		expect(settingsSectionOf('agents')).toBe('agents');
		expect(settingsSectionOf('network')).toBeUndefined();
		expect(isSettingsSection('claude')).toBe(false);
	});

	it('rejects a hand-edited URL asking for something else', () => {
		// `appearance`, then `advanced`, used to be the example here, because
		// each was the section that did not exist yet. Both do now, so the
		// example moves to one that still doesn't.
		expect(isSettingsSection('network')).toBe(false);
		expect(isSettingsSection('')).toBe(false);
		expect(isSettingsSection(undefined)).toBe(false);
		expect(isSettingsSection(3)).toBe(false);
	});
});

describe('binaryOverride', () => {
	it('is null for an empty field, which is what deletes the row', () => {
		expect(binaryOverride('')).toBeNull();
		// Whitespace is empty too: an all-spaces value would be a *set* setting
		// that no probe could recover from.
		expect(binaryOverride('   ')).toBeNull();
	});

	it('trims a pasted path', () => {
		expect(binaryOverride('  /opt/homebrew/bin/claude\n')).toBe('/opt/homebrew/bin/claude');
	});
});

describe('dirtySections', () => {
	it('reports nothing for an untouched draft', () => {
		expect(dirtySections(SAVED, { ...SAVED })).toEqual([]);
		expect(isDirty(SAVED, { ...SAVED })).toBe(false);
	});

	it('places every value in exactly one section', () => {
		for (const key of Object.keys(SECTION_FOR) as (keyof SettingsValues)[]) {
			const draft: SettingsValues = { ...SAVED };
			// Flip whatever it is: booleans invert, the text fields get a value.
			if (key === 'claudeBinary') draft.claudeBinary = '/usr/local/bin/claude';
			else if (key === 'codexBinary') draft.codexBinary = '/usr/local/bin/codex';
			else if (key === 'ghBinary') draft.ghBinary = '/opt/homebrew/bin/gh';
			else if (key === 'glabBinary') draft.glabBinary = '/usr/local/bin/glab';
			else if (key === 'routinesCatchupHours') draft.routinesCatchupHours = '12';
			else if (key === 'routinesMaxConcurrent') draft.routinesMaxConcurrent = '4';
			else if (key === 'keymapOverrides') draft.keymapOverrides = { openSettings: null };
			else if (key === 'defaultTracker') draft.defaultTracker = 'none';
			else if (key === 'updateChannel') draft.updateChannel = 'alpha';
			else if (key === 'theme') draft.theme = 'light';
			else if (key === 'chatWidth') draft.chatWidth = 'expanded';
			else if (key === 'defaultSessionView') draft.defaultSessionView = 'chat';
			else if (key === 'usageDisplay') draft.usageDisplay = 'circle';
			else if (key === 'notifyKinds') draft.notifyKinds = { 'session-exited': false };
			else if (key === 'dictationModel') draft.dictationModel = 'whisper';
			else if (key === 'dictationLanguage') draft.dictationLanguage = 'ja';
			else if (key === 'dictationMicrophone') draft.dictationMicrophone = { id: 'a', name: 'A' };
			else draft[key] = !SAVED[key];
			expect(dirtySections(SAVED, draft)).toEqual([SECTION_FOR[key]]);
		}
	});

	it('does not count trailing whitespace on the gh override as an edit', () => {
		const saved: SettingsValues = { ...SAVED, ghBinary: '/usr/bin/gh' };
		const draft: SettingsValues = { ...saved, ghBinary: '/usr/bin/gh  ' };
		expect(dirtySections(saved, draft)).toEqual([]);
	});

	it('does not count a notification kind spelled out at its default', () => {
		const draft: SettingsValues = { ...SAVED, notifyKinds: { 'session-blocked': true } };
		expect(dirtySections(SAVED, draft)).toEqual([]);
	});

	it('does not count the same microphone read again as an edit', () => {
		const saved: SettingsValues = { ...SAVED, dictationMicrophone: { id: 'a', name: 'Desk' } };
		const draft: SettingsValues = { ...saved, dictationMicrophone: { id: 'a', name: 'Desk' } };
		expect(dirtySections(saved, draft)).toEqual([]);
	});

	it('reports both confirm switches under the one section', () => {
		const draft: SettingsValues = {
			...SAVED,
			confirmCloseSession: false,
			confirmCloseMiddleClick: false,
		};
		expect(dirtySections(SAVED, draft)).toEqual(['confirmations']);
	});

	it('returns sections in nav order rather than edit order', () => {
		const draft: SettingsValues = {
			...SAVED,
			restoreTabs: false,
			claudeBinary: '/usr/local/bin/claude',
			diffInline: true,
		};
		expect(dirtySections(SAVED, draft)).toEqual(['agents', 'editor', 'sessions']);
	});

	it('does not call whitespace around an unchanged path a change', () => {
		const saved: SettingsValues = { ...SAVED, claudeBinary: '/usr/local/bin/claude' };
		const draft: SettingsValues = { ...saved, claudeBinary: ' /usr/local/bin/claude ' };
		// Otherwise a cursor left in the wrong place enables Save and writes a
		// path with a space on the end.
		expect(isDirty(saved, draft)).toBe(false);
	});

	it('sees clearing an override as a change', () => {
		const saved: SettingsValues = { ...SAVED, claudeBinary: '/usr/local/bin/claude' };
		expect(dirtySections(saved, { ...saved, claudeBinary: '' })).toEqual(['agents']);
	});
});

describe('the routine settings', () => {
	it('is null for an empty field, which is what deletes the row', () => {
		expect(CATCHUP('')).toBeNull();
		expect(CONCURRENT('  ')).toBeNull();
	});

	it('refuses anything that is not a whole number in range', () => {
		// A stray keystroke must not reach the runner as a cap of NaN.
		expect(CONCURRENT('lots')).toBeNull();
		expect(CONCURRENT('0')).toBeNull();
		expect(CONCURRENT('2.5')).toBeNull();
		expect(CATCHUP('-1')).toBeNull();
		expect(CATCHUP('999')).toBeNull();
	});

	it('keeps zero hours, which is a real answer', () => {
		// "Never run late" is a setting, not an absence of one.
		expect(CATCHUP('0')).toBe('0');
		expect(CATCHUP(' 6 ')).toBe('6');
		expect(CONCURRENT('4')).toBe('4');
	});

	it('does not call whitespace a change', () => {
		const saved: SettingsValues = { ...SAVED, routinesMaxConcurrent: '3' };
		expect(isDirty(saved, { ...saved, routinesMaxConcurrent: ' 3 ' })).toBe(false);
		expect(isDirty(saved, { ...saved, routinesMaxConcurrent: '4' })).toBe(true);
	});

	it('stores opening routine sessions in a tab as a row only when it is on', () => {
		// Off is the absence of a row, so an install that switches back leaves the
		// table as it was — and the runner reads anything but `true` as off.
		expect(openTabSetting(true)).toBe('true');
		expect(openTabSetting(false)).toBeNull();
		expect(openTabOf('true')).toBe(true);
		expect(openTabOf(null)).toBe(false);
		expect(openTabOf('yes')).toBe(false);
	});
});

describe('the keyboard section', () => {
	it('is dirty when a binding moves', () => {
		const draft: SettingsValues = { ...SAVED, keymapOverrides: { openSettings: 'Mod+Shift+P' } };
		expect(dirtySections(SAVED, draft)).toEqual(['keyboard']);
	});

	it('is dirty when a binding is cleared', () => {
		const draft: SettingsValues = { ...SAVED, keymapOverrides: { openSettings: null } };
		expect(isDirty(SAVED, draft)).toBe(true);
	});

	// Compared as the map each side produces, not as two objects: an override
	// that restates the shipped chord has changed nothing, and a draft copy must
	// not read as an edit.
	it('is clean when an override only restates the default', () => {
		const draft: SettingsValues = { ...SAVED, keymapOverrides: { openSettings: 'Mod+,' } };
		expect(isDirty(SAVED, draft)).toBe(false);
	});
});

describe('update channel', () => {
	it('reads anything but alpha as stable, as Rust does', () => {
		expect(channelOf('alpha')).toBe('alpha');
		expect(channelOf(null)).toBe('stable');
		expect(channelOf('nightly')).toBe('stable');
	});

	it('writes stable as no row at all', () => {
		expect(channelSetting('stable')).toBeNull();
		expect(channelSetting('alpha')).toBe('alpha');
	});
});

describe('prefsToSave', () => {
	const stored = (over: Partial<Prefs> = {}): Prefs => ({
		clock24: true,
		theme: 'system',
		chatWidth: 'boxed',
		diffInline: false,
		confirmCloseSession: true,
		confirmCloseMiddleClick: true,
		frontmatterOpen: true,
		defaultSessionView: 'terminal',
		restoreTabs: true,
		keymapOverrides: {},
		notifyEnabled: true,
		notifyKinds: {},
		showPullRequests: true,
		showUsage: true,
		usageDisplay: 'percentage',
		dictationEnabled: true,
		dictationModel: 'parakeet',
		dictationLanguage: null,
		dictationMicrophone: null,
		...over,
	});

	it('leaves a preference switched behind the open modal as it is stored', () => {
		// Switch chat width and Switch theme run from the palette with Settings
		// open. The draft never saw them, so they are not its to put back.
		const now = stored({ chatWidth: 'expanded', theme: 'dark' });
		const next = prefsToSave(SAVED, { ...SAVED, clock24: false }, now);
		expect(next).toEqual({ ...now, clock24: false });
	});

	it('writes a row the draft changed, over whatever is stored', () => {
		const now = stored({ chatWidth: 'expanded', theme: 'dark' });
		const next = prefsToSave(SAVED, { ...SAVED, theme: 'light', chatWidth: 'expanded' }, now);
		expect(next.theme).toBe('light');
		expect(next.chatWidth).toBe('expanded');
	});

	it('carries preferences only, not the rows that live in SQLite', () => {
		const next = prefsToSave(SAVED, { ...SAVED, claudeBinary: '/opt/claude' }, stored());
		expect(Object.keys(next).sort()).toEqual(Object.keys(stored()).sort());
	});
});
