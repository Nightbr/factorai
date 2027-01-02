import type { AgentId, TerminalId, TerminalStatusDto } from '@factorai/types';
import { create } from 'zustand';
import { AGENTS } from '@lib/agents';

/** Where one install is, from the question to its answer (F30). */
export type InstallStep =
	| { at: 'confirm' }
	/** No terminal yet while it is starting. */
	| { at: 'running'; terminalId?: TerminalId }
	/** It ended, and the agent is being looked for. */
	| { at: 'looking' }
	/** The agent is found. `ended` is how the installer did, when not cleanly. */
	| { at: 'installed'; version: string | null; ended?: 'failed' | 'cancelled' }
	/** It finished, and the agent is still not found. */
	| { at: 'notFound' }
	| { at: 'failed' }
	| { at: 'cancelled' };

/**
 * The install dialog, shared by every door onto it: an agent's card in Settings
 * and the first-run hero (F30, ADR-0127). Mounted once, at the app shell.
 */
interface InstallAgentState {
	/** Which agent the dialog is about; null while it is closed. */
	agent: AgentId | null;
	step: InstallStep;
	open: (agent: AgentId) => void;
	close: () => void;
	go: (step: InstallStep) => void;
	/** Show the dialog again over an installer that outlived the renderer. */
	adoptLive: (live: TerminalStatusDto[]) => void;
}

/** What Rust calls an installer's PTY, and the key its xterm is pooled under. */
export function installKey(agent: AgentId): string {
	return `install:${agent}`;
}

export const useInstallAgentStore = create<InstallAgentState>((set) => ({
	agent: null,
	step: { at: 'confirm' },
	open: (agent) => set({ agent, step: { at: 'confirm' } }),
	close: () => set({ agent: null }),
	go: (step) => set({ step }),
	adoptLive: (live) => {
		for (const { id: terminalId, kind, clientKey } of live) {
			const agent = AGENTS.find((a) => installKey(a.id) === clientKey)?.id;
			if (kind === 'installer' && agent) set({ agent, step: { at: 'running', terminalId } });
		}
	},
}));
