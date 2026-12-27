import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reachesInstaller } from './installer-inputs.mjs';

describe('whether a pull request reaches the installer', () => {
	it('does not when it edits only specs, the site, tests and prose', () => {
		assert.equal(
			reachesInstaller([
				'specs/adr/0117-a-pull-request-builds-the-installer-only-when-it-can-change-it.md',
				'apps/docs/docs/guide/files.md',
				'tests/smoke/chat.spec.ts',
				'tests/fixtures/media/clip.mp4',
				'assets/images/hero.png',
				'.claude/skills/pull-requests/SKILL.md',
				'.github/pull_request_template.md',
				'README.md',
				'playwright.config.ts',
			]),
			false,
		);
	});

	it('does when one file among them is the app', () => {
		assert.equal(reachesInstaller(['specs/04-frontend.md', 'apps/desktop/src/App.tsx']), true);
	});

	it('does for everything the build reads outside the app folder', () => {
		for (const path of [
			'packages/ui/src/button.tsx',
			'pnpm-lock.yaml',
			'package.json',
			'Cargo.lock',
			'rust-toolchain.toml',
			'scripts/write-build-info.mjs',
			'scripts/release/test-installer.ps1',
			'.github/workflows/quality.yml',
			'.github/workflows/wsl-server.yml',
		]) {
			assert.equal(reachesInstaller([path]), true, path);
		}
	});

	it('does for a folder nobody has ruled on', () => {
		assert.equal(reachesInstaller(['tools/new-thing.mjs']), true);
	});

	it('does not mistake a nested file for the prose at the root', () => {
		assert.equal(reachesInstaller(['apps/desktop/README.md']), true);
		assert.equal(reachesInstaller(['apps/desktop/playwright.config.ts']), true);
	});

	it('does when the list is empty or may have been cut short', () => {
		assert.equal(reachesInstaller([]), true);
		assert.equal(reachesInstaller(Array.from({ length: 3000 }, () => 'specs/a.md')), true);
	});
});
