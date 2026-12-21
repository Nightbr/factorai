import type { UnreadSession } from '@factorai/types';
import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { Mail } from 'lucide-react';
import { createContext, type ReactNode, useContext, useMemo, useRef, useState } from 'react';
import { useDisplayedReply, useReplyText } from '@hooks/useDisplayedReply';
import { queryKeys } from '@lib/queryKeys';
import { type FailedExit, useTerminalStore } from '@store/terminalStore';
import { cmd } from '@lib/tauri';

type Selection = {
	activity?: UnreadSession;
	title: string;
	exit?: { id: string; failure: FailedExit };
};
const Unread = createContext<ReadonlyMap<string, UnreadSession>>(new Map());
const OpenReply = createContext<(selection: Selection) => void>(() => {});

export function useOpenReply() {
	return useContext(OpenReply);
}

export function useUnreadSessions() {
	return useContext(Unread);
}

export function useUnreadSession(id: string) {
	return useUnreadSessions().get(id);
}

/** One list observer for the workspace. The reader keeps its own snapshot so
 *  acknowledging a reply never closes the dialog or swaps its contents (F10). */
export function UnreadProvider({ children }: { children: ReactNode }) {
	const [selection, open] = useState<Selection | null>(null);
	const { data } = useQuery({ queryKey: queryKeys.unread(), queryFn: cmd.listUnreadSessions });
	const bySession = useMemo(() => new Map(data?.map((row) => [row.sessionId, row])), [data]);
	return (
		<Unread.Provider value={bySession}>
			<OpenReply.Provider value={open}>
				{children}
				{selection && <ReplyDialog {...selection} close={() => open(null)} />}
			</OpenReply.Provider>
		</Unread.Provider>
	);
}

export function UnreadMark({ id }: { id: string }) {
	const activity = useUnreadSession(id);
	return activity ? (
		<span
			role="img"
			aria-label="Unread reply"
			title="Unread reply"
			className="shrink-0 text-foreground"
		>
			<Mail className="size-3.5" aria-hidden />
		</span>
	) : null;
}

export function ReadReplyButton({ id, title }: { id: string; title: string }) {
	const activity = useUnreadSession(id);
	const open = useOpenReply();
	if (!activity) return null;
	return (
		<Button
			size="sm"
			variant="ghost"
			className="h-6 shrink-0 gap-1.5 px-2 text-xs"
			aria-label={`Read latest reply from ${title}`}
			title="Read the latest reply without starting a terminal"
			onClick={() => open({ activity, title })}
		>
			<Mail className="size-3.5" aria-hidden /> Unread
		</Button>
	);
}

function ReplyDialog({ activity, title, exit, close }: Selection & { close: () => void }) {
	function dismiss() {
		if (exit) useTerminalStore.getState().dismissFailure(exit.id, exit.failure.terminalId);
		close();
	}
	return (
		<Dialog open onOpenChange={(value) => !value && dismiss()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{exit ? 'Session failed' : 'Latest reply'}</DialogTitle>
					<DialogDescription className="truncate">{title}</DialogDescription>
				</DialogHeader>
				{exit && <p className="text-sm">The agent exited with code {exit.failure.code}.</p>}
				{activity && <ReplyBody activity={activity} />}
			</DialogContent>
		</Dialog>
	);
}

function ReplyBody({ activity }: { activity: UnreadSession }) {
	const body = useRef<HTMLDivElement>(null);
	const reply = useReplyText(activity);
	useDisplayedReply(activity, reply.data, body);
	return (
		<div
			ref={body}
			className="max-h-[60vh] select-text overflow-y-auto whitespace-pre-wrap break-words text-sm"
		>
			{reply.isPending
				? 'Loading reply…'
				: reply.isError
					? 'Could not load this reply.'
					: (reply.data ?? 'This reply is no longer current.')}
		</div>
	);
}
