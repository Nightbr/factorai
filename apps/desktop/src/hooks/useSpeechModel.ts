import type { DictationStatus } from '@factorai/types';
import { type QueryClient, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { reasonOf } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

/** `dictation:model` carries the whole status, so nothing is asked again. */
export function speechModelChanged(client: QueryClient, status: DictationStatus) {
	client.setQueryData(queryKeys.dictation(), status);
}

/** The speech model, as Settings and the composer both show it (F35). */
export function useSpeechModel() {
	const { data: status } = useQuery({
		queryKey: queryKeys.dictation(),
		queryFn: cmd.dictationStatus,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	const [failure, setFailure] = useState<string | null>(null);

	async function run(action: () => Promise<void>) {
		setFailure(null);
		try {
			await action();
		} catch (error) {
			setFailure(reasonOf(error));
		}
	}

	return {
		status,
		failure,
		/** Whole percent of the running download. */
		progress: status ? Math.floor((status.receivedBytes / status.sizeBytes) * 100) : 0,
		download: () => run(cmd.dictationDownloadModel),
		cancelDownload: () => run(cmd.dictationCancelDownload),
		remove: () => run(cmd.dictationDeleteModel),
	};
}
