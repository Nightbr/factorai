import { toastFailure } from '@lib/errorToast';
import { cmd, copyText } from '@lib/tauri';
import { useCallback, useState } from 'react';

/** How long a row or a tab wears the tick. The file tree's rows use the same. */
const COPIED_MS = 1400;

/**
 * Copy a session's transcript path (F2), and say so for a moment.
 *
 * `copied` is state for whatever the menu was opened on: the menu has closed by
 * the time the clipboard write returns, so it cannot report anything itself.
 * One that failed is a toast.
 */
export function useCopyTranscriptPath(sessionId: string): {
	copied: boolean;
	copy: () => Promise<void>;
} {
	const [copied, setCopied] = useState(false);

	const copy = useCallback(async () => {
		try {
			await copyText(await cmd.sessionTranscriptPath(sessionId));
			setCopied(true);
			setTimeout(() => setCopied(false), COPIED_MS);
		} catch (err) {
			// Either half can refuse — the session may not be in the index any more,
			// and a clipboard write can be turned down by the platform. Unsaid, you
			// would paste a stale path into a bug report and not know why it was
			// wrong.
			toastFailure('Could not copy the transcript path', err);
		}
	}, [sessionId]);

	return { copied, copy };
}
