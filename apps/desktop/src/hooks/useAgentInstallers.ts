import type { AgentId, AgentInstaller } from '@factorai/types';
import { useQueries } from '@tanstack/react-query';
import { AGENTS } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

/**
 * What would install each agent (F30 § "Installing an agent", ADR-0127).
 *
 * `null` is an agent an install could not make found, because its path is
 * overridden. Absent is not known yet. In a WSL window it is the distribution's
 * installer, since its backend answers (ADR-0098).
 */
export function useAgentInstallers(): Partial<Record<AgentId, AgentInstaller | null>> {
	return useQueries({
		queries: AGENTS.map(({ id }) => ({
			queryKey: queryKeys.agentInstaller(id),
			queryFn: () => cmd.agentInstaller(id),
			staleTime: Number.POSITIVE_INFINITY,
			retry: false,
		})),
		combine: (results) => Object.fromEntries(AGENTS.map(({ id }, i) => [id, results[i]?.data])),
	});
}
