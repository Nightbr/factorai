import { describe, expect, it } from 'vitest';
import { forgeTerms } from '@lib/forgeTerms';

describe('forgeTerms', () => {
	it('names merge requests the GitLab way', () => {
		const t = forgeTerms('gitLab');
		expect([t.items, t.short, t.cli, t.ref(42)]).toEqual(['Merge requests', 'MR', 'glab', '!42']);
	});

	it('falls back to GitHub when the forge is not known yet', () => {
		for (const forge of ['gitHub', null, undefined] as const) {
			const t = forgeTerms(forge);
			expect([t.items, t.short, t.cli, t.ref(42)]).toEqual(['Pull requests', 'PR', 'gh', '#42']);
		}
	});
});
