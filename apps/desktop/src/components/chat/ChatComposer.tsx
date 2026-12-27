import type { AgentId, SessionSummary } from '@factorai/types';
import { Button, Textarea, cn } from '@factorai/ui';
import { ArrowUp, Paperclip, SquareTerminal } from 'lucide-react';
import { type ClipboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { pooledTerminal } from '@components/terminal/Terminal';
import { useFileSuggestions } from './useFileSuggestions';
import { useSkillSuggestions } from './useSkillSuggestions';
import { useDictation } from './Dictation';
import { useFileDrop } from './ChatFileDrag';
import { AttachedFiles, pastedImages, stagePastedImages, stagePickedFiles } from './AttachedFiles';
import { useImagePreviews } from './AttachedImage';
import { pickChatFiles } from '@lib/tauri';
import { reasonOf } from '@lib/errors';
import { agentName } from '@lib/agents';
import { requestText } from '@lib/sessionIndicator';
import { emptyDraft, useChatStore } from '@store/chatStore';
import { usePrefsStore } from '@store/prefsStore';
import { type LiveTerminal, useTerminalStore } from '@store/terminalStore';

function blockedReason(live?: LiveTerminal) {
	if (!live || live.status === 'stopped') return 'Session stopped';
	if (live.attention) return requestText[live.attention];
	if (live.signal === 'action_required') return 'Action required';
	if (live.status === 'working') return 'Working…';
	if (live.status === 'awaiting_process') return 'Waiting on a background process';
	if (live.status !== 'waiting_input' || (live.signal !== 'idle' && live.signal !== 'done'))
		return 'Check the prompt in Terminal';
	return null;
}

interface Props {
	sessionId: string;
	/** Its row in the index, once it has one. */
	session?: SessionSummary;
	root: string | null;
	agent: AgentId | null;
	onTerminal: () => void;
}

export function ChatComposer({ sessionId, session, agent, onTerminal, root }: Props) {
	const field = useRef<HTMLTextAreaElement>(null);
	const sending = useRef<AbortController | null>(null);
	const draft = useChatStore((s) => s.drafts[sessionId] ?? emptyDraft);
	const edit = useChatStore((s) => s.edit);
	const live = useTerminalStore((s) => s.bySession[sessionId]);
	const expanded = usePrefsStore((s) => s.chatWidth === 'expanded');
	const reason = blockedReason(live);
	const files = useFileSuggestions(sessionId, root, field, draft.text);
	const skills = useSkillSuggestions({
		sessionId,
		session,
		agent,
		running: Boolean(live && live.status !== 'stopped'),
		field,
		text: draft.text,
	});
	const { setNodeRef, highlighted } = useFileDrop(sessionId, root, draft.pending);
	const previews = useImagePreviews(draft.mentions);
	const dictation = useDictation(sessionId, field);
	const previewStates = Array.from(previews.values());
	const invalidImage = previewStates.includes('invalid');
	// An image is staged a moment after its paste. Enter must not go first.
	const [pasting, setPasting] = useState(0);
	const canSend =
		!reason &&
		!draft.pending &&
		!pasting &&
		!dictation.active &&
		!invalidImage &&
		!previewStates.includes('loading') &&
		Boolean(draft.text.trim() || draft.mentions.length);
	useLayoutEffect(() => {
		field.current?.focus();
		return () => sending.current?.abort();
	}, [sessionId]);
	useLayoutEffect(() => {
		const el = field.current;
		if (!el) return;
		el.style.height = 'auto';
		el.style.height = `${el.scrollHeight}px`;
	}, [draft.text]);
	async function pick() {
		if (!root) return;
		try {
			const paths = await pickChatFiles(root);
			if (paths.length) stagePickedFiles(sessionId, root, paths);
			field.current?.focus();
		} catch (error) {
			edit(sessionId, { error: reasonOf(error) });
		}
	}
	async function paste(e: ClipboardEvent) {
		const images = pastedImages(e.clipboardData);
		if (!images.length) return;
		e.preventDefault();
		if (draft.pending) return;
		setPasting((n) => n + 1);
		try {
			await stagePastedImages(sessionId, images);
		} catch (error) {
			edit(sessionId, { error: reasonOf(error) });
		} finally {
			setPasting((n) => n - 1);
		}
	}
	function submit() {
		if (!canSend || !live) return;
		const entry = pooledTerminal(sessionId);
		if (!entry?.term.modes.bracketedPasteMode || entry.terminalId() !== live.terminalId) {
			edit(sessionId, { error: 'Safe paste is unavailable. Check Terminal before sending.' });
			return;
		}
		sending.current = new AbortController();
		void useChatStore.getState().send(sessionId, live.terminalId, {
			term: entry.term,
			signal: sending.current.signal,
			isReady: () => {
				const current = useTerminalStore.getState().bySession[sessionId];
				return (
					current?.terminalId === live.terminalId &&
					pooledTerminal(sessionId) === entry &&
					!blockedReason(current)
				);
			},
		});
		field.current?.focus();
	}
	return (
		<div
			className={cn(
				'@container mx-auto w-full shrink-0 pb-3 pt-1.5',
				// The conversation's measure in both widths: its column and its margin.
				expanded ? 'px-6' : 'max-w-[49.5rem] px-3',
			)}
		>
			{dictation.notice}
			{(reason || draft.error) && (
				<div className="mb-1.5 flex min-h-7 items-center gap-2 px-1 text-xs">
					<span
						role="status"
						className={cn(
							'min-w-0 max-h-14 overflow-y-auto [overflow-wrap:anywhere]',
							draft.error
								? 'text-destructive'
								: live?.attention
									? 'text-primary'
									: 'text-muted-foreground',
						)}
					>
						{draft.error ?? reason}
					</span>
					<Button
						className="ml-auto shrink-0 px-1 text-xs"
						size="sm"
						variant="quiet"
						onClick={() => {
							if (draft.error) edit(sessionId, { error: undefined });
							onTerminal();
						}}
					>
						<SquareTerminal />
						Open Terminal
					</Button>
				</div>
			)}
			<div
				ref={setNodeRef}
				className={cn(
					'relative rounded-lg border border-border bg-card p-2 focus-within:ring-1 focus-within:ring-ring',
					highlighted && 'border-primary ring-1 ring-primary',
				)}
			>
				{highlighted && (
					<div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-lg bg-card/95 text-sm font-medium">
						<Paperclip className="size-4" />
						Drop to attach
					</div>
				)}
				{draft.mentions.length > 0 && (
					<AttachedFiles sessionId={sessionId} root={root} draft={draft} previews={previews} />
				)}
				{invalidImage && (
					<p className="px-1 text-xs text-destructive" role="alert">
						Remove unreadable images. Choose a PNG, JPEG or WebP up to 8 MiB.
					</p>
				)}
				{files.menu}
				{skills.menu}
				<Textarea
					{...files.aria}
					{...skills.aria}
					onBlur={() => {
						files.close();
						skills.close();
					}}
					onSelect={(e) => {
						files.onSelect(e);
						skills.onSelect(e);
					}}
					aria-label="Message"
					ref={field}
					rows={2}
					value={draft.text}
					readOnly={draft.pending}
					placeholder={`Message ${agentName(agent) || 'the agent'} or type @ for files, / for skills…`}
					className="max-h-40 min-h-12 resize-none border-0 bg-transparent p-1 text-sm focus-visible:ring-0 focus-visible:ring-offset-0"
					onChange={(e) => {
						edit(sessionId, { text: e.target.value });
						files.onChange(e.currentTarget);
						skills.onChange(e.currentTarget);
					}}
					onPaste={(e) => void paste(e)}
					onKeyDown={(e) => {
						if (
							e.nativeEvent.isComposing ||
							e.keyCode === 229 ||
							e.shiftKey ||
							e.altKey ||
							e.ctrlKey ||
							e.metaKey
						)
							return;
						if (files.handleKey(e) || skills.handleKey(e) || e.key !== 'Enter') return;
						e.preventDefault();
						if (e.repeat) return;
						if (dictation.active) void dictation.finish();
						else submit();
					}}
				/>
				{dictation.bar ?? (
					<div className="mt-1 flex h-7 items-center gap-2">
						<Button
							variant="quiet"
							size="sm"
							className="gap-1.5 px-1.5 text-xs"
							disabled={!root || draft.pending}
							onClick={() => void pick()}
							title="Attach project files or local images (PNG, JPEG or WebP up to 8 MiB each)"
						>
							<Paperclip />
							Attach
						</Button>
						{dictation.button}
						<span className="ml-auto truncate text-xs text-muted-foreground @max-[22rem]:hidden">
							Shift+Enter for a new line
						</span>
						<Button
							size="sm"
							disabled={!canSend}
							className="ml-auto gap-1 @min-[22rem]:ml-0"
							onClick={submit}
						>
							{draft.pending ? 'Sending…' : 'Send'}
							<ArrowUp />
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}
