import type { Issue, IssueStateKind, LinkedIssue } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { openFirst, promptLine } from './issues';

function linked(key: string, stateKind: IssueStateKind, missing = false): LinkedIssue {
	const issue = { key, stateKind, missing } as Issue;
	return { issue, links: [] };
}

describe('openFirst', () => {
	it('puts what is settled or gone last, and keeps the order otherwise', () => {
		const order = openFirst([
			linked('A-1', 'completed'),
			linked('A-2', 'backlog'),
			linked('A-3', 'started', true),
			linked('A-4', 'started'),
			linked('A-5', 'duplicate'),
			linked('A-6', 'triage'),
		]).map((l) => l.issue.key);
		expect(order).toEqual(['A-2', 'A-4', 'A-6', 'A-1', 'A-3', 'A-5']);
	});
});

describe('promptLine', () => {
	const url = 'https://linear.app/acme/issue/BIL-142/retries';

	it('is key, title and URL, ready to be typed after', () => {
		expect(promptLine({ key: 'BIL-142', title: 'Retries are doubled', url })).toBe(
			`BIL-142 Retries are doubled ${url} `,
		);
	});

	it('cannot send the prompt or drive the terminal', () => {
		const title = 'Retries\r\nrm -rf /\u001b[201~\u2028are\u0000 \u202edoubled\u009b2J';
		const line = promptLine({ key: 'BIL-142', title, url });
		expect(line).toBe(`BIL-142 Retries rm -rf / [201~ are doubled 2J ${url} `);
	});
});
