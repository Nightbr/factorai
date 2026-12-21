import { toastFailure } from '@lib/errorToast';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

/**
 * Pin or unpin a session (F2).
 *
 * **Invalidates rather than writing an optimistic row**, unlike a toggle whose
 * result is a single flag: a pin changes the *order* of two lists, and the order
 * lives in the backend's `ORDER BY` — pinned group first, then recency, with
 * sub-agents kept under their parent. Reproducing that here would be a second
 * copy of a sort rule that has to agree with SQL, which is the drift 0011's
 * comment warns about for `PROJECT_SELECT`.
 *
 * The command also emits `sessions:changed`, which `useSessionsSync` already
 * turns into the same invalidation — this one is the local echo, so the row
 * moves on the click rather than on the round trip through the event.
 *
 * A pin that failed says so in a toast: the row's menu has closed by then, and a
 * pin that silently did nothing is a mark you would believe you had made.
 */
export function useSetSessionPinned(): (
	sessionId: string,
	projectId: string,
	pinned: boolean,
) => Promise<void> {
	const queryClient = useQueryClient();

	return useCallback(
		async (sessionId: string, projectId: string, pinned: boolean) => {
			try {
				await cmd.setSessionPinned(sessionId, pinned);
			} catch (err) {
				toastFailure(pinned ? 'Could not pin the session' : 'Could not unpin the session', err);
				return;
			}
			await queryClient.invalidateQueries({ queryKey: queryKeys.sessions(projectId) });
		},
		[queryClient],
	);
}
