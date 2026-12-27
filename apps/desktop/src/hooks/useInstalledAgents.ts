import type { AgentId } from '@factorai/types';
import { useQueries } from '@tanstack/react-query';
import { AGENTS } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

/** The same probe the Agents section shows, cached forever per session; saving
 *  an override invalidates the key. */
function useAgentProbes() {
	return useQueries({
		queries: AGENTS.map(({ id }) => ({
			queryKey: queryKeys.agentCli(id),
			queryFn: () => cmd.checkAgentCli(id),
			staleTime: Number.POSITIVE_INFINITY,
			retry: false,
		})),
		combine: (results) => ({
			found: AGENTS.filter((_, i) => results[i]?.data?.installed).map((a) => a.id),
			pending: results.some((r) => r.isPending),
		}),
	});
}

/**
 * Which agents this machine can start (F30 § "An agent that is not installed").
 *
 * The launch menu and the settings card read one probe, so they can never
 * disagree about what is installed. Until the probes answer, the list is what a
 * fresh install has: Claude — so the single-agent UI is what paints first and a
 * second agent's affordances appear rather than flicker away.
 */
export function useInstalledAgents(): readonly AgentId[] {
	const { found, pending } = useAgentProbes();
	return found.length === 0 && pending ? ['claude'] : found;
}

/** The ones a probe has found, and nothing guessed meanwhile: for a surface that
 *  is about to run them (F36). */
export function useDetectedAgents(): readonly AgentId[] {
	return useAgentProbes().found;
}
