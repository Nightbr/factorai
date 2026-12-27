#!/usr/bin/env node
/**
 * Whether a pull request can change the Windows installer (ADR-0117).
 *
 * Quality builds the installer and opens the installed app on a Windows runner,
 * which is by far its slowest job. A pull request that edits only what the
 * installer is not made from has nothing for that job to find, so the job is
 * skipped for it. A push to `main` always runs it.
 *
 * The list below is of what stays OUT of the installer, and anything not on it
 * counts as going in. A new folder is therefore built and tested until someone
 * decides it need not be.
 *
 * CLI: changed paths on stdin, one a line. Prints `true` or `false`.
 */

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Folders nothing in `pnpm tauri build` reads. `tests/` is read by tests only,
 * which other jobs run. */
const OUTSIDE = [
	'specs/',
	'.claude/',
	'.githooks/',
	'.github/ISSUE_TEMPLATE/',
	'apps/docs/',
	'assets/',
	'tests/',
];

/** Single files with the same standing: the prose at the root, the pull
 * request template, and the two Playwright configs. */
const OUTSIDE_FILE = /^(?:[^/]+\.md|\.github\/[^/]+\.md|playwright(?:\.shots)?\.config\.ts)$/;

/** GitHub lists at most this many files for a pull request. A list this long
 * may be cut short, so it is not trusted to be all of them. */
const LISTED_AT_MOST = 3000;

export function reachesInstaller(paths) {
	if (paths.length === 0 || paths.length >= LISTED_AT_MOST) return true;
	return paths.some(
		(path) => !OUTSIDE.some((folder) => path.startsWith(folder)) && !OUTSIDE_FILE.test(path),
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const paths = readFileSync(0, 'utf8')
		.split('\n')
		.filter((line) => line.length > 0);
	console.log(String(reachesInstaller(paths)));
}
