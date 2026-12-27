import type { Project, SessionSummary } from '@factorai/types';
import { notify } from '@hooks/useNotificationCenter';
import { routineSessionLabel } from '@lib/cron';
import { onQueueEnd } from '@lib/chatDelivery';
import { nextCard, queueStuck } from '@lib/chatQueue';
import { queryKeys } from '@lib/queryKeys';
import {
	createStatusTracker,
	type SessionEvent,
	sessionNotice,
	type SessionNoticeContext,
} from '@lib/sessionNotifications';
import { events } from '@lib/tauri';
import { useChatQueueStore } from '@store/chatQueueStore';
import { usePrefsStore } from '@store/prefsStore';
import { useTerminalStore } from '@store/terminalStore';
import { focusManager, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';

/**
 * Notify when a session you are not looking at wants you (F31, ADR-0079).
 *
 * Mounted once at the shell, for the reason `useRoutineFires` is: the session
 * this is most useful for is one no route is showing, and often one with no
 * tab at all. So it reads `terminalStore.bySession`, the one record of every
 * live session, and never the tab strip (ADR-0026).
 *
 * **The renderer decides, not Rust.** Everything the decision needs is here
 * and nowhere else: which session is on screen, the switches, and the titles a
 * banner is made of. Rust knows the status and nothing about who is looking.
 * The cost is that a window reloading under a dead web process (ADR-0059)
 * drops whatever was held in the second and a half before it, which is a
 * banner lost rather than a state lost: the dot is still amber.
 *
 * This is one source of notices. Which edges count is `lib/sessionNotifications`;
 * what happens to a notice after `notify` is `useNotificationCenter`.
 */
export function useSessionNotifications(): void {
	const router = useRouter();
	const queryClient = useQueryClient();

	useEffect(() => {
		const tracker = createStatusTracker();

		const ctx: SessionNoticeContext = {
			live: (sessionId) => useTerminalStore.getState().bySession[sessionId],
			// `focusManager` is the app's one record of whether the window has
			// focus: `lib/queryFocus` feeds it Tauri's focus and blur, because
			// `visibilitychange` says "visible" for a window behind another one.
			isOnScreen: (sessionId) =>
				focusManager.isFocused() &&
				router.state.location.pathname.endsWith(`/sessions/${sessionId}`),
			sessionLabel: (event) => {
				// The cache entry the sidebar and the tab strip already fill. Read,
				// never fetched: a banner is not worth a round trip, and a session
				// too new to be indexed has no title to wait for anyway.
				const sessions = queryClient.getQueryData<SessionSummary[]>(
					queryKeys.sessions(event.projectId),
				);
				const title = sessions?.find((s) => s.id === event.sessionId)?.title.trim();
				if (title) return title;
				const origin = useTerminalStore.getState().routineBySession[event.sessionId];
				if (origin) return routineSessionLabel(origin, usePrefsStore.getState().clock24);
				return `Session ${event.sessionId.slice(0, 8)}`;
			},
			projectLabel: (projectId) =>
				queryClient
					.getQueryData<Project[]>(queryKeys.projects())
					?.find((project) => project.id === projectId)?.displayName ?? 'factorai',
		};
		const send = (event: SessionEvent) => notify(sessionNotice(event, ctx));

		// What is running now is the starting point, not news.
		tracker.observe(useTerminalStore.getState().bySession, Date.now());
		const unsubscribe = useTerminalStore.subscribe((state, prev) => {
			if (state.bySession === prev.bySession) return;
			for (const event of tracker.observe(state.bySession, Date.now())) {
				// Between two queued turns nothing is asked of you (ADR-0112).
				const turnOver =
					event.kind === 'session-needs-input' || event.kind === 'session-awaiting-process';
				// A prompt the queue cannot use is the human's again.
				const live = state.bySession[event.sessionId];
				const queue = useChatQueueStore.getState().queues[event.sessionId];
				if (turnOver && live?.promptReady && nextCard(queue, live)) continue;
				send(event);
			}
		});
		// The turn's end said nothing because more was to come. When the queue
		// then stops with messages left, that is the news.
		const unsubscribeQueues = useChatQueueStore.subscribe((state, prev) => {
			const { bySession } = useTerminalStore.getState();
			for (const [sessionId, queue] of Object.entries(state.queues)) {
				const live = bySession[sessionId];
				// One that works or asks has its own end, or its own notice.
				if (!live || live.status === 'working' || live.status === 'stopped') continue;
				if (live.attention || !queueStuck(prev.queues[sessionId], queue)) continue;
				send({ kind: 'session-needs-input', sessionId, projectId: live.projectId });
			}
		});
		const unsubscribeEnd = onQueueEnd((sessionId) => {
			const live = useTerminalStore.getState().bySession[sessionId];
			if (live) send({ kind: 'session-needs-input', sessionId, projectId: live.projectId });
		});

		// Its own listener beside the root's, in either order: the tracker
		// remembers a terminal the store has just dropped. The unsubscribe has to
		// survive the teardown racing it, as in `lib/queryFocus`.
		let cancelled = false;
		let off: (() => void) | undefined;
		void events
			.onTerminalExit((e) => {
				const event = tracker.exited(e.id, e.killed);
				if (event) send(event);
			})
			.then((unlisten) => {
				if (cancelled) unlisten();
				else off = unlisten;
			});

		return () => {
			cancelled = true;
			unsubscribe();
			unsubscribeQueues();
			unsubscribeEnd();
			off?.();
		};
	}, [router, queryClient]);
}
