import type { AppError } from '@factorai/types';

/** The tagged union Tauri commands reject with (see `error.rs`). */
export function isAppError(e: unknown): e is AppError {
	if (typeof e !== 'object' || e === null) return false;
	const { kind, message } = e as { kind?: unknown; message?: unknown };
	return typeof kind === 'string' && typeof message === 'string';
}

/**
 * A readable line for anything a rejected command hands us.
 *
 * `AppError` crosses the boundary as `{ kind, message }` — a plain object, not
 * an `Error` — so the obvious `String(e)` renders `[object Object]`. That is
 * exactly what the terminal pane printed when a spawn failed, turning a
 * perfectly specific backend message ("working directory … does not exist")
 * into noise.
 */
export function formatError(e: unknown): string {
	if (isAppError(e)) return `${e.kind}: ${e.message}`;
	if (e instanceof Error) return e.message;
	if (typeof e === 'string') return e;
	if (typeof e === 'object' && e !== null) {
		try {
			return JSON.stringify(e);
		} catch {
			// Circular, or a getter that throws. String() is the honest fallback.
		}
	}
	return String(e);
}

/**
 * The reason alone, for a surface whose title already names what failed.
 *
 * `formatError` leads with the `AppError` kind, which is the only context a bare
 * line has. Under "Could not start a session" the kind is a word to read past on
 * the way to "working directory … does not exist".
 */
export function reasonOf(e: unknown): string {
	return isAppError(e) ? e.message : formatError(e);
}

/**
 * An error's frames, without the line that repeats the error.
 *
 * V8 opens `stack` with `TypeError: boom` and WebKit goes straight to the frames,
 * so a report that prints the error and then `stack` says it twice on Windows
 * only. Null when there are no frames, which a caller has to say.
 */
export function stackOf(err: Error): string | null {
	const stack = err.stack ?? '';
	const first = stack.search(/^ +at /m);
	return (first > 0 ? stack.slice(first) : stack).trimEnd() || null;
}
