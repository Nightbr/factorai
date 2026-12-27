import { expect, it } from 'vitest';
import { noteCommandFailure, recentCommandFailures } from './commandFailures';

it('keeps the last five, by name and kind and nothing else', () => {
	noteCommandFailure('first', new Error('dropped'));
	for (const command of ['a', 'b', 'c', 'd'])
		noteCommandFailure(command, { kind: 'NotFound', message: '/home/alice/secret is missing' });
	noteCommandFailure('e', 'a bare string');

	const kept = recentCommandFailures();
	expect(kept.map((f) => [f.command, f.kind])).toEqual([
		['a', 'NotFound'],
		['b', 'NotFound'],
		['c', 'NotFound'],
		['d', 'NotFound'],
		['e', 'other'],
	]);
	// A report ends up in a public issue, and a message carries paths.
	expect(JSON.stringify(kept)).not.toContain('secret');
});
