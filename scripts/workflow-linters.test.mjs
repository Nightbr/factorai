import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('the workflow linters', () => {
	// ADR-0119: a finding in Quality has to be a finding on a laptop, and it is
	// only while both install the same two versions.
	it('are the same versions in .mise.toml and in Quality', () => {
		const mise = read('.mise.toml');
		const quality = read('.github/workflows/quality.yml');
		for (const tool of ['actionlint', 'shellcheck']) {
			const pinned = new RegExp(`^${tool} = "([^"]+)"`, 'm').exec(mise)?.[1];
			assert.ok(pinned, `.mise.toml does not pin ${tool}`);
			assert.ok(
				quality.includes(`${tool.toUpperCase()}: ${pinned}\n`),
				`quality.yml does not install ${tool} ${pinned}, the version .mise.toml pins`,
			);
		}
	});
});
