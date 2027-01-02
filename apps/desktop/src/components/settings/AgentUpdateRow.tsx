import type { AgentOwner, AgentUpdateCheck } from '@factorai/types';
import { IconButton, SettingRow } from '@factorai/ui';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { toastFailure } from '@lib/errorToast';
import { copyText } from '@lib/tauri';

/** What the card calls each owner, and whether it says what its latest version is. */
const OWNERS: Record<
	Exclude<AgentOwner, 'native' | 'unknown'>,
	{ name: string; asked: boolean }
> = {
	npm: { name: 'npm', asked: true },
	pnpm: { name: 'pnpm', asked: true },
	bun: { name: 'Bun', asked: true },
	homebrew: { name: 'Homebrew', asked: true },
	winget: { name: 'WinGet', asked: false },
	apt: { name: 'apt', asked: false },
	dnf: { name: 'dnf', asked: false },
	apk: { name: 'apk', asked: false },
	mise: { name: 'mise', asked: false },
	asdf: { name: 'asdf', asked: false },
};

/**
 * What installed this agent, and how to upgrade it
 * (specs/05-features.md F30, ADR-0128).
 */
export function AgentUpdateRow({ name, check }: { name: string; check: AgentUpdateCheck }) {
	if (!check.owner) return null;
	return (
		<SettingRow
			label={check.latest ? `Version ${check.latest} is available` : 'Updates'}
			description={describe(name, check.owner, check)}
			stacked
		>
			{check.command && <Command command={check.command} />}
		</SettingRow>
	);
}

/** Exported for its test: one sentence or two for each owner and state. */
export function describe(
	name: string,
	owner: AgentOwner,
	{ state, command }: Pick<AgentUpdateCheck, 'state' | 'command'>,
): string {
	if (state === 'off') return `Updates are turned off in ${name}'s settings.`;
	if (state === 'held') {
		return 'There is a newer version, and your organization does not allow it yet.';
	}
	if (owner === 'unknown') {
		return 'factorai cannot tell what installed this, so it does not look for a newer version.';
	}
	const said: string[] = [];
	if (state === 'current') said.push('This is the latest version.');
	if (state === 'ahead') said.push('This is newer than the latest version of its release channel.');
	if (owner === 'native') {
		said.push(`Installed with ${name}'s own installer.`);
	} else if (OWNERS[owner].asked) {
		said.push(`Installed with ${OWNERS[owner].name}.`);
	} else {
		const by = OWNERS[owner].name;
		said.push(`Installed with ${by}. factorai cannot ask ${by} for a newer version.`);
	}
	if (!command) {
		if (state === 'unchecked') said.push('Upgrade it there.');
	} else if (state === 'current') said.push('Its upgrade command is:');
	else said.push('To upgrade, run this in a terminal:');
	return said.join(' ');
}

function Command({ command }: { command: string }) {
	const [copied, setCopied] = useState(false);

	async function copy() {
		// A clipboard write can be refused by the platform. Unsaid, the next paste
		// into a terminal is whatever was there before.
		try {
			await copyText(command);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1600);
		} catch (error) {
			toastFailure('Could not copy the command', error);
		}
	}

	return (
		<div className="flex items-center gap-2 rounded border border-border bg-secondary/40 py-1 pr-1 pl-2">
			<code className="min-w-0 flex-1 break-all font-mono text-xs">{command}</code>
			<IconButton
				aria-label={copied ? 'Copied' : 'Copy the command'}
				title={copied ? 'Copied' : 'Copy the command'}
				onClick={() => void copy()}
			>
				{copied ? <Check /> : <Copy />}
			</IconButton>
		</div>
	);
}
