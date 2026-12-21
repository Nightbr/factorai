import { describe, expect, it } from 'vitest';
import { formatError, reasonOf } from './errors';

describe('formatError', () => {
	it('names the kind and the message of a tagged AppError', () => {
		expect(
			formatError({ kind: 'NotFound', message: 'working directory /gone does not exist' }),
		).toBe('NotFound: working directory /gone does not exist');
	});

	it('does not render an AppError as [object Object]', () => {
		// The regression this exists for: a failed spawn used to print
		// "Failed to spawn claude: [object Object]" into the terminal pane.
		const out = formatError({ kind: 'Process', message: 'spawn: no such file' });
		expect(out).not.toContain('[object Object]');
	});

	it('unwraps an Error to its message', () => {
		expect(formatError(new Error('boom'))).toBe('boom');
	});

	it('passes a string through', () => {
		expect(formatError('plain failure')).toBe('plain failure');
	});

	it('falls back to String() for anything else', () => {
		expect(formatError(42)).toBe('42');
		expect(formatError(null)).toBe('null');
	});

	it('shows what is in an object that is not an AppError', () => {
		expect(formatError({ code: 5 })).toBe('{"code":5}');
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(formatError(circular)).toBe('[object Object]');
	});
});

describe('reasonOf', () => {
	it('leaves the kind out, because the title above it says what failed', () => {
		expect(reasonOf({ kind: 'NotFound', message: 'working directory /gone does not exist' })).toBe(
			'working directory /gone does not exist',
		);
	});

	it('reads anything else the way formatError does', () => {
		expect(reasonOf(new Error('boom'))).toBe('boom');
		expect(reasonOf('plain failure')).toBe('plain failure');
	});
});
