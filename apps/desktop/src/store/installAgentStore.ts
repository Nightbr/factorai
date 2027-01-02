import type { AgentId, TerminalId, TerminalStatusDto } from '@factorai/types';
import { create } from 'zustand';
import { AGENTS } from '@lib/agents';

/** What is done to an agent: put it here, or bring it to its latest version. */
export type AgentTask = 'install' | 'update';

/** Where one install or update is, from the question to its answer (F30). */
export type InstallStep =
	| { at: 'confirm' }
	/** No terminal yet while it is starting. */
	| { at: 'running'; terminalId?: TerminalId }
	/** It ended, and the agent is being looked for. */
	| { at: 'looking' }
	/** The agent is found, and after an update its version moved, or `unsure` whether
	 *  it did. `ended` is how the run did, when not cleanly. */
	| { at: 'installed'; version: string | null; ended?: 'failed' | 'cancelled'; unsure?: boolean }
	/** It finished, and the agent is still not found, or still at its version. */
	| { at: 'notFound' }
	| { at: 'failed' }
	| { at: 'cancelled' };

/**
 * The dialog of an install or an update, shared by every door onto it: an agent's
 * card in Settings and the first-run hero (F30, ADR-0127, ADR-0129). Mounted once,
 * at the app shell.
 */
interface InstallAgentState {
	/** Which agent the dialog is about; null while it is closed. */
	agent: AgentId | null;
	task: AgentTask;
	/** The version an update started from. Null for an install, and for an update
	 *  that outlived the renderer. */
	from: string | null;
	step: InstallStep;
	open: (agent: AgentId) => void;
	/** An update starts at once, unless there is something to `ask` first: the
	 *  button named what it runs. */
	openUpdate: (agent: AgentId, from: string | null, ask: boolean) => void;
	close: () => void;
	go: (step: InstallStep) => void;
	/** Show the dialog again over a run that outlived the renderer. */
	adoptLive: (live: TerminalStatusDto[]) => void;
}

/** What Rust calls the PTY of a run, and the key its xterm is pooled under. */
export function runKey(task: AgentTask, agent: AgentId): string {
	return `${task}:${agent}`;
}

export const useInstallAgentStore = create<InstallAgentState>((set) => ({
	agent: null,
	task: 'install',
	from: null,
	step: { at: 'confirm' },
	open: (agent) => set({ agent, task: 'install', from: null, step: { at: 'confirm' } }),
	openUpdate: (agent, from, ask) =>
		set({ agent, task: 'update', from, step: { at: ask ? 'confirm' : 'running' } }),
	close: () => set({ agent: null }),
	go: (step) => set({ step }),
	adoptLive: (live) => {
		for (const { id: terminalId, kind, clientKey } of live) {
			if (kind !== 'installer') continue;
			for (const task of ['install', 'update'] as const) {
				const agent = AGENTS.find((a) => runKey(task, a.id) === clientKey)?.id;
				if (agent) set({ agent, task, from: null, step: { at: 'running', terminalId } });
			}
		}
	},
}));
