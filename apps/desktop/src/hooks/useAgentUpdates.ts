import type { AgentId, AgentUpdateCheck, ClaudeCliStatus } from '@factorai/types';
import type { QueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { AGENTS } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { distro } from '@lib/wsl';
import { useAgentUpdatesStore } from '@store/agentUpdatesStore';

/** An agent with a newer release than the one installed. */
export interface AgentUpdate {
	id: AgentId;
	name: string;
	from: string;
	to: string;
}

/** The newest check of each agent. An older one that ends later is about a binary
 *  the settings no longer name. */
const newest = new Map<AgentId, number>();

/**
 * Ask whether one agent has a newer release (F30, ADR-0128).
 *
 * Silent when it fails, as the app's own background check is (F14). Not in a WSL
 * window, whose agents are in the distribution (ADR-0098).
 *
 * Returns what this check found, or null without an answer.
 */
export async function checkAgentUpdate(
	client: QueryClient,
	agent: AgentId,
): Promise<AgentUpdateCheck | null> {
	if (distro) return null;
	const turn = (newest.get(agent) ?? 0) + 1;
	newest.set(agent, turn);
	try {
		const check = await cmd.checkAgentUpdate(agent);
		if (newest.get(agent) !== turn) return check;
		const key = queryKeys.agentCli(agent);
		// An agent that is there for the rest of the app, and is missing or mute for
		// this check, is most likely being upgraded at this moment.
		if (client.getQueryData<ClaudeCliStatus>(key)?.version && !check.status.version) return check;
		useAgentUpdatesStore.getState().record(agent, check);
		// The check read the version again, so every surface that shows it has it.
		client.setQueryData(key, check.status);
		return check;
	} catch (error) {
		console.error(`update check of ${agent} failed`, error);
		return null;
	}
}

export async function checkAgentUpdates(client: QueryClient): Promise<void> {
	if (distro) return;
	const { setChecking } = useAgentUpdatesStore.getState();
	setChecking(true);
	await Promise.all(AGENTS.map(({ id }) => checkAgentUpdate(client, id)));
	setChecking(false);
}

/**
 * Look again at the versions installed, without the network. Claude Code updates
 * itself in the background, so an update found hours ago may be in already.
 */
export async function reviewAgentUpdates(client: QueryClient, updates: AgentUpdate[]) {
	await Promise.all(
		updates.map(async ({ id, from }) => {
			const status = await cmd.checkAgentCli(id).catch(() => null);
			if (status?.version && status.version !== from) await checkAgentUpdate(client, id);
		}),
	);
}

function agentUpdates(checks: Partial<Record<AgentId, AgentUpdateCheck>>): AgentUpdate[] {
	return AGENTS.flatMap(({ id, name }) => {
		const check = checks[id];
		if (check?.state !== 'available' || !check.latest || !check.status.version) return [];
		return [{ id, name, from: check.status.version, to: check.latest }];
	});
}

export function useAgentUpdates(): AgentUpdate[] {
	const checks = useAgentUpdatesStore((s) => s.checks);
	return useMemo(() => agentUpdates(checks), [checks]);
}
