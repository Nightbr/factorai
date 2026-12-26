import { Button, IconButton } from '@factorai/ui';
import { Mic, X } from 'lucide-react';
import { type RefObject, useEffect, useState } from 'react';
import { useChordTitle, useShortcuts } from '@hooks/useShortcuts';
import { useDictationStatus, useSpeechModel } from '@hooks/useSpeechModel';
import { elapsed, insertWords } from '@lib/dictation';
import { formatBytes } from '@lib/format';
import { useChatStore } from '@store/chatStore';
import { useDictationStore } from '@store/dictationStore';
import { usePrefsStore } from '@store/prefsStore';

/** A shortcut held this long is push-to-talk: letting go ends the dictation. */
const HOLD_MS = 300;

/**
 * Dictation in one session's composer (F35, ADR-0105). `button` starts one,
 * `bar` stands in for the composer's actions while it runs, and `notice` is
 * the line above the composer.
 */
export function useDictation(sessionId: string, field: RefObject<HTMLTextAreaElement | null>) {
	const active = useDictationStore((s) => (s.active?.sessionId === sessionId ? s.active : null));
	const { finish, cancel } = useDictationStore.getState();
	const enabled = usePrefsStore((s) => s.dictationEnabled);
	const { model } = useSpeechModel(usePrefsStore((s) => s.dictationModel));
	const unsupported = useDictationStatus()?.unsupported ?? null;

	// The microphone is never open without the bar on screen that closes it.
	// The words still land in this session's draft.
	useEffect(
		() => () => {
			const { active, finish } = useDictationStore.getState();
			if (active?.sessionId === sessionId) void finish();
		},
		[sessionId],
	);

	function place(target: string, words: string) {
		const { drafts, edit } = useChatStore.getState();
		const draft = drafts[target]?.text ?? '';
		// Null once the human has left this composer: then they go at the end.
		const el = field.current;
		const start = el?.selectionStart ?? draft.length;
		const { text, caret } = insertWords(draft, start, el?.selectionEnd ?? start, words);
		edit(target, { text });
		requestAnimationFrame(() => field.current?.setSelectionRange(caret, caret));
	}

	/** Answers whether that opened the microphone. */
	function toggle(): boolean {
		// `Enter` ends a dictation, and the button that had focus goes away.
		field.current?.focus();
		const { active, start, say } = useDictationStore.getState();
		if (active) {
			void finish();
			return false;
		}
		if (unsupported || model?.state !== 'ready') {
			say({ sessionId, message: unsupported });
			return false;
		}
		void start(sessionId, place);
		return true;
	}

	useShortcuts(
		{
			dictate: (_digit, event) => {
				if (event?.repeat) return;
				const pressed = performance.now();
				if (!toggle() || !event) return;
				// Any key of the chord: macOS never reports a letter let go under Command.
				const release = () => {
					window.removeEventListener('keyup', release);
					window.removeEventListener('blur', release);
					if (performance.now() - pressed >= HOLD_MS) void finish();
				};
				window.addEventListener('keyup', release);
				window.addEventListener('blur', release);
			},
		},
		{ enabled },
	);

	function close(end: () => void) {
		field.current?.focus();
		end();
	}

	return {
		active: Boolean(active),
		finish,
		notice: enabled && <DictationNotice sessionId={sessionId} onDictate={toggle} />,
		button: enabled && model && <DictateButton unsupported={unsupported} onClick={toggle} />,
		bar: active && (
			<div className="mt-1 flex h-7 items-center gap-2 px-1.5 text-xs">
				<Mic className="size-3.5 shrink-0 text-primary" />
				<span role="status" className="truncate">
					{active.phase === 'starting'
						? 'Opening the microphone…'
						: active.phase === 'listening'
							? 'Listening'
							: 'Transcribing…'}
				</span>
				{active.phase === 'listening' && (
					<>
						<Level />
						<Elapsed since={active.since} />
					</>
				)}
				<Button
					variant="quiet"
					size="sm"
					className="ml-auto px-1.5 text-xs"
					onClick={() => close(cancel)}
				>
					Cancel
				</Button>
				<Button
					size="sm"
					disabled={active.phase === 'transcribing'}
					onClick={() => close(() => void finish())}
				>
					Done
				</Button>
			</div>
		),
	};
}

function DictateButton(props: { unsupported: string | null; onClick: () => void }) {
	const title = useChordTitle('Dictate', 'dictate');
	return (
		<IconButton
			aria-label="Dictate"
			title={props.unsupported ?? title}
			disabled={props.unsupported !== null}
			onClick={props.onClick}
		>
			<Mic />
		</IconButton>
	);
}

function Level() {
	const level = useDictationStore((s) => s.level);
	return (
		<span aria-hidden className="h-1 w-16 shrink-0 overflow-hidden rounded-full bg-secondary">
			<span
				data-testid="dictation-level"
				className="block h-full origin-left rounded-full bg-primary transition-transform duration-75"
				style={{ transform: `scaleX(${level})` }}
			/>
		</span>
	);
}

function Elapsed({ since }: { since: number }) {
	const [now, setNow] = useState(since);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 250);
		return () => clearInterval(timer);
	}, []);
	return (
		<span role="timer" className="tabular-nums text-muted-foreground">
			{elapsed(now - since)}
		</span>
	);
}

function DictationNotice(props: { sessionId: string; onDictate: () => void }) {
	const notice = useDictationStore((s) =>
		s.notice?.sessionId === props.sessionId ? s.notice : null,
	);
	const say = useDictationStore((s) => s.say);
	const speech = useSpeechModel(usePrefsStore((s) => s.dictationModel));
	const { model } = speech;
	if (!notice || !model) return null;

	const offer = notice.message === null;
	const text = !offer
		? notice.message
		: (speech.failure ??
			{
				missing: `Dictation needs a speech model (${formatBytes(model.sizeBytes)}, once). Your voice stays on this computer.`,
				downloading: `Downloading the speech model… ${speech.progress}%`,
				ready: 'The speech model is ready.',
			}[model.state]);
	return (
		<div className="mb-1.5 flex min-h-7 items-center gap-2 px-1 text-xs">
			<span
				role="status"
				className={
					offer && speech.failure
						? 'min-w-0 text-destructive [overflow-wrap:anywhere]'
						: 'min-w-0 text-muted-foreground [overflow-wrap:anywhere]'
				}
			>
				{text}
			</span>
			<div className="ml-auto flex shrink-0 items-center gap-1">
				{offer && model.state === 'missing' && (
					<Button size="sm" onClick={() => void speech.download()}>
						Download
					</Button>
				)}
				{offer && model.state === 'downloading' && (
					<Button
						variant="quiet"
						size="sm"
						className="px-1.5 text-xs"
						onClick={() => void speech.cancelDownload()}
					>
						Cancel
					</Button>
				)}
				{offer && model.state === 'ready' && (
					<Button size="sm" onClick={props.onDictate}>
						Dictate
					</Button>
				)}
				<IconButton aria-label="Dismiss" title="Dismiss" onClick={() => say(null)}>
					<X />
				</IconButton>
			</div>
		</div>
	);
}
