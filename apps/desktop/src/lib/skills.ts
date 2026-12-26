import type { AgentId, Skill } from '@factorai/types';
import { isBuiltIn } from './builtInCommands';

/** What each CLI wants in front of a skill's name. Codex reads `/name` as a
 *  command and refuses it (F3, ADR-0107). */
function skillSigil(agent: AgentId | null) {
	return agent === 'codex' ? '$' : '/';
}

interface SkillToken {
	start: number;
	end: number;
	query: string;
}

/**
 * The skill name being typed at the caret, or null.
 *
 * It starts a word and the caret ends it. A second `/` makes it a path.
 */
export function skillTokenAt(
	text: string,
	caret: number,
	agent: AgentId | null,
): SkillToken | null {
	const start = text.slice(0, caret).search(/\S*$/);
	const token = text.slice(start, caret);
	const opens = token[0] === '/' || token[0] === skillSigil(agent);
	if (!opens || token.includes('/', 1) || /^\S/.test(text.slice(caret))) return null;
	return { start, end: caret, query: token.slice(1) };
}

interface SkillMatches {
	skills: Skill[];
	/** The first one starts with what was typed, so Enter may take it. A match
	 *  from the middle of a name waits for an arrow, and so does every match for
	 *  one of the CLI's own commands: `/plugin` is not `plugin-authoring`. */
	leads: boolean;
}

/** The skills a token names: exact, then by prefix, then anywhere in a name.
 *  Within each, the CLI's own order. */
export function matchSkills(
	skills: readonly Skill[],
	token: string,
	agent: AgentId | null,
): SkillMatches {
	const q = token.slice(1).toLowerCase();
	const tiers: [Skill[], Skill[], Skill[]] = [[], [], []];
	for (const skill of skills) {
		const names = [skill.name, ...skill.aliases].map((n) => n.toLowerCase());
		if (names.includes(q)) tiers[0].push(skill);
		// A plugin's skill is `plugin:skill`, and either half can be typed.
		else if (names.some((n) => n.startsWith(q) || n.includes(`:${q}`))) tiers[1].push(skill);
		else if (names.some((n) => n.includes(q))) tiers[2].push(skill);
	}
	const leads = tiers[0].length + tiers[1].length > 0 && !isBuiltIn(token, agent);
	return { skills: tiers.flat(), leads };
}

/** Whether the text already calls this skill in the words its CLI reads, so
 *  that inserting it would add nothing. */
export function callsSkill(token: string, skill: Skill, agent: AgentId | null) {
	return [skill.name, ...skill.aliases].some((name) => token === skillSigil(agent) + name);
}

/** The text with the token replaced by a call, and where the caret goes. */
export function insertSkill(
	text: string,
	token: { start: number; end: number },
	skill: Skill,
	agent: AgentId | null,
) {
	const call = `${text.slice(0, token.start)}${skillSigil(agent)}${skill.name}`;
	const rest = text.slice(token.end);
	return { text: `${call}${rest.startsWith(' ') ? '' : ' '}${rest}`, caret: call.length + 1 };
}
