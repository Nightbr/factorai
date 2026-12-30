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

	it('does not give a renamed file what was typed in one that had the name before', () => {
		useDraftStore.setState({ drafts: { '/p/a.ts': draft('a'), '/p/b.ts': draft('gone') } });
		moveDrafts('/p/a.ts', '/p/b.ts');
		expect(useDraftStore.getState().drafts).toEqual({ '/p/b.ts': draft('a') });

		useDraftStore.setState({ drafts: { '/p/b.ts': draft('gone') } });
		moveDrafts('/p/a.ts', '/p/b.ts');
		expect(useDraftStore.getState().drafts).toEqual({});
	});
});
