import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useActionRunnerStore } from './actionRunnerStore';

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
