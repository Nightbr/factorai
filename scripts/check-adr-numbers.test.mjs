import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collisions, nextFree } from './check-adr-numbers.mjs';

describe('ADR numbers', () => {
	const none = new Map();

	it('passes when every number has one file', () => {
		assert.deepEqual(collisions(['0001-a.md', '0002-b.md', 'README.md'], none), []);
	});

	it('names every file behind a number claimed twice', () => {
		assert.deepEqual(collisions(['0111-usage.md', '0110-x.md', '0111-chat-folds.md'], none), [
			{ number: '0111', files: ['0111-chat-folds.md', '0111-usage.md'] },
		]);
	});

	it('lets the collisions that already merged stand, and nothing more under them', () => {
		const known = new Map([['0076', ['0076-a.md', '0076-b.md']]]);
		assert.deepEqual(collisions(['0076-a.md', '0076-b.md'], known), []);
		assert.equal(collisions(['0076-a.md', '0076-b.md', '0076-c.md'], known).length, 1);
	});

	it('offers the number after the highest in use', () => {
		assert.equal(nextFree(['0009-a.md', '0110-b.md', '0076-c.md']), '0111');
	});
});
