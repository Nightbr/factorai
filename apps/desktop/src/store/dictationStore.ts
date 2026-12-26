import { create } from 'zustand';
import { reasonOf } from '@lib/errors';
import { cmd } from '@lib/tauri';
import { usePrefsStore } from '@store/prefsStore';

/** Puts what was said into a session's draft. */
type Place = (sessionId: string, words: string) => void;

interface Active {
	id: string;
	sessionId: string;
	phase: 'starting' | 'listening' | 'transcribing';
	/** When the microphone opened. */
	since: number;
	opened: Promise<void>;
	place: Place;
}

interface Notice {
	sessionId: string;
	/** Null offers the speech model instead. */
	message: string | null;
}

/**
 * The one dictation there can be, and what there is to say about the last one
 * (F35). Each step checks that it is still the same dictation after a wait:
 * the human can cancel during any of them.
 */
interface DictationState {
	active: Active | null;
	/** How loud the microphone is, from 0 to 1. */
	level: number;
	notice: Notice | null;
	start: (sessionId: string, place: Place) => Promise<void>;
	/** Close the microphone and place what was said. */
	finish: () => Promise<void>;
	/** Close the microphone and forget what was said. */
	cancel: () => void;
	say: (notice: Notice | null) => void;
	rebind: (from: string, to: string) => void;
}

export const useDictationStore = create<DictationState>((set, get) => {
	const current = (id: string) => {
		const { active } = get();
		return active?.id === id ? active : null;
	};
	const end = (id: string, message: string | null) => {
		const active = current(id);
		if (!active) return;
		set({ active: null, notice: message ? { sessionId: active.sessionId, message } : null });
	};

	return {
		active: null,
		level: 0,
		notice: null,
		start: async (sessionId, place) => {
			if (get().active) return;
			const id = crypto.randomUUID();
			const prefs = usePrefsStore.getState();
			const opened = cmd.dictationStart(id, {
				model: prefs.dictationModel,
				language: prefs.dictationLanguage,
				microphone: prefs.dictationMicrophone?.id ?? null,
			});
			const active: Active = { id, sessionId, phase: 'starting', since: 0, opened, place };
			set({ active, level: 0, notice: null });
			try {
				await opened;
			} catch (error) {
				end(id, reasonOf(error));
				return;
			}
			const now = current(id);
			// Cancelled while the microphone was opening, before there was one to close.
			if (!now) void cmd.dictationCancel(id);
			else if (now.phase === 'starting')
				set({ active: { ...now, phase: 'listening', since: Date.now() } });
		},
		finish: async () => {
			const { active } = get();
			if (!active || active.phase === 'transcribing') return;
			const { id, opened, place } = active;
			set({ active: { ...active, phase: 'transcribing' } });
			try {
				await opened;
				if (!current(id)) return;
				const words = (await cmd.dictationStop(id)).trim();
				const now = current(id);
				if (!now) return;
				end(id, words ? null : 'No speech was heard.');
				if (words) place(now.sessionId, words);
			} catch (error) {
				end(id, reasonOf(error));
			}
		},
		cancel: () => {
			const { active } = get();
			if (!active) return;
			set({ active: null });
			void cmd.dictationCancel(active.id);
		},
		say: (notice) => set({ notice }),
		rebind: (from, to) =>
			set(({ active, notice }) => ({
				active: active?.sessionId === from ? { ...active, sessionId: to } : active,
				notice: notice?.sessionId === from ? { ...notice, sessionId: to } : notice,
			})),
	};
});
