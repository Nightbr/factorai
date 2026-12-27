import type { AgentId, ChatQueue, QueuedCard } from '@factorai/types';
import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	IconButton,
	cn,
} from '@factorai/ui';
import { ArrowUp, ChevronDown, ChevronRight, Play, RotateCcw, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { deliverCard } from '@lib/chatDelivery';
import { cardChips, cardText, queueHeader, queueMode } from '@lib/chatQueue';
import { toastFailure } from '@lib/errorToast';
import { CHIP_SHAPE } from '@lib/gitGraph';
import { cmd } from '@lib/tauri';
import { useChatQueueStore } from '@store/chatQueueStore';
import type { LiveTerminal } from '@store/terminalStore';

const ACTION = 'h-5.5 shrink-0 gap-1 px-1.5 text-xs font-normal text-secondary-foreground';

interface Props {
	/** With at least one card. */
	queue: ChatQueue;
	live: LiveTerminal | undefined;
	agent: AgentId | null;
	/** Where focus goes when the control that had it is about to disappear. */
	focusComposer: () => void;
}

/** The messages that wait for the agent, between the reason and the composer
 *  (F3, ADR-0112). */
export function ChatQueueTray({ queue, live, agent, focusComposer }: Props) {
	const { sessionId, cards } = queue;
	const folded = useChatQueueStore((s) => s.folded[sessionId] ?? false);
	const [clearing, setClearing] = useState(false);
	const list = useRef<HTMLUListElement>(null);
	const mode = queueMode(queue, live);
	const { label, why, asks } = queueHeader(queue, live);
	const stopped = !live || live.status === 'stopped';
	const canSend = Boolean(live?.promptReady) && !cards.some((card) => card.state === 'sending');
	const messages = cards.length === 1 ? 'message' : 'messages';

	async function remove(index: number) {
		// Keyboard focus moves to the next card before its own button goes.
		const buttons = list.current?.querySelectorAll<HTMLElement>('[data-delete]') ?? [];
		const own = Array.from(buttons).findIndex((el) => el.dataset.delete === cards[index].id);
		const next = buttons[own + 1] ?? buttons[own - 1];
		if (next) next.focus();
		else focusComposer();
		try {
			await cmd.deleteQueuedChat(cards[index].id);
		} catch (error) {
			toastFailure('Could not delete the message', error);
		}
	}
	async function clear() {
		setClearing(false);
		try {
			await cmd.clearChatQueue(sessionId);
			focusComposer();
		} catch (error) {
			toastFailure('Could not clear the queue', error);
		}
	}
	async function resume() {
		if (!live) return;
		try {
			await cmd.resumeChatQueue(live.terminalId);
			focusComposer();
		} catch (error) {
			toastFailure('Could not resume the queue', error);
		}
	}

	return (
		<section
			aria-label="Queued messages"
			className="mb-1.5 overflow-hidden rounded-lg border border-border bg-card"
		>
			<div className="flex h-7.5 items-center gap-1 pl-1 pr-1.5 text-xs">
				<IconButton
					aria-expanded={!folded}
					aria-label={folded ? 'Show the queue' : 'Fold the queue'}
					title={folded ? 'Show the queue' : 'Fold the queue'}
					onClick={() => useChatQueueStore.getState().fold(sessionId, !folded)}
				>
					{folded ? <ChevronRight /> : <ChevronDown />}
				</IconButton>
				<span
					className={cn(
						'shrink-0 font-medium',
						mode === 'running' ? 'text-secondary-foreground' : 'text-primary',
					)}
				>
					{label}
				</span>
				{why && (
					<span
						className={cn('ml-1.5 truncate', asks ? 'text-primary' : 'text-muted-foreground')}
						title={why}
					>
						{why}
					</span>
				)}
				{folded && (
					<span className="ml-1.5 min-w-0 flex-1 truncate text-muted-foreground">
						Next: {cardText(cards[0])}
					</span>
				)}
				<span className="ml-auto" />
				{mode !== 'running' && (
					<Button
						variant="quiet"
						size="sm"
						className={cn(ACTION, 'text-primary')}
						disabled={stopped}
						title={stopped ? 'Start the session first' : 'Send these one per turn, in order'}
						onClick={() => void resume()}
					>
						<Play />
						Resume
					</Button>
				)}
				<Button variant="quiet" size="sm" className={ACTION} onClick={() => setClearing(true)}>
					Clear
				</Button>
			</div>
			{!folded && (
				// Six rows, then it scrolls: the conversation keeps its room.
				<ul ref={list} className="max-h-48 overflow-y-auto">
					{cards.map((card, index) => (
						<Row
							key={card.id}
							card={card}
							agent={agent}
							action={card.state === 'failed' ? 'Retry' : mode === 'running' ? null : 'Send'}
							canSend={canSend}
							onSend={() => {
								void deliverCard(sessionId, card.id, true);
								focusComposer();
							}}
							onDelete={() => void remove(index)}
						/>
					))}
				</ul>
			)}
			<Dialog open={clearing} onOpenChange={setClearing}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>
							Clear {cards.length} queued {messages}?
						</DialogTitle>
						<DialogDescription>
							The agent has not seen {cards.length === 1 ? 'it' : 'them'}. This cannot be undone.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={() => setClearing(false)}>
							Keep {cards.length === 1 ? 'it' : 'them'}
						</Button>
						<Button variant="destructive" onClick={() => void clear()}>
							Clear {cards.length} {messages}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</section>
	);
}

interface RowProps {
	card: QueuedCard;
	agent: AgentId | null;
	action: 'Send' | 'Retry' | null;
	canSend: boolean;
	onSend: () => void;
	onDelete: () => void;
}

function Row({ card, agent, action, canSend, onSend, onDelete }: RowProps) {
	const text = cardText(card);
	return (
		<li className="flex h-8 items-center gap-1.5 border-t border-border pl-2.5 pr-1.5 text-sm">
			<span className="min-w-0 flex-1 truncate text-secondary-foreground" title={card.text || text}>
				{text}
			</span>
			{cardChips(card, agent).map((chip) => (
				<span
					key={chip}
					className={cn(CHIP_SHAPE, 'max-w-40 shrink-0 border-border text-muted-foreground')}
				>
					<span className="truncate">{chip}</span>
				</span>
			))}
			{card.error && (
				<span
					role="alert"
					className="min-w-0 max-w-[50%] truncate text-xs text-destructive"
					title={card.error}
				>
					{card.error}
				</span>
			)}
			{card.state === 'sending' ? (
				<span className="shrink-0 text-xs text-muted-foreground">Sending…</span>
			) : (
				<>
					{action && (
						<Button
							variant="quiet"
							size="sm"
							className={ACTION}
							disabled={!canSend}
							aria-label={`${action} ${text}`}
							onClick={onSend}
						>
							{action === 'Retry' ? <RotateCcw /> : <ArrowUp />}
							{action}
						</Button>
					)}
					<IconButton
						title="Delete"
						aria-label={`Delete ${text}`}
						data-delete={card.id}
						onClick={onDelete}
					>
						<Trash2 />
					</IconButton>
				</>
			)}
		</li>
	);
}
