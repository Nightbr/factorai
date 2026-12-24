import type { LinkedPullRequest } from '@factorai/types';
import { create } from 'zustand';

/** An unlink that can still be taken back. */
export interface Unlinked {
	/** As its card read: `#42`, or `octo/web#9`. */
	reference: string;
	/** Two when its repository was renamed. */
	links: LinkedPullRequest[];
}

interface UnlinkedState {
	/** Whose they are: one session's at a time. */
	sessionId: string | null;
	unlinked: Unlinked[];
	/** The session in front. Another one's are forgotten. */
	enter: (sessionId: string | null) => void;
	add: (sessionId: string, one: Unlinked) => void;
	remove: (one: Unlinked) => void;
}

/**
 * The pull requests just unlinked from the session in front, for the **Undo** of the
 * PR tab (F33). In a store because the tab itself is there for them: on a checkout
 * that is on no forge, the last card takes the tab away with it. Never persisted:
 * Undo is for a slip, and it goes when the human leaves the session.
 */
export const useUnlinkedStore = create<UnlinkedState>((set, get) => ({
	sessionId: null,
	unlinked: [],
	enter: (sessionId) => {
		if (get().sessionId !== sessionId) set({ sessionId, unlinked: [] });
	},
	add: (sessionId, one) => {
		// It can land after the human has left.
		if (get().sessionId !== sessionId) return;
		// One that was linked again by its URL, and unlinked again, is one line.
		const urls = new Set(one.links.map((link) => link.url));
		const isOther = ({ links }: Unlinked) => !links.some((link) => urls.has(link.url));
		set((s) => ({ unlinked: [...s.unlinked.filter(isOther), one] }));
	},
	remove: (one) => set((s) => ({ unlinked: s.unlinked.filter((other) => other !== one) })),
}));
