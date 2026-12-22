import type {
	CheckStatus,
	MergeStatus,
	PullRequest,
	PullRequests,
	PullRequestCheck,
	ReviewDecision,
} from '@factorai/types';
import { Button } from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
	ChevronRight,
	CircleCheck,
	CircleDashed,
	CircleMinus,
	CircleX,
	ExternalLink,
	GitMerge,
	GitPullRequest,
	GitPullRequestClosed,
	GitPullRequestDraft,
	type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { PanelEmpty as Empty } from '@components/layout/PanelEmpty';
import { resolveCheckout, useActiveCheckout } from '@hooks/useActiveCheckout';
import { usePullRequests } from '@hooks/usePullRequests';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { formatRelative } from '@lib/format';
import { type ForgeTerms, forgeTerms } from '@lib/forgeTerms';
import { samePath } from '@lib/paths';
import { cardMark, type PullRequestMark } from '@lib/pullRequests';
import { queryKeys } from '@lib/queryKeys';
import { openOutside } from '@lib/openOutside';
import { cmd } from '@lib/tauri';

/**
 * The PR tab: every pull request whose head is this checkout's branch (F33).
 *
 * Read-only, like the rest of the panel. Open first, newest first, and the
 * first one expanded — the PR you are working on is almost always the newest
 * open one, and the closed ones under it are history you can still open.
 */
export function PullRequestsView() {
	const { data } = usePullRequests();
	if (!data) return <Empty>Looking for pull requests…</Empty>;
	const terms = forgeTerms(data.forge);
	if (data.status !== 'ready') return <NotReady data={data} terms={terms} />;
	if (data.pullRequests.length === 0) {
		return <Empty>{`No ${terms.item} has ${data.branch ?? 'this branch'} as its head.`}</Empty>;
	}
	// The scroll container already gives `py-1 pr-2` (its right padding is the
	// scrollbar gutter); `py-1 pl-2` here brings every side of a card to 8px.
	return (
		<ul className="space-y-1 py-1 pl-2" data-testid="pr-list">
			{data.pullRequests.map((pr, i) => (
				<PullRequestCard key={pr.number} pr={pr} terms={terms} defaultOpen={i === 0} />
			))}
		</ul>
	);
}

/** What stands between this checkout and its pull requests, and the one way
 *  past it. */
function NotReady({ data, terms }: { data: PullRequests; terms: ForgeTerms }) {
	const settings = useSettingsModal();
	const toSettings = (
		<Button variant="outline" size="sm" onClick={() => settings.open('integrations')}>
			Open Settings › Integrations
		</Button>
	);
	switch (data.status) {
		case 'cliMissing':
			return (
				<Notice
					testId="pr-cli-missing"
					text={`${terms.items} are read through the ${terms.cliName}, and ${terms.cli} is not installed.`}
				>
					{toSettings}
				</Notice>
			);
		case 'signedOut':
			return (
				<Notice
					testId="pr-signed-out"
					text={`${terms.cli} is installed but not signed in to this repository's host.`}
				>
					{toSettings}
				</Notice>
			);
		case 'unreachable':
			return (
				<Notice
					testId="pr-unreachable"
					text={`${terms.name} did not answer. The tab asks again in a minute, or use refresh.`}
				/>
			);
		case 'noDefaultRepo':
			return (
				<Notice
					testId="pr-no-default"
					text="This checkout has several remotes and gh has not been told which one holds its pull requests. Run gh repo set-default in a terminal."
				/>
			);
		case 'failed':
			return (
				<Notice
					testId="pr-failed"
					text={data.message ?? `${terms.cli} failed without saying why.`}
				/>
			);
		default:
			return <Empty>{`No ${terms.items.toLowerCase()} for this checkout.`}</Empty>;
	}
}

function Notice({
	text,
	testId,
	children,
}: {
	text: string;
	testId: string;
	children?: React.ReactNode;
}) {
	return (
		<div data-testid={testId} className="space-y-2 px-3 py-2">
			<p className="text-muted-foreground text-xs">{text}</p>
			{children}
		</div>
	);
}

const STATE: Record<
	'open' | 'draft' | 'merged' | 'closed',
	{ icon: LucideIcon; label: string; tone: string }
> = {
	open: { icon: GitPullRequest, label: 'Open', tone: 'text-status-working' },
	draft: { icon: GitPullRequestDraft, label: 'Draft', tone: 'text-muted-foreground' },
	merged: { icon: GitMerge, label: 'Merged', tone: 'text-done' },
	closed: { icon: GitPullRequestClosed, label: 'Closed', tone: 'text-muted-foreground' },
};

function stateOf(pr: PullRequest): keyof typeof STATE {
	if (pr.state === 'open') return pr.isDraft ? 'draft' : 'open';
	return pr.state;
}

const REVIEW: Record<ReviewDecision, string> = {
	approved: 'Approved',
	changesRequested: 'Changes requested',
	reviewRequired: 'Review required',
};

/** GitLab's merge status as a sentence, toned like a review decision: green
 *  for go, red for a fix only the branch can make, quiet for waiting. Never
 *  amber (DESIGN.md, the One Amber Rule). */
const MERGE: Record<MergeStatus, { label: string; tone: string }> = {
	mergeable: { label: 'Ready to merge', tone: 'text-status-working' },
	needsApproval: { label: 'Needs approval', tone: 'text-secondary-foreground' },
	changesRequested: { label: 'Changes requested', tone: 'text-destructive' },
	conflict: { label: 'Has conflicts', tone: 'text-destructive' },
	needsRebase: { label: 'Needs a rebase', tone: 'text-destructive' },
	pipelineRunning: { label: 'Pipeline running', tone: 'text-muted-foreground' },
	pipelineMustPass: { label: 'Pipeline must pass', tone: 'text-destructive' },
	discussionsOpen: { label: 'Unresolved threads', tone: 'text-secondary-foreground' },
	draft: { label: 'Draft', tone: 'text-muted-foreground' },
	checking: { label: 'Checking…', tone: 'text-muted-foreground' },
	blocked: { label: 'Blocked', tone: 'text-secondary-foreground' },
};

function PullRequestCard({
	pr,
	terms,
	defaultOpen,
}: {
	pr: PullRequest;
	terms: ForgeTerms;
	defaultOpen: boolean;
}) {
	const [open, setOpen] = useState(defaultOpen);
	const state = STATE[stateOf(pr)];
	const StateIcon = state.icon;
	const mark = cardMark(pr, open);
	const bodyId = `pr-${pr.number}-body`;

	return (
		<li data-testid={`pr-${pr.number}`} className="rounded border border-border">
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setOpen((v) => !v)}
				className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left"
			>
				<ChevronRight
					className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`}
					aria-hidden
				/>
				<StateIcon className={`size-4 shrink-0 ${state.tone}`} aria-label={state.label} />
				<span className="shrink-0 font-mono text-muted-foreground text-xs">
					{terms.ref(pr.number)}
				</span>
				<span className="min-w-0 flex-1 truncate text-sm" title={pr.title}>
					{pr.title}
				</span>
				{mark && <PullRequestDot mark={mark} />}
			</button>
			<div id={bodyId} hidden={!open} className="space-y-2 border-border border-t px-2 py-2">
				{/* Two lines rather than one that wraps: at 288px the branch pair alone
				    fills a line, and a wrap leaves its separators dangling. */}
				<p
					className="truncate font-mono text-muted-foreground text-xs"
					title={`${pr.baseRef} ← ${pr.headRef}`}
				>
					{pr.baseRef} ← {pr.headRef}
				</p>
				<p className="flex items-center gap-x-1.5 text-muted-foreground text-xs">
					<span className={state.tone}>{state.label}</span>
					<span aria-hidden>·</span>
					<span className="font-mono">
						<span className="text-status-working">+{pr.additions}</span>{' '}
						<span className="text-destructive">−{pr.deletions}</span>
					</span>
					<span aria-hidden>·</span>
					<span>{formatRelative(Date.parse(pr.updatedAt))}</span>
				</p>
				{pr.reviewDecision && (
					<p data-testid={`pr-${pr.number}-review`} className="text-xs">
						<span className="text-muted-foreground">Review: </span>
						<span
							className={
								pr.reviewDecision === 'approved'
									? 'text-status-working'
									: pr.reviewDecision === 'changesRequested'
										? 'text-destructive'
										: 'text-secondary-foreground'
							}
						>
							{REVIEW[pr.reviewDecision]}
						</span>
					</p>
				)}
				{pr.mergeStatus && pr.mergeStatus !== 'draft' && (
					<p data-testid={`pr-${pr.number}-merge`} className="text-xs">
						<span className="text-muted-foreground">Merge: </span>
						<span className={MERGE[pr.mergeStatus].tone}>{MERGE[pr.mergeStatus].label}</span>
					</p>
				)}
				<Checks checks={pr.checks} />
				<SessionsOnBranch />
				<Button variant="outline" size="sm" className="gap-1.5" onClick={() => openWeb(pr.url)}>
					<ExternalLink aria-hidden /> Open in browser
				</Button>
			</div>
		</li>
	);
}

const CHECK: Record<CheckStatus, { icon: LucideIcon; tone: string; label: string }> = {
	success: { icon: CircleCheck, tone: 'text-status-working', label: 'passed' },
	failure: { icon: CircleX, tone: 'text-destructive', label: 'failed' },
	// Not amber: a running check resolves by itself, and amber is the human's
	// turn (DESIGN.md, the One Amber Rule).
	pending: { icon: CircleDashed, tone: 'text-muted-foreground', label: 'running' },
	neutral: { icon: CircleMinus, tone: 'text-muted-foreground', label: 'skipped' },
};

/** Failures first, then what is still running: the order you act on them. */
const CHECK_ORDER: Record<CheckStatus, number> = { failure: 0, pending: 1, success: 2, neutral: 3 };

function Checks({ checks }: { checks: PullRequestCheck[] }) {
	if (checks.length === 0) return <p className="text-muted-foreground text-xs">No checks.</p>;
	const sorted = [...checks].sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status]);
	return (
		<ul className="space-y-0.5" aria-label="Checks">
			{sorted.map((c) => {
				const { icon: Icon, tone, label } = CHECK[c.status];
				const row = (
					<>
						<Icon className={`size-3.5 shrink-0 ${tone}`} aria-label={label} />
						<span className="min-w-0 flex-1 truncate">{c.name}</span>
					</>
				);
				return (
					<li key={`${c.name}:${c.url ?? ''}`} className="text-xs">
						{c.url && isWebUrl(c.url) ? (
							<button
								type="button"
								title={`Open ${c.name}`}
								onClick={() => c.url && openWeb(c.url)}
								className="flex w-full items-center gap-1.5 rounded px-0.5 text-left text-secondary-foreground hover:text-foreground"
							>
								{row}
							</button>
						) : (
							<span className="flex items-center gap-1.5 px-0.5 text-secondary-foreground">
								{row}
							</span>
						)}
					</li>
				);
			})}
		</ul>
	);
}

/** Only web links leave the app. A check's link is whatever its CI integration
 *  set, and the shell scope that opens it also accepts absolute paths. */
function isWebUrl(url: string): boolean {
	return /^https?:\/\//i.test(url);
}

function openWeb(url: string) {
	if (isWebUrl(url)) openOutside(url);
}

/**
 * The sessions in this project working in the same checkout: where the PR came
 * from, a click away (F33). Matched by checkout, not branch, which a session
 * does not record; in the project's main checkout that is every session that
 * ran there, so the heading says checkout.
 */
function SessionsOnBranch() {
	const { projectId, projectRoot, root, worktrees } = useActiveCheckout();
	const navigate = useNavigate();
	const sessionsQ = useQuery({
		queryKey: queryKeys.sessions(projectId ?? ''),
		queryFn: () => cmd.listSessions(projectId ?? ''),
		enabled: Boolean(projectId),
	});
	if (!projectId || !projectRoot || !root) return null;
	const here = (sessionsQ.data ?? []).filter((s) => {
		const resolved = resolveCheckout(worktrees, undefined, s);
		return samePath(resolved?.path ?? projectRoot, root);
	});
	if (here.length === 0) return null;
	// The most recent few: a long-lived checkout such as the project's own has
	// every session it ever ran, and the card is about the PR, not the history.
	const shown = here.slice(0, SESSIONS_SHOWN);
	const more = here.length - shown.length;
	return (
		<div className="space-y-0.5">
			<p className="text-muted-foreground text-xs">Sessions in this checkout</p>
			<ul data-testid="pr-sessions">
				{shown.map((s) => (
					<li key={s.id}>
						<button
							type="button"
							className="w-full truncate rounded px-0.5 text-left text-secondary-foreground text-xs hover:text-foreground"
							onClick={() =>
								void navigate({
									to: '/projects/$projectId/sessions/$sessionId',
									params: { projectId, sessionId: s.id },
								})
							}
						>
							{s.title}
						</button>
					</li>
				))}
			</ul>
			{more > 0 && (
				<p className="px-0.5 text-muted-foreground text-xs">{`${more} more in the sidebar`}</p>
			)}
		</div>
	);
}

/** How many sessions a card lists before it says how many more there are. */
const SESSIONS_SHOWN = 5;

/** The words for each dot, on the tab's tooltip as on the dot itself: a colour
 *  is never the only thing that says it. */
export const PR_MARK: Record<PullRequestMark, { tone: string; label: string }> = {
	success: { tone: 'bg-status-working', label: 'Checks passed' },
	failure: { tone: 'bg-destructive', label: 'A check failed' },
	// Hollow grey, the `unknown` mark's idiom (DESIGN.md, Status Dot): something
	// is running and there is nothing to act on yet. Never filled amber.
	pending: { tone: 'ring-1 ring-inset ring-status-unknown', label: 'Checks running' },
	noChecks: { tone: 'bg-status-working', label: 'Open, no checks' },
	merged: { tone: 'bg-done', label: 'Merged' },
	closed: { tone: 'bg-status-stopped', label: 'Closed' },
};

/** A PR's state in one dot (F33): `tabMark` and `cardMark` say which. */
export function PullRequestDot({ mark }: { mark: PullRequestMark }) {
	const { tone, label } = PR_MARK[mark];
	return (
		<span
			data-testid="pr-dot"
			data-mark={mark}
			role="img"
			aria-label={label}
			title={label}
			className={`size-1.5 shrink-0 rounded-full ${tone}`}
		/>
	);
}
