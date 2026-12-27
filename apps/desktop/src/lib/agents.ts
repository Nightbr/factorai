import type { AgentId } from '@factorai/types';

/**
 * The agents factorai knows, in the order the Agents section shows them
 * (F30, ADR-0060). A mirror of `agents::registry()` in Rust: the id is the
 * `agent` column value, the name is what the UI calls it, and `signIn` is the
 * command typed for you when a profile is signed out (F36).
 */
export const AGENTS: readonly { id: AgentId; name: string; binary: string; signIn: string }[] = [
	{ id: 'claude', name: 'Claude Code', binary: 'claude', signIn: 'claude auth login' },
	{ id: 'codex', name: 'Codex', binary: 'codex', signIn: 'codex login' },
];

export function agentName(id: AgentId | string | null | undefined): string {
	return AGENTS.find((a) => a.id === id)?.name ?? String(id ?? '');
}

export function signInCommand(id: AgentId): string {
	return AGENTS.find((a) => a.id === id)?.signIn ?? id;
}
