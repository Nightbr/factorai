import type { ChatPage } from '@factorai/types';
import { replaceEqualDeep } from '@tanstack/react-query';

/** Rows kept above the latest page. An open Chat follows a session all day, and
 *  the transcript holds what is dropped. */
const HELD = 2000;

/** Join the page just read to the rows on screen, so the conversation stays one
 *  timeline as the latest page moves on (F3). Rows only join where the two
 *  meet: when more arrived than a page holds, the new page stands alone rather
 *  than hide a gap. */
export function joinPage(held: ChatPage | undefined, next: ChatPage): ChatPage {
	const at = held ? held.rows.findIndex((row) => row.key === next.rows[0]?.key) : -1;
	if (!held || at < 0 || at > HELD) return next;
	return replaceEqualDeep(held, {
		rows: [...held.rows.slice(0, at), ...next.rows],
		before: at > 0 ? held.before : next.before,
		skipped: held.skipped || next.skipped,
	});
}

/** Put the page that ends where `held` starts above it. */
export function prependPage(held: ChatPage, earlier: ChatPage): ChatPage {
	return {
		rows: [...earlier.rows, ...held.rows],
		before: earlier.before,
		skipped: held.skipped || earlier.skipped,
	};
}
