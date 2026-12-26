import { queryKeys } from '@lib/queryKeys';
import { events } from '@lib/tauri';
import { focusManager, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

/**
 * Refetch the session lists when the index changes.
 *
 * The backend has emitted `sessions:changed` since M1 (specs/03-backend-rust.md
 * § Events) and **nothing in the renderer listened**, which left every reader of
 * `list_sessions` to notice by polling — and only two of them poll. That is one
 * bug wearing two faces:
 *
 * - A session started in a project whose sidebar row is collapsed appeared
 *   nowhere: `SessionList` is the only 5s poll, and it isn't mounted until you
 *   expand the row.
 * - A tab kept the short id it was born with, because the tab strip has no poll
 *   at all — the title claude derives a few seconds later never arrived.
 *
 * Mounted once in `__root.tsx`, not per route: the whole point is to reach the
 * lists that are *not* currently mounted-and-polling, and a listener that lives
 * on a route misses exactly those.
 *
 * `projects` is invalidated too. `session_count` and `last_session_at` are
 * aggregates over the same rows, and the latter is the sidebar's default sort,
 * so a new session moves the row it belongs to.
 *
 * Only the *lists* are invalidated, not `session` / `session-tail`: those are
 * read by the transcript viewer, where a refetch under a reader who is scrolling
 * costs more than the freshness is worth.
 *
 * **`git-worktrees` is invalidated too, and that is F21's whole latency story.**
 * The panel follows an agent into a worktree by resolving the session's
 * `lastCwd` against the repository's checkouts — so a checkout the agent created
 * ten seconds ago has to be *in* that list, and the list is otherwise on a 30s
 * poll. Measured: the agent created a worktree and moved into it, the index had
 * the new `lastCwd` within six seconds, and the panel still sat on the main
 * checkout until the poll came round. It looked exactly like a feature that does
 * not work.
 *
 * This event is the right trigger because it fires for the very change that
 * matters: a session's recorded directory moving is the moment a new checkout
 * might exist. Cheaper and sharper than shortening the poll, which would pay for
 * the freshness on every project, all the time, to catch something that happens
 * a few times a day.
 */
export function useSessionsSync(): void {
	const queryClient = useQueryClient();

	useEffect(() => {
		let cancelled = false;
		let unlisten: (() => void) | undefined;
		events
			.onSessionsChanged(({ projectId, issues, pullRequests }) => {
				void queryClient.invalidateQueries({ queryKey: queryKeys.sessions(projectId) });
				void queryClient.invalidateQueries({ queryKey: ['chat', projectId] });
				void queryClient.invalidateQueries({ queryKey: queryKeys.projects() });
				// A routine's session got indexed, renamed or deleted: the Runs tab
				// (F22) lists across projects, so the prefix.
				void queryClient.invalidateQueries({ queryKey: queryKeys.routineRuns() });
				// A project page lists its sessions' issues (F34), and a session may
				// have gone. This reads the store and never asks Linear.
				void queryClient.invalidateQueries({ queryKey: ['issues', 'linked'] });
				// A new key in a branch or a prompt is a question for Linear, and only
				// the tab in front asks it. Unlike the rest it leaves the machine, so
				// it waits for the window to have the focus, which asks what is stale.
				if (issues) {
					void queryClient.invalidateQueries({
						queryKey: ['issues', 'refresh'],
						refetchType: focusManager.isFocused() ? 'active' : 'none',
					});
				}
				// A PR's card names the sessions it is linked to (F33). The store
				// again, and never a forge.
				void queryClient.invalidateQueries({ queryKey: queryKeys.everyPullRequestSession() });
				// A PR the session just opened is a question for its forge, so it
				// waits for the focus as a new issue does.
				if (pullRequests) {
					void queryClient.invalidateQueries({
						queryKey: queryKeys.everyLinkedPullRequest(),
						refetchType: focusManager.isFocused() ? 'active' : 'none',
					});
				}
				// Prefix, not one project's key: the checkout list is keyed by
				// *path* and this event carries a project id, and the two cannot be
				// joined here without a lookup this hook has no business doing.
				// There are as many entries as you have open projects.
				void queryClient.invalidateQueries({ queryKey: ['git-worktrees'] });
			})
			.then((fn) => {
				// The effect can be torn down while `listen` is still in flight — a
				// StrictMode double-mount does exactly that — and the handle would
				// then never be released.
				if (cancelled) fn();
				else unlisten = fn;
			});
		return () => {
			cancelled = true;
			unlisten?.();
		};
	}, [queryClient]);
}
