import { create } from 'zustand';
import { type ChatAttachment, type ImageTarget, isChatImage, sendImages } from '@lib/chatImages';
import { reasonOf } from '@lib/errors';
import { samePath } from '@lib/paths';
import { cmd } from '@lib/tauri';

export interface Draft {
	text: string;
	mentions: ChatAttachment[];
	pending?: boolean;
	error?: string;
}
export const emptyDraft: Draft = { text: '', mentions: [] };

// Only window-local choices live here (F3). History belongs to the CLI.
interface ChatState {
	open: Record<string, boolean>;
	drafts: Record<string, Draft>;
	show: (id: string, value: boolean) => void;
	edit: (id: string, patch: Partial<Draft>) => void;
	attach: (id: string, additions: ChatAttachment[]) => void;
	send: (id: string, terminal: string, target?: ImageTarget) => Promise<void>;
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
		for (const item of additions) {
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
	send: async (id, terminal, target) => {
		const draft = get().drafts[id];
		if (!draft || draft.pending || (!draft.text.trim() && !draft.mentions.length)) return;
		const sending = { ...draft, pending: true, error: undefined };
		get().edit(id, sending);
		const pending = get().drafts[id];
		let next = emptyDraft;
		try {
			if (draft.mentions.some(isChatImage)) {
				if (!target) throw new Error('Check the image prompt in Terminal.');
				await sendImages(id, terminal, draft, target);
			} else await cmd.sendChat(terminal, id, draft.text, draft.mentions);
		} catch (error) {
			next = { ...draft, error: reasonOf(error) };
		}
		// Codex can adopt a new id before the input command returns (ADR-0062).
		set((s) => {
			const key = Object.keys(s.drafts).find((k) => s.drafts[k] === pending);
			if (!key) return s;
			return { drafts: { ...s.drafts, [key]: next } };
		});
	},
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
