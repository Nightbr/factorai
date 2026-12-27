/**
 * How wide Chat lays out a conversation (specs/05-features.md § F3, F11).
 *
 * `boxed` centres a reading column on the terminal ground, which is what Chat
 * did before there was a choice. `expanded` gives the conversation and the
 * composer the whole width of the session pane, inside one margin.
 */
export type ChatWidth = 'boxed' | 'expanded';

export const CHAT_WIDTHS: readonly { id: ChatWidth; label: string }[] = [
	{ id: 'boxed', label: 'Boxed' },
	{ id: 'expanded', label: 'Expanded' },
];

/** A stored or selected value narrowed to a width, where Settings shows it.
 *  Anything unknown is `boxed`, which is also the default. Preferences saved
 *  before this one existed have no key for it and take the store's default, and
 *  Chat itself asks only whether the value is `expanded`, so their Chat does not
 *  change under them. */
export function chatWidthOf(value: unknown): ChatWidth {
	return value === 'expanded' ? 'expanded' : 'boxed';
}

/** The other width: what **Switch chat width** moves to. */
export function otherChatWidth(width: ChatWidth): ChatWidth {
	return width === 'expanded' ? 'boxed' : 'expanded';
}
