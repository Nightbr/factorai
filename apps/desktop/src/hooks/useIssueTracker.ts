import type { ProjectTracker } from '@factorai/types';
import { useQuery } from '@tanstack/react-query';
import { useActiveProject } from '@hooks/useActiveProject';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

/** The choice of a project that does not make its own (F34). Changes only when
 *  Settings writes it or the Linear connection comes or goes, and both
 *  invalidate this key. */
export function useDefaultTracker() {
	return useQuery({
		queryKey: queryKeys.defaultTracker(),
		queryFn: () => cmd.defaultTracker(),
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
}

const NO_TRACKER: ProjectTracker = { tracker: null, repository: null };

/** How often the remotes are read again: one is added or changed in a terminal,
 *  which tells nobody. */
const REMOTE_POLL_MS = 60_000;

/**
 * The tracker of the project on screen, and its repository on a forge (ADR-0096).
 * `undefined` until it is known.
 *
 * Rust resolves it, because a forge's is read from the project's remotes: with
 * GitHub as the default, a project hosted elsewhere has none.
 */
export function useIssueTracker(): ProjectTracker | undefined {
	const { project } = useActiveProject();
	const fallback = useDefaultTracker();
	const own = project?.tracker ?? null;
	const resolved = useQuery({
		queryKey: queryKeys.projectTracker(project?.id ?? null, own, fallback.data),
		queryFn: () => cmd.projectTracker(project?.id ?? ''),
		enabled: project !== undefined && (own !== null || fallback.data !== undefined),
		staleTime: REMOTE_POLL_MS,
		refetchInterval: REMOTE_POLL_MS,
		refetchOnWindowFocus: true,
		retry: false,
	});
	if (!project) return undefined;
	if (resolved.data) return resolved.data;
	return resolved.isError || fallback.isError ? NO_TRACKER : undefined;
}
