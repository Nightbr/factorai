import { Button, toast } from '@factorai/ui';
import { Check } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { buildContext, currentSituation } from '@lib/crashContext';
import { errorReport, type Situation } from '@lib/crashReport';
import { showErrorNotice } from '@lib/errorNotice';
import { formatError, reasonOf } from '@lib/errors';
import { copyText } from '@lib/tauri';

/**
 * How a failure reaches the toast (specs/05-features.md § "Error UX", ADR-0065).
 *
 * Three doors, by what is known about the failure:
 *
 * - `toastFailure`: something the user asked for did not happen, and the call
 *   site can say what. It leaves by itself.
 * - `reportUnexpected`: an error nobody caught. It stays until it is closed.
 * - `toastNotice`: something the user must be told that is not a failure of
 *   anything they asked for. It stays too.
 *
 * Called from each site rather than from one handler on every mutation: a
 * failure already shown beside what caused it would then be said twice.
 */

/** Long enough to read a sentence and a path, short enough not to pile up. */
const FAILURE_MS = 10_000;

/** Asked of the DOM rather than tracked with a flag, for the reason F17 gives
 *  about the app itself: a flag goes stale exactly when the tree is gone. */
function hasToaster(): boolean {
	return document.querySelector('[data-toaster]') !== null;
}

/**
 * Say that something the user asked for failed, and why.
 *
 * `title` is the sentence "Could not …", naming the action in the words its
 * control uses. The same title twice is one toast: the second failure replaces
 * the first.
 */
export function toastFailure(title: string, err: unknown): void {
	console.error(`[factorai] ${title}`, err);
	const reason = reasonOf(err);
	if (!hasToaster()) {
		showErrorNotice(`${title}: ${reason}`);
		return;
	}
	toast.error(title, {
		id: `failure:${title}`,
		description: reason,
		closeButton: true,
		duration: FAILURE_MS,
	});
}

/** Text to the toast that is saying it, how often it has been said, and what the
 *  app was doing the first time. */
const showing = new Map<string, { id: string; count: number; situation: Situation }>();
/** So that no two toasts share an id: sonner keeps a closed one for a moment, and
 *  the same error raised in it would go to the toast that is leaving. */
let raised = 0;

/**
 * Show an error that reached the window uncaught (F17's window-level half).
 *
 * `text` is the whole of it, stack included. The toast carries one line, and
 * Copy details carries the rest. It is also the key: a handler that throws on
 * every tick counts up on one toast rather than burying the screen.
 */
export function reportUnexpected(err: unknown, text: string): void {
	if (!hasToaster()) {
		showErrorNotice(text);
		return;
	}
	const known = showing.get(text);
	const id = known?.id ?? `unexpected:${++raised}`;
	const count = (known?.count ?? 0) + 1;
	const situation = known?.situation ?? currentSituation();
	showing.set(text, { id, count, situation });
	toast.error(<UnexpectedTitle count={count} />, {
		id,
		description: (
			<UnexpectedDetail
				line={lineOf(err)}
				report={() => errorReport(text, buildContext(situation), count)}
			/>
		),
		closeButton: true,
		duration: Number.POSITIVE_INFINITY,
		onDismiss: () => showing.delete(text),
	});
}

/** Tell the user something that happened to the app, and keep it up until they
 *  have read it. */
export function toastNotice(title: string, text: string): void {
	if (!hasToaster()) {
		showErrorNotice(`${title}\n${text}`);
		return;
	}
	toast.warning(title, {
		id: `notice:${title}`,
		description: text,
		closeButton: true,
		duration: Number.POSITIVE_INFINITY,
	});
}

/** The one line that says which error this is. An `Error` keeps its name, which
 *  `formatError` drops: "TypeError" is half of what a developer reads first. */
function lineOf(err: unknown): string {
	return err instanceof Error ? `${err.name}: ${err.message}` : formatError(err);
}

function UnexpectedTitle({ count }: { count: number }): ReactNode {
	return (
		<>
			Unexpected error
			{count > 1 && <span className="font-normal text-muted-foreground">{` ×${count}`}</span>}
		</>
	);
}

function UnexpectedDetail({ line, report }: { line: string; report: () => string }) {
	const [copied, setCopied] = useState(false);

	async function copyDetails() {
		try {
			await copyText(report());
			setCopied(true);
			setTimeout(() => setCopied(false), 1400);
		} catch (err) {
			toastFailure('Could not copy the details', err);
		}
	}

	return (
		<>
			{/* An error's message has no length limit, and the whole of it is one
			    click away. */}
			<p className="line-clamp-4">{line}</p>
			<Button
				variant="secondary"
				size="sm"
				className="mt-2 h-6 gap-1.5 px-2 font-normal text-xs [&_svg]:size-3"
				onClick={() => void copyDetails()}
			>
				{copied && <Check className="text-primary" />}
				Copy details
			</Button>
		</>
	);
}
