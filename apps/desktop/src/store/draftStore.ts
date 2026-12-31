import { isWithin, rebaseKeys } from '@lib/paths';
import { create } from 'zustand';

/** One unsaved text, and what was on disk when it was typed. */
interface Draft {
	text: string;
	/** A disk that says something else means that another program wrote the file
	 *  since, and that is a conflict however long the tab was away (F26). */
	base: string;
}

/**
 * Unsaved edit buffers, keyed by absolute path (specs/05-features.md F26).
 *
 * **In memory, and deliberately so for now.** F26 § "Drafts" puts these in a
 * SQLite `file_drafts` table so they survive a quit, with the hash comparison
 * and the caps that go with it (ADR-0040). That is the next slice. What this
 * store buys today is the smaller half of the same promise: a buffer outlives
 * its tab. The viewer's strip switches files by swapping what `FileView` is
 * pointed at, so without somewhere to put the text, clicking another tab with
 * unsaved changes would discard them with no dialog and no dot — the exact
 * silent loss the feature exists to prevent.
 *
 * `zustand` rather than a module-level `Map` because the tab strip's dirty
 * marker subscribes to this in the next slice, and a Map cannot be subscribed
 * to. Nothing renders off it yet.
 *
 * No `persist`: a draft is content, not a preference, and localStorage is the
 * wrong store for it for the reasons ADR-0040 sets out. Reaching for
 * `persist` here would be choosing the store that decision rejected.
 */
interface DraftState {
	/** A path with no entry has no draft; a draft equal to what is on disk is never
	 *  written (see `useEditBuffer`). */
	drafts: Record<string, Draft>;
	/** The files whose decrypted text has unsaved edits. Only that they have some: the
	 *  text stays in the view that shows it, and dies with it (F27). */
	plaintexts: ReadonlySet<string>;
	setDraft: (path: string, draft: Draft) => void;
	clearDraft: (path: string) => void;
	notePlaintext: (path: string, edited: boolean) => void;
}

export const useDraftStore = create<DraftState>()((set) => ({
	drafts: {},
	plaintexts: new Set<string>(),
	setDraft: (path, draft) => set((s) => ({ drafts: { ...s.drafts, [path]: draft } })),
	clearDraft: (path) =>
		set((s) => {
			if (!(path in s.drafts)) return s;
			const { [path]: _gone, ...rest } = s.drafts;
			return { drafts: rest };
		}),
	notePlaintext: (path, edited) =>
		set((s) => {
			const plaintexts = new Set(s.plaintexts);
			if (edited) plaintexts.add(path);
			else plaintexts.delete(path);
			return { plaintexts };
		}),
}));

/** Read one draft without subscribing — what an effect wants on mount. */
export function draftFor(path: string): Draft | undefined {
	return useDraftStore.getState().drafts[path];
}

/** Carry unsaved edits to where a renamed file or folder went (F12, F26). */
export function moveDrafts(from: string, to: string): void {
	useDraftStore.setState((s) => ({ drafts: rebaseKeys(s.drafts, from, to) }));
}

/** A decrypted file at or under `path` with unsaved edits, if there is one. */
export function editedPlaintextUnder(path: string): string | undefined {
	return [...useDraftStore.getState().plaintexts].find((file) => isWithin(file, path));
}

/** The files at or under `paths` with unsaved edits, decrypted ones too. */
export function unsavedUnder(paths: readonly string[]): string[] {
	const { drafts, plaintexts } = useDraftStore.getState();
	return [...new Set([...Object.keys(drafts), ...plaintexts])].filter((file) =>
		paths.some((path) => isWithin(file, path)),
	);
}

/** Forget the unsaved edits of a file or folder that was deleted (F12, F26). */
export function dropDrafts(path: string): void {
	useDraftStore.setState((s) => ({
		drafts: Object.fromEntries(Object.entries(s.drafts).filter(([file]) => !isWithin(file, path))),
	}));
}
