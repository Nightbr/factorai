import type { AgentId, ChatRow, UnreadSession } from '@factorai/types';
import { Button, IconButton, cn } from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ChevronUp, Copy, MessageSquare, User } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChatLinks, UserMessage } from './ChatLinks';
import { ChatMarkdown } from './ChatMarkdown';
import { QuestionCard, UnrecordedQuestion } from './QuestionCard';
import { TaskNotice } from './TaskNotice';
import { ToolGroup, type ToolEntry } from './ToolActivity';
import { copy } from './copy';
import { describeCall } from './tools';
import { useTerminalStore } from '@store/terminalStore';
import { emptyDraft, useChatStore } from '@store/chatStore';
import { AgentMark } from '@components/layout/AgentMark';
import { useUnreadSession } from '@components/session/UnreadReply';
import { useDisplayedReply, useReplyText } from '@hooks/useDisplayedReply';
import { agentName } from '@lib/agents';
import { reasonOf } from '@lib/errors';
import { formatAbsolute } from '@lib/format';
import { cmd } from '@lib/tauri';
import { usePrefsStore } from '@store/prefsStore';

// A matching reply must actually be visible before acknowledging its version (F10).
function Viewed({ activity, text }: { activity: UnreadSession; text: string }) {
	const ref = useRef<HTMLDivElement>(null);
	const reply = useReplyText(activity);
	useDisplayedReply(activity, reply.data === text ? text : null, ref);
	return <div ref={ref} className="h-px" />;
}

type Block =
	| { key: string; entries: ToolEntry[]; question: boolean; alone: boolean }
	| { key: string; message: ChatRow; continued: boolean };

/** Join each result to its call, and the calls between two messages to each
 *  other. A question is a decision, and the output of the human's own command
 *  is not the agent's work, so each stands on its own (F3). */
function toBlocks(rows: ChatRow[]): Block[] {
	const blocks: Block[] = [];
	const calls = new Map<string, ToolEntry>();
	let speaker: ChatRow['kind'] | null = null;
	let midTurn = false;
	for (const row of rows) {
		if (row.kind !== 'call' && row.kind !== 'result') {
			blocks.push({ key: row.key, message: row, continued: row.kind === speaker });
			// News of a background task that lands between the agent's calls and its
			// next words is part of that turn, so the agent is not named again.
			if (row.task && midTurn) continue;
			speaker = row.kind;
			midTurn = false;
			continue;
		}
		midTurn = true;
		const match = row.kind === 'result' && row.callId && calls.get(row.callId);
		if (match && !match.result) {
			match.result = row;
			continue;
		}
		const entry: ToolEntry = { row };
		if (row.kind === 'call' && row.callId) calls.set(row.callId, entry);
		const question = describeCall(row).kind === 'question';
		const alone = question || (row.kind === 'result' && !row.callId);
		const last = blocks.at(-1);
		if (last && 'entries' in last && !last.alone && !alone) last.entries.push(entry);
		else blocks.push({ key: row.key, entries: [entry], question, alone });
	}
	return blocks;
}

const Message = memo(function Message({
	sessionId,
	row,
	agent,
	continued,
	activity,
}: {
	sessionId: string;
	row: ChatRow;
	agent: AgentId | null;
	/** The agent spoke last, so its name is already above. */
	continued: boolean;
	activity?: UnreadSession;
}) {
	const clock = usePrefsStore((s) => s.clock24);
	const time = Date.parse(row.timestamp ?? '');
	if (row.task) return <TaskNotice row={row} task={row.task} />;
	if (row.kind === 'notice')
		return (
			<p className="self-center text-center text-xs text-muted-foreground [overflow-wrap:anywhere]">
				{row.text}
			</p>
		);
	const user = row.kind === 'user';
	const quiet = continued && !user;
	const speaker = user ? 'You' : agentName(agent) || 'Agent';
	return (
		<article
			aria-label={speaker}
			className={cn(
				'group/message relative min-w-0 rounded-lg px-3 py-2',
				user && 'bg-secondary/70',
				quiet && 'py-0',
			)}
		>
			<div
				className={cn(
					'flex h-5 items-center gap-2 text-xs',
					quiet
						? 'absolute top-0 right-3 rounded bg-background pl-2 opacity-0 focus-within:opacity-100 group-hover/message:opacity-100'
						: 'mb-1',
				)}
			>
				{!quiet && (
					<>
						{user ? (
							<User className="size-3.5" />
						) : (
							agent && <AgentMark agent={agent} aria-hidden />
						)}
						<span className="font-medium">{speaker}</span>
					</>
				)}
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
					className={cn(
						'ml-auto',
						!quiet && 'opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100',
					)}
					title="Copy message"
					aria-label="Copy message"
					onClick={() => copy(row.text)}
				>
					<Copy />
				</IconButton>
			</div>
			{user ? <UserMessage sessionId={sessionId} row={row} /> : <ChatMarkdown text={row.text} />}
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
	// Held here and not in each row: a call that joins a run changes parent, and
	// a page the reader comes back to is mounted again.
	const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
	const onOpen = useCallback((keys: string[], open: boolean) => {
		setOpened((now) => {
			if (keys.every((key) => now.has(key) === open)) return now;
			const next = new Set(now);
			for (const key of keys) {
				if (open) next.add(key);
				else next.delete(key);
			}
			return next;
		});
	}, []);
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
	const blocks = useMemo(() => toBlocks(page?.rows ?? []), [page]);
	// On the first Codex turn, adoption and the index event can both arrive
	// before the question lands in the rollout. Catch up only while a
	// blocking question is missing from the page the user is following (F3).
	const last = page?.rows.at(-1);
	const missingQuestion =
		last?.kind !== 'call' ||
		(last.name !== 'request_user_input' && last.name !== 'AskUserQuestion');
	// The backend looks the session up in the index before it takes an answer.
	const unrecorded = indexed && agent === 'claude' && before === null && missingQuestion;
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
						{blocks.map((block) => {
							if ('message' in block)
								return (
									<Message
										key={block.key}
										sessionId={sessionId}
										agent={agent}
										row={block.message}
										continued={block.continued}
										activity={before === null && block.message === latest ? unread : undefined}
									/>
								);
							const current = before === null && block === blocks.at(-1);
							const group = (
								<ToolGroup
									key={block.key}
									sessionId={sessionId}
									entries={block.entries}
									current={current}
									working={working}
									opened={opened}
									onOpen={onOpen}
								/>
							);
							const [{ row, result }] = block.entries;
							return questionTerminal && current && block.question && !result ? (
								<QuestionCard
									key={block.key}
									sessionId={sessionId}
									terminalId={questionTerminal}
									row={row}
									agent={agent}
								>
									{group}
								</QuestionCard>
							) : (
								group
							);
						})}
					</ChatLinks>
					{unrecorded && questionTerminal && (
						<UnrecordedQuestion
							key={questionTerminal}
							sessionId={sessionId}
							terminalId={questionTerminal}
						/>
					)}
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
