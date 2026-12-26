import type { AgentId, ChatRow, UnreadSession } from '@factorai/types';
import { Button, IconButton, cn, toast } from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import {
	ArrowDown,
	ChevronRight,
	ChevronUp,
	Copy,
	CircleHelp,
	MessageSquare,
	User,
	Wrench,
} from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import { ChatLink, ChatLinks, UserMessage } from './ChatLinks';
import { QuestionCard } from './QuestionCard';
import { questionsFor, recordedAnswers } from './questions';
import { useTerminalStore } from '@store/terminalStore';
import { emptyDraft, useChatStore } from '@store/chatStore';
import { AgentMark } from '@components/layout/AgentMark';
import {
	REMARK_PLUGINS,
	REPLY_COMPONENTS,
	useUnreadSession,
} from '@components/session/UnreadReply';
import { HighlightedCode } from '@components/viewer/HighlightedCode';
import { MARKDOWN_PROSE } from '@components/viewer/prose';
import { useDisplayedReply, useReplyText } from '@hooks/useDisplayedReply';
import { agentName } from '@lib/agents';
import { toastFailure } from '@lib/errorToast';
import { reasonOf } from '@lib/errors';
import { formatAbsolute } from '@lib/format';
import { cmd, copyText } from '@lib/tauri';
import { usePrefsStore } from '@store/prefsStore';

function copy(text: string) {
	void copyText(text)
		.then(() => toast('Copied', { id: 'chat-copy' }))
		.catch((error: unknown) => toastFailure('Could not copy', error));
}

const components: Components = {
	...REPLY_COMPONENTS,
	a: ChatLink,
	pre: ({ node, children }) => {
		const code = node?.children[0];
		const names = code?.type === 'element' ? code.properties.className : null;
		const label = Array.isArray(names)
			? names.find((name) => String(name).startsWith('language-'))
			: null;
		const language = label ? String(label).slice('language-'.length) : null;
		const text = code?.type === 'element' ? code.children[0] : null;
		return (
			<figure className="not-prose my-2 overflow-hidden rounded-md border border-border bg-card">
				<figcaption className="flex h-7 items-center justify-between gap-2 border-b border-border bg-secondary/40 px-2.5 text-xs text-muted-foreground">
					<span className="truncate font-mono">{language ?? 'Code'}</span>
					<IconButton
						title="Copy code"
						aria-label="Copy code"
						onClick={(event) =>
							copy(event.currentTarget.closest('figure')?.querySelector('pre')?.textContent ?? '')
						}
					>
						<Copy />
					</IconButton>
				</figcaption>
				<pre className="m-0 overflow-x-auto px-3 py-2 text-xs leading-relaxed text-secondary-foreground">
					{text?.type === 'text' ? (
						<code>
							<HighlightedCode source={text.value} language={language} />
						</code>
					) : (
						children
					)}
				</pre>
			</figure>
		);
	},
};

// A matching reply must actually be visible before acknowledging its version (F10).
function Viewed({ activity, text }: { activity: UnreadSession; text: string }) {
	const ref = useRef<HTMLDivElement>(null);
	const reply = useReplyText(activity);
	useDisplayedReply(activity, reply.data === text ? text : null, ref);
	return <div ref={ref} className="h-px" />;
}

interface Entry {
	row: ChatRow;
	result?: ChatRow;
}

function pairTools(rows: ChatRow[]): Entry[] {
	const entries: Entry[] = [];
	const calls = new Map<string, Entry>();
	for (const row of rows) {
		const match = row.kind === 'result' && row.callId && calls.get(row.callId);
		if (match && !match.result) {
			match.result = row;
			continue;
		}
		const entry = { row };
		entries.push(entry);
		if (row.kind === 'call' && row.callId) calls.set(row.callId, entry);
	}
	return entries;
}

function toolSummary(text: string) {
	try {
		const input: unknown = JSON.parse(text);
		if (input && typeof input === 'object') {
			if ('questions' in input && Array.isArray(input.questions)) {
				const first: unknown = input.questions[0];
				if (
					first &&
					typeof first === 'object' &&
					'question' in first &&
					typeof first.question === 'string'
				)
					return first.question;
			}
			for (const [key, value] of Object.entries(input)) {
				if (
					['file_path', 'path', 'command', 'cmd', 'pattern', 'description', 'query'].includes(
						key,
					) &&
					typeof value === 'string'
				)
					return value;
			}
			return Object.keys(input).slice(0, 5).join(', ');
		}
	} catch {
		// Plain output and patches are already readable.
	}
	return text.split('\n', 1)[0];
}

function toolDetails(item: ChatRow): { source: string; language: string | null } {
	if (!item.text) return { source: 'No text recorded', language: null };
	if (item.kind === 'call' && item.text.startsWith('{') && !item.truncated) {
		try {
			return { source: JSON.stringify(JSON.parse(item.text), null, 2), language: 'json' };
		} catch {
			// Some tools accept a raw patch instead of JSON.
		}
	}
	const patch = item.kind === 'call' && item.text.startsWith('*** Begin Patch');
	return { source: item.text, language: patch ? 'diff' : null };
}

function ToolDetails({ item }: { item: ChatRow }) {
	return <HighlightedCode {...toolDetails(item)} />;
}

function Activity({ row, result }: Entry) {
	const [open, setOpen] = useState(false);
	const failed = row.failed || result?.failed;
	const question = row.name === 'AskUserQuestion' || row.name === 'request_user_input';
	const set =
		question && result
			? questionsFor(row, row.name === 'AskUserQuestion' ? 'claude' : 'codex')
			: null;
	const answers = set && result ? recordedAnswers(set, result) : [];
	const summary = toolSummary(row.text);
	return (
		<details
			className="group/tool rounded-md border border-border bg-card text-xs"
			onToggle={(event) => setOpen(event.currentTarget.open)}
		>
			<summary className="flex h-7 list-none items-center gap-2 px-2 text-muted-foreground hover:text-foreground">
				<ChevronRight className="size-3 shrink-0 group-open/tool:rotate-90" />
				{question ? (
					<CircleHelp className="size-3.5 shrink-0" />
				) : (
					<Wrench className="size-3.5 shrink-0" />
				)}
				<span className="max-w-[40%] truncate font-medium text-secondary-foreground">
					{question
						? answers.length
							? 'Answered'
							: 'Question'
						: row.name || (row.kind === 'call' ? 'Tool' : 'Tool result')}
				</span>
				<span className={cn('min-w-0 flex-1 truncate', !question && 'font-mono')} title={summary}>
					{summary}
				</span>
				{!!answers.length && (
					<span
						className="max-w-[50%] truncate font-medium text-foreground"
						title={answers.join(' · ')}
					>
						{answers.join(' · ')}
					</span>
				)}
				{failed && <span className="text-destructive">Failed</span>}
			</summary>
			{set && !!answers.length && (
				<dl className="grid gap-1 border-t border-border p-2 text-sm">
					{set.questions.map((q, i) => (
						<div key={q.question}>
							<dt className="text-xs text-muted-foreground">{q.question}</dt>
							<dd className="[overflow-wrap:anywhere]">{answers[i]}</dd>
						</div>
					))}
				</dl>
			)}
			{[row, result].map(
				(item) =>
					item && (
						<div key={item.key} className="border-t border-border p-2">
							<div className="mb-1 flex items-center justify-between text-muted-foreground">
								{item.kind === 'call' ? 'Input' : 'Output'}
								{item.truncated ? ' (truncated)' : ''}
								<IconButton
									title="Copy tool details"
									aria-label="Copy tool details"
									onClick={() => copy(item.text)}
								>
									<Copy />
								</IconButton>
							</div>
							<pre className="max-h-56 overflow-auto whitespace-pre-wrap text-secondary-foreground [overflow-wrap:anywhere]">
								{/* Colour only what is open: most tool calls are never read. */}
								{open ? <ToolDetails item={item} /> : toolDetails(item).source}
							</pre>
						</div>
					),
			)}
		</details>
	);
}

const Message = memo(function Message({
	row,
	agent,
	activity,
}: {
	row: ChatRow;
	agent: AgentId | null;
	activity?: UnreadSession;
}) {
	const clock = usePrefsStore((s) => s.clock24);
	const time = Date.parse(row.timestamp ?? '');
	if (row.kind === 'notice')
		return <p className="self-center text-xs text-muted-foreground">{row.text}</p>;
	const user = row.kind === 'user';
	return (
		<article
			className={cn('group/message min-w-0 rounded-lg px-3 py-2', user && 'bg-secondary/70')}
		>
			<div className="mb-1 flex h-5 items-center gap-2 text-xs">
				{user ? <User className="size-3.5" /> : agent && <AgentMark agent={agent} aria-hidden />}
				<span className="font-medium">{user ? 'You' : agentName(agent) || 'Agent'}</span>
				{Number.isFinite(time) && (
					<time
						className="text-muted-foreground"
						dateTime={row.timestamp ?? undefined}
						title={formatAbsolute(time, clock)}
					>
						{new Date(time).toLocaleTimeString(undefined, {
							hour: '2-digit',
							minute: '2-digit',
							hour12: !clock,
						})}
					</time>
				)}
				<IconButton
					className="ml-auto opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100"
					title="Copy message"
					aria-label="Copy message"
					onClick={() => copy(row.text)}
				>
					<Copy />
				</IconButton>
			</div>
			{user ? (
				<UserMessage text={row.text} imageCount={row.imageCount} />
			) : (
				<div
					className={cn(
						MARKDOWN_PROSE,
						'max-w-none overflow-x-auto [overflow-wrap:anywhere] prose-p:whitespace-pre-line prose-headings:text-sm prose-pre:text-xs prose-code:text-xs prose-p:my-2 prose-pre:my-2 prose-ul:my-2 prose-ol:my-2',
					)}
				>
					<Markdown remarkPlugins={REMARK_PLUGINS} components={components}>
						{row.text}
					</Markdown>
				</div>
			)}
			{row.truncated && (
				<p className="text-muted-foreground text-xs">
					Message truncated. Open Terminal for the full text.
				</p>
			)}
			{activity && !row.truncated && time === activity.activityAt && (
				<Viewed activity={activity} text={row.text} />
			)}
		</article>
	);
});

interface Props {
	sessionId: string;
	projectId: string;
	agent: AgentId | null;
	indexed: boolean;
	root: string | null;
}

export function ChatHistory({ sessionId, projectId, agent, indexed, root }: Props) {
	const [pages, setPages] = useState<number[]>([]);
	const [following, setFollowing] = useState(true);
	const before = pages.at(-1) ?? null;
	const working = useTerminalStore((s) => s.bySession[sessionId]?.status === 'working');
	const questionTerminal = useTerminalStore((s) => {
		const live = s.bySession[sessionId];
		return live?.attention === 'question' && live.status !== 'working' ? live.terminalId : null;
	});
	const unread = useUnreadSession(sessionId);
	const pane = useRef<HTMLDivElement>(null);
	const history = useQuery({
		queryKey:
			before === null ? ['chat', projectId, sessionId] : ['chat-history', sessionId, before],
		queryFn: () => cmd.readChat(sessionId, before),
		enabled: indexed && (before !== null || following),
		retry: false,
		gcTime: 0,
		refetchOnWindowFocus: before === null,
	});
	const page = history.data;
	// On the first Codex turn, adoption and the index event can both arrive
	// before the question lands in the rollout. Catch up only while a
	// blocking question is missing from the page the user is following (F3).
	const last = page?.rows.at(-1);
	const missingQuestion =
		last?.kind !== 'call' ||
		(last.name !== 'request_user_input' && last.name !== 'AskUserQuestion');
	const { refetch } = history;
	useEffect(() => {
		if (!indexed || !questionTerminal || !following || before !== null || !missingQuestion) return;
		const timers = [250, 1000, 3000].map((ms) =>
			window.setTimeout(() => void refetch({ cancelRefetch: false }), ms),
		);
		return () => timers.forEach((timer) => clearTimeout(timer));
	}, [before, following, indexed, missingQuestion, questionTerminal, refetch]);
	const earlier = page?.before;
	const latest = page?.rows
		.slice()
		.reverse()
		.find((r) => r.kind === 'assistant');
	useLayoutEffect(() => {
		const el = pane.current;
		if (!el || !following) return;
		const follow = () => {
			el.scrollTop = el.scrollHeight;
		};
		follow();
		const observer = new ResizeObserver(follow);
		observer.observe(el);
		if (questionTerminal && el.firstElementChild) observer.observe(el.firstElementChild);
		return () => observer.disconnect();
	}, [page, following, questionTerminal]);
	useLayoutEffect(
		() =>
			useChatStore.subscribe((now, previous) => {
				if (previous.drafts[sessionId]?.pending && now.drafts[sessionId] === emptyDraft) go([]);
			}),
		[sessionId],
	);
	function go(next: number[]) {
		setFollowing(true);
		setPages(next);
	}
	return (
		<div className="relative min-h-0 flex-1">
			<div
				ref={pane}
				role="region"
				aria-label="Conversation"
				// Browser scroll anchoring during line reflow can look like a manual
				// scroll before ResizeObserver pins the latest reply (F3).
				className={cn(
					'h-full overflow-y-auto overscroll-contain px-3 focus-visible:outline-none',
					following && '[overflow-anchor:none]',
				)}
				onScroll={(e) => {
					const el = e.currentTarget;
					setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
				}}
			>
				<div className="mx-auto flex min-h-full max-w-3xl select-text flex-col gap-2 py-3">
					{earlier != null && (
						<Button
							className="self-center text-xs"
							variant="quiet"
							size="sm"
							onClick={() => go([...pages, earlier])}
						>
							<ChevronUp />
							Earlier messages
						</Button>
					)}
					{page?.skipped && (
						<p className="text-center text-xs text-muted-foreground">
							Some oversized records were skipped.
						</p>
					)}
					{history.isError ? (
						<div role="alert" className="m-auto text-center text-sm">
							Could not read history. {reasonOf(history.error)}
							<Button variant="quiet" onClick={() => void history.refetch()}>
								Retry
							</Button>
						</div>
					) : history.isLoading ? (
						<p className="m-auto text-muted-foreground text-sm">Loading conversation…</p>
					) : (
						!page?.rows.length && (
							<div className="m-auto flex flex-col items-center gap-2 text-center">
								<MessageSquare className="size-6 text-muted-foreground" />
								<p className="text-sm font-medium">
									{earlier
										? 'No messages on this page'
										: working
											? 'Waiting for the conversation…'
											: 'Start a conversation'}
								</p>
								{!earlier && !working && (
									<p className="text-sm text-muted-foreground">
										Ask {agentName(agent) || 'the agent'} a question. Drop files on the message or
										type @ to attach.
									</p>
								)}
							</div>
						)
					)}
					<ChatLinks root={root}>
						{page &&
							pairTools(page.rows).map(({ row, result }) =>
								questionTerminal &&
								before === null &&
								row.kind === 'call' &&
								row === page.rows.at(-1) &&
								!result ? (
									<QuestionCard
										key={row.key}
										sessionId={sessionId}
										terminalId={questionTerminal}
										row={row}
										agent={agent}
									>
										<Activity row={row} />
									</QuestionCard>
								) : row.kind === 'call' || row.kind === 'result' ? (
									<Activity key={row.key} row={row} result={result} />
								) : (
									<Message
										key={row.key}
										agent={agent}
										row={row}
										activity={before === null && row === latest ? unread : undefined}
									/>
								),
							)}
					</ChatLinks>
					{before !== null && (
						<Button
							className="self-center text-xs"
							variant="quiet"
							size="sm"
							onClick={() => go(pages.slice(0, -1))}
						>
							Newer messages
							<ArrowDown />
						</Button>
					)}
				</div>
			</div>
			{(!following || before !== null) && (
				<Button
					className="absolute bottom-3 right-6 gap-1 text-xs"
					size="sm"
					variant="outline"
					onClick={() => go([])}
				>
					<ArrowDown />
					Latest
				</Button>
			)}
		</div>
	);
}
