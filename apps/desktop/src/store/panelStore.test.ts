import { describe, expect, it } from 'vitest';
import {
	clampDetailHeight,
	clampPanelWidth,
	clampShellHeight,
	clampViewerHeight,
	DEFAULT_VIEWER_HEIGHT,
	MAX_VIEWER_HEIGHT,
	MIN_VIEWER_HEIGHT,
	DEFAULT_DETAIL_HEIGHT,
	DEFAULT_PANEL_WIDTH,
	DEFAULT_SHELL_HEIGHT,
	MAX_DETAIL_HEIGHT,
	MAX_PANEL_WIDTH,
	MAX_SHELL_HEIGHT,
	MIN_DETAIL_HEIGHT,
	MIN_PANEL_WIDTH,
	MIN_SHELL_HEIGHT,
	usePanelStore,
	withExpanded,
} from './panelStore';

describe('clampPanelWidth', () => {
	it('passes through widths inside the range', () => {
		expect(clampPanelWidth(300)).toBe(300);
		expect(clampPanelWidth(MIN_PANEL_WIDTH)).toBe(MIN_PANEL_WIDTH);
		expect(clampPanelWidth(MAX_PANEL_WIDTH)).toBe(MAX_PANEL_WIDTH);
	});

	it('clamps a drag past either end', () => {
		expect(clampPanelWidth(10)).toBe(MIN_PANEL_WIDTH);
		expect(clampPanelWidth(-500)).toBe(MIN_PANEL_WIDTH);
		expect(clampPanelWidth(5000)).toBe(MAX_PANEL_WIDTH);
	});

	it('takes a shell-relative ceiling over the historical one (ADR-0037)', () => {
		expect(clampPanelWidth(5000, 820)).toBe(820);
		expect(clampPanelWidth(700, 820)).toBe(700);
	});

	it('lets the floor win over a ceiling below it', () => {
		expect(clampPanelWidth(400, 100)).toBe(MIN_PANEL_WIDTH);
	});

	it('rounds sub-pixel drag deltas', () => {
		expect(clampPanelWidth(301.4)).toBe(301);
		expect(clampPanelWidth(301.6)).toBe(302);
	});

	it('falls back to the default for a non-finite width', () => {
		// A persisted NaN (or a pointer event mid-teardown) shouldn't collapse
		// the panel to zero.
		expect(clampPanelWidth(Number.NaN)).toBe(DEFAULT_PANEL_WIDTH);
		expect(clampPanelWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_PANEL_WIDTH);
	});
});

describe('clampShellHeight', () => {
	it('passes through heights inside the range', () => {
		expect(clampShellHeight(300)).toBe(300);
		expect(clampShellHeight(MIN_SHELL_HEIGHT)).toBe(MIN_SHELL_HEIGHT);
		expect(clampShellHeight(MAX_SHELL_HEIGHT)).toBe(MAX_SHELL_HEIGHT);
	});

	it('clamps a drag past either end', () => {
		// Dragged to nothing, the shell is still running and still consuming its
		// PTY — an invisible pane is not a closed one (F23).
		expect(clampShellHeight(0)).toBe(MIN_SHELL_HEIGHT);
		expect(clampShellHeight(9000)).toBe(MAX_SHELL_HEIGHT);
	});

	it('falls back to the default for a non-finite height', () => {
		expect(clampShellHeight(Number.NaN)).toBe(DEFAULT_SHELL_HEIGHT);
	});
});

describe('clampDetailHeight', () => {
	it('passes through heights inside the range', () => {
		expect(clampDetailHeight(240)).toBe(240);
		expect(clampDetailHeight(MIN_DETAIL_HEIGHT)).toBe(MIN_DETAIL_HEIGHT);
		expect(clampDetailHeight(MAX_DETAIL_HEIGHT)).toBe(MAX_DETAIL_HEIGHT);
	});

	it('clamps a drag past either end', () => {
		// The floor matters more here than for width: dragged to nothing, the
		// commit detail would still be mounted and fetching, just invisible.
		expect(clampDetailHeight(0)).toBe(MIN_DETAIL_HEIGHT);
		expect(clampDetailHeight(-200)).toBe(MIN_DETAIL_HEIGHT);
		expect(clampDetailHeight(5000)).toBe(MAX_DETAIL_HEIGHT);
	});

	it('rounds sub-pixel drag deltas', () => {
		expect(clampDetailHeight(200.4)).toBe(200);
		expect(clampDetailHeight(200.6)).toBe(201);
	});

	it('falls back to the default for a non-finite height', () => {
		expect(clampDetailHeight(Number.NaN)).toBe(DEFAULT_DETAIL_HEIGHT);
		expect(clampDetailHeight(Number.POSITIVE_INFINITY)).toBe(DEFAULT_DETAIL_HEIGHT);
	});
});

/**
 * Revealing a path (F19) expands a whole ancestor chain, most of which is
 * usually open already — which is the entire reason `toggleExpanded` is the
 * wrong tool for it.
 */
describe('withExpanded', () => {
	it('adds every path', () => {
		expect([...withExpanded(undefined, ['/p', '/p/src'])]).toEqual(['/p', '/p/src']);
	});

	it('leaves the ones already open open', () => {
		const before = new Set(['/p', '/p/src']);
		expect([...withExpanded(before, ['/p', '/p/src', '/p/src/lib'])]).toEqual([
			'/p',
			'/p/src',
			'/p/src/lib',
		]);
	});

	it('never mutates the set it was given', () => {
		const before = new Set(['/p']);
		withExpanded(before, ['/p/src']);
		expect([...before]).toEqual(['/p']);
	});
});

describe('clampViewerHeight', () => {
	it('passes through heights inside the range', () => {
		expect(clampViewerHeight(300)).toBe(300);
		expect(clampViewerHeight(MIN_VIEWER_HEIGHT)).toBe(MIN_VIEWER_HEIGHT);
		expect(clampViewerHeight(MAX_VIEWER_HEIGHT)).toBe(MAX_VIEWER_HEIGHT);
	});

	it('clamps a drag past either end, and a number that is not one', () => {
		expect(clampViewerHeight(0)).toBe(MIN_VIEWER_HEIGHT);
		expect(clampViewerHeight(4000)).toBe(MAX_VIEWER_HEIGHT);
		expect(clampViewerHeight(Number.NaN)).toBe(DEFAULT_VIEWER_HEIGHT);
	});
});

describe('movePaths', () => {
	it('keeps a renamed folder open and selected, with what is open inside it', () => {
		usePanelStore.setState({
			expandedByCheckout: { '/p': new Set(['/p', '/p/src', '/p/src/lib', '/p/src-old']) },
			selectedPaths: new Set(['/p/src/a.ts', '/p/README.md']),
			anchorPath: '/p/src/a.ts',
		});

		usePanelStore.getState().movePaths('/p/src', '/p/app');

		const s = usePanelStore.getState();
		expect([...s.expandedByCheckout['/p']]).toEqual(['/p', '/p/app', '/p/app/lib', '/p/src-old']);
		expect([...s.selectedPaths]).toEqual(['/p/app/a.ts', '/p/README.md']);
		expect(s.anchorPath).toBe('/p/app/a.ts');
	});
});

describe('dropPaths', () => {
	it('forgets a deleted folder and what was open or selected in it', () => {
		usePanelStore.setState({
			expandedByCheckout: { '/p': new Set(['/p', '/p/src', '/p/src/lib', '/p/src-old']) },
			selectedPaths: new Set(['/p/src/a.ts', '/p/README.md']),
			anchorPath: '/p/src/a.ts',
		});

		usePanelStore.getState().dropPaths('/p/src');

		const s = usePanelStore.getState();
		expect([...s.expandedByCheckout['/p']]).toEqual(['/p', '/p/src-old']);
		expect([...s.selectedPaths]).toEqual(['/p/README.md']);
		expect(s.anchorPath).toBeNull();
	});
});

describe('showing another checkout', () => {
	const selected = () => [...usePanelStore.getState().selectedPaths];

	it('drops what was selected in the one before', () => {
		usePanelStore.setState({ shownRoot: null, selectedPaths: new Set() });
		usePanelStore.getState().showRoot('/p');
		usePanelStore.getState().select('/p/a.ts');
		usePanelStore.getState().showRoot('/p');
		expect(selected()).toEqual(['/p/a.ts']);

		// A linked worktree can be inside the main checkout, or around it.
		usePanelStore.getState().showRoot('/p/.wt/x');
		expect(selected()).toEqual([]);
		usePanelStore.getState().select('/p/.wt/x/a.ts');
		usePanelStore.getState().showRoot('/p');
		expect(selected()).toEqual([]);
	});

	it('gives up a name being typed in the one before', () => {
		usePanelStore.setState({ shownRoot: '/p' });
		usePanelStore
			.getState()
			.startCreating('/p', { kind: 'file', parent: '/p/src', from: '/p/src' });
		expect(usePanelStore.getState().expandedByCheckout['/p']).toContain('/p/src');
		usePanelStore.getState().showRoot('/q');
		expect(usePanelStore.getState().creating).toBeNull();
	});

	it('keeps what a reveal selected before the panel opened on it', () => {
		usePanelStore.setState({ shownRoot: '/p', selectedPaths: new Set(['/q/b.ts']) });
		usePanelStore.getState().showRoot('/q');
		expect(selected()).toEqual(['/q/b.ts']);
	});
});
