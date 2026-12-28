#!/usr/bin/env node
/**
 * The gate: every check a task passes before it is called done, in order.
 *
 * This is the one place the list is written. AGENTS.md, CONTRIBUTING.md and
 * the quality-gate skill say `pnpm gate` and explain why each check exists.
 * `.github/workflows/quality.yml` runs the same commands as separate steps, so
 * a red one is named on the pull request, and `gate.test.mjs` fails when the
 * two lists part.
 *
 *   pnpm gate               all of it, stopping at the first check that fails
 *   pnpm gate --from lint   the same, starting at one check
 *   pnpm gate --list        the checks and their commands
 *
 * It runs for longer than ten minutes, so an agent starts it in the
 * background.
 */

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RUST = 'apps/desktop/src-tauri';

/**
 * In the order they run. `ci: false` marks the one check Quality leaves out,
 * and quality.yml says why.
 */
export const STEPS = [
	{ name: 'install', run: 'pnpm install --frozen-lockfile' },
	{ name: 'format', run: 'pnpm format:check' },
	{ name: 'bytes', run: 'pnpm bytes:check' },
	{ name: 'adr', run: 'pnpm adr:check' },
	{ name: 'actions', run: 'pnpm actions:check' },
	{ name: 'lint', run: 'pnpm lint' },
	{ name: 'typecheck', run: 'pnpm typecheck' },
	{ name: 'test', run: 'pnpm test' },
	{ name: 'e2e', run: 'pnpm e2e', ci: false },
	{ name: 'deps', run: 'pnpm deps:check' },
	{ name: 'unused', run: 'pnpm deps:unused' },
	{ name: 'fmt', run: 'cargo fmt --check', cwd: RUST },
	{ name: 'clippy', run: 'cargo clippy --all-targets -- -D warnings', cwd: RUST },
	{ name: 'cargo-test', run: 'cargo test', cwd: RUST },
];

/** The steps from `name` to the end, or all of them without a name. */
export function stepsFrom(name, steps = STEPS) {
	if (name === undefined) return steps;
	const at = steps.findIndex((step) => step.name === name);
	if (at < 0) {
		throw new Error(
			`No check is called "${name}". They are: ${steps.map((step) => step.name).join(', ')}.`,
		);
	}
	return steps.slice(at);
}

/**
 * What a command line asks for. Anything it does not know is refused: a
 * mistyped `--from` that ran the whole gate would look like the resume it was
 * meant to be.
 */
export function parse(argv) {
	if (argv.length === 0) return { steps: STEPS };
	if (argv.length === 1 && argv[0] === '--list') return { list: true };
	if (argv.length === 2 && argv[0] === '--from') return { steps: stepsFrom(argv[1]) };
	throw new Error(`Expected nothing, --list or --from <check>, and got: ${argv.join(' ')}`);
}

const seconds = (ms) => `${(ms / 1000).toFixed(0)} s`;

function main(argv) {
	let asked;
	try {
		asked = parse(argv);
	} catch (error) {
		console.error(`gate: ${error.message}`);
		return 2;
	}
	if (asked.list) {
		for (const step of STEPS) {
			console.log(`${step.name.padEnd(11)} ${step.cwd ? `(in ${step.cwd}) ` : ''}${step.run}`);
		}
		return 0;
	}
	const { steps } = asked;
	const took = [];
	for (const step of steps) {
		console.log(`\ngate: ${step.name}  (${step.run})`);
		const started = Date.now();
		const { status, error } = spawnSync(step.run, {
			cwd: step.cwd ? join(ROOT, step.cwd) : ROOT,
			shell: true,
			stdio: 'inherit',
		});
		took.push(`${step.name} ${seconds(Date.now() - started)}`);
		if (status !== 0) {
			if (error) console.error(`gate: ${error.message}`);
			console.error(
				`\ngate: ${step.name} failed. Fix it, then run: pnpm gate --from ${step.name}\n` +
					`gate: ${took.join(', ')}`,
			);
			return status ?? 1;
		}
	}
	console.log(`\ngate: green. ${took.join(', ')}`);
	return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = main(process.argv.slice(2));
}
