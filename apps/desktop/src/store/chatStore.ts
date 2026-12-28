import type { ChatMention } from '@factorai/types';
import { create } from 'zustand';
import { type ImageTarget, isChatImage } from '@lib/chatImages';
import { writeMessage } from '@lib/chatPrompt';
import { reasonOf } from '@lib/errors';
import { samePath } from '@lib/paths';
import { cmd } from '@lib/tauri';

export interface Draft {
	text: string;
	mentions: ChatMention[];
	pending?: boolean;
	/** While pending: on its way to the queue and not to the terminal. */
	queueing?: boolean;
	error?: string;
}
export const emptyDraft: Draft = { text: '', mentions: [] };

// Only window-local choices live here (F3). History belongs to the CLI.
interface ChatState {
	open: Record<string, boolean>;
	drafts: Record<string, Draft>;
	show: (id: string, value: boolean) => void;
	edit: (id: string, patch: Partial<Draft>) => void;
	attach: (id: string, additions: ChatMention[]) => void;
	send: (id: string, terminal: string, target?: ImageTarget) => Promise<void>;
	/** Leave the message for the next ready prompt (ADR-0116). */
	queue: (id: string, terminal: string) => Promise<void>;
	rebind: (from: string, to: string) => void;
}

export const useChatStore = create<ChatState>((set, get) => ({
	open: {},
	drafts: {},
	show: (id, value) => set((s) => ({ open: { ...s.open, [id]: value } })),
	edit: (id, patch) =>
		set((s) => {
			const current = s.drafts[id] ?? emptyDraft;
			if (current.pending) return s;
			return { drafts: { ...s.drafts, [id]: { ...current, error: undefined, ...patch } } };
		}),
	attach: (id, additions) => {
		const draft = get().drafts[id] ?? emptyDraft;
		if (draft.pending) throw new Error('Wait for the current message to finish sending.');
		const mentions = [...draft.mentions];
		for (const added of additions) {
			// Lines of a file the human already chose outside the checkout.
			const external =
				added.external || mentions.some((m) => m.external && samePath(m.path, added.path));
			const item = external ? { ...added, external } : added;
			if (
				!mentions.some(
					(m) =>
						samePath(m.path, item.path) &&
						m.lineStart === item.lineStart &&
						m.lineEnd === item.lineEnd,
				)
			)
				mentions.push(item);
		}
		if (mentions.length > 32) throw new Error('Attach at most 32 items.');
		if (mentions.filter(isChatImage).length > 4)
			throw new Error('Attach at most four images per message.');
		get().edit(id, { mentions });
	},
	send: (id, terminal, target) =>
		hand(id, false, (draft) => writeMessage(id, terminal, draft, target)),
	queue: (id, terminal) =>
		hand(id, true, (draft) => cmd.queueChat(terminal, draft.text, draft.mentions)),
	rebind: (from, to) =>
		set((s) => {
			if (from === to || !(from in s.open)) return s;
			const open = { ...s.open, [to]: s.open[from] };
			const drafts = { ...s.drafts };
			if (drafts[from]) drafts[to] = drafts[from];
			delete open[from];
			delete drafts[from];
			return { open, drafts };
		}),
}));

/** Give the draft away once. It comes back with the reason when that fails. */
async function hand(id: string, queueing: boolean, give: (draft: Draft) => Promise<void>) {
	const { getState, setState } = useChatStore;
	const draft = getState().drafts[id];
	if (!draft || draft.pending || (!draft.text.trim() && !draft.mentions.length)) return;
	getState().edit(id, { ...draft, pending: true, queueing, error: undefined });
	const pending = getState().drafts[id];
	let next = emptyDraft;
	try {
		await give(draft);
	} catch (error) {
		next = { ...draft, error: reasonOf(error) };
	}
	// Codex can adopt a new id before the input command returns (ADR-0062).
	setState((s) => {
		const key = Object.keys(s.drafts).find((k) => s.drafts[k] === pending);
		if (!key) return s;
		return { drafts: { ...s.drafts, [key]: next } };
	});
}
