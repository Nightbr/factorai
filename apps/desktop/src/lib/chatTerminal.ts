import type { Terminal } from '@xterm/xterm';

// Wait for a matching redraw, never a fixed delay between keys. A timeout
// ends the gesture and cannot write anything else (ADR-0102, ADR-0103).
export function afterRedraw(
	term: Terminal,
	signal: AbortSignal,
	ready: () => boolean,
	timeout = 2400,
) {
	return new Promise<void>((resolve, reject) => {
		const parsed = term.onWriteParsed(check);
		const timer = window.setTimeout(cancel, timeout);
		function finish() {
			clearTimeout(timer);
			parsed.dispose();
			signal.removeEventListener('abort', cancel);
		}
		function cancel() {
			finish();
			reject(new Error('The prompt changed. Continue in Terminal.'));
		}
		function check() {
			if (signal.aborted) return cancel();
			if (ready()) {
				finish();
				resolve();
			}
		}
		signal.addEventListener('abort', cancel);
		check();
	});
}
