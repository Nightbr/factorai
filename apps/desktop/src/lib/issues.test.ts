import type { Issue, IssueStateKind, LinkedIssue, Tracker } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { openFirst, opens, promptLine, shownKey } from './issues';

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

describe('shownKey', () => {
	it('is the number in the project’s own repository, and says whose otherwise', () => {
		expect(shownKey({ key: 'Octo/Billing#93' }, 'octo/billing')).toBe('#93');
		expect(shownKey({ key: 'octo/ledger#7' }, 'octo/billing')).toBe('octo/ledger#7');
		expect(shownKey({ key: 'octo/billing#93' }, null)).toBe('octo/billing#93');
		expect(shownKey({ key: 'BIL-142' }, null)).toBe('BIL-142');
	});
});

describe('opens', () => {
	const on = (tracker: Tracker, workspaceId: string, url: string) =>
		opens({ tracker, workspaceId, url });

	it('takes https on the tracker’s own host and nothing else', () => {
		expect(on('linear', 'w-acme', 'https://linear.app/acme/issue/BIL-1')).toBe(true);
		expect(on('github', 'github.com', 'https://github.com/o/r/issues/1')).toBe(true);
		const item = 'https://gitlab.corp/team/sub/svc/-/work_items/1';
		expect(on('gitlab', 'gitlab.corp', item)).toBe(true);
		expect(on('gitlab', 'gitlab.com', item)).toBe(false);
		expect(on('gitlab', 'gitlab.corp', item.replace('https', 'http'))).toBe(true);
		expect(on('gitlab', 'gitlab.com', 'http://gitlab.com/o/r/-/issues/1')).toBe(false);
		expect(on('gitlab', 'gitlab.corp', 'file://gitlab.corp/etc/passwd')).toBe(false);
		expect(on('github', 'ghe.corp', 'https://ghe.corp:8443/o/r/issues/1')).toBe(true);
		for (const url of [
			'/etc/passwd',
			'file:///etc/passwd',
			'http://github.com/o/r/issues/1',
			'https://github.com.evil.test/o/r/issues/1',
			'https://github.com@evil.test/o/r/issues/1',
		]) {
			expect(on('github', 'github.com', url), url).toBe(false);
		}
	});
});
