import { useNavigate } from '@tanstack/react-router';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useMemo } from 'react';
import { useActiveProject } from '@hooks/useActiveProject';
import { useAddProject } from '@hooks/useAddProject';
import { useAttentionNavigation } from '@hooks/useAttentionNavigation';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { useShortcuts } from '@hooks/useShortcuts';
import { useStartSession } from '@hooks/useStartSession';
import { otherChatWidth } from '@lib/chatWidth';
import { THEME_PREFS } from '@lib/theme';
import { usePaletteStore } from '@store/paletteStore';
import { usePanelStore } from '@store/panelStore';
import { usePrefsStore } from '@store/prefsStore';
import { useSidebarStore } from '@store/sidebarStore';

/**
 * The bindings that mean the same thing wherever you are (F28, ADR-0046).
 *
 * Called once, at the shell. The context-dependent ones are **not** here:
 * `Mod+F` inside a viewer and `Mod+W` over a tab strip register at whoever owns
 * that focus, because the alternative is this hook importing the viewer's find
 * handle and both tab strips' close paths to ask what is focused.
 */
export function useGlobalShortcuts(): void {
	const { projectId } = useActiveProject();
	const startSession = useStartSession();
	const { jump } = useAttentionNavigation();
	const settings = useSettingsModal();
	const togglePanel = usePanelStore((s) => s.toggle);
	const showPalette = usePaletteStore((s) => s.show);
	const toggleSidebar = useSidebarStore((s) => s.toggleCollapsed);
	const addProject = useAddProject();
	const navigate = useNavigate();

	const handlers = useMemo(
		() => ({
			// Nothing to start a session *in* off a route with no project — the
			// sidebar's own button is absent there for the same reason. Not
			// claimed at all there, so the palette does not list it (ADR-0087).
			...(projectId ? { newSession: () => void startSession(projectId) } : {}),
			// The palette, at its project step (F32).
			newSessionIn: () => showPalette('newSessionIn'),
			// The command palette (F32). `find` is not here: it is the viewer's
			// alone, and registers where the viewer is (ADR-0081).
			openSearch: () => showPalette(),
			nextAttention: jump,
			toggleFilePanel: togglePanel,
			toggleSidebar,
			addProject: () => void addProject(),
			// The project in front is where `New routine` starts (F22).
			goToRoutines: () =>
				void navigate({ to: '/routines', search: { project: projectId ?? undefined } }),
			// The next of F11's three choices, round again. Saved as the settings
			// field saves it: the theme follows the store (`installTheme`).
			switchTheme: () => {
				const current = usePrefsStore.getState().theme;
				const at = THEME_PREFS.findIndex((t) => t.id === current);
				const next = THEME_PREFS[(at + 1) % THEME_PREFS.length];
				if (next) usePrefsStore.setState({ theme: next.id });
			},
			// F11's other Appearance choice, saved the same way: Chat reads the
			// store, so every conversation on screen takes the new width at once.
			switchChatWidth: () =>
				usePrefsStore.setState((s) => ({ chatWidth: otherChatWidth(s.chatWidth) })),
			// Q24: opens and focuses, and does nothing when settings is already
			// open. `open()` on an open section is exactly that — it writes the
			// same `?settings=` it already has.
			openSettings: () => settings.open(),
			// **The window close, not an exit.** Going through `CloseRequested` is
			// what runs ADR-0020's quit guard and `kill_all()`; calling
			// `app_quit_confirmed` here would kill live sessions with no ask.
			// On macOS the chord never reaches this — the menu owns Cmd+Q and
			// `useShortcuts` binds no hotkey there — but the palette's Quit row
			// does, through the same close.
			quit: () => void getCurrentWindow().close(),
		}),
		[
			projectId,
			startSession,
			jump,
			showPalette,
			togglePanel,
			toggleSidebar,
			addProject,
			navigate,
			settings,
		],
	);

	useShortcuts(handlers);
}
