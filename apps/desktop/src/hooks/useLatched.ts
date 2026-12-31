import { useRef } from 'react';

/**
 * `value`, or the last one there was while it is null.
 *
 * For a dialog whose text comes from the thing it asks about: closing it clears
 * that, and the dialog would fade out with its name and its list gone.
 */
export function useLatched<T>(value: T | null): T | null {
	const last = useRef(value);
	if (value !== null) last.current = value;
	return last.current;
}
