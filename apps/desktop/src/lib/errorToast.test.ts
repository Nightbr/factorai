import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));
const showErrorNotice = vi.hoisted(() => vi.fn());
vi.mock('@factorai/ui', () => ({ toast, Button: () => null }));
vi.mock('@lib/errorNotice', () => ({ showErrorNotice }));
const currentSituation = vi.hoisted(() => vi.fn(() => ({})));
vi.mock('@lib/crashContext', () => ({ currentSituation, buildContext: vi.fn() }));

import { reportUnexpected, toastFailure, toastNotice } from './errorToast';

/** What the module asks the page: is there a toaster? */
function withToaster(mounted: boolean) {
	vi.stubGlobal('document', { querySelector: () => (mounted ? {} : null) });
}

interface Raised {
	title: { props: { count: number } };
	options: { id: string; duration: number; onDismiss: () => void };
}

/** The toasts raised so far, as what sonner was handed. */
function raised(): Raised[] {
	return toast.error.mock.calls.map(([title, options]) => ({ title, options }) as Raised);
}

beforeEach(() => {
	withToaster(true);
	currentSituation.mockClear();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('toastFailure', () => {
	it('gives the reason under the title, and leaves after ten seconds', () => {
		toastFailure('Could not start a session', { kind: 'NotFound', message: '/gone is missing' });
		expect(toast.error).toHaveBeenCalledWith(
			'Could not start a session',
			expect.objectContaining({ description: '/gone is missing', duration: 10_000 }),
		);
	});

	it('is one toast per title, so a second failure replaces the first', () => {
		toastFailure('Could not copy the path', new Error('a'));
		toastFailure('Could not copy the path', new Error('b'));
		expect(new Set(raised().map((t) => t.options.id)).size).toBe(1);
	});

	it('falls back to the raw card when no toaster would show it', () => {
		withToaster(false);
		toastFailure('Could not copy the details', new Error('refused'));
		expect(toast.error).not.toHaveBeenCalled();
		expect(showErrorNotice).toHaveBeenCalledWith('Could not copy the details: refused');
	});
});

describe('reportUnexpected', () => {
	it('stays until closed, and counts repeats on one toast', () => {
		const err = new TypeError('boom');
		reportUnexpected(err, 'repeat');
		reportUnexpected(err, 'repeat');
		expect(raised().map((t) => t.title.props.count)).toEqual([1, 2]);
		expect(raised().map((t) => t.options.duration)).toEqual([Infinity, Infinity]);
		expect(new Set(raised().map((t) => t.options.id)).size).toBe(1);
	});

	it('reads what the app was doing once, when the error first came', () => {
		reportUnexpected(new Error('x'), 'moment');
		reportUnexpected(new Error('x'), 'moment');
		expect(currentSituation).toHaveBeenCalledTimes(1);
	});

	it('starts again from one after it was closed', () => {
		reportUnexpected(new Error('x'), 'closed');
		for (const t of raised()) t.options.onDismiss();
		reportUnexpected(new Error('x'), 'closed');
		expect(raised().map((t) => t.title.props.count)).toEqual([1, 1]);
		// A toast of its own: sonner still holds the closed one for a moment.
		expect(new Set(raised().map((t) => t.options.id)).size).toBe(2);
	});

	it('hands the whole text to the raw card when there is no toaster', () => {
		withToaster(false);
		reportUnexpected(new Error('x'), '[error] Error: x\nstack');
		expect(showErrorNotice).toHaveBeenCalledWith('[error] Error: x\nstack');
	});
});

describe('toastNotice', () => {
	it('stays until closed', () => {
		toastNotice('The window was reloaded', 'Your sessions kept running.');
		expect(toast.warning).toHaveBeenCalledWith(
			'The window was reloaded',
			expect.objectContaining({ duration: Number.POSITIVE_INFINITY }),
		);
	});
});
