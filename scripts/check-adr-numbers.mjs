#!/usr/bin/env node
/**
 * Refuse two ADRs with the same number.
 *
 * **Why this exists.** An ADR takes the next free number, and several sessions
 * write ADRs at once, each from its own branch. Two branches that both take
 * `0111` do not conflict: the file names differ, so git merges both and `main`
 * ends up with two decisions behind one citation. It happened twice in
 * December 2026, to 0076 and to 0082, and nothing noticed. In the same week
 * five sessions renumbered an ADR by hand after seeing `main` take theirs.
 *
 * A pull request is checked as merged into `main`, so the second of two
 * colliding branches fails here before it lands. Renumber it to the next free
 * number and fix its citations; an ADR that has merged is never renumbered.
 */

import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * The collisions that merged before this check. ADRs are immutable, and by now
 * `ADR-0076` and `ADR-0082` are cited across specs, code and other ADRs, so
 * these stay as they are. A third file under either number still fails.
 */
const KNOWN = new Map([
	[
		'0076',
		[
			'0076-a-checkout-switch-does-not-carry-another-checkouts-file.md',
			'0076-a-routine-may-open-its-session-in-a-tab.md',
		],
	],
	[
		'0082',
		[
			'0082-claude-reports-attention-separately-from-work.md',
			'0082-forges-are-read-through-their-own-cli.md',
		],
	],
]);

/** The numbers more than one of `names` claims, each with the files claiming it. */
export function collisions(names, known = KNOWN) {
	const byNumber = new Map();
	for (const name of names) {
		const number = /^(\d{4})-.+\.md$/.exec(name)?.[1];
		if (!number) continue;
		byNumber.set(number, [...(byNumber.get(number) ?? []), name]);
	}
	return [...byNumber]
		.filter(([number, files]) => {
			const allowed = known.get(number) ?? [];
			return files.length > 1 && files.some((file) => !allowed.includes(file));
		})
		.map(([number, files]) => ({ number, files: files.toSorted() }))
		.toSorted((a, b) => a.number.localeCompare(b.number));
}

/** The number a new ADR takes: one past the highest in use. */
export function nextFree(names) {
	const numbers = names.map((name) => Number(/^(\d{4})-/.exec(name)?.[1] ?? 0));
	return String(Math.max(0, ...numbers) + 1).padStart(4, '0');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const names = readdirSync(new URL('../specs/adr/', import.meta.url));
	const found = collisions(names);
	for (const { number, files } of found) {
		console.error(`ADR ${number} is claimed by ${files.length} files:`);
		for (const file of files) console.error(`  specs/adr/${file}`);
	}
	if (found.length) {
		console.error(
			`\nRenumber the ADR this branch adds to ${nextFree(names)} and fix its citations. ` +
				`An ADR already on main keeps its number.`,
		);
		process.exit(1);
	}
	console.log(`No ADR number is claimed twice in ${names.length} files.`);
}
