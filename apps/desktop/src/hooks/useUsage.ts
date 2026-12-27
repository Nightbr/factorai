import type { AgentId, AgentUsage, Profile, Project, SessionSummary } from '@factorai/types';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { useActiveProject } from '@hooks/useActiveProject';
import { useDetectedAgents } from '@hooks/useInstalledAgents';
import { reasonOf } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { cmd, events } from '@lib/tauri';
import { endedTurns, isUsageDue, usageProfile } from '@lib/usage';
import { useTerminalStore } from '@store/terminalStore';

/** What asking gave. `failed` is the agent's CLI not answering, or answering in
 *  a form we cannot read: never 0%. */
type Answer = AgentUsage | { state: 'failed'; why: string };

/** One profile's usage as a surface draws it. */
type UsageState = Answer | { state: 'loading' };

export interface ProfileUsage {
	profile: Profile;
	usage: UsageState;
}

const NONE: readonly Profile[] = [];

/** The profiles of the agents on this machine, in the Agents section's order. */
export function useUsageProfiles(): readonly Profile[] {
	const agents = useDetectedAgents();
	const profiles = useQuery({
		queryKey: queryKeys.profiles(),
		queryFn: () => cmd.listProfiles(),
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	return useMemo(
		() => agents.flatMap((agent) => (profiles.data ?? NONE).filter((p) => p.agent === agent)),
		[agents, profiles.data],
	);
}

/** The ones the sidebar shows: one for each agent (F36). */
export function useFooterProfiles(): readonly Profile[] {
	const all = useUsageProfiles();
	const { project } = useActiveProject();
	return useMemo(
		() =>
			[...new Set(all.map((p) => p.agent))].flatMap(
				(agent) => usageProfile(agent, project, all) ?? [],
			),
		[all, project],
	);
}

/**
 * Their usage, asked when nothing younger than `maxAge` is known.
 *
 * **A failure is data, not a query error.** A query that has only ever failed
 * goes back to `pending` each time it asks, and asks on every mount whatever its
 * age. The warning would blink, and opening the popover would start a CLI each
 * time.
 */
export function useProfileUsage(profiles: readonly Profile[], maxAge: number): ProfileUsage[] {
	const answers = useQueries({
		queries: profiles.map(({ id }) => ({
			queryKey: queryKeys.usage(id),
			queryFn: async ({ client }): Promise<Answer> => {
				try {
					const usage = await cmd.profileUsage(id);
					// Asking saved it: a chart that is open has a new point.
					void client.invalidateQueries({ queryKey: queryKeys.usageHistory(id) });
					return usage;
				} catch (e) {
					return { state: 'failed', why: reasonOf(e) };
				}
			},
			staleTime: maxAge,
			retry: false,
		})),
	});
	return profiles.map((profile, i) => ({
		profile,
		usage: answers[i].data ?? { state: 'loading' },
	}));
}

/** How often to look for an answer that is due. Asking is `isUsageDue`'s call. */
const LOOK_EVERY = 10_000;

/**
 * Keep every usage on screen fresh (F36): on a timer while the window is
 * visible, and sooner after a turn.
 *
 * **Not `refetchInterval`.** That one counts from the last answer and knows
 * nothing of a turn, and a turn that ends seconds after an answer still has to
 * be counted once its minute is up.
 */
export function useUsageRefresh(): void {
	const queryClient = useQueryClient();

	useEffect(() => {
		const turnEndedAt = new Map<string, number>();

		function refresh() {
			// `visible`, not focused: a window on the other screen is being read.
			if (document.visibilityState !== 'visible') return;
			const shown = queryClient
				.getQueryCache()
				.findAll({ queryKey: queryKeys.usage(), type: 'active', fetchStatus: 'idle' });
			for (const { queryKey, state } of shown) {
				const turn = turnEndedAt.get(String(queryKey[1]));
				if (!isUsageDue(state.dataUpdatedAt, turn, Date.now())) continue;
				void queryClient.refetchQueries({ queryKey, exact: true });
			}
		}

		/** Read from the caches the sidebar fills. A session the index has not
		 *  seen yet runs under its project's profile. */
		function profileOf(sessionId: string, projectId: string, agent: AgentId) {
			const profiles = queryClient.getQueryData<Profile[]>(queryKeys.profiles()) ?? [];
			const session = queryClient
				.getQueryData<SessionSummary[]>(queryKeys.sessions(projectId))
				?.find((s) => s.id === sessionId);
			const own = profiles.find((p) => p.agent === agent && p.name === session?.profileName);
			if (own) return own;
			const project = queryClient
				.getQueryData<Project[]>(queryKeys.projects())
				?.find((p) => p.id === projectId);
			return usageProfile(agent, project, profiles);
		}

		const timer = setInterval(refresh, LOOK_EVERY);
		document.addEventListener('visibilitychange', refresh);
		const unsubscribe = useTerminalStore.subscribe((state, prev) => {
			if (state.bySession === prev.bySession) return;
			for (const id of endedTurns(prev.bySession, state.bySession)) {
				const { projectId, agent } = prev.bySession[id];
				const profile = agent && profileOf(id, projectId, agent);
				if (profile) turnEndedAt.set(profile.id, Date.now());
			}
			refresh();
		});

		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', refresh);
			unsubscribe();
		};
	}, [queryClient]);

	// An agent found for the first time gets its default profile then, after the
	// list was read (F30).
	useEffect(() => {
		let cancelled = false;
		let off: (() => void) | undefined;
		void events
			.onProfilesChanged(
				() => void queryClient.invalidateQueries({ queryKey: queryKeys.profiles() }),
			)
			.then((unlisten) => {
				if (cancelled) unlisten();
				else off = unlisten;
			});
		return () => {
			cancelled = true;
			off?.();
		};
	}, [queryClient]);
}
