import { beforeEach, describe, expect, it, vi } from 'vitest';
import { stageUpdate } from './updateInstall';

const { ensureSingleInstanceForUpdate, relaunch } = vi.hoisted(() => ({
	ensureSingleInstanceForUpdate: vi.fn(),
	relaunch: vi.fn(),
}));

vi.mock('@lib/tauri', () => ({ cmd: { ensureSingleInstanceForUpdate } }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch }));

describe('staging an update', () => {
	const update = { download: vi.fn(), install: vi.fn(), downloadAndInstall: vi.fn() };
	beforeEach(() => vi.resetAllMocks());

	it('only downloads on Windows until the guarded restart', async () => {
		const restart = await stageUpdate(update, true);
		expect(update.download).toHaveBeenCalledOnce();
		expect(update.install).not.toHaveBeenCalled();
		expect(update.downloadAndInstall).not.toHaveBeenCalled();
		await restart();
		expect(ensureSingleInstanceForUpdate).toHaveBeenCalledOnce();
		expect(update.install).toHaveBeenCalledOnce();
		expect(relaunch).not.toHaveBeenCalled();
	});

	it('keeps the staged installer available if another workspace is running', async () => {
		const restart = await stageUpdate(update, true);
		ensureSingleInstanceForUpdate.mockRejectedValueOnce(new Error('Other workspace open'));
		await expect(restart()).rejects.toThrow('Other workspace open');
		expect(update.install).not.toHaveBeenCalled();
		await restart();
		expect(update.download).toHaveBeenCalledOnce();
		expect(update.install).toHaveBeenCalledOnce();
	});

	it('continues to replace the bundle in place on Linux and macOS', async () => {
		const restart = await stageUpdate(update, false);
		expect(update.downloadAndInstall).toHaveBeenCalledOnce();
		expect(relaunch).not.toHaveBeenCalled();
		await restart();
		expect(relaunch).toHaveBeenCalledOnce();
		expect(ensureSingleInstanceForUpdate).not.toHaveBeenCalled();
	});
});
