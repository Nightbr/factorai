import { beforeEach, describe, expect, it } from 'vitest';
import { moveDrafts, useDraftStore } from './draftStore';

beforeEach(() => useDraftStore.setState({ drafts: {} }));

const draft = (text: string) => ({ text, base: 'disk' });

describe('moveDrafts', () => {
	it('carries the edits of a renamed file, and of what is in a renamed folder', () => {
		useDraftStore.setState({
			drafts: {
				'/p/src/a.ts': draft('a'),
				'/p/src/deep/b.ts': draft('b'),
				'/p/src-old/c.ts': draft('c'),
			},
		});

		moveDrafts('/p/src', '/p/app');

		expect(useDraftStore.getState().drafts).toEqual({
			'/p/app/a.ts': draft('a'),
			'/p/app/deep/b.ts': draft('b'),
			'/p/src-old/c.ts': draft('c'),
		});
	});
});
