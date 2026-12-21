import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paletteClaims, useActionRunnerStore } from './actionRunnerStore';

describe('paletteClaims', () => {
	it('offers every claimed action, bound or not, in registry order', () => {
		expect(paletteClaims(['openSettings', 'switchTheme', 'newSession'], {})).toEqual([
			'newSession',
			'switchTheme',
			'openSettings',
		]);
	});

	it('offers nothing from a claim scoped to a focused element', () => {
		expect(paletteClaims(['closeFocusedTab', 'find'], { target: {} })).toEqual([]);
	});

	it('offers nothing while the claim is switched off', () => {
		expect(paletteClaims(['openSettings'], { enabled: false })).toEqual([]);
		expect(paletteClaims(['openSettings'], { enabled: true })).toEqual(['openSettings']);
	});

	it('never offers the digit row, nor a name the registry does not know', () => {
		expect(paletteClaims(['switchToTab', 'nope', ''], {})).toEqual([]);
	});
});

describe('actionRunnerStore', () => {
	beforeEach(() => useActionRunnerStore.setState({ runners: {} }));

	it('runs what was registered, and forgets it on release', () => {
		const run = vi.fn();
		const release = useActionRunnerStore.getState().register('openSettings', run);
		useActionRunnerStore.getState().runners.openSettings?.();
		expect(run).toHaveBeenCalledOnce();
		release();
		expect(useActionRunnerStore.getState().runners.openSettings).toBeUndefined();
	});

	it('keeps a later owner when an earlier one releases', () => {
		const first = vi.fn();
		const second = vi.fn();
		const releaseFirst = useActionRunnerStore.getState().register('nextTab', first);
		useActionRunnerStore.getState().register('nextTab', second);
		releaseFirst();
		useActionRunnerStore.getState().runners.nextTab?.();
		expect(second).toHaveBeenCalledOnce();
		expect(first).not.toHaveBeenCalled();
	});
});
