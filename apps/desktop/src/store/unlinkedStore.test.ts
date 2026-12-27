import { beforeEach, describe, expect, it } from 'vitest';
import { type Unlinked, useUnlinkedStore } from './unlinkedStore';

const unlinked = (number: number): Unlinked => {
	const url = `https://github.com/acme/foo/pull/${number}`;
	const link = { url, forge: 'gitHub', repository: 'acme/foo', number, linkedAt: 1 } as const;
	const unread = { source: 'hand', state: 'missing', message: null } as const;
	return {
		reference: `#${number}`,
		links: [{ ...link, ...unread, pullRequest: null, stack: null }],
	};
};
const one = unlinked(42);
const other = unlinked(9);
const references = () => useUnlinkedStore.getState().unlinked.map((u) => u.reference);

describe('useUnlinkedStore', () => {
	beforeEach(() => useUnlinkedStore.setState({ sessionId: 's1', unlinked: [] }));

	it('keeps each unlink until it is undone', () => {
		const { add, remove, enter } = useUnlinkedStore.getState();
		add('s1', one);
		add('s1', other);
		enter('s1');
		expect(references()).toEqual(['#42', '#9']);
		remove(one);
		expect(references()).toEqual(['#9']);
		add('s1', unlinked(9));
		expect(references()).toEqual(['#9']);
	});

	it('forgets them when the session is left, for another one or for none', () => {
		const { add, enter } = useUnlinkedStore.getState();
		add('s1', one);
		enter(null);
		enter('s1');
		expect(references()).toEqual([]);
		// One that lands late is not of the session in front.
		add('s2', one);
		expect(references()).toEqual([]);
	});
});
