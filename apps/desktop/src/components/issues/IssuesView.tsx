import type {
	Issue,
	IssueAnswer,
	IssueScope,
	IssueSource,
	LinkedIssue,
	Tracker,
	TrackerState,
} from '@factorai/types';
import { Button, IconButton } from '@factorai/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
	Bot,
	ChevronRight,
	ExternalLink,
	GitBranch,
	Link,
	type LucideIcon,
	MessageSquare,
	TextCursorInput,
	Unlink,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { ISSUE_STATE, IssueLine } from '@components/issues/IssueState';
import { IssueSearch } from '@components/issues/IssueSearch';
import { PanelEmpty as Empty } from '@components/layout/PanelEmpty';
import { pooledTerminal } from '@components/terminal/Terminal';
import { useActiveProject } from '@hooks/useActiveProject';
import { useIssueTracker } from '@hooks/useIssueTracker';
import { useIssueScope, useLinkedIssues } from '@hooks/useLinkedIssues';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { formatError } from '@lib/errors';
import { formatRelative } from '@lib/format';
import { opens, promptLine, shownKey, TRACKER_NAME, TRACKER_TERMS } from '@lib/issues';
import { openOutside } from '@lib/openOutside';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useTerminalStore } from '@store/terminalStore';

/**
 * The Issues tab (F34): what the session in front is about, or on a project page
 * what its sessions are about.
 */
export function IssuesView() {
	const scope = useIssueScope();
	const { projectId } = useActiveProject();
	const source = useIssueTracker();
	if (!scope || !projectId) return <Empty>Select a project to see its issues.</Empty>;
	if (!source?.tracker) return <Empty>Looking for issues…</Empty>;
	const { tracker, repository } = source;
	return (
		<ScopedIssues
			// Keyed, so that nothing typed or folded for one session shows on the next.
			key={`${tracker}:${scope.kind}:${scope.id}`}
			projectId={projectId}
			tracker={tracker}
			repository={repository}
			scope={scope}
		/>
	);
}

/** Nothing can be found until something is done outside the tab. With nothing
 *  linked either, a field would only say the same again. */
const BARRED: readonly TrackerState[] = ['cliMissing', 'signedOut', 'noRepository'];

function ScopedIssues({
	projectId,
	tracker,
	repository,
	scope,
}: {
	projectId: string;
	tracker: Tracker;
	/** On a forge, where the project's own issues are. */
	repository: string | null;
	scope: IssueScope;
}) {
	const queryClient = useQueryClient();
	const { linked, answer, error } = useLinkedIssues(projectId, { tracker, repository }, scope);
	const view = useRef<HTMLDivElement>(null);
	const [searching, setSearching] = useState(false);
	const linkedIds = useMemo(() => new Set(linked?.map((l) => l.issue.id)), [linked]);
	const onSettled = () =>
		queryClient.invalidateQueries({ queryKey: queryKeys.linkedIssues(tracker, scope) });
	const link = useMutation({
		mutationFn: (issue: Issue) => cmd.linkIssue(scope.id, issue),
		onMutate: (): void => unlink.reset(),
		onSettled,
	});
	const unlink = useMutation({
		mutationFn: (issue: Issue) => cmd.unlinkIssue(scope.id, issue),
		onMutate: (): void => link.reset(),
		// The card that had the focus is gone. The view takes it, not the field,
		// which would open its results over the cards that are left.
		onSuccess: () => view.current?.focus(),
		onSettled,
	});

	if (error && !linked) return <Empty>{formatError(error)}</Empty>;
	if (!linked || (!answer && !error && linked.length === 0))
		return <Empty>Looking for issues…</Empty>;
	if (answer?.state === 'notConnected') return <NotConnected />;
	if (answer && linked.length === 0 && BARRED.includes(answer.state))
		return <Problem answer={answer} tracker={tracker} linked={linked} />;
	const inSession = scope.kind === 'session';
	const failure = link.error ?? unlink.error ?? error;

	return (
		<div ref={view} tabIndex={-1} data-testid="issues-view" className="outline-none">
			{answer && <Problem answer={answer} tracker={tracker} linked={linked} />}
			{inSession && (
				<IssueSearch
					projectId={projectId}
					tracker={tracker}
					repository={repository}
					open={searching}
					onOpen={setSearching}
					linkedIds={linkedIds}
					onLink={(issue) => link.mutate(issue)}
				/>
			)}
			{failure && (
				<p role="alert" className="px-3 py-1 text-destructive text-xs">
					{formatError(failure)}
				</p>
			)}
			{!searching && linked.length === 0 && (
				<Empty>
					{inSession
						? 'No issue is linked to this session.'
						: 'No session of this project has a linked issue.'}
				</Empty>
			)}
			{!searching && linked.length > 0 && (
				<ul className="space-y-1 py-1 pl-2" data-testid="issue-list">
					{linked.map((l, i) => (
						<IssueCard
							key={l.issue.id}
							linked={l}
							repository={repository}
							defaultOpen={i === 0}
							sessionId={inSession ? scope.id : null}
							onUnlink={() => unlink.mutate(l.issue)}
						/>
					))}
				</ul>
			)}
		</div>
	);
}

function SettingsButton() {
	const settings = useSettingsModal();
	return (
		<Button variant="outline" size="sm" onClick={() => settings.open('integrations')}>
			Open Settings › Integrations
		</Button>
	);
}

function NotConnected() {
	return (
		<div data-testid="issues-not-connected" className="space-y-2 px-3 py-2">
			<p className="text-muted-foreground text-xs">
				Connect Linear to see and link the issues this session works on.
			</p>
			<SettingsButton />
		</div>
	);
}

/** The states that Settings › Integrations is the way out of. */
const SETTLED_IN_SETTINGS: readonly TrackerState[] = [
	'keyRejected',
	'keyUnavailable',
	'cliMissing',
	'signedOut',
];

/** Why the tracker is not answering, over what it said last. */
function Problem({
	answer,
	tracker,
	linked,
}: {
	answer: IssueAnswer;
	tracker: Tracker;
	linked: LinkedIssue[];
}) {
	if (answer.state === 'connected') return null;
	// One the tracker no longer has stopped being described when it went.
	const known = linked.filter((l) => !l.issue.missing);
	const since = Math.min(...known.map((l) => l.issue.fetchedAt));
	const last = Number.isFinite(since) ? ` Showing what it said ${formatRelative(since)}.` : '';
	return (
		<div data-testid="issues-problem" className="space-y-2 px-3 py-2">
			<p className="text-muted-foreground text-xs">{`${answer.message ?? `${TRACKER_NAME[tracker]} did not answer.`}${last}`}</p>
			{SETTLED_IN_SETTINGS.includes(answer.state) && <SettingsButton />}
		</div>
	);
}

const SOURCE: Record<IssueSource, { icon: LucideIcon; label: string }> = {
	hand: { icon: Link, label: 'Linked by hand' },
	branch: { icon: GitBranch, label: 'Linked from the branch name' },
	prompt: { icon: MessageSquare, label: 'Linked from your prompt' },
	agent: { icon: Bot, label: 'Linked by the agent' },
};

function IssueCard({
	linked: { issue, links },
	repository,
	defaultOpen,
	sessionId,
	onUnlink,
}: {
	linked: LinkedIssue;
	repository: string | null;
	defaultOpen: boolean;
	/** The session in front, or null on a project page. */
	sessionId: string | null;
	onUnlink: () => void;
}) {
	// Until it is folded or unfolded by hand, a card follows its place in the list.
	const [chosen, setChosen] = useState<boolean | null>(null);
	const open = chosen ?? defaultOpen;
	const bodyId = `issue-${issue.id}-body`;
	const key = shownKey(issue, repository);
	const link = links[0];
	const source = link && SOURCE[link.source];

	return (
		<li data-testid={`issue-${issue.key}`} className="rounded border border-border">
			{/* A raw button because it is a full-width row, as a PR card's is. */}
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setChosen(!open)}
				className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left"
			>
				<ChevronRight
					className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`}
					aria-hidden
				/>
				<IssueLine issue={issue} repository={repository} />
			</button>
			<div id={bodyId} hidden={!open} className="space-y-2 border-border border-t px-2 py-2">
				<p className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs">
					<span className={ISSUE_STATE[issue.stateKind].tone}>{issue.stateName}</span>
					{[
						issue.priority,
						issue.labels.join(', '),
						issue.assignedToMe ? 'You' : issue.assignee,
					].map(
						(fact) =>
							fact && (
								<span key={fact} className="flex items-center gap-x-1.5">
									<span aria-hidden>·</span>
									{fact}
								</span>
							),
					)}
				</p>
				{issue.missing && (
					<p className="text-muted-foreground text-xs">{TRACKER_TERMS[issue.tracker].gone}</p>
				)}
				{issue.excerpt && (
					<p className="line-clamp-4 break-words text-secondary-foreground text-xs">
						{issue.excerpt}
					</p>
				)}
				{sessionId ? (
					source && (
						<p className="flex items-center gap-1.5 text-muted-foreground text-xs">
							<source.icon className="size-3.5 shrink-0" aria-hidden />
							<span className="min-w-0 flex-1 truncate">{source.label}</span>
							<IconButton
								aria-label={`Unlink ${key}`}
								title="Unlink from this session"
								onClick={onUnlink}
							>
								<Unlink />
							</IconButton>
						</p>
					)
				) : (
					<LinkedSessions linked={links} />
				)}
				<div className="flex flex-wrap gap-2">
					{sessionId && <AddToPrompt sessionId={sessionId} issue={{ ...issue, key }} />}
					<Button
						variant="outline"
						size="sm"
						className="gap-1.5"
						disabled={!opens(issue)}
						onClick={() => openOutside(issue.url)}
					>
						<ExternalLink aria-hidden /> Open
					</Button>
				</div>
			</div>
		</li>
	);
}

/**
 * Type the issue into the session, and leave sending it to the human (F34).
 *
 * **Not while the agent is asking something.** Its question takes single keys,
 * and the digits of an issue's key would answer it.
 */
function AddToPrompt({
	sessionId,
	issue,
}: {
	sessionId: string;
	issue: Pick<Issue, 'key' | 'title' | 'url'>;
}) {
	const live = useTerminalStore((s) => s.bySession[sessionId]);
	const running = live !== undefined && live.status !== 'stopped';
	// A named reason, or the signal of a Codex that reports none (`lib/attention.ts`).
	const asking = running && (Boolean(live.attention) || live.signal === 'action_required');
	const why = !running
		? 'Start the session to add it to the prompt'
		: asking
			? 'The agent is waiting for an answer'
			: 'Type its key, title and URL into the session';

	function add() {
		const term = pooledTerminal(sessionId)?.term;
		// A paste, so a program that knows the difference takes it as text.
		term?.paste(promptLine(issue));
		term?.focus();
	}

	return (
		// The span carries the reason: a disabled button has no tooltip.
		<span title={why}>
			<Button
				variant="outline"
				size="sm"
				className="gap-1.5"
				disabled={!running || asking}
				onClick={add}
			>
				<TextCursorInput aria-hidden /> Add to prompt
			</Button>
		</span>
	);
}

function LinkedSessions({ linked }: { linked: LinkedIssue['links'] }) {
	const { projectId } = useActiveProject();
	const navigate = useNavigate();
	return (
		<div className="space-y-0.5">
			<p className="text-muted-foreground text-xs">
				{linked.length === 1 ? '1 session' : `${linked.length} sessions`}
			</p>
			<ul data-testid="issue-sessions">
				{linked.map((l) => (
					<li key={l.sessionId}>
						{/* Raw for the same reason as the card's header: a full-width row. */}
						<button
							type="button"
							className="w-full truncate rounded px-0.5 text-left text-secondary-foreground text-xs hover:text-foreground"
							onClick={() =>
								projectId &&
								void navigate({
									to: '/projects/$projectId/sessions/$sessionId',
									params: { projectId, sessionId: l.sessionId },
								})
							}
						>
							{l.sessionTitle || 'Untitled session'}
						</button>
					</li>
				))}
			</ul>
		</div>
	);
}
