import type { UnreadSession } from '@factorai/types';
import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	cn,
} from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useMemo, useRef, useState } from 'react';
import { useDisplayedReply, useReplyText } from '@hooks/useDisplayedReply';
import { queryKeys } from '@lib/queryKeys';
import { type FailedExit, useTerminalStore } from '@store/terminalStore';
import { openOutside } from '@lib/openOutside';
import { cmd } from '@lib/tauri';
import { MARKDOWN_PROSE } from '@components/viewer/prose';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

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

export function ReadReplyButton({ id, title }: { id: string; title: string }) {
	const activity = useUnreadSession(id);
	const open = useOpenReply();
	if (!activity) return null;
	return (
		<Button
			size="sm"
			variant="ghost"
			className="h-6 shrink-0 px-2 text-xs"
			aria-label={`Read latest reply from ${title}`}
			title="Read the latest reply without starting a terminal"
			onClick={() => open({ activity, title })}
		>
			Unread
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
			<DialogContent className="max-w-2xl">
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
			className={cn(
				MARKDOWN_PROSE,
				'max-h-[60vh] max-w-none select-text overflow-y-auto break-words prose-p:whitespace-pre-line',
			)}
		>
			{reply.isPending ? (
				<p>Loading reply…</p>
			) : reply.isError ? (
				<p>Could not load this reply.</p>
			) : reply.data ? (
				<Markdown remarkPlugins={REMARK_PLUGINS} components={REPLY_COMPONENTS}>
					{reply.data}
				</Markdown>
			) : (
				<p>This reply is no longer current.</p>
			)}
		</div>
	);
}

export const REMARK_PLUGINS = [remarkGfm];

export function ReplyLink({ href, children }: { href?: string; children?: ReactNode }) {
	return href && /^(https?|mailto):/i.test(href) ? (
		<a
			href={href}
			onClick={(e) => {
				e.preventDefault();
				openOutside(href);
			}}
		>
			{children}
		</a>
	) : (
		<span>{children}</span>
	);
}

/** Agent replies are markdown (F10). Raw HTML stays inert text: no
 *  `rehype-raw`, as in the file viewer (F7). Web links open in the browser.
 *  A relative link has no file to resolve against, and a remote image would
 *  fetch on open, so both stay text. A soft line break is kept, as the
 *  terminal showed it. */
export const REPLY_COMPONENTS: Components = {
	a: ReplyLink,
	// Never empty: a badge is an image inside a link, and an empty link is an
	// invisible tab stop with no name.
	img: ({ alt }) => <span>{alt || 'image'}</span>,
};
