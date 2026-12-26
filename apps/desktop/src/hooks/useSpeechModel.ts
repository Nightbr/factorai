import type { DictationStatus, SpeechModelId } from '@factorai/types';
import { type QueryClient, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { reasonOf } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

/** `dictation:model` carries the whole status, so nothing is asked again. */
export function speechModelChanged(client: QueryClient, status: DictationStatus) {
	client.setQueryData(queryKeys.dictation(), status);
}

/** What there is to dictate with (F35). */
export function useDictationStatus() {
	return useQuery({
		queryKey: queryKeys.dictation(),
		queryFn: cmd.dictationStatus,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	}).data;
}

/** One speech model, as Settings and the composer both show it (F35). */
export function useSpeechModel(id: SpeechModelId) {
	const model = useDictationStatus()?.models.find((m) => m.id === id);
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
		model,
		failure,
		/** Whole percent of the running download. */
		progress: model ? Math.floor((model.receivedBytes / model.sizeBytes) * 100) : 0,
		download: () => run(() => cmd.dictationDownloadModel(id)),
		cancelDownload: () => run(() => cmd.dictationCancelDownload(id)),
		remove: () => run(() => cmd.dictationDeleteModel(id)),
	};
}
