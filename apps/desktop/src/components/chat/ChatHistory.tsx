import type { AgentId, ChatPage, ChatRow, UnreadSession } from '@factorai/types';
import { Button, IconButton, cn } from '@factorai/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, Copy, MessageSquare } from 'lucide-react';
import {
	type ReactNode,
	type RefObject,
	memo,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { ChatLinks, UserMessage } from './ChatLinks';
import { ReplyMarkdown } from './ChatMarkdown';
import { QuestionCard, UnrecordedQuestion } from './QuestionCard';
import { TaskNotice } from './TaskNotice';
import { ToolGroup } from './ToolActivity';
import { TurnHeader, type TurnState } from './TurnHeader';
import { copy } from './copy';
import { joinPage, prependPage } from './timeline';
import { type Block, type Turn, toTurns } from './turns';
import { useTerminalStore } from '@store/terminalStore';
import { emptyDraft, useChatStore } from '@store/chatStore';
import { useUnreadSession } from '@components/session/UnreadReply';
import { useDisplayedReply, useReplyText } from '@hooks/useDisplayedReply';
import { agentName } from '@lib/agents';
import { reasonOf } from '@lib/errors';
import { formatAbsolute } from '@lib/format';
import { cmd } from '@lib/tauri';
import { usePrefsStore } from '@store/prefsStore';

// A matching reply must actually be visible before acknowledging its version
// (F10). `end` is the row right under it. A marker one pixel high does not work:
// the point tested at its centre lands on whatever comes after it.
function Viewed({
	activity,
	text,
	end,
}: {
	activity: UnreadSession;
	text: string;
	end: RefObject<HTMLDivElement | null>;
}) {
	const reply = useReplyText(activity);
	useDisplayedReply(activity, reply.data === text ? text : null, end);
	return null;
}

const Message = memo(function Message({
	sessionId,
	row,
	agent,
	activity,
}: {
	sessionId: string;
	row: ChatRow;
	agent: AgentId | null;
	activity?: UnreadSession;
}) {
	const clock = usePrefsStore((s) => s.clock24);
	const end = useRef<HTMLDivElement>(null);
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
	// The turn's header names the agent. What is known about one reply waits
	// under it like a human message's, where it covers none of the reply
	// (DESIGN.md, Agent chat).
	return (
		<article
			aria-label={agentName(agent) || 'Agent'}
			className="group/message -mb-2 flex min-w-0 flex-col px-3 last:mb-0"
		>
			<ReplyMarkdown sessionId={sessionId} row={row} />
			{truncated}
			{activity && !row.truncated && time === activity.activityAt && (
				<Viewed activity={activity} text={row.text} end={end} />
			)}
			<div
				ref={end}
				className="flex h-4 items-center gap-2 text-xs opacity-0 focus-within:opacity-100 group-hover/message:opacity-100"
			>
				<IconButton title="Copy message" aria-label="Copy message" onClick={() => copy(row.text)}>
					<Copy />
				</IconButton>
				{stamp(false)}
			</div>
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
	// The CLI stopped mid-turn for an answer or an approval.
	const waiting = useTerminalStore((s) => {
		const live = s.bySession[sessionId];
		return (
			live?.status !== 'working' &&
			(live?.attention === 'question' || live?.attention === 'permission')
		);
	});
	// The CLI is at its prompt, or was just started and has not said what it
	// does. No terminal yet is no evidence: a reload finds one that may be
	// working.
	const atRest = useTerminalStore((s) => {
		const live = s.bySession[sessionId];
		return live !== undefined && (live.status === 'stopped' || live.promptReady !== false);
	});
	const questionTerminal = useTerminalStore((s) => {
		const live = s.bySession[sessionId];
		return live?.attention === 'question' && live.status !== 'working' ? live.terminalId : null;
	});
	const unread = useUnreadSession(sessionId);
	// Boxed keeps the reading column. Expanded takes the pane, inside one margin
	// that the composer shares (F3, F11).
	const expanded = usePrefsStore((s) => s.chatWidth === 'expanded');
	const pane = useRef<HTMLDivElement>(null);
	/** The pane's scroll height and place before earlier messages joined. */
	const place = useRef<{ height: number; top: number } | null>(null);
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
	const turns = useMemo(() => toTurns(page?.rows ?? []), [page]);
	// Ended turns the reader has open. Every other one is folded (ADR-0111).
	const [openTurns, setOpenTurns] = useState<ReadonlySet<string>>(new Set());
	const onTurn = useCallback((id: string) => {
		setOpenTurns((now) => {
			const next = new Set(now);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	}, []);
	// As of the last read: a row of the turn that was running, and whether the
	// reader had left the latest row.
	const [watch, setWatch] = useState<{
		row: string | null;
		away: boolean;
		page?: ChatPage;
		at: number;
	}>({ row: null, away: false, at: 0 });
	const last = turns.at(-1);
	const running = last?.state === 'open' ? last : undefined;
	if (watch.page !== page || watch.at !== history.dataUpdatedAt) {
		const seen = turns
			.slice()
			.reverse()
			.find((turn) => turn.rows.some((r) => r.key === watch.row));
		// It ended. It folds, unless the reader was elsewhere or has a row of it
		// open: what they are reading does not close under them (F3).
		if (
			seen &&
			seen !== running &&
			(watch.away || seen.rows.some((r) => opened.has(r.key) || opened.has(`run:${r.key}`)))
		)
			setOpenTurns((now) => new Set(now).add(seen.id));
		setWatch({
			row: running?.rows[0].key ?? null,
			page,
			at: history.dataUpdatedAt,
			// A read while they follow shows them the turn as it runs.
			away: seen !== undefined && seen === running && watch.away && !following,
		});
	}
	// On the first Codex turn, adoption and the index event can both arrive
	// before the question lands in the rollout. Catch up only while a
	// blocking question is missing from the conversation the user follows (F3).
	const lastRow = page?.rows.at(-1);
	// The latest row as of the CLI's last rest. A turn it left without an end
	// is not what it works on next, until a row says so (F3).
	const [rested, setRested] = useState<string | null>(null);
	if (atRest && lastRow && lastRow.kind !== 'user' && rested !== lastRow.key)
		setRested(lastRow.key);
	const left = lastRow !== undefined && rested === lastRow.key;
	const missingQuestion =
		lastRow?.kind !== 'call' ||
		(lastRow.name !== 'request_user_input' && lastRow.name !== 'AskUserQuestion');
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
			const el = pane.current;
			place.current = el && { height: el.scrollHeight, top: el.scrollTop };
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
		const was = place.current;
		place.current = null;
		if (!el) return;
		if (!following) {
			// Keep the reader's place. WebKit does not anchor the scroll itself.
			// Where they were plus what joined above them is the same place
			// whether or not the browser has already moved them there itself.
			if (was) el.scrollTop = was.top + el.scrollHeight - was.height;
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
	/** Whether the reader is on the latest row. One who is not has left the
	 *  turn that runs, whatever took them away (F3). */
	const track = useCallback((el: HTMLElement) => {
		const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
		setFollowing(atEnd);
		if (!atEnd) setWatch((now) => (now.row && !now.away ? { ...now, away: true } : now));
	}, []);
	// Opening or folding a turn moves the end of the page without a scroll.
	useLayoutEffect(() => {
		if (pane.current) track(pane.current);
	}, [openTurns, track]);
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
	const stateOf = (turn: Turn): TurnState => {
		if (turn.state !== 'open') return turn.state;
		if (left) return null;
		return working ? 'working' : waiting ? 'waiting' : null;
	};
	// Only a turn that has not ended can have a call that runs or waits.
	const current = running?.blocks.at(-1);
	const draw = (block: Block): ReactNode => {
		if ('message' in block)
			return (
				<Message
					key={block.key}
					sessionId={sessionId}
					agent={agent}
					row={block.message}
					activity={block.message === latest ? unread : undefined}
				/>
			);
		const group = (
			<ToolGroup
				key={block.key}
				sessionId={sessionId}
				entries={block.entries}
				current={block === current}
				working={working}
				opened={opened}
				onOpen={onOpen}
			/>
		);
		const [{ row, result }] = block.entries;
		return questionTerminal && block === current && block.question && !result ? (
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
	};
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
				onScroll={(e) => track(e.currentTarget)}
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
						{turns.flatMap((turn) => {
							const folded = turn.state !== 'open' && !openTurns.has(turn.id);
							const state = stateOf(turn);
							const header = (
								<TurnHeader
									key={`turn:${turn.key}`}
									id={turn.id}
									agent={agent}
									startedAt={turn.startedAt}
									state={state}
									ms={turn.ms}
									since={turn.since}
									open={!folded}
									onToggle={turn.state !== 'open' && turn.foldable ? onTurn : undefined}
								/>
							);
							const drawn = turn.blocks.flatMap((block, i) => [
								i === turn.first && header,
								(!folded || turn.kept.has(block)) && draw(block),
							]);
							// The agent has the turn before its first record says so.
							return turn === running && turn.first < 0 && state ? [...drawn, header] : drawn;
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
