import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { STEPS, parse, stepsFrom } from './gate.mjs';

const quality = readFileSync(new URL('../.github/workflows/quality.yml', import.meta.url), 'utf8');

describe('the gate', () => {
	it('is run by Quality command for command, less the end-to-end suite', () => {
		for (const step of STEPS.filter((step) => step.ci !== false)) {
			assert.ok(quality.includes(`run: ${step.run}\n`), `quality.yml does not run: ${step.run}`);
		}
		assert.deepEqual(
			STEPS.filter((step) => step.ci === false).map((step) => step.name),
			['e2e'],
		);
	});

	it('starts with the install and ends with the Rust tests', () => {
		assert.equal(STEPS[0].run, 'pnpm install --frozen-lockfile');
		assert.equal(STEPS.at(-1).run, 'cargo test');
	});

	it('names every check once', () => {
		const names = STEPS.map((step) => step.name);
		assert.equal(new Set(names).size, names.length);
	});

	it('can start at a check, after the one before it was fixed', () => {
		assert.deepEqual(
			stepsFrom('unused').map((step) => step.name),
			['unused', 'fmt', 'clippy', 'cargo-test'],
		);
		assert.equal(stepsFrom(undefined).length, STEPS.length);
	});

	it('runs everything, lists, or starts at a check, and refuses the rest', () => {
		assert.equal(parse([]).steps, STEPS);
		assert.equal(parse(['--list']).list, true);
		assert.equal(parse(['--from', 'fmt']).steps[0].name, 'fmt');
		assert.throws(() => parse(['--form', 'lint']), /Expected nothing, --list or --from <check>/);
		assert.throws(() => parse(['--from']), /Expected nothing/);
		assert.throws(() => parse(['lint']), /Expected nothing/);
	});

	it('says which checks exist when asked to start at one that does not', () => {
		assert.throws(
			() => stepsFrom('linting'),
			/No check is called "linting"\. They are: install, format,/,
		);
	});
});
