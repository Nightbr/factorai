/**
 * Keeps a modifier-click on a link away from the program's mouse reporting
 * (specs/05-features.md F5, "one click, one open").
 *
 * A program that turns on mouse reporting — Claude Code does, SGR `?1006h` —
 * gets every click xterm sees, unless the selection is being forced (Shift on
 * Linux, Alt on macOS). Ctrl and Cmd do not hold the click back. So a
 * Ctrl-click on a URL reached the program *and* `onLinkActivated`, and both
 * opened it: two browser tabs.
 *
 * xterm 5.5 reports the press from a `mousedown` listener on `.terminal`,
 * while its link layer listens on the `.xterm-screen` inside it. A listener on
 * the screen, added after xterm's own, therefore runs after the link layer has
 * recorded the press and before the report goes out. Stopping the event there
 * leaves the link to activate on `mouseup` and the program none the wiser. The
 * release is never reported either: xterm only arms its `mouseup` report from
 * the `mousedown` it sent.
 *
 * "Over a link" comes from the links' own `hover` / `leave` callbacks, which
 * every link path wires to one `LinkHover` per terminal.
 */

/** Whether the pointer is over a link, as xterm's link layer reports it. */
export interface LinkHover {
	readonly over: boolean;
	hover(): void;
	leave(): void;
}

export function createLinkHover(): LinkHover {
	let over = false;
	return {
		get over() {
			return over;
		},
		hover: () => {
			over = true;
		},
		leave: () => {
			over = false;
		},
	};
}

type Modifiers = Pick<MouseEvent, 'ctrlKey' | 'metaKey'>;

/**
 * A press goes to us, not to the program, only when all three hold: the
 * program reads clicks, the pointer is on a link, and the modifier that opens
 * links is down. Anything else is the program's, exactly as before.
 */
export function holdsClickFromProgram(
	event: Modifiers,
	overLink: boolean,
	mouseTrackingMode: string,
): boolean {
	if (mouseTrackingMode === 'none') return false;
	if (!overLink) return false;
	return event.ctrlKey || event.metaKey;
}

/**
 * Wire the guard on the terminal's screen element. `focus` stands in for the
 * two things xterm's own `mousedown` handler would have done had the event
 * reached it: keep the caret in the terminal, and not let the webview start a
 * native selection. Returns the teardown.
 */
export function guardLinkClicks(
	screen: EventTarget,
	hover: LinkHover,
	mouseTrackingMode: () => string,
	focus: () => void,
): () => void {
	const onMouseDown = (event: Event) => {
		if (!holdsClickFromProgram(event as MouseEvent, hover.over, mouseTrackingMode())) return;
		event.stopPropagation();
		event.preventDefault();
		focus();
	};
	screen.addEventListener('mousedown', onMouseDown);
	return () => screen.removeEventListener('mousedown', onMouseDown);
}
