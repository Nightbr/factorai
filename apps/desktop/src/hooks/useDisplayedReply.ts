import type { UnreadSession } from '@factorai/types';
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { type RefObject, useEffect } from 'react';
import type { PooledTerm } from '@components/terminal/Terminal';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

export function useReplyText(activity: UnreadSession) {
	return useQuery({
		queryKey: queryKeys.unreadReply(activity.sessionId, activity.activityAt, activity.activityTurn),
		queryFn: () => cmd.getUnreadReply(activity),
		staleTime: Infinity,
		gcTime: 0,
	});
}

function visible(node: HTMLElement): boolean {
	if (!focusManager.isFocused() || !document.hasFocus() || document.visibilityState !== 'visible')
		return false;
	const box = node.getBoundingClientRect();
	return (
		box.width > 0 &&
		box.height > 0 &&
		node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
	);
}

// A transcript can reach the index before the CLI paints, or while a resume
// is still at its welcome screen. Only match the visible grid, never history.
function compact(text: string): string {
	return text.replace(/[\s*`_~]/gu, '');
}

function showsReply({ term, host, disposed }: PooledTerm, ending: string) {
	if (disposed || !ending) return false;
	const buffer = term.buffer.active;
	if (buffer.viewportY !== buffer.baseY) return false;
	// The buffer can be ahead of the DOM renderer. Check what painted, and
	// keep short answers like "No" from matching a word in the CLI chrome.
	const grid = host.querySelector('.xterm-rows');
	if (!grid) return false;
	if (ending.length < 12) {
		return Array.from(grid.children).some(
			(row) => compact(row.textContent ?? '').replace(/^[•⏺●]/u, '') === ending,
		);
	}
	return compact(grid.textContent ?? '').includes(ending);
}

/** F10, ADR-0083. A mounted route, delivered notification or terminal focus
 *  alone cannot mark anything viewed. Sample only while there is unread text. */
export function useDisplayedReply(
	activity: UnreadSession,
	text: string | null | undefined,
	container: RefObject<HTMLDivElement | null>,
	entry?: PooledTerm,
) {
	const client = useQueryClient();
	useEffect(() => {
		const node = entry?.host ?? container.current;
		if (!node || !text) return;
		const ending = compact(text.slice(-512)).slice(-80);
		let frame = 0;
		let pending = false;
		const check = () => {
			frame = 0;
			if (pending || !container.current?.contains(node) || !visible(node)) return;
			if (entry && !showsReply(entry, ending)) return;
			pending = true;
			void cmd
				.markSessionViewed(activity)
				.then(() => client.invalidateQueries({ queryKey: queryKeys.unread() }))
				.catch((err) => {
					pending = false;
					console.error('mark_session_viewed failed', err);
				});
		};
		// Allow a paint and re-check focus and visibility in the next frame.
		const schedule = () => {
			if (!pending && !frame)
				frame = requestAnimationFrame(() => {
					frame = requestAnimationFrame(check);
				});
		};
		const render = entry?.term.onRender(schedule);
		const scroll = entry?.term.onScroll(schedule);
		const focus = focusManager.subscribe(schedule);
		window.addEventListener('focus', schedule);
		document.addEventListener('visibilitychange', schedule);
		const observer = new IntersectionObserver(schedule);
		observer.observe(node);
		// A modal can cover a visible terminal without changing its layout.
		const overlays = new MutationObserver(schedule);
		overlays.observe(document.body, { childList: true });
		schedule();
		return () => {
			cancelAnimationFrame(frame);
			render?.dispose();
			scroll?.dispose();
			focus();
			window.removeEventListener('focus', schedule);
			document.removeEventListener('visibilitychange', schedule);
			observer.disconnect();
			overlays.disconnect();
		};
	}, [activity, text, client, container, entry]);
}
