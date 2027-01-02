import {
	Button,
	type ButtonProps,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	IconButton,
} from '@factorai/ui';
import type { AgentId, TerminalExitEvent } from '@factorai/types';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
	attachStream,
	disposeTerminal,
	fitToHost,
	getOrCreateTerm,
	showOnly,
} from '@components/terminal/Terminal';
import { useAgentInstallers } from '@hooks/useAgentInstallers';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { AGENTS } from '@lib/agents';
import { toastFailure } from '@lib/errorToast';
import { isWindows } from '@lib/platform';
import { queryKeys } from '@lib/queryKeys';
import { cmd, copyText, events } from '@lib/tauri';
import { installKey, type InstallStep, useInstallAgentStore } from '@store/installAgentStore';

/** The door onto the dialog, wherever an agent is said to be missing. */
export function InstallAgentButton({ agent, ...rest }: { agent: AgentId } & ButtonProps) {
	const open = useInstallAgentStore((s) => s.open);
	return <Button variant="outline" size="sm" onClick={() => open(agent)} {...rest} />;
}

/**
 * Installing an agent that is not found (F30 § "Installing an agent", ADR-0127).
 *
 * **One dialog from the question to the answer.** It shows the command and asks,
 * then shows what the command prints, then says whether the agent is there. It
 * cannot be dismissed in between: a run nobody can see or stop is the one state
 * this must not have.
 */
export function InstallAgent() {
	const agent = useInstallAgentStore((s) => s.agent);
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

	return agent && <InstallDialog key={agent} agent={agent} />;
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
 */
async function settle(queryClient: QueryClient, agent: AgentId, ended: Ended) {
	const { go } = useInstallAgentStore.getState();
	go({ at: 'looking' });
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
	return isWindows()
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

function InstallDialog({ agent }: { agent: AgentId }) {
	const step = useInstallAgentStore((s) => s.step);
	const go = useInstallAgentStore((s) => s.go);
	const closeDialog = useInstallAgentStore((s) => s.close);
	const installer = useAgentInstallers()[agent];
	const settings = useSettingsModal();
	const queryClient = useQueryClient();
	const [attempt, setAttempt] = useState(0);
	const [cancelling, setCancelling] = useState(false);
	const { name, binary } = AGENTS.find((a) => a.id === agent) ?? { name: agent, binary: agent };
	const busy = step.at === 'running' || step.at === 'looking';
	const copy = {
		confirm: {
			title: `Install ${name}?`,
			text: `This downloads the official ${name} installer${installer ? ` from ${installer.site}` : ''} and runs it on this computer. ${pathChange(binary)}`,
		},
		running: { title: `Installing ${name}…`, text: 'Quitting factorai also stops it.' },
		looking: { title: `Installing ${name}…`, text: `Looking for ${binary}…` },
		installed: {
			title: `${name} is installed`,
			text: step.at === 'installed' ? foundText(binary, step) : '',
		},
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
			text: `The installer was stopped. Part of ${name} can already be on this computer.`,
		},
	}[step.at] satisfies { title: string; text: string };

	function start() {
		disposeTerminal(installKey(agent));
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
		disposeTerminal(installKey(agent));
		go({ at: 'cancelled' });
	}

	function close() {
		disposeTerminal(installKey(agent));
		closeDialog();
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !busy && close()}>
			<DialogContent hideClose className="max-w-2xl" data-testid="install-agent">
				<DialogHeader>
					<DialogTitle>{copy.title}</DialogTitle>
					<DialogDescription aria-live="polite">{copy.text}</DialogDescription>
				</DialogHeader>
				{installer && <Command text={installer.command} />}
				{step.at !== 'confirm' && <InstallOutput key={attempt} agent={agent} />}
				<DialogFooter>
					<Actions
						step={step}
						ready={Boolean(installer)}
						cancelling={cancelling}
						onStart={start}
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
	ready,
	cancelling,
	onStart,
	onCancel,
	onClose,
	onSetPath,
}: {
	step: InstallStep;
	/** The command is on screen, so there is something to confirm. */
	ready: boolean;
	cancelling: boolean;
	onStart: () => void;
	onCancel: () => void;
	onClose: () => void;
	onSetPath: () => void;
}) {
	const close = (
		<Button variant="outline" onClick={onClose}>
			{step.at === 'confirm' ? 'Cancel' : 'Close'}
		</Button>
	);
	switch (step.at) {
		case 'confirm':
			return (
				<>
					{close}
					<Button disabled={!ready} onClick={onStart}>
						Install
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
			return (
				<>
					{close}
					<Button onClick={onSetPath}>Set its path</Button>
				</>
			);
		case 'failed':
		case 'cancelled':
			return (
				<>
					{close}
					<Button disabled={!ready} onClick={onStart}>
						Try again
					</Button>
				</>
			);
	}
}

/** The command, whole, from the question to the end: it is what was agreed to,
 *  and after a failure it is what to run by hand. */
function Command({ text }: { text: string }) {
	const [copied, setCopied] = useState(false);

	async function copy() {
		try {
			await copyText(text);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1600);
		} catch (err) {
			// A clipboard write can be refused by the platform.
			toastFailure('Could not copy the command', err);
		}
	}

	return (
		<div className="flex items-center gap-2 rounded-md bg-secondary px-3 py-2">
			<code
				className="min-w-0 flex-1 select-text break-all font-mono text-secondary-foreground text-xs"
				data-testid="install-agent-command"
			>
				{text}
			</code>
			<IconButton aria-label="Copy the command" title="Copy the command" onClick={copy}>
				{copied ? <Check className="text-primary" /> : <Copy />}
			</IconButton>
		</div>
	);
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
 * What the installer prints, in a pooled xterm like every other PTY's. Read-only:
 * the command answers no to what an installer would ask, so a key typed here
 * could only go somewhere nobody meant it to.
 */
function InstallOutput({ agent }: { agent: AgentId }) {
	const ref = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const container = ref.current;
		if (!container) return;
		const { go } = useInstallAgentStore.getState();
		const entry = getOrCreateTerm(installKey(agent), container, () => {
			const { step } = useInstallAgentStore.getState();
			return step.at === 'running' ? step.terminalId : undefined;
		});
		if (entry.host.parentElement !== container) container.appendChild(entry.host);
		entry.term.options.disableStdin = true;
		entry.term.options.cursorBlink = false;
		showOnly(container, entry);
		fitToHost(entry);
		attachStream(
			entry,
			'installer',
			'Could not start the installer',
			async (terminalId, cols, rows) => {
				await cmd.installAgent({ terminalId, agent, cols, rows });
				return () => go({ at: 'running', terminalId });
			},
			undefined,
			() => go({ at: 'failed' }),
		);
		const ro = new ResizeObserver(() => fitToHost(entry));
		ro.observe(container);
		return () => ro.disconnect();
	}, [agent]);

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
