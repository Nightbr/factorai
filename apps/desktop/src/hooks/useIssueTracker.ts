import type { TrackerChoice } from '@factorai/types';
import { useQuery } from '@tanstack/react-query';
import { useActiveProject } from '@hooks/useActiveProject';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

/** The tracker of a project that does not choose its own (F34). Changes only
 *  when Settings writes it or the connection comes or goes, and both invalidate
 *  this key. */
export function useDefaultTracker() {
	return useQuery({
		queryKey: queryKeys.defaultTracker(),
		queryFn: () => cmd.defaultTracker(),
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
}

/** The tracker of the project on screen. `undefined` until it is known. */
export function useIssueTracker(): TrackerChoice | undefined {
	const { project } = useActiveProject();
	const fallback = useDefaultTracker();
	if (!project) return undefined;
	return project.tracker ?? fallback.data ?? (fallback.isError ? 'none' : undefined);
}
