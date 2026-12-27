import { useEffect } from 'react';
import { watchQueues } from '@lib/chatDelivery';
import { toastFailure } from '@lib/errorToast';
import { cmd, events } from '@lib/tauri';
import { useChatQueueStore } from '@store/chatQueueStore';

/** Once for each window: Rust reads this as "whoever was sending is gone", so a
 *  second read would fail a card on its way. */
let loaded: Promise<void> | undefined;

/** The Chat queues of every session, and the one place that sends from them
 *  (F3, ADR-0116). Once, at the root. */
export function useChatQueues(): void {
	useEffect(() => {
		const { apply, load } = useChatQueueStore.getState();
		// Listen first, so that no change falls between the two.
		const listening = events.onChatQueue(apply);
		void listening.then(() => {
			loaded ??= cmd
				.chatQueues()
				.then(load)
				.catch((error) => toastFailure('Could not read the queued messages', error));
		});
		const stop = watchQueues();
		return () => {
			stop();
			void listening.then((off) => off());
		};
	}, []);
}
