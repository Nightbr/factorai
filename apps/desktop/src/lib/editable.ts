import { comparablePath } from '@lib/paths';
import type { FileContents } from '@factorai/types';
import type { DiffMode } from '@hooks/useFileViewer';

/**
 * Whether a file the viewer opened can be edited, and what to say when it
 * cannot (specs/05-features.md F26).
 *
 * Its own module, free of Monaco, so it can be tested without pulling the
 * heaviest dependency in the app into a unit test.
 */

/**
 * A plan is a working document Claude writes while it thinks, and editing one
 * is editing the agent's scratch paper (F9). The only exception to "every text
 * file is editable" that is a policy rather than a limitation.
 */
export function isPlanPath(path: string): boolean {
	return /\/\.claude\/plans\/[^/]+\.md$/.test(comparablePath(path));
}

/**
 * Why this file cannot be edited, or `null` when it can.
 *
 * Three of the cases are "saving this buffer would destroy something": a
 * truncated read is a prefix, and writing it back deletes everything past the
 * cap; a lossy read carries U+FFFD where bytes failed to decode, and writing it
 * back replaces those bytes for good; ciphertext has a MAC over it, and any
 * edit to it invalidates the file for every key that could open it (F27).
 * Binary never reaches here — it gets the card instead.
 *
 * The string is the footer's label, so it names the reason rather than saying
 * `read-only` and leaving the reader to guess which of five things happened.
 *
 * **Encrypted comes before the two damage cases** — not for severity, but
 * because it is the only reason with a way out: the footer's control beside it
 * offers Decrypt, and a file labelled `truncated` would hide that the thing the
 * reader is looking at is also encrypted.
 */
export function readOnlyReason(file: FileContents, path: string): string | null {
	if (file.sopsEncrypted) return 'encrypted (SOPS) — read-only';
	if (file.truncated) return 'truncated — read-only';
	if (file.lossy) return 'not valid UTF-8 — read-only';
	if (isPlanPath(path)) return 'plan — read-only';
	return null;
}

/**
 * Whether the right-hand side of a diff is the file on disk — the only side an
 * edit could ever reach (F26 § "Editing a diff", ADR-0041).
 *
 * `unstaged` (index ↔ worktree) and `head` (HEAD ↔ worktree) both put the
 * working tree on the right. `staged` puts the index there, and a commit range
 * puts a blob at each end; a git object is not a file, and factorai has no
 * command that writes one.
 */
export function diffEditsWorktree(mode: DiffMode): boolean {
	return mode === 'unstaged' || mode === 'head';
}

/**
 * Why a diff cannot be edited, or `null` when its right-hand side is the file
 * on disk. Same contract as `readOnlyReason`: the string is the footer's
 * label, and it names *which* of the reasons applies rather than saying
 * `read-only` and leaving the reader to guess.
 *
 * A file-level reason still applies on top of this one — a truncated worktree
 * side is no more writable in a diff than it is in the file view.
 */
export function diffReadOnlyReason(mode: DiffMode): string | null {
	if (diffEditsWorktree(mode)) return null;
	return mode === 'staged' ? 'index — read-only' : 'commit — read-only';
}

/**
 * Which line ending this file uses, so Monaco can be told and a CRLF file
 * saves back as one (F26 § "What Save writes"). A one-character fix must not
 * produce a whole-file diff.
 *
 * The first ending decides, the way every editor does it: a file with both is
 * already inconsistent, and rewriting the other half is a change nobody asked
 * for.
 */
export function eolOf(contents: string): 'crlf' | 'lf' {
	const lf = contents.indexOf('\n');
	if (lf < 0) return 'lf';
	return lf > 0 && contents[lf - 1] === '\r' ? 'crlf' : 'lf';
}

/** What `dirtyCheck` reads of a Monaco model. */
interface Versioned {
	getValue: () => string;
	getAlternativeVersionId: () => number;
}

/** `text` as Monaco gives it back: one kind of line ending, and no mark at the
 *  start. A file with either differs from its own editor without being edited. */
function asMonacoHasIt(text: string): string {
	return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/**
 * Whether an editor's text differs from the disk, asked after each change.
 *
 * Monaco's alternative version id answers it, so undoing to the start is clean
 * and costs nothing per key (F26 § "Save"). **Unless the editor opened on unsaved
 * edits**, those of an earlier visit: its start is then those edits, and no undo
 * leads to the disk, so the text is compared.
 */
export function dirtyCheck(model: Versioned, opened: string, disk: string): () => boolean {
	const clean = asMonacoHasIt(disk);
	if (asMonacoHasIt(opened) !== clean) return () => asMonacoHasIt(model.getValue()) !== clean;
	const start = model.getAlternativeVersionId();
	return () => model.getAlternativeVersionId() !== start;
}
