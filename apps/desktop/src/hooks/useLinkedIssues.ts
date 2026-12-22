import type {
	IssueAnswer,
	IssueScope,
	LinkedIssue,
	ProjectTracker,
	Tracker,
} from '@factorai/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useMemo } from 'react';
import { useActiveProject } from '@hooks/useActiveProject';
import { useIssueTracker } from '@hooks/useIssueTracker';
import { openFirst } from '@lib/issues';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

/** How often the tracker is asked about the linked issues while they are on screen.
 *  A minute, as for pull requests: an issue moves when somebody moves it. */
const ISSUE_POLL_MS = 60_000;

/** Whose issues the tab shows: the session's in front, or the project's. */
export function useIssueScope(): IssueScope | null {
	const { projectId } = useActiveProject();
	const { sessionId } = useParams({ strict: false }) as { sessionId?: string };
	return useMemo(() => {
		if (sessionId) return { kind: 'session', id: sessionId };
		return projectId ? { kind: 'project', id: projectId } : null;
	}, [sessionId, projectId]);
}

/**
 * The linked issues, and whether their tracker still answers for them (F34).
 *
 * **Two questions, because one of them can wait for a network.** What is linked
 * comes from the store and paints at once, offline included. The refresh writes
 * what the tracker says into that store, and only its state comes back here.
 *
 * Only the tab in front mounts this, and the global focus rule
 * (`lib/queryFocus.ts`) stops the poll while the window is in the background.
 */
export function useLinkedIssues(
	projectId: string,
	source: ProjectTracker & { tracker: Tracker },
	scope: IssueScope,
): {
	linked: LinkedIssue[] | undefined;
	answer: IssueAnswer | undefined;
	/** The store or the command failed. What a tracker answers is never one. */
	error: Error | null;
} {
	const queryClient = useQueryClient();
	const { tracker } = source;
	const stored = useQuery({
		queryKey: queryKeys.linkedIssues(tracker, scope),
		queryFn: () => cmd.linkedIssues(tracker, scope),
		staleTime: 0,
	});
	const refresh = useQuery({
		queryKey: queryKeys.issueRefresh(source, scope),
		queryFn: async () => {
			const answer = await cmd.refreshIssues(projectId, scope, false);
			await queryClient.invalidateQueries({ queryKey: queryKeys.linkedIssues(tracker, scope) });
			// A forge also says what the repository is called now.
			void queryClient.invalidateQueries({ queryKey: queryKeys.projectTrackers() });
			return answer;
		},
		staleTime: ISSUE_POLL_MS,
		refetchInterval: ISSUE_POLL_MS,
		refetchOnWindowFocus: true,
		retry: false,
	});
	const linked = useMemo(() => (stored.data ? openFirst(stored.data) : undefined), [stored.data]);
	return { linked, answer: refresh.data, error: stored.error ?? refresh.error };
}

/** The refresh button: the same question, and one that may ask the human to
 *  unlock their keychain, because they are there to answer. */
export function useRefreshIssues(): () => void {
	const queryClient = useQueryClient();
	const scope = useIssueScope();
	const { projectId } = useActiveProject();
	const source = useIssueTracker();
	return () => {
		if (!scope || !projectId || !source?.tracker) return;
		const { tracker } = source;
		// A search that failed is asked again too.
		void queryClient.invalidateQueries({ queryKey: queryKeys.issueSearches() });
		void queryClient
			.fetchQuery({
				queryKey: queryKeys.issueRefresh(source, scope),
				queryFn: () => cmd.refreshIssues(projectId, scope, true),
				staleTime: 0,
				retry: false,
			})
			.then(() =>
				queryClient.invalidateQueries({ queryKey: queryKeys.linkedIssues(tracker, scope) }),
			)
			.catch(() => undefined);
	};
}
