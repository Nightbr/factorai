import type { Forge, PullRequests } from '@factorai/types';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useEffect, useMemo } from 'react';
import { useActiveCheckout } from '@hooks/useActiveCheckout';
import { useGitStatus } from '@hooks/useGitStatus';
import {
	isForgeStatus,
	linkedPollInterval,
	type ListedPullRequest,
	listPullRequests,
	pollInterval,
	PR_POLL_MS,
	type PullRequestEntry,
	stackPullRequests,
} from '@lib/pullRequests';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { usePanelStore } from '@store/panelStore';
import { usePrefsStore } from '@store/prefsStore';
import { type Unlinked, useUnlinkedStore } from '@store/unlinkedStore';

/**
 * The pull requests of the PR tab (F33): the ones on the branch of the checkout
 * the panel shows, and the ones linked to the session in front.
 *
 * **Asked once when the panel opens, then every minute** while the PR tab is in
 * front, or while its dot can still change behind another tab (`pollInterval`).
 * Never while the panel is closed or the window is in the background (the
 * global focus rule, `lib/queryFocus.ts`). The first answer is also what decides
 * whether there is a PR tab at all: Rust answers `noForge` without starting
 * `gh`, so a checkout on any other host costs one cheap call.
 *
 * The branch's are keyed by the branch, so checking out another one (a HEAD
 * change) asks again at once rather than at the next tick.
 *
 * **Two queries, because they are two questions**: the linked ones are the same
 * whatever checkout the session moves to, and a session with none asks no forge.
 */
export function usePullRequests(): {
	/** The branch's own answer, whose status says what is in the way. */
	onBranch: PullRequests | undefined;
	/** Both, each once, in the order of the tab. */
	cards: ListedPullRequest[];
	/** The cards as the tab draws them, the ones of a stack as one entry. */
	entries: PullRequestEntry[];
	/** The ones just unlinked from this session, which **Undo** gives back. */
	unlinked: Unlinked[];
	/** Whose mark and words the tab has. Null until something names one. */
	forge: Forge | null;
	/** There is a PR tab: the checkout's remote is on a forge we read, whatever its
	 *  CLI could say about it, or the session has a linked PR, or just had one. */
	hasTab: boolean;
	/** One of the two has no answer yet, and did not fail. With nothing to show
	 *  either, the tab cannot be decided: a stored `pr` holds rather than falling
	 *  back to Files for the length of a `gh` round trip. */
	settling: boolean;
	/** The link store failed. What a forge answers is never one. */
	error: Error | null;
} {
	const { root } = useActiveCheckout();
	const { sessionId = null } = useParams({ strict: false }) as { sessionId?: string };
	const show = usePrefsStore((s) => s.showPullRequests);
	const panelOpen = usePanelStore((s) => s.open);
	const active = usePanelStore((s) => s.tab === 'pr');
	const { status } = useGitStatus();
	const branch = status?.branch ?? null;

	const branchQ = useQuery({
		queryKey: queryKeys.pullRequests(root ?? '', branch),
		queryFn: () => cmd.forgePullRequests(root ?? ''),
		// Waits for the git status so the key has its branch: otherwise the first
		// answer lands under `null` and is asked for again a moment later.
		enabled: show && panelOpen && Boolean(root) && status !== undefined,
		staleTime: PR_POLL_MS,
		refetchInterval: (q) => pollInterval(q.state.data, active),
		// The poll stops while the window is away, so coming back asks at once
		// wherever it would have been polling.
		refetchOnWindowFocus: (q) => active || pollInterval(q.state.data, active) !== false,
		retry: false,
	});
	const linkedQ = useQuery({
		queryKey: queryKeys.linkedPullRequests(sessionId),
		queryFn: () => cmd.linkedPullRequests(sessionId ?? ''),
		enabled: show && panelOpen && sessionId !== null,
		staleTime: PR_POLL_MS,
		refetchInterval: (q) => linkedPollInterval(q.state.data, active),
		// Invalidated while the window was away: the session has a new link.
		refetchOnWindowFocus: (q) =>
			q.state.isInvalidated || linkedPollInterval(q.state.data, active) !== false,
		retry: false,
	});

	const { enter, sessionId: entered, unlinked: undoable } = useUnlinkedStore();
	useEffect(() => enter(sessionId), [enter, sessionId]);

	const onBranch = show ? branchQ.data : undefined;
	const linked = show && sessionId !== null ? linkedQ.data : undefined;
	const cards = useMemo(() => listPullRequests(onBranch, linked ?? []), [onBranch, linked]);
	const entries = useMemo(
		() => stackPullRequests(cards, onBranch, linked ?? []),
		[cards, onBranch, linked],
	);
	// Not one that was linked again another way, by its URL in the field.
	const unlinked = useMemo(() => {
		if (!show || entered !== sessionId) return [];
		const isLinked = (url: string) => linked?.some((link) => link.url === url);
		return undoable.filter(({ links }) => !links.some((link) => isLinked(link.url)));
	}, [show, entered, sessionId, undoable, linked]);
	const waitsForBranch = onBranch === undefined && !branchQ.isError;
	const waitsForLinked = sessionId !== null && linked === undefined && !linkedQ.isError;
	return {
		onBranch,
		cards,
		entries,
		unlinked,
		forge: onBranch?.forge ?? cards[0]?.forge ?? unlinked[0]?.links[0]?.forge ?? null,
		hasTab:
			cards.length > 0 ||
			unlinked.length > 0 ||
			(onBranch !== undefined && isForgeStatus(onBranch.status)),
		settling: show && (waitsForBranch || waitsForLinked),
		error: show ? linkedQ.error : null,
	};
}
