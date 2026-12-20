import { composeBanner, createBatcher, type Notice } from '@lib/notifications';
import { focusWindow, onNotificationClick, sendDesktopNotification } from '@lib/tauri';
import { usePrefsStore } from '@store/prefsStore';
import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';

/**
 * The one queue every desktop notification goes through (F31, ADR-0079).
 *
 * Module state rather than a store: nothing renders from it, and it has to be
 * reachable from a listener that is not a component.
 */
const batcher = createBatcher((notices) => {
	const banner = composeBanner(notices, usePrefsStore.getState());
	if (!banner) return;
	// Nothing to surface: a banner that could not be sent leaves whatever mark
	// the app already shows, which was the signal before this existed. Settings
	// has a test button for finding out why.
	sendDesktopNotification(banner).catch((e) => console.error('notification failed', e));
});

/**
 * Tell the human something, if they have asked to be told.
 *
 * **The way in for any part of the app.** A caller describes what happened as
 * a `Notice` of a kind from `NOTIFICATION_KINDS` and stops there: whether that
 * kind is switched on, whether the notice is still relevant a moment later,
 * and whether it shares a banner with others are decided here, the same way
 * for every source. Sessions are the first caller (`useSessionNotifications`).
 */
export function notify(notice: Notice): void {
	batcher.push(notice);
}

/**
 * Answer a click on a banner: bring the window forward, then open what the
 * banner pointed at.
 *
 * Mounted once at the shell, and **before anything can call `notify`**: the
 * plugin asks the notification server to report clicks only for notifications
 * shown while a listener exists, so one sent earlier is silent for good.
 */
export function useNotificationCenter(): void {
	const router = useRouter();

	useEffect(() => {
		// `listen` resolves after a round trip, so the unsubscribe has to survive
		// the teardown racing it: the guard `lib/queryFocus` uses.
		let cancelled = false;
		let off: (() => void) | undefined;
		void onNotificationClick((target) => {
			void focusWindow();
			// A summary of several names no one of them: choosing is the human's.
			if (!target) return;
			if (target.type === 'session') {
				void router.navigate({
					to: '/projects/$projectId/sessions/$sessionId',
					params: { projectId: target.projectId, sessionId: target.sessionId },
					// Whatever is open over the route stays open. Without this the
					// navigation drops `?settings=`, which closes the Settings modal
					// and throws away a draft the modal itself refuses to lose to a
					// click outside it (F11).
					search: (prev) => prev,
				});
			}
		})
			.then((unlisten) => {
				if (cancelled) unlisten();
				else off = unlisten;
			})
			// Banners still go out; it is the click that is dead. Say so once,
			// where a bug report will find it.
			.catch((e) => console.error('notification clicks are not being heard', e));
		return () => {
			cancelled = true;
			off?.();
		};
	}, [router]);
}
