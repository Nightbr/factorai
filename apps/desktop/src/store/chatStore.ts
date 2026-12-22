import { create } from 'zustand';

// Only window-local choices live here (F3). History belongs to the CLI.
interface ChatState {
	open: Record<string, boolean>;
	show: (id: string, value: boolean) => void;
	rebind: (from: string, to: string) => void;
}

export const useChatStore = create<ChatState>((set) => ({
	open: {},
	show: (id, value) => set((s) => ({ open: { ...s.open, [id]: value } })),
	rebind: (from, to) =>
		set((s) => {
			if (from === to || !s.open[from]) return s;
			const open = { ...s.open, [to]: true };
			delete open[from];
			return { open };
		}),
}));
