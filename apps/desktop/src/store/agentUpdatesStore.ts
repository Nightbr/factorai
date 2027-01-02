import type { AgentId, AgentUpdateCheck } from '@factorai/types';
import { create } from 'zustand';

/**
 * What the last check said about each agent's version (specs/05-features.md F30,
 * ADR-0128).
 *
 * Beside `updaterStore`, and for its reason (ADR-0050): the badge in the file
 * panel's footer and the card in Settings → Agents show one answer, and neither
 * starts a check by being mounted. Not persisted, because an agent can be updated
 * while factorai is closed.
 */
interface AgentUpdatesState {
	checks: Partial<Record<AgentId, AgentUpdateCheck>>;
	/** A check of every agent is out. */
	checking: boolean;
	setChecking: (checking: boolean) => void;
	record: (agent: AgentId, check: AgentUpdateCheck) => void;
}

export const useAgentUpdatesStore = create<AgentUpdatesState>((set) => ({
	checks: {},
	checking: false,
	setChecking: (checking) => set({ checking }),
	record: (agent, check) =>
		set(({ checks }) => ({ checks: { ...checks, [agent]: withLastAnswer(checks[agent], check) } })),
}));

/**
 * A feed that does not answer does not take back what it said before. The badge
 * would otherwise go away on a train and come back at the next station. A different
 * version installed since makes the old answer about something else.
 */
export function withLastAnswer(
	last: AgentUpdateCheck | undefined,
	next: AgentUpdateCheck,
): AgentUpdateCheck {
	if (next.state !== 'unanswered' || last?.state !== 'available') return next;
	if (last.status.version !== next.status.version || last.owner !== next.owner) return next;
	return { ...next, state: last.state, latest: last.latest };
}
