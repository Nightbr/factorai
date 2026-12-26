import type { Skill } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { callsSkill, insertSkill, matchSkills, skillTokenAt } from './skills';

function skill(name: string, aliases: string[] = []): Skill {
	return { name, aliases, description: '', argumentHint: null, source: 'project' };
}

describe('skillTokenAt', () => {
	const at = (text: string, agent: 'claude' | 'codex' = 'claude') =>
		skillTokenAt(text, text.length, agent)?.query ?? null;

	it('opens at the start of a word, anywhere in the message', () => {
		expect(at('/')).toBe('');
		expect(at('/dep')).toBe('dep');
		expect(at('please run /dep')).toBe('dep');
		expect(at('first line\n/dep')).toBe('dep');
	});

	it('leaves paths, fractions and addresses alone', () => {
		expect(at('/Users/me')).toBeNull();
		expect(at('and/or')).toBeNull();
		expect(at('https://factorai.build')).toBeNull();
		expect(at('/deploy now')).toBeNull();
	});

	it('takes `$` in Codex only', () => {
		expect(at('$dep', 'codex')).toBe('dep');
		expect(at('/dep', 'codex')).toBe('dep');
		expect(at('$dep')).toBeNull();
	});

	it('needs the caret at the end of the word', () => {
		expect(skillTokenAt('/deploy now', 3, 'claude')).toBeNull();
		expect(skillTokenAt('/dep now', 4, 'claude')).toEqual({ start: 0, end: 4, query: 'dep' });
	});
});

describe('matchSkills', () => {
	const list = [skill('issue-to-pr'), skill('team:ask-for-help'), skill('pr-review', ['review'])];
	const names = (query: string) =>
		matchSkills(list, `/${query}`, 'claude').skills.map((s) => s.name);

	it('lists everything for an empty query, in the order it came', () => {
		expect(names('')).toEqual(['issue-to-pr', 'team:ask-for-help', 'pr-review']);
	});

	it('puts a prefix before a match inside a name', () => {
		expect(names('pr')).toEqual(['pr-review', 'issue-to-pr']);
	});

	it('finds an alias, a plugin and the skill inside it, whatever the case', () => {
		expect(names('Review')).toEqual(['pr-review']);
		expect(names('team')).toEqual(['team:ask-for-help']);
		expect(names('ask')).toEqual(['team:ask-for-help']);
		expect(matchSkills(list, '/ask', 'claude').leads).toBe(true);
	});

	it("does not lead when the text is one of the CLI's own commands", () => {
		const leads = (token: string, agent: 'claude' | 'codex') =>
			matchSkills([skill('plugin-authoring'), skill('review-agent')], token, agent).leads;
		expect(leads('/plugin', 'claude')).toBe(false);
		expect(leads('/plug', 'claude')).toBe(true);
		expect(leads('/review', 'codex')).toBe(false);
		expect(leads('$review', 'codex')).toBe(true);
	});

	it('does not lead with a match from the middle of a name', () => {
		expect(names('help')).toEqual(['team:ask-for-help']);
		expect(matchSkills(list, '/help', 'claude').leads).toBe(false);
		expect(matchSkills(list, '/compact', 'claude')).toEqual({ skills: [], leads: false });
	});
});

describe('callsSkill', () => {
	it('knows a finished call, by name or alias', () => {
		const review = skill('pr-review', ['review']);
		expect(callsSkill('/pr-review', review, 'claude')).toBe(true);
		expect(callsSkill('/review', review, 'claude')).toBe(true);
		expect(callsSkill('/pr-rev', review, 'claude')).toBe(false);
	});

	it('does not take `/name` for a call in Codex', () => {
		expect(callsSkill('/deploy', skill('deploy'), 'codex')).toBe(false);
		expect(callsSkill('$deploy', skill('deploy'), 'codex')).toBe(true);
	});
});

describe('insertSkill', () => {
	it('writes what each CLI reads, with room for arguments', () => {
		const token = { start: 4, end: 8 };
		expect(insertSkill('run /dep', token, skill('deploy'), 'claude')).toEqual({
			text: 'run /deploy ',
			caret: 12,
		});
		expect(insertSkill('run /dep', token, skill('deploy'), 'codex').text).toBe('run $deploy ');
	});

	it('does not double a space that is already there', () => {
		expect(insertSkill('/dep now', { start: 0, end: 4 }, skill('deploy'), 'claude')).toEqual({
			text: '/deploy now',
			caret: 8,
		});
	});
});
