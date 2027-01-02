import type { AgentId, AgentInstaller } from '@factorai/types';
import { useQueries } from '@tanstack/react-query';
import { AGENTS } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { distro } from '@lib/wsl';

/**
 * What would install each agent (F30 § "Installing an agent", ADR-0127).
 *
 * `null` is an agent an install could not make found, because its path is
 * overridden. Absent is not known yet, or a WSL window: its backend has no such
 * command, so none is asked for.
 */
export function useAgentInstallers(): Partial<Record<AgentId, AgentInstaller | null>> {
	return useQueries({
		queries: AGENTS.map(({ id }) => ({
			queryKey: queryKeys.agentInstaller(id),
			queryFn: () => cmd.agentInstaller(id),
			enabled: !distro,
			staleTime: Number.POSITIVE_INFINITY,
			retry: false,
		})),
		combine: (results) => Object.fromEntries(AGENTS.map(({ id }, i) => [id, results[i]?.data])),
	});
}
