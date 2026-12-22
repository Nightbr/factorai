import type { Update } from '@tauri-apps/plugin-updater';
import { cmd } from '@lib/tauri';

type Installer = Pick<Update, 'downloadAndInstall' | 'download' | 'install'>;

/** Return the action reserved for a confirmed restart (F14, ADR-0098).
 *  The plugin keeps the verified bytes on the Update resource. On Windows,
 *  invoking install launches NSIS and exits even with live sessions. */
export async function stageUpdate(
	update: Installer,
	installOnRestart: boolean,
): Promise<() => Promise<void>> {
	if (installOnRestart) {
		await update.download();
		return async () => {
			await cmd.ensureSingleInstanceForUpdate();
			await update.install();
		};
	}
	await update.downloadAndInstall();
	return async () => {
		const { relaunch } = await import('@tauri-apps/plugin-process');
		await relaunch();
	};
}
