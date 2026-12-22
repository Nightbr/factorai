import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { replyEnding, showsEnding } from './paintedReply';

const fixture = (name: string) =>
	readFileSync(resolve(__dirname, '../../../../tests/fixtures/painted-reply', name), 'utf8');

const reply = fixture('reply.md');
/** The reply cut after the line that holds `end`, so that it ends there. */
function upTo(end: string) {
	const at = reply.indexOf(end);
	if (at < 0) throw new Error(`no ${end} in reply.md`);
	return reply.slice(0, reply.indexOf('\n', at));
}

const ENDINGS = {
	'several links': '7e0e00329a',
	'a heading': '## Heading',
	'a list item with a link': '- first item',
	'a task': '- [ ] an open',
	'a nested item': 'nested item',
	'an ordered item': '4. fourth',
	'a quote': '> a quoted',
	'a table row with a link': '| alpha',
	'a table row': '| beta',
	autolinks: 'An autolink',
	'an image, an entity and an escape': 'A local link',
	'one link': '[Official',
};

describe.each(['claude', 'claude-narrow', 'claude-hyperlinks', 'codex', 'codex-narrow'])(
	'a reply painted by %s',
	(name) => {
		const rows = fixture(`${name}.txt`).split('\n');

		it.each(Object.entries(ENDINGS))('shows its ending with %s', (_, end) => {
			const ending = replyEnding(upTo(end));
			// The whole tail, not only the looser last run.
			expect(showsEnding(rows, { ...ending, last: '' })).toBe(true);
		});

		it('does not show an ending that has not painted yet', () => {
			const painted = rows.findIndex((row) => row.includes('Official Codex'));
			expect(showsEnding(rows.slice(0, painted), replyEnding(reply))).toBe(false);
		});
	},
);

describe('showsEnding', () => {
	it('settles for the last cell when a wrapped row interleaves its columns', () => {
		const ending = replyEnding(
			'| Check | Result |\n| --- | --- |\n| the unit suite and types | passed on every platform |',
		);
		const rows = [
			'│ the unit suite  │ passed on every platform │',
			'│ and types       │                          │',
		];
		expect(showsEnding(rows, ending)).toBe(true);
		expect(showsEnding(rows, { ...ending, last: '' })).toBe(false);
	});

	it('has no looser match when nothing is long enough to stand alone', () => {
		const ending = replyEnding('| a | b |\n| --- | --- |\n| one two | three |\n| four | five |');
		expect(ending.last).toBe('');
		expect(showsEnding(['│ four │ something else │ five │'], ending)).toBe(false);
	});

	it.each(['● No', '• No', '  No', '- No'])('finds a short answer alone on its row: %s', (row) => {
		expect(showsEnding(['Welcome', row, ''], replyEnding('No'))).toBe(true);
	});

	it.each(['Nothing to resume', '  2. No', '❯ No', '› No', '> No', 'No, exit'])(
		'does not take CLI chrome for a short answer: %s',
		(row) => {
			expect(showsEnding(['', row, ''], replyEnding('No'))).toBe(false);
		},
	);

	it('finds a short link whose target wraps', () => {
		const ending = replyEnding('[PR](https://github.com/OWNER/REPO/pull/1934)');
		expect(showsEnding(['● PR', '  (https://github.com/OWNER/', '  REPO/pull/1934)'], ending)).toBe(
			true,
		);
		expect(showsEnding(['● PR'], ending)).toBe(true);
	});

	it('finds an answer with no words, and never an empty one', () => {
		expect(showsEnding(['● ✅'], replyEnding('✅'))).toBe(true);
		expect(showsEnding(['● Done'], replyEnding('✅'))).toBe(false);
		expect(showsEnding(['', '●'], replyEnding(''))).toBe(false);
	});
});
