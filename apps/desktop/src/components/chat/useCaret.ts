import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Places the caret after the draft's text is replaced (F3).
 *
 * React puts it at the end when it writes a new value. This moves it in the
 * same commit. A frame later the person may have typed on, and the caret would
 * jump back under them.
 */
export function useCaret(field: RefObject<HTMLTextAreaElement | null>) {
	const next = useRef<number | null>(null);
	useLayoutEffect(() => {
		if (next.current === null) return;
		field.current?.setSelectionRange(next.current, next.current);
		next.current = null;
	});
	return (position: number) => {
		next.current = position;
	};
}
