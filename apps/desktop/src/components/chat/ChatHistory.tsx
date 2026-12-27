import type { AgentId, ChatPage, ChatRow, UnreadSession } from '@factorai/types';
import { Button, IconButton, cn } from '@factorai/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, Copy, MessageSquare } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChatLinks, UserMessage } from './ChatLinks';
import { ChatMarkdown } from './ChatMarkdown';
import { QuestionCard, UnrecordedQuestion } from './QuestionCard';
import { TaskNotice } from './TaskNotice';
import { ToolGroup, type ToolEntry } from './ToolActivity';
import { copy } from './copy';
import { joinPage, prependPage } from './timeline';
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
	const stamp = (date: boolean) =>
		Number.isFinite(time) && (
			<time
				className="text-muted-foreground"
				dateTime={row.timestamp ?? undefined}
				title={formatAbsolute(time, clock)}
			>
				{new Date(time).toLocaleString(undefined, {
					...(date && { month: 'short', day: 'numeric' }),
					hour: '2-digit',
					minute: '2-digit',
					hour12: !clock,
				})}
			</time>
		);
	const truncated = row.truncated && (
		<p className="text-muted-foreground text-xs">
			Message truncated. Open Terminal for the full text.
		</p>
	);
	// Its side says who wrote it, so a human message carries no name. What is
	// known about it waits under it, in a row that is always there and takes
	// the gap to the next row (DESIGN.md, Agent chat).
	if (row.kind === 'user')
		return (
			<article
				aria-label="You"
				className="group/message mt-2 mr-3 -mb-2 flex min-w-0 max-w-[85%] flex-col items-end gap-1 self-end first:mt-0 last:mb-0"
			>
				<div className="min-w-0 max-w-full rounded-lg border border-border bg-secondary/70 px-3 py-2">
					<UserMessage sessionId={sessionId} row={row} />
					{truncated}
				</div>
				<div className="flex h-5 items-center gap-2 text-xs opacity-0 focus-within:opacity-100 group-hover/message:opacity-100">
					<IconButton title="Copy message" aria-label="Copy message" onClick={() => copy(row.text)}>
						<Copy />
					</IconButton>
					{stamp(true)}
				</div>
			</article>
		);
	const speaker = agentName(agent) || 'Agent';
	return (
		<article
			aria-label={speaker}
			className={cn('group/message relative min-w-0 rounded-lg px-3 py-2', continued && 'py-0')}
		>
			<div
				className={cn(
					'flex h-5 items-center gap-2 text-xs',
					continued
						? 'absolute top-0 right-3 rounded bg-background pl-2 opacity-0 focus-within:opacity-100 group-hover/message:opacity-100'
						: 'mb-1',
				)}
			>
				{!continued && (
					<>
						{agent && <AgentMark agent={agent} aria-hidden />}
						<span className="font-medium">{speaker}</span>
					</>
				)}
				{stamp(false)}
				<IconButton
					className={cn(
						'ml-auto',
						!continued && 'opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100',
					)}
					title="Copy message"
					aria-label="Copy message"
					onClick={() => copy(row.text)}
				>
					<Copy />
				</IconButton>
			</div>
			<ChatMarkdown text={row.text} />
			{truncated}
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
	const [following, setFollowing] = useState(true);
	// Held here and not in each row: a call that joins a run changes parent.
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
	const working = useTerminalStore((s) => s.bySession[sessionId]?.status === 'working');
	const questionTerminal = useTerminalStore((s) => {
		const live = s.bySession[sessionId];
		return live?.attention === 'question' && live.status !== 'working' ? live.terminalId : null;
	});
	const unread = useUnreadSession(sessionId);
	// Boxed keeps the reading column. Expanded takes the pane, inside one margin
	// that the composer shares (F3, F11).
	const expanded = usePrefsStore((s) => s.chatWidth === 'expanded');
	const pane = useRef<HTMLDivElement>(null);
	/** The scroll height before earlier messages joined. */
	const height = useRef<number | null>(null);
	const client = useQueryClient();
	const queryKey = ['chat', projectId, sessionId];
	const history = useQuery({
		queryKey,
		queryFn: () => cmd.readChat(sessionId, null),
		enabled: indexed && following,
		retry: false,
		gcTime: 0,
		refetchOnWindowFocus: true,
		structuralSharing: (held, next) => joinPage(held as ChatPage | undefined, next as ChatPage),
	});
	const page = history.data;
	const blocks = useMemo(() => toBlocks(page?.rows ?? []), [page]);
	// On the first Codex turn, adoption and the index event can both arrive
	// before the question lands in the rollout. Catch up only while a
	// blocking question is missing from the conversation the user follows (F3).
	const last = page?.rows.at(-1);
	const missingQuestion =
		last?.kind !== 'call' ||
		(last.name !== 'request_user_input' && last.name !== 'AskUserQuestion');
	// The backend looks the session up in the index before it takes an answer.
	const unrecorded = indexed && agent === 'claude' && missingQuestion;
	const { refetch } = history;
	useEffect(() => {
		if (!indexed || !questionTerminal || !following || !missingQuestion) return;
		const timers = [250, 1000, 3000].map((ms) =>
			window.setTimeout(() => void refetch({ cancelRefetch: false }), ms),
		);
		return () => timers.forEach((timer) => clearTimeout(timer));
	}, [following, indexed, missingQuestion, questionTerminal, refetch]);
	const before = page?.before ?? null;
	const top = useRef<HTMLDivElement>(null);
	const {
		mutate: loadEarlier,
		isPending: loadingEarlier,
		error: earlierError,
	} = useMutation({
		mutationFn: (boundary: number) => cmd.readChat(sessionId, boundary),
		onSuccess: (earlier, boundary) => {
			const held = client.getQueryData<ChatPage>(queryKey);
			// The latest page can have replaced what this one was read for.
			if (held?.before !== boundary) return;
			height.current = pane.current?.scrollHeight ?? null;
			// The latest page was not read again, so this must not look fresh to a
			// reader who comes back to the end.
			client.setQueryData(queryKey, prependPage(held, earlier), { updatedAt: 0 });
		},
	});
	// Earlier messages join before the reader reaches the top, and until they
	// fill the pane. Each read observes again, because a page with little to
	// show leaves the marker in view.
	useEffect(() => {
		const marker = top.current;
		if (before === null || !marker || loadingEarlier || earlierError) return;
		const observer = new IntersectionObserver(
			([entry]) => {
				if (entry.isIntersecting) loadEarlier(before);
			},
			{ root: pane.current, rootMargin: '400px 0px' },
		);
		observer.observe(marker);
		return () => observer.disconnect();
	}, [before, earlierError, loadEarlier, loadingEarlier]);
	const latest = page?.rows
		.slice()
		.reverse()
		.find((r) => r.kind === 'assistant');
	useLayoutEffect(() => {
		const el = pane.current;
		const was = height.current;
		height.current = null;
		if (!el) return;
		if (!following) {
			// Keep the reader's place. WebKit does not anchor the scroll itself.
			if (was !== null) el.scrollTop += el.scrollHeight - was;
			return;
		}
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
				// A queued message changes nothing here yet, so the reader stays.
				const was = previous.drafts[sessionId];
				if (was?.pending && !was.queueing && now.drafts[sessionId] === emptyDraft)
					setFollowing(true);
			}),
		[sessionId],
	);
	return (
		<div className="relative min-h-0 flex-1">
			<div
				ref={pane}
				role="region"
				aria-label="Conversation"
				// Browser scroll anchoring during line reflow can look like a manual
				// scroll before ResizeObserver pins the latest reply (F3). It would
				// also move the reader twice when earlier messages join.
				className={cn(
					'h-full overflow-y-auto overscroll-contain focus-visible:outline-none',
					expanded ? 'px-6' : 'px-3',
					(following || loadingEarlier) && '[overflow-anchor:none]',
				)}
				onScroll={(e) => {
					const el = e.currentTarget;
					setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
				}}
			>
				<div
					className={cn(
						'mx-auto flex min-h-full select-text flex-col gap-2 py-3',
						!expanded && 'max-w-3xl',
					)}
				>
					{before !== null && (
						<div ref={top} className="text-center text-xs text-muted-foreground">
							{earlierError ? (
								<div role="alert">
									Could not read earlier messages. {reasonOf(earlierError)}
									<Button variant="quiet" size="sm" onClick={() => loadEarlier(before)}>
										Retry
									</Button>
								</div>
							) : (
								'Loading earlier messages…'
							)}
						</div>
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
						!page?.rows.length &&
						before === null && (
							<div className="m-auto flex flex-col items-center gap-2 text-center">
								<MessageSquare className="size-6 text-muted-foreground" />
								<p className="text-sm font-medium">
									{working ? 'Waiting for the conversation…' : 'Start a conversation'}
								</p>
								{!working && (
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
										activity={block.message === latest ? unread : undefined}
									/>
								);
							const current = block === blocks.at(-1);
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
				</div>
			</div>
			{!following && (
				<Button
					className="absolute bottom-3 right-6 gap-1 text-xs"
					size="sm"
					variant="outline"
					onClick={() => setFollowing(true)}
				>
					<ArrowDown />
					Latest
				</Button>
			)}
		</div>
	);
}
