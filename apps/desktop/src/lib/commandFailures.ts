import { isAppError } from '@lib/errors';

/**
 * The last commands that failed, for the report of an error (specs/05-features.md
 * F17).
 *
 * A command rejects with a plain `{ kind, message }`, which has no stack: when
 * nobody catches it, nothing says which command it was. This does.
 *
 * **The name and the kind, never the arguments or the message.** Those carry
 * paths and prompts, and a report is pasted into a public issue.
 */
export interface CommandFailure {
	command: string;
	/** `AppError`'s kind, or `other` for a rejection that is not one. */
	kind: string;
	/** `Date.now()` when it failed. */
	at: number;
}

const KEPT = 5;
const failures: CommandFailure[] = [];

export function noteCommandFailure(command: string, err: unknown): void {
	failures.push({ command, kind: isAppError(err) ? err.kind : 'other', at: Date.now() });
	if (failures.length > KEPT) failures.shift();
}

/** Oldest first. A copy, so a report keeps what was true when it was made. */
export function recentCommandFailures(): CommandFailure[] {
	return [...failures];
}
