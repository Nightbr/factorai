import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cmd } from '@lib/tauri';
import { emptyDraft, useChatStore } from './chatStore';

vi.mock('@lib/tauri', () => ({ cmd: { sendChat: vi.fn() } }));

const state = useChatStore.getState;
describe('session chat drafts (F3)', () => {
	beforeEach(() => {
		useChatStore.setState({ open: {}, drafts: {} });
		vi.resetAllMocks();
	});

	it('keeps the other session intact when an in-flight Codex adopts its thread id', async () => {
		state().show('new', true);
		state().edit('new', { text: 'Review' });
		state().attach('new', [{ path: '/repo/a.rs' }]);
		state().edit('other', { text: 'Later' });
		const result = state().send('new', 'pty');
		const duplicate = state().send('new', 'pty');
		state().rebind('new', 'thread');
		expect(state().open).toEqual({ thread: true });
		expect(state().drafts.new).toBeUndefined();
		expect(state().drafts.thread.pending).toBe(true);
		await Promise.all([result, duplicate]);
		expect(cmd.sendChat).toHaveBeenCalledTimes(1);
		expect(state().drafts.thread).toEqual(emptyDraft);
		expect(state().drafts.other.text).toBe('Later');
	});

	it('retains the original prompt on failure after id adoption', async () => {
		vi.mocked(cmd.sendChat).mockRejectedValueOnce({
			kind: 'InvalidInput',
			message: 'Check Terminal',
		});
		state().show('new', true);
		state().edit('new', { text: 'Look here' });
		const mention = { path: '/repo/a.rs', lineStart: 2, lineEnd: 4 };
		state().attach('new', [mention]);
		const result = state().send('new', 'pty');
		state().rebind('new', 'thread');
		state().edit('thread', { text: 'conflicting edit' });
		await result;
		expect(state().drafts.thread).toMatchObject({
			text: 'Look here',
			mentions: [mention],
			error: 'Check Terminal',
		});
		expect(state().drafts.new).toBeUndefined();
	});

	it('collapses equivalent Windows paths, keeps distinct ranges and rejects an oversized batch', () => {
		const path = 'C:\\work\\foo.rs';
		state().attach('s', [{ path }, { path: 'c:/WORK/foo.rs' }, { path, lineStart: 1, lineEnd: 3 }]);
		expect(state().drafts.s.mentions).toHaveLength(2);
		expect(() =>
			state().attach(
				's',
				Array.from({ length: 31 }, (_, i) => ({ path: `C:/work/file-${i}` })),
			),
		).toThrow('32');
		expect(state().drafts.s.mentions).toHaveLength(2);
	});

	it('keeps lines of a file chosen outside the checkout attachable, and no other file', () => {
		const path = '/home/alice/Downloads/a.csv';
		const lines = { lineStart: 1, lineEnd: 3 };
		state().attach('s', [{ path, external: true }]);
		state().attach('s', [{ path, ...lines }, { path: '/repo/b.ts' }]);
		expect(state().drafts.s.mentions).toEqual([
			{ path, external: true },
			{ path, ...lines, external: true },
			{ path: '/repo/b.ts' },
		]);
	});

	it('counts distinct image files and rejects the whole batch when it exceeds four', () => {
		const paths = ['a.png', 'b.Jpg', 'c.WEBP', 'd.jpeg', 'a.png', 'doc.md'];
		state().attach(
			's',
			paths.map((path) => ({ path })),
		);
		expect(state().drafts.s.mentions).toHaveLength(5);
		expect(() =>
			state().attach('s', [{ path: 'extra.ts' }, { path: '/tmp/image.png', external: true }]),
		).toThrow('four images');
		expect(state().drafts.s.mentions).toHaveLength(5);
	});
});
