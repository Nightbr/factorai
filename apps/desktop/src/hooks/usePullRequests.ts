import type { PullRequests } from '@factorai/types';
import { useQuery } from '@tanstack/react-query';
import { useActiveCheckout } from '@hooks/useActiveCheckout';
import { useGitStatus } from '@hooks/useGitStatus';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { usePanelStore } from '@store/panelStore';
import { usePrefsStore } from '@store/prefsStore';

/** How often the PR tab asks `gh` again while it is the tab in front (F33).
 *  A minute: CI moves in minutes, and each ask is a network round trip that
 *  counts against the account's API budget. */
const PR_POLL_MS = 60_000;

/**
 * The pull requests on the branch of the checkout the panel shows (F33).
 *
 * **Asked once when the panel opens, then every minute only while the PR tab
 * is in front**, and never while the window is in the background (the global
 * focus rule, `lib/queryFocus.ts`). The first answer is also what decides
 * whether there is a PR tab at all: Rust answers `noForge` without starting
 * `gh`, so a checkout on any other host costs one cheap call.
 *
 * Keyed by the branch, so checking out another one (a HEAD change) asks again
 * at once rather than at the next tick.
 */
export function usePullRequests(): {
	data: PullRequests | undefined;
	/** The checkout's remote is on a forge we read (GitHub or GitLab),
	 *  whatever its CLI could say about it. */
	onForge: boolean;
	/** No answer yet for this checkout and branch, and none failed: the tab
	 *  cannot be decided either way, so a stored `pr` holds rather than falling
	 *  back to Files for the length of a `gh` round trip. */
	settling: boolean;
} {
	const { root } = useActiveCheckout();
	const show = usePrefsStore((s) => s.showPullRequests);
	const panelOpen = usePanelStore((s) => s.open);
	const active = usePanelStore((s) => s.tab === 'pr');
	const { status } = useGitStatus();
	const branch = status?.branch ?? null;

	const query = useQuery({
		queryKey: queryKeys.pullRequests(root ?? '', branch),
		queryFn: () => cmd.forgePullRequests(root ?? ''),
		// Waits for the git status so the key has its branch: otherwise the first
		// answer lands under `null` and is asked for again a moment later.
		enabled: show && panelOpen && Boolean(root) && status !== undefined,
		staleTime: PR_POLL_MS,
		// Only while the last answer came from a forge: a stored `pr` on any other
		// host draws Files, and nothing on screen would be refreshed.
		refetchInterval: (q) =>
			active && q.state.data && isForgeStatus(q.state.data.status) ? PR_POLL_MS : false,
		refetchOnWindowFocus: active,
		retry: false,
	});

	const data = show ? query.data : undefined;
	return {
		data,
		onForge: data !== undefined && isForgeStatus(data.status),
		settling: show && data === undefined && !query.isError,
	};
}

/** Every answer that comes from a forge's remote. `detached` is not one: Rust
 *  answers it before it looks at the remote, so it says nothing about the host. */
function isForgeStatus(status: PullRequests['status']): boolean {
	return status !== 'noForge' && status !== 'noRepository' && status !== 'detached';
}
