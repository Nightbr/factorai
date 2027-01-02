import type { AgentId, AgentOwner, AgentUpdateCheck } from '@factorai/types';
import { SettingRow } from '@factorai/ui';
import { UpdateAgentButton } from '@components/dialog/InstallAgent';
import { AgentCommand } from '@components/settings/AgentCommand';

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
 * What installed this agent, and how to upgrade it: here when the agent can do it
 * itself, in a terminal otherwise (specs/05-features.md F30, ADR-0128, ADR-0129).
 */
export function AgentUpdateRow({
	agent,
	name,
	check,
}: {
	agent: AgentId;
	name: string;
	check: AgentUpdateCheck;
}) {
	if (!check.owner) return null;
	return (
		<SettingRow
			label={check.latest ? `Version ${check.latest} is available` : 'Updates'}
			description={describe(name, check.owner, check)}
			stacked
		>
			{check.command && (
				<div className="flex items-center gap-2">
					<AgentCommand command={check.command} />
					{check.updater === 'ready' && (
						<UpdateAgentButton agent={agent} aria-label={`Update ${name}`}>
							Update
						</UpdateAgentButton>
					)}
				</div>
			)}
		</SettingRow>
	);
}

/** Exported for its test: one sentence or two for each owner and state. */
export function describe(
	name: string,
	owner: AgentOwner,
	{
		state,
		command,
		updater,
		restartsServer,
	}: Pick<AgentUpdateCheck, 'state' | 'command'> &
		Partial<Pick<AgentUpdateCheck, 'updater' | 'restartsServer'>>,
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
	if (updater === 'ready') {
		said.push(
			restartsServer
				? `Update runs this command. It also restarts ${name}'s background server if that is running, which can interrupt the sessions attached to it.`
				: 'Update runs this command. Running sessions are unaffected.',
		);
		return said.join(' ');
	}
	if (updater === 'tooOld') said.push('This version cannot update itself.');
	if (updater === 'notWritable') {
		said.push('You cannot write to its folder, so factorai cannot update it.');
	}
	if (!command) {
		if (state === 'unchecked') said.push('Upgrade it there.');
	} else if (state === 'current') said.push('Its upgrade command is:');
	else said.push('To upgrade, run this in a terminal:');
	return said.join(' ');
}
