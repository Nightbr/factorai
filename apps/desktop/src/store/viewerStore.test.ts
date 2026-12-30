import { describe, expect, it } from 'vitest';
import {
	nextActivePath,
	useViewerStore,
	type ViewerTab,
	viewerFocusVerdict,
	viewerHandoff,
	withOpenTab,
	withMovedTabs,
	withoutTab,
	withoutTabsUnder,
	withPinnedTab,
} from './viewerStore';

const tab = (path: string, preview = false): ViewerTab => ({ path, preview, diff: null });

describe('withOpenTab', () => {
	it('appends a pinned open', () => {
		expect(withOpenTab([tab('a')], 'b').map((t) => t.path)).toEqual(['a', 'b']);
	});

	it('replaces the preview tab in place rather than growing the strip', () => {
		const tabs = [tab('a'), tab('b', true), tab('c')];
		const next = withOpenTab(tabs, 'd', { preview: true });
		expect(next.map((t) => t.path)).toEqual(['a', 'd', 'c']);
		expect(next[1].preview).toBe(true);
	});

	it('appends a preview when nothing is a preview yet', () => {
		const next = withOpenTab([tab('a')], 'b', { preview: true });
		expect(next.map((t) => t.path)).toEqual(['a', 'b']);
		expect(next[1].preview).toBe(true);
	});

	it('pins a preview tab reopened explicitly', () => {
		const next = withOpenTab([tab('a', true)], 'a');
		expect(next).toHaveLength(1);
		expect(next[0].preview).toBe(false);
	});

	it('never demotes a pinned tab back to a preview', () => {
		const next = withOpenTab([tab('a')], 'a', { preview: true });
		expect(next[0].preview).toBe(false);
	});

	it('carries the mode the file was opened in, and drops it when reopened plain', () => {
		const withDiff = withOpenTab([], 'a', { diff: 'staged' });
		expect(withDiff[0].diff).toBe('staged');
		expect(withOpenTab(withDiff, 'a')[0].diff).toBeNull();
	});
});

describe('withoutTab', () => {
	it('drops the named tab', () => {
		expect(withoutTab([tab('a'), tab('b')], 'a').map((t) => t.path)).toEqual(['b']);
	});

	it('returns the same array when nothing matched', () => {
		const tabs = [tab('a')];
		expect(withoutTab(tabs, 'zzz')).toBe(tabs);
	});
});

describe('withPinnedTab', () => {
	it('pins one tab and leaves the others alone', () => {
		const next = withPinnedTab([tab('a', true), tab('b', true)], 'a');
		expect(next[0].preview).toBe(false);
		expect(next[1].preview).toBe(true);
	});
});

describe('nextActivePath', () => {
	const tabs = [tab('a'), tab('b'), tab('c')];

	it('leaves the active file alone when another tab closes', () => {
		expect(nextActivePath(tabs, 'a', 'c')).toBe('c');
	});

	it('takes the tab that moves into the closed one’s place', () => {
		expect(nextActivePath(tabs, 'b', 'b')).toBe('c');
	});

	it('takes the new last tab when the last one closes', () => {
		expect(nextActivePath(tabs, 'c', 'c')).toBe('b');
	});

	it('closes the viewer when the only tab closes', () => {
		expect(nextActivePath([tab('a')], 'a', 'a')).toBeNull();
	});
});

describe('viewerHandoff', () => {
	const within = (path: string, root: string) => path === root || path.startsWith(`${root}/`);
	const factorai = { projectId: 'p1', root: '/dev/factorai' };
	const panora = { projectId: 'p2', root: '/dev/panora' };
	// The deepest known checkout holding a path, as `checkoutContaining` answers
	// it: a worktree nested in the project folder wins over the folder.
	const checkouts = ['/dev/factorai', '/dev/factorai-wt', '/dev/factorai/.claude/worktrees/x'];
	const owner = (path: string) =>
		checkouts.filter((c) => within(path, c)).sort((a, b) => b.length - a.length)[0] ?? null;
	const handoff = (args: Omit<Parameters<typeof viewerHandoff>[0], 'owner'>) =>
		viewerHandoff({ ...args, owner });

	it('closes a file carried in from another project', () => {
		expect(
			handoff({
				previous: panora,
				next: factorai,
				showing: '/dev/panora/apps/backoffice-api/src/health.module.ts',
				last: undefined,
				within,
			}),
		).toEqual({ kind: 'close' });
	});

	it('restores the new project own last file ahead of the carried one', () => {
		expect(
			handoff({
				previous: panora,
				next: factorai,
				showing: '/dev/panora/a.ts',
				last: '/dev/factorai/b.ts',
				within,
			}),
		).toEqual({ kind: 'restore', path: '/dev/factorai/b.ts' });
	});

	it('keeps a deep link into the checkout the project just resolved to', () => {
		// The two-step resolve for a session in a worktree: same project, new
		// root, and the file is in the tree that arrived.
		expect(
			handoff({
				previous: { projectId: 'p1', root: '/dev/factorai' },
				next: { projectId: 'p1', root: '/dev/factorai-wt' },
				showing: '/dev/factorai-wt/a.ts',
				last: undefined,
				within,
			}),
		).toEqual({ kind: 'keep' });
	});

	it('closes a file from the main checkout when a worktree comes to the front', () => {
		// The leak: carried in, the adopt rule would write it into the worktree's
		// strip, and a close in the main checkout would leave that copy behind.
		expect(
			handoff({
				previous: { projectId: 'p1', root: '/dev/factorai' },
				next: { projectId: 'p1', root: '/dev/factorai-wt' },
				showing: '/dev/factorai/a.ts',
				last: undefined,
				within,
			}),
		).toEqual({ kind: 'close' });
	});

	it('closes a worktree file when the main checkout comes to the front', () => {
		expect(
			handoff({
				previous: { projectId: 'p1', root: '/dev/factorai-wt' },
				next: { projectId: 'p1', root: '/dev/factorai' },
				showing: '/dev/factorai-wt/a.ts',
				last: undefined,
				within,
			}),
		).toEqual({ kind: 'close' });
	});

	it('closes a file from a worktree nested in the project folder', () => {
		// Inside `/dev/factorai` by prefix, but it belongs to the nested worktree.
		expect(
			handoff({
				previous: { projectId: 'p1', root: '/dev/factorai/.claude/worktrees/x' },
				next: { projectId: 'p1', root: '/dev/factorai' },
				showing: '/dev/factorai/.claude/worktrees/x/a.ts',
				last: undefined,
				within,
			}),
		).toEqual({ kind: 'close' });
	});

	it('keeps a file outside every checkout across a checkout change', () => {
		expect(
			handoff({
				previous: { projectId: 'p1', root: '/dev/factorai' },
				next: { projectId: 'p1', root: '/dev/factorai-wt' },
				showing: '/etc/hosts',
				last: undefined,
				within,
			}),
		).toEqual({ kind: 'keep' });
	});

	it('keeps a deep link on the first resolve of a run', () => {
		expect(
			handoff({
				previous: null,
				next: factorai,
				showing: '/dev/factorai/a.ts',
				last: '/dev/factorai/b.ts',
				within,
			}),
		).toEqual({ kind: 'keep' });
	});

	it('restores on launch when the URL names nothing', () => {
		expect(
			handoff({
				previous: null,
				next: factorai,
				showing: null,
				last: '/dev/factorai/b.ts',
				within,
			}),
		).toEqual({ kind: 'restore', path: '/dev/factorai/b.ts' });
	});

	it('does not reopen the file a close just cleared', () => {
		// Same subject, nothing showing: the effect re-ran because `?file=` moved.
		expect(
			handoff({
				previous: factorai,
				next: factorai,
				showing: null,
				last: '/dev/factorai/b.ts',
				within,
			}),
		).toEqual({ kind: 'keep' });
	});

	it('closes nothing when the project switched with an empty viewer', () => {
		expect(
			handoff({ previous: panora, next: factorai, showing: null, last: undefined, within }),
		).toEqual({ kind: 'keep' });
	});
});

describe('viewerFocusVerdict', () => {
	const base = {
		request: '/dev/factorai/Cargo.toml',
		showing: '/dev/factorai/Cargo.toml',
		expanded: false,
		focusInside: false,
	};

	it('takes focus for the file that was just opened', () => {
		expect(viewerFocusVerdict(base)).toBe('take');
	});

	it('waits for the render that shows the requested path', () => {
		// The open navigates and asks in the same call, so one render sees the
		// request with the previous file — or with none at all, which is the
		// first open of a run: it is what mounts the pane.
		expect(viewerFocusVerdict({ ...base, showing: '/dev/factorai/knip.jsonc' })).toBe('wait');
		expect(viewerFocusVerdict({ ...base, showing: null })).toBe('wait');
	});

	it('does nothing without a request — a re-mount is not an open', () => {
		expect(viewerFocusVerdict({ ...base, request: null })).toBe('wait');
	});

	it('leaves focus alone while the expanded modal owns it', () => {
		expect(viewerFocusVerdict({ ...base, expanded: true })).toBe('drop');
	});

	it('leaves focus where it already is inside the pane', () => {
		// Clicking a tab chip opens through the same call: moving focus to the
		// pane would take it off the chip the reader is stepping through.
		expect(viewerFocusVerdict({ ...base, focusInside: true })).toBe('drop');
	});
});

describe('the media handover position', () => {
	it('dies with the tab, so a reopened file starts at the top', () => {
		// F7: playback remembers nothing between opens. The position exists to
		// carry one expand across, not to bookmark a recording.
		useViewerStore.setState({
			checkout: '/p',
			tabsByCheckout: { '/p': [tab('/p/a.mp4'), tab('/p/b.mp4')] },
			activeByCheckout: { '/p': '/p/a.mp4' },
			playback: {
				'/p/a.mp4': { time: 42, playing: true },
				'/p/b.mp4': { time: 7, playing: false },
			},
		});

		useViewerStore.getState().closeTab('/p/a.mp4', '/p/a.mp4');

		const { playback } = useViewerStore.getState();
		expect(playback['/p/a.mp4']).toBeUndefined();
		// The other file's position is untouched — one close is one tab.
		expect(playback['/p/b.mp4']).toEqual({ time: 7, playing: false });
	});
});

describe('withMovedTabs', () => {
	it('moves the renamed file and keeps its place and its pin', () => {
		const tabs = [tab('/p/a.ts'), tab('/p/b.ts', true), tab('/p/c.ts')];
		expect(withMovedTabs(tabs, '/p/b.ts', '/p/z.ts')).toEqual([
			tab('/p/a.ts'),
			tab('/p/z.ts', true),
			tab('/p/c.ts'),
		]);
	});

	it('moves every file under a renamed folder, and not a folder that only starts like it', () => {
		const tabs = [tab('/p/src/a.ts'), tab('/p/src/deep/b.ts'), tab('/p/src-old/c.ts')];
		expect(withMovedTabs(tabs, '/p/src', '/p/lib').map((t) => t.path)).toEqual([
			'/p/lib/a.ts',
			'/p/lib/deep/b.ts',
			'/p/src-old/c.ts',
		]);
	});

	it('turns a moved diff into the file, since git knows it by its old name', () => {
		const diff: ViewerTab = { path: '/p/a.ts', preview: false, diff: 'unstaged' };
		expect(withMovedTabs([diff], '/p/a.ts', '/p/b.ts')[0].diff).toBeNull();
	});

	it('replaces a tab left on a file that had the new name and has gone', () => {
		const tabs = [tab('/p/b.ts'), tab('/p/a.ts')];
		expect(withMovedTabs(tabs, '/p/a.ts', '/p/b.ts')).toEqual([tab('/p/b.ts')]);
	});

	it('returns the same array when nothing moved', () => {
		const tabs = [tab('/p/a.ts')];
		expect(withMovedTabs(tabs, '/p/z.ts', '/p/y.ts')).toBe(tabs);
	});
});

describe('movePaths', () => {
	it('follows a rename in every checkout, and in what a relaunch would reopen', () => {
		useViewerStore.setState({
			tabsByCheckout: { '/p': [tab('/p/a.ts')], '/w': [tab('/p/a.ts'), tab('/w/x.ts')] },
			activeByCheckout: { '/p': '/p/a.ts', '/w': '/w/x.ts' },
			playback: { '/p/a.ts': { time: 4, playing: true } },
			focusRequest: '/p/a.ts',
		});

		useViewerStore.getState().movePaths('/p/a.ts', '/p/b.ts');

		const s = useViewerStore.getState();
		expect(s.tabsByCheckout['/p'].map((t) => t.path)).toEqual(['/p/b.ts']);
		expect(s.tabsByCheckout['/w'].map((t) => t.path)).toEqual(['/p/b.ts', '/w/x.ts']);
		expect(s.activeByCheckout).toEqual({ '/p': '/p/b.ts', '/w': '/w/x.ts' });
		expect(s.playback).toEqual({ '/p/b.ts': { time: 4, playing: true } });
		expect(s.focusRequest).toBe('/p/b.ts');
	});
});

describe('withoutTabsUnder', () => {
	const tabs = [tab('/p/a.ts'), tab('/p/src/b.ts'), tab('/p/src/c.ts'), tab('/p/d.ts')];

	it('shows the next tab kept when the one in front goes with others', () => {
		const left = withoutTabsUnder(tabs, '/p/src', '/p/src/b.ts');
		expect(left.tabs.map((t) => t.path)).toEqual(['/p/a.ts', '/p/d.ts']);
		expect(left.active).toBe('/p/d.ts');
	});

	it('shows the last one kept when nothing follows, and nothing when none is', () => {
		expect(withoutTabsUnder(tabs, '/p/d.ts', '/p/d.ts').active).toBe('/p/src/c.ts');
		expect(withoutTabsUnder(tabs, '/p', '/p/a.ts')).toEqual({ tabs: [], active: null });
	});

	it('leaves the file in front alone when it stays', () => {
		expect(withoutTabsUnder(tabs, '/p/src', '/p/a.ts').active).toBe('/p/a.ts');
	});
});

describe('closeUnder', () => {
	it('closes a deleted file in every checkout, and answers for the one shown', () => {
		useViewerStore.setState({
			checkout: '/p',
			tabsByCheckout: { '/p': [tab('/p/a.ts'), tab('/p/b.ts')], '/w': [tab('/p/a.ts')] },
			activeByCheckout: { '/p': '/p/a.ts', '/w': '/p/a.ts' },
			playback: { '/p/a.ts': { time: 4, playing: true } },
		});

		expect(useViewerStore.getState().closeUnder('/p/a.ts', '/p/a.ts')).toBe('/p/b.ts');

		const s = useViewerStore.getState();
		expect(s.tabsByCheckout).toEqual({ '/p': [tab('/p/b.ts')], '/w': [] });
		expect(s.activeByCheckout).toEqual({ '/p': '/p/b.ts' });
		expect(s.playback).toEqual({});
	});
});
