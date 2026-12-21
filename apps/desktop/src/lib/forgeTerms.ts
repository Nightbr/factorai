import type { Forge } from '@factorai/types';

/** What a forge calls the things the PR tab lists, and the CLI it reads them
 *  through (F33, ADR-0082). GitHub's words when the forge is not known yet. */
export interface ForgeTerms {
	name: string;
	cli: 'gh' | 'glab';
	cliName: string;
	/** "Pull requests" / "Merge requests": the tab's label. */
	items: string;
	/** "pull request" / "merge request", for a sentence. */
	item: string;
	/** "PR" / "MR": the tab's active name, where four tabs share 288px. */
	short: string;
	/** `#42` on GitHub, `!42` on GitLab: how each forge writes a reference. */
	ref: (n: number) => string;
}

const GITHUB: ForgeTerms = {
	name: 'GitHub',
	cli: 'gh',
	cliName: 'GitHub CLI',
	items: 'Pull requests',
	item: 'pull request',
	short: 'PR',
	ref: (n) => `#${n}`,
};

const GITLAB: ForgeTerms = {
	name: 'GitLab',
	cli: 'glab',
	cliName: 'GitLab CLI',
	items: 'Merge requests',
	item: 'merge request',
	short: 'MR',
	ref: (n) => `!${n}`,
};

export function forgeTerms(forge: Forge | null | undefined): ForgeTerms {
	return forge === 'gitLab' ? GITLAB : GITHUB;
}
