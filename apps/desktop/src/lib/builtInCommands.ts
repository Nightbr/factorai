import type { AgentId } from '@factorai/types';

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

/**
 * The commands each CLI answers to itself, aliases included (F3, ADR-0107).
 *
 * Neither CLI lists all of them when asked, so they are written down here, from
 * Claude Code 2.1.358 and Codex 0.180.0. Commands that are also skills are left
 * out. A missing name costs little: Enter then offers a skill that starts with
 * it instead of sending it.
 */
const builtIns: Record<AgentId, ReadonlySet<string>> = {
	claude: words(`
		access add-dir advisor agents allowed-tools android app artifacts auto-mode-setup
		autocompact autofix-pr background bg big-bets branch btw buddy bug cd changelog
		checkpoint chrome clear color compact config context continue copy cost
		deep-research desktop diff effort exit export fast feedback focus fork goal
		heapdump help hooks ide import insights install-github-app install-slack-app ios
		keybindings list-agents login logout mcp memory mobile model name new
		notifications output-style passes peers permissions plan plugin powerup
		privacy-settings project quit radio rate-limit-options rc recap release-notes
		reload-plugins reload-skills remote-control remote-env rename reset restart resume
		rewind sandbox scroll-speed settings setup-bedrock setup-vertex share skill-doctor
		skills stats status statusline stickers stop subtask tags tasks team-onboarding
		teleport terminal-setup theme tui ultraplan ultrareview undo update upgrade usage
		usage-credits vim voice web-setup workflows
	`),
	codex: words(`
		agents app approve apps archive btw cd clean clear compact config copy cwd daemon
		daybreak debug-config delete diff dot exit experimental export feedback fork goal
		hooks ide import init keymap logout mcp memories mention model new permissions
		persistent pet pets plan plugins presets ps pwd quit raw rc recap remote rename
		resume review rollout setup-default-sandbox side skills status statusline stop
		subagents theme title tui usage vim voice warnings worktree
	`),
};

/** Whether the text is one of the CLI's own commands, in full. */
export function isBuiltIn(token: string, agent: AgentId | null) {
	return token[0] === '/' && builtIns[agent ?? 'claude'].has(token.slice(1).toLowerCase());
}
