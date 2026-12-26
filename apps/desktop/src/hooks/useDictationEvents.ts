import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { speechModelChanged } from '@hooks/useSpeechModel';
import { cmd, events } from '@lib/tauri';
import { useDictationStore } from '@store/dictationStore';

/** What the microphone and the speech model report (F35). Once, at the root. */
export function useDictationEvents(): void {
	const client = useQueryClient();
	useEffect(() => {
		const { getState, setState } = useDictationStore;
		const mine = (id: string) => getState().active?.id === id;
		// This renderer has just loaded and started nothing, so a microphone that
		// is open was left by the one before it.
		cmd.dictationCancel(null).catch((e) => console.error('dictation_cancel failed', e));
		const listening = [
			events.onDictationLevel((e) => mine(e.id) && setState({ level: e.level })),
			events.onDictationEnded((e) => mine(e.id) && void getState().finish()),
			events.onDictationModel((status) => speechModelChanged(client, status)),
		];
		return () => {
			for (const un of listening) void un.then((off) => off());
		};
	}, [client]);
}
