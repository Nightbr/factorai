import {
	Button,
	type ButtonProps,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@factorai/ui';
import type { AgentId, TerminalExitEvent } from '@factorai/types';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { AgentCommand } from '@components/settings/AgentCommand';
import {
	attachStream,
	disposeTerminal,
	fitToHost,
	getOrCreateTerm,
	showOnly,
} from '@components/terminal/Terminal';
import { useAgentInstallers } from '@hooks/useAgentInstallers';
import { checkAgentUpdate } from '@hooks/useAgentUpdates';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { AGENTS } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { countsAsWorking } from '@lib/quitConfirm';
import { cmd, events } from '@lib/tauri';
import { distro, windowsHost } from '@lib/wsl';
import { useAgentUpdatesStore } from '@store/agentUpdatesStore';
import {
	type AgentTask,
	type InstallStep,
	runKey,
	useInstallAgentStore,
} from '@store/installAgentStore';
import { useTerminalStore } from '@store/terminalStore';

/** The door onto the dialog, wherever an agent is said to be missing. */
export function InstallAgentButton({ agent, ...rest }: { agent: AgentId } & ButtonProps) {
	const open = useInstallAgentStore((s) => s.open);
	return <Button variant="outline" size="sm" onClick={() => open(agent)} {...rest} />;
}

/** Updates an agent with its own updater, from its card (F30 § "Updating an agent"). */
export function UpdateAgentButton({ agent, ...rest }: { agent: AgentId } & ButtonProps) {
	const openUpdate = useInstallAgentStore((s) => s.openUpdate);

	function update() {
		const from = useAgentUpdatesStore.getState().checks[agent]?.status.version ?? null;
		openUpdate(agent, from, interruptsWork(agent));
	}

	return <Button variant="outline" size="sm" onClick={update} {...rest} />;
}

function isAtWork(agent: AgentId): boolean {
	const live = Object.values(useTerminalStore.getState().bySession);
	return live.some((session) => session?.agent === agent && countsAsWorking(session.status));
}

/**
 * Whether an update can end work in progress. A session runs on the version it
 * started with, except one that is attached to a background server the update
 * restarts. Which ones are is the server's to know, so any at work is enough.
 *
 * As far as the last check knows. Rust looks for the server again before it runs.
 */
function interruptsWork(agent: AgentId): boolean {
	const check = useAgentUpdatesStore.getState().checks[agent];
	return Boolean(check?.restartsServer) && isAtWork(agent);
}

/**
 * Installing an agent that is not found (F30 § "Installing an agent", ADR-0127), or
 * updating one that is (§ "Updating an agent", ADR-0129).
 *
 * **One dialog from the question to the answer.** It shows the command and asks,
 * then shows what the command prints, then says whether the agent is there. It
 * cannot be dismissed in between: a run nobody can see or stop is the one state
 * this must not have.
 */
export function InstallAgent() {
	const agent = useInstallAgentStore((s) => s.agent);
	const task = useInstallAgentStore((s) => s.task);
	const queryClient = useQueryClient();

	// Here and not in the dialog: an installer that fails at once has ended before
	// an effect of a dialog that just learned its terminal could listen.
	useEffect(() => {
		let off: (() => void) | undefined;
		let gone = false;
		void events
			.onTerminalExit((exit) => {
				const { agent, step } = useInstallAgentStore.getState();
				if (!agent || step.at !== 'running' || step.terminalId !== exit.id) return;
				void settle(queryClient, agent, endOf(exit));
			})
			.then((fn) => {
				if (gone) fn();
				else off = fn;
			});
		return () => {
			gone = true;
			off?.();
		};
	}, [queryClient]);

	// A distribution's backend ends its runs with its connection, and the exit does not
	// come any more (ADR-0098). The dialog would stay over the way to reconnect.
	useEffect(() => {
		if (!distro) return;
		const subscription = events.onHostDisconnected(() => {
			const { step, go } = useInstallAgentStore.getState();
			if (step.at === 'running') go({ at: 'failed' });
		});
		return () => void subscription.then((off) => off());
	}, []);

	return agent && <InstallDialog key={runKey(task, agent)} agent={agent} task={task} />;
}

type Ended = 'failed' | 'cancelled' | undefined;

function endOf({ killed, code }: TerminalExitEvent): Ended {
	return killed ? 'cancelled' : code === 0 ? undefined : 'failed';
}

/**
 * What an end means. **The probe answers, not the exit code**: a clean exit says
 * the script was satisfied, and only the finder sessions use can say that one
 * could start. It is asked however the installer ended, since one that was
 * cancelled late, or that could not edit a shell's startup file after it put the
 * agent in place, left a working agent.
 *
 * An updated agent was found before as well, so there its version answers. The check
 * that reads it also clears the card and the badge.
 */
async function settle(queryClient: QueryClient, agent: AgentId, ended: Ended) {
	const { task, from, go } = useInstallAgentStore.getState();
	go({ at: 'looking' });
	if (task === 'update') {
		const check = await checkAgentUpdate(queryClient, agent);
		const version = check?.status.version ?? null;
		const newest = check?.state === 'current' || check?.state === 'ahead';
		// Without the version it started from, only the feed can tell, and it may not.
		const unsure = !from && !newest && check?.state !== 'available';
		const moved = from ? version !== from : newest;
		if (version && (moved || unsure)) go({ at: 'installed', version, ended, unsure });
		else go({ at: ended ?? 'notFound' });
		return;
	}
	const status = await queryClient
		.fetchQuery({
			queryKey: queryKeys.agentCli(agent),
			queryFn: () => cmd.checkAgentCli(agent),
			staleTime: 0,
		})
		.catch(() => null);
	if (status?.installed) go({ at: 'installed', version: status.version, ended });
	else go({ at: ended ?? 'notFound' });
}

/** What the vendors' installers change beside their own files. */
function pathChange(binary: string): string {
	return windowsHost
		? `It can also add a folder to your user PATH, so that terminals find ${binary}.`
		: `It can also change your shell's startup files, to put ${binary} on your PATH.`;
}

function foundText(binary: string, { version, ended }: { version: string | null; ended?: Ended }) {
	const found = `Found ${binary}${version ? ` ${version}` : ''}`;
	if (ended === 'failed') {
		return `${found}, so new sessions can use it, but the installer then ended with an error. The output says what it did not finish.`;
	}
	if (ended === 'cancelled') {
		return `${found}, so new sessions can use it, but the installer was stopped before its end.`;
	}
	return `${found}. New sessions can use it now.`;
}

/** Where the run is, which in a WSL window is not where the human looks at it. */
const PLACE = distro ? `in ${distro}` : 'on this computer';
const ALSO_STOPS = distro
	? 'Closing this window also stops it.'
	: 'Quitting factorai also stops it.';

type Words = Record<InstallStep['at'], { title: string; text: string }>;

function installWords(name: string, binary: string, site: string | undefined): Words {
	return {
		confirm: {
			title: `Install ${name}?`,
			text: `This downloads the official ${name} installer${site ? ` from ${site}` : ''} and runs it ${PLACE}. ${pathChange(binary)}`,
		},
		running: { title: `Installing ${name}…`, text: ALSO_STOPS },
		looking: { title: `Installing ${name}…`, text: `Looking for ${binary}…` },
		installed: { title: `${name} is installed`, text: '' },
		notFound: {
			title: `${name} was not found`,
			text: `The installer finished, but ${binary} is in none of the places factorai looks. If the output names a folder, set the path in Settings → Agents.`,
		},
		failed: {
			title: `${name} was not installed`,
			text: 'The installer stopped with an error. You can copy the command and run it in a terminal.',
		},
		cancelled: {
			title: 'Installation cancelled',
			text: `The installer was stopped. Part of ${name} can already be ${PLACE}.`,
		},
	};
}

function updateWords(name: string): Words {
	return {
		confirm: {
			title: `Update ${name} while a session is working?`,
			text: `The update restarts ${name}'s background server if it is running. A session attached to it can lose the work it is doing.`,
		},
		running: { title: `Updating ${name}…`, text: ALSO_STOPS },
		looking: { title: `Updating ${name}…`, text: 'Reading the version installed…' },
		installed: { title: `${name} was updated`, text: '' },
		notFound: {
			title: `${name} was not updated`,
			text: 'The update finished, but factorai finds no newer version. The output can say why.',
		},
		failed: {
			title: `${name} was not updated`,
			text: 'The update stopped with an error. You can copy the command and run it in a terminal.',
		},
		cancelled: {
			title: 'Update cancelled',
			text: 'The update was stopped before the new version was in place.',
		},
	};
}

function updatedText({
	version,
	ended,
	unsure,
}: {
	version: string | null;
	ended?: Ended;
	unsure?: boolean;
}) {
	const now = `Version ${version} is installed`;
	if (unsure) {
		const how = {
			failed: ' It ended with an error.',
			cancelled: ' It was stopped before its end.',
		};
		return `${now}. factorai could not check whether that is the latest.${ended ? how[ended] : ''}`;
	}
	if (ended === 'failed') {
		return `${now}, but the update then ended with an error. The output says what it did not finish.`;
	}
	if (ended === 'cancelled') return `${now}, but the update was stopped before its end.`;
	return `${now}. New sessions use it.`;
}

function InstallDialog({ agent, task }: { agent: AgentId; task: AgentTask }) {
	const step = useInstallAgentStore((s) => s.step);
	const go = useInstallAgentStore((s) => s.go);
	const closeDialog = useInstallAgentStore((s) => s.close);
	const installer = useAgentInstallers()[agent];
	const settings = useSettingsModal();
	const queryClient = useQueryClient();
	const [attempt, setAttempt] = useState(0);
	const [cancelling, setCancelling] = useState(false);
	const [confirmed, setConfirmed] = useState(false);
	const upgrade = useAgentUpdatesStore((s) => s.checks[agent]?.command);
	const { name, binary } = AGENTS.find((a) => a.id === agent) ?? { name: agent, binary: agent };
	const updating = task === 'update';
	const command = updating ? (upgrade ?? `${binary} update`) : installer?.command;
	const busy = step.at === 'running' || step.at === 'looking';
	const words = updating ? updateWords(name) : installWords(name, binary, installer?.site);
	const title =
		step.at === 'installed' && step.unsure ? 'The update has ended' : words[step.at].title;
	const text =
		step.at !== 'installed'
			? words[step.at].text
			: updating
				? updatedText(step)
				: foundText(binary, step);

	function start(confirmed: boolean) {
		disposeTerminal(runKey(task, agent));
		setConfirmed(confirmed);
		setCancelling(false);
		setAttempt((n) => n + 1);
		go({ at: 'running' });
	}

	function cancel() {
		if (step.at === 'running' && step.terminalId) {
			setCancelling(true);
			// Refused, it has gone already. Its exit can have come and gone as well,
			// while the window reloaded, so what it left is looked for without one.
			void cmd.terminalKill(step.terminalId).catch(() => {
				if (useInstallAgentStore.getState().step === step) {
					void settle(queryClient, agent, undefined);
				}
			});
			return;
		}
		// Not started yet: giving up its xterm kills it as soon as it is.
		disposeTerminal(runKey(task, agent));
		go({ at: 'cancelled' });
	}

	function close() {
		disposeTerminal(runKey(task, agent));
		closeDialog();
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !busy && close()}>
			<DialogContent hideClose className="max-w-2xl" data-testid="install-agent">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription aria-live="polite">{text}</DialogDescription>
				</DialogHeader>
				{command && <AgentCommand command={command} testId="install-agent-command" />}
				{step.at !== 'confirm' && (
					<InstallOutput key={attempt} agent={agent} task={task} confirmed={confirmed} />
				)}
				<DialogFooter>
					<Actions
						step={step}
						task={task}
						ready={Boolean(command)}
						cancelling={cancelling}
						onStart={() => start(true)}
						onRetry={() => {
							// A session can have gone to work since the first try.
							if (updating && interruptsWork(agent)) go({ at: 'confirm' });
							else start(false);
						}}
						onCancel={cancel}
						onClose={close}
						onSetPath={() => {
							close();
							settings.open('agents');
						}}
					/>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function Actions({
	step,
	task,
	ready,
	cancelling,
	onStart,
	onRetry,
	onCancel,
	onClose,
	onSetPath,
}: {
	step: InstallStep;
	task: AgentTask;
	/** The command is on screen, so there is something to confirm. */
	ready: boolean;
	cancelling: boolean;
	onStart: () => void;
	onRetry: () => void;
	onCancel: () => void;
	onClose: () => void;
	onSetPath: () => void;
}) {
	const close = (
		<Button variant="outline" onClick={onClose}>
			{step.at === 'confirm' ? 'Cancel' : 'Close'}
		</Button>
	);
	const retry = (
		<>
			{close}
			<Button disabled={!ready} onClick={onRetry}>
				Try again
			</Button>
		</>
	);
	switch (step.at) {
		case 'confirm':
			return (
				<>
					{close}
					<Button disabled={!ready} onClick={onStart}>
						{task === 'update' ? 'Update' : 'Install'}
					</Button>
				</>
			);
		case 'running':
		case 'looking':
			return (
				<Button variant="outline" disabled={cancelling || step.at === 'looking'} onClick={onCancel}>
					{cancelling ? 'Cancelling…' : 'Cancel'}
				</Button>
			);
		case 'installed':
			return <Button onClick={onClose}>Done</Button>;
		case 'notFound':
			if (task === 'update') return retry;
			return (
				<>
					{close}
					<Button onClick={onSetPath}>Set its path</Button>
				</>
			);
		case 'failed':
		case 'cancelled':
			return retry;
	}
}

/**
 * Tab out of the output. xterm keeps Tab for the program it runs. Left to the
 * browser it fails as well: xterm redraws its rows as it loses the focus, and the
 * dialog's focus trap takes rows going away, with nothing focused yet, for the
 * focused element going away.
 */
function tabPast(output: HTMLElement, back: boolean) {
	const buttons = [
		...(output.closest('[role=dialog]')?.querySelectorAll<HTMLElement>('button:enabled') ?? []),
	];
	const isAfter = (button: HTMLElement) =>
		Boolean(output.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING);
	const next = back
		? buttons.filter((button) => !isAfter(button)).at(-1)
		: (buttons.find(isAfter) ?? buttons[0]);
	next?.focus();
}

/**
 * What the installer or the updater prints, in a pooled xterm like every other PTY's. Read-only:
 * the command answers no to what an installer would ask, so a key typed here
 * could only go somewhere nobody meant it to.
 */
function InstallOutput({
	agent,
	task,
	confirmed,
}: {
	agent: AgentId;
	task: AgentTask;
	/** The human was asked about the sessions at work. */
	confirmed: boolean;
}) {
	const ref = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const container = ref.current;
		if (!container) return;
		const { go } = useInstallAgentStore.getState();
		const entry = getOrCreateTerm(runKey(task, agent), container, () => {
			const { step } = useInstallAgentStore.getState();
			return step.at === 'running' ? step.terminalId : undefined;
		});
		if (entry.host.parentElement !== container) container.appendChild(entry.host);
		entry.term.options.disableStdin = true;
		entry.term.options.cursorBlink = false;
		showOnly(container, entry);
		fitToHost(entry);
		let asks = false;
		attachStream(
			entry,
			'installer',
			task === 'update' ? 'Could not start the update' : 'Could not start the installer',
			async (terminalId, cols, rows) => {
				const opts = { terminalId, agent, cols, rows };
				if (task === 'install') await cmd.installAgent(opts);
				else if (!(await cmd.updateAgent(opts, confirmed || !isAtWork(agent)))) {
					// A background server that the last check did not see.
					asks = true;
					throw new Error('It restarts a background server, and a session is working.');
				}
				return () => go({ at: 'running', terminalId });
			},
			undefined,
			() => go({ at: asks ? 'confirm' : 'failed' }),
		);
		const ro = new ResizeObserver(() => fitToHost(entry));
		ro.observe(container);
		return () => ro.disconnect();
	}, [agent, task, confirmed]);

	return (
		<div
			className="h-64 overflow-hidden rounded-md border border-border bg-terminal p-2 focus-within:ring-1 focus-within:ring-ring"
			data-testid="install-agent-output"
			onKeyDownCapture={(event) => {
				if (event.key !== 'Tab') return;
				event.preventDefault();
				event.stopPropagation();
				tabPast(event.currentTarget, event.shiftKey);
			}}
		>
			<div ref={ref} className="relative h-full w-full" />
		</div>
	);
}
