import type {
	CheckStatus,
	LinkedPullRequest,
	MergeStatus,
	PullRequest,
	PullRequestCheck,
	PullRequests,
	PullRequestSource,
	ReviewDecision,
} from '@factorai/types';
import { Button, IconButton, Input } from '@factorai/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import {
	Bot,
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
	Layers,
	Link,
	type LucideIcon,
	ScrollText,
	Unlink,
} from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { PanelEmpty as Empty } from '@components/layout/PanelEmpty';
import { resolveCheckout, useActiveCheckout } from '@hooks/useActiveCheckout';
import { useActiveProject } from '@hooks/useActiveProject';
import { usePullRequests } from '@hooks/usePullRequests';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { formatError } from '@lib/errors';
import { formatRelative } from '@lib/format';
import { type ForgeTerms, forgeTerms } from '@lib/forgeTerms';
import { samePath } from '@lib/paths';
import {
	cardMark,
	isForgeStatus,
	linkedInStack,
	type ListedPullRequest,
	type ListedStack,
	prMark,
	type PullRequestMark,
	type StackLine,
	type StackRow,
} from '@lib/pullRequests';
import { queryKeys } from '@lib/queryKeys';
import { openOutside } from '@lib/openOutside';
import { cmd } from '@lib/tauri';
import { type Unlinked, useUnlinkedStore } from '@store/unlinkedStore';

/**
 * The PR tab (F33): every pull request whose head is this checkout's branch, and
 * every one linked to the session in front, each once.
 *
 * It writes nothing to a forge. Open first, newest first, and the first one
 * expanded — the PR you are working on is almost always the newest open one, and
 * the closed ones under it are history you can still open. The ones that sit on each
 * other are one card, a stack (ADR-0115).
 */
export function PullRequestsView() {
	const { sessionId = null } = useParams({ strict: false }) as { sessionId?: string };
	// Keyed, so that nothing typed or folded for one session shows on the next.
	return <SessionPullRequests key={sessionId} sessionId={sessionId} />;
}

function SessionPullRequests({ sessionId }: { sessionId: string | null }) {
	const queryClient = useQueryClient();
	const { onBranch, cards, entries, unlinked, forge, settling, error } = usePullRequests();
	const { add, remove } = useUnlinkedStore();
	const view = useRef<HTMLDivElement>(null);
	const refetch = () =>
		Promise.all([
			// Every session's: this one's id can have changed since (ADR-0062).
			queryClient.invalidateQueries({ queryKey: queryKeys.everyLinkedPullRequest() }),
			queryClient.invalidateQueries({ queryKey: queryKeys.everyPullRequestSession() }),
		]);
	/** For when what had the focus is gone, unless the human has gone elsewhere. */
	const keepFocus = () => {
		const at = document.activeElement;
		if (!at || at === document.body || view.current?.contains(at)) view.current?.focus();
	};
	/** At once: asking again waits for the forges of every link. */
	const showLinked = (change: (linked: LinkedPullRequest[]) => LinkedPullRequest[]) =>
		queryClient.setQueryData<LinkedPullRequest[]>(
			queryKeys.linkedPullRequests(sessionId),
			(linked) => linked && change(linked),
		);
	const unlink = useMutation({
		mutationFn: ({ links }: Unlinked) =>
			Promise.all(links.map(({ url }) => cmd.unlinkPullRequest(sessionId ?? '', url))),
		onSuccess: (_, one) => {
			showLinked((linked) => linked.filter(({ url }) => !one.links.some((l) => l.url === url)));
			if (sessionId) add(sessionId, one);
			keepFocus();
		},
		onSettled: refetch,
	});
	const undo = useMutation({
		mutationFn: ({ links }: Unlinked) =>
			Promise.all(links.map(({ url }) => cmd.undoUnlinkPullRequest(sessionId ?? '', url))),
		onSuccess: (_, one) => {
			showLinked((linked) => [...linked, ...one.links]);
			remove(one);
			keepFocus();
		},
		onSettled: refetch,
	});

	const onLinked = async () => {
		await refetch();
		// What was pressed or typed in gives way to the link.
		keepFocus();
	};

	if (cards.length === 0 && settling) return <Empty>Looking for pull requests…</Empty>;
	const terms = forgeTerms(forge);
	const failure = unlink.error ?? undo.error ?? error;
	return (
		<div ref={view} tabIndex={-1} data-testid="pr-view" className="outline-none">
			{sessionId && cards.length === 0 && (
				<LinkField sessionId={sessionId} terms={terms} onLinked={onLinked} />
			)}
			{/* Always there, so that a screen reader is told when it changes. */}
			<div role="status">
				{unlinked.map((one) => (
					<p key={one.links[0]?.url} className="flex items-center gap-2 px-3 py-1 text-xs">
						<span className="min-w-0 flex-1 truncate text-muted-foreground" title={one.reference}>
							Unlinked {one.reference}
						</span>
						<Button
							variant="outline"
							size="sm"
							aria-label={`Undo, link ${one.reference} again`}
							onClick={() => undo.mutate(one)}
						>
							Undo
						</Button>
					</p>
				))}
			</div>
			{failure && (
				<p role="alert" className="px-3 py-1 text-destructive text-xs">
					{formatError(failure)}
				</p>
			)}
			{onBranch && isForgeStatus(onBranch.status) && onBranch.status !== 'ready' && (
				<NotReady data={onBranch} terms={terms} />
			)}
			{onBranch?.status === 'ready' && cards.length === 0 && (
				<Empty>{`No ${terms.item} has ${onBranch.branch ?? 'this branch'} as its head.`}</Empty>
			)}
			{/* The scroll container already gives `py-1 pr-2` (its right padding is
			    the scrollbar gutter); `py-1 pl-2` here brings every side of a card to
			    8px. */}
			{cards.length > 0 && (
				<ul className="space-y-1 py-1 pl-2" data-testid="pr-list">
					{entries.map((entry, i) =>
						entry.kind === 'card' ? (
							<PullRequestCard
								key={entry.key}
								card={entry.card}
								defaultOpen={i === 0}
								onUnlink={(one) => unlink.mutate(one)}
							/>
						) : (
							<PullRequestStackCard
								key={entry.key}
								stack={entry.stack}
								defaultOpen={i === 0}
								sessionId={sessionId}
								onLinked={onLinked}
								onUnlink={(one) => unlink.mutate(one)}
							/>
						),
					)}
				</ul>
			)}
		</div>
	);
}

/**
 * Link a pull request by its URL (F33). Its forge confirms it before it is linked,
 * so a URL that cannot be stays in the field, with why under it.
 */
function LinkField({
	sessionId,
	terms,
	onLinked,
}: {
	sessionId: string;
	terms: ForgeTerms;
	onLinked: () => Promise<void>;
}) {
	const [url, setUrl] = useState('');
	const link = useMutation({
		mutationFn: () => cmd.linkPullRequest(sessionId, url),
		onSuccess: (refused) => (refused === null ? onLinked() : undefined),
	});
	const refused = link.error ? formatError(link.error) : link.data;
	return (
		<form
			className="space-y-1 py-1 pl-2"
			onSubmit={(e) => {
				e.preventDefault();
				if (url.trim() && !link.isPending) link.mutate();
			}}
		>
			<Input
				aria-label={`Link a ${terms.item}`}
				aria-invalid={Boolean(refused) || undefined}
				aria-describedby="pr-link-said"
				data-testid="pr-link"
				placeholder={`Paste a ${terms.item} URL to link it`}
				spellCheck={false}
				autoComplete="off"
				className="px-2"
				// Not `disabled`, which would drop the focus.
				readOnly={link.isPending}
				value={url}
				onChange={(e) => {
					setUrl(e.target.value);
					link.reset();
				}}
			/>
			{/* Always there, so that a screen reader is told when it changes. */}
			<p
				id="pr-link-said"
				role="status"
				className={`break-words px-1 text-xs ${refused ? 'text-destructive' : 'text-muted-foreground'}`}
			>
				{link.isPending ? 'Looking it up…' : refused}
			</p>
		</form>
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
	children?: ReactNode;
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

const SOURCE: Record<PullRequestSource, { icon: LucideIcon; label: string }> = {
	hand: { icon: Link, label: 'Linked by hand' },
	transcript: { icon: ScrollText, label: 'Linked from the transcript' },
	agent: { icon: Bot, label: 'Linked by the agent' },
};

/** What a card says in place of a title its forge did not give. */
function unread(link: LinkedPullRequest, terms: ForgeTerms): string {
	switch (link.state) {
		case 'missing':
			return 'Not found';
		case 'cliMissing':
			return `${terms.cli} is not installed`;
		case 'signedOut':
			return 'Not signed in';
		case 'unreachable':
			return 'No answer';
		default:
			return 'Could not be read';
	}
}

/** What a card is called: `#42`, or `octo/web#9` in another repository. */
function referenceOf({ pr, link, forge, elsewhere }: ListedPullRequest): string {
	return `${elsewhere ?? ''}${forgeTerms(forge).ref(pr?.number ?? link?.number ?? 0)}`;
}

function PullRequestCard({
	card,
	defaultOpen,
	onUnlink,
}: {
	card: ListedPullRequest;
	defaultOpen: boolean;
	onUnlink: (one: Unlinked) => void;
}) {
	// Until it is folded or unfolded by hand, a card follows its place in the list,
	// which the branch's and the linked ones reach one after the other.
	const [chosen, setChosen] = useState<boolean | null>(null);
	const open = chosen ?? defaultOpen;
	// Not its number: two repositories can both have a #42.
	const bodyId = useId();
	const { pr, link } = card;

	return (
		<li
			data-testid={`pr-${pr?.number ?? link?.number ?? 0}`}
			className="rounded border border-border"
		>
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setChosen(!open)}
				className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left"
			>
				<Chevron open={open} />
				<RowLabel card={card} open={open} />
			</button>
			<div id={bodyId} hidden={!open} className="space-y-2 border-border border-t px-2 py-2">
				<CardBody
					card={card}
					shown={open}
					branches={pr ? `${pr.baseRef} ← ${pr.headRef}` : ''}
					hasCheckoutSessions
					onUnlink={onUnlink}
				/>
			</div>
		</li>
	);
}

function Chevron({ open }: { open: boolean }) {
	return (
		<ChevronRight
			className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`}
			aria-hidden
		/>
	);
}

/** One pull request in one line: its state, its reference, its title, and the dot of
 *  its checks while its list of them is hidden. */
function RowLabel({
	card,
	open,
	isDimmed = false,
}: {
	card: ListedPullRequest;
	open: boolean;
	isDimmed?: boolean;
}) {
	const { pr, link, forge, elsewhere } = card;
	const state = pr ? STATE[stateOf(pr)] : null;
	const StateIcon = state?.icon ?? GitPullRequest;
	const mark = pr && cardMark(pr, open);
	const reference = referenceOf(card);
	const title = pr ? pr.title : link ? unread(link, forgeTerms(forge)) : '';
	return (
		<>
			<StateIcon
				className={`size-4 shrink-0 ${state?.tone ?? 'text-muted-foreground'}`}
				aria-label={state?.label ?? 'State unknown'}
			/>
			{/* A repository's name can be longer than the panel is wide, and the
			    title says more. */}
			<span
				className="max-w-1/2 shrink-0 truncate font-mono text-muted-foreground text-xs"
				title={elsewhere ? reference : undefined}
			>
				{reference}
			</span>
			<span
				className={`min-w-0 flex-1 truncate text-sm ${pr && !isDimmed ? '' : 'text-muted-foreground'}`}
				title={title}
			>
				{title}
			</span>
			{mark && <PullRequestDot mark={mark} />}
		</>
	);
}

/** Everything under a pull request's line, once it is expanded. */
function CardBody({
	card,
	shown,
	branches,
	hasCheckoutSessions,
	onUnlink,
	children,
}: {
	card: ListedPullRequest;
	shown: boolean;
	/** Its branches, as far as what is around it does not say them. */
	branches: string;
	/** It may come from this checkout, so with no linked session, the checkout's say
	 *  where. */
	hasCheckoutSessions: boolean;
	onUnlink: (one: Unlinked) => void;
	/** In place of how it was linked, for one that is not. */
	children?: ReactNode;
}) {
	const { url, pr, link, links } = card;
	const reference = referenceOf(card);
	const source = link && SOURCE[link.source];
	return (
		<>
			{pr && <Details pr={pr} branches={branches} />}
			{!pr && link?.message && (
				<p className="break-words text-muted-foreground text-xs">{link.message}</p>
			)}
			<Sessions
				url={link?.url ?? url}
				hasCheckoutSessions={hasCheckoutSessions && link === null}
				shown={shown}
			/>
			{source && (
				<p className="flex items-center gap-1.5 text-muted-foreground text-xs">
					<source.icon className="size-3.5 shrink-0" aria-hidden />
					<span className="min-w-0 flex-1 truncate">{source.label}</span>
					<IconButton
						aria-label={`Unlink ${reference}`}
						title="Unlink from this session"
						onClick={() => onUnlink({ reference, links })}
					>
						<Unlink />
					</IconButton>
				</p>
			)}
			{!source && children}
			<Button variant="outline" size="sm" className="gap-1.5" onClick={() => openWeb(url)}>
				<ExternalLink aria-hidden /> Open in browser
			</Button>
		</>
	);
}

/**
 * Pull requests that sit on each other, as one card (F33, DESIGN.md § Pull Request
 * Stack): a header, and a tree with the top of the stack first.
 */
function PullRequestStackCard({
	stack,
	defaultOpen,
	sessionId,
	onLinked,
	onUnlink,
}: {
	stack: ListedStack;
	defaultOpen: boolean;
	sessionId: string | null;
	onLinked: () => Promise<void>;
	onUnlink: (one: Unlinked) => void;
}) {
	const { rows, baseRef, forge, openUrl } = stack;
	const [chosen, setChosen] = useState<boolean | null>(null);
	const open = chosen ?? defaultOpen;
	// Null until a row is folded or unfolded by hand, and all of them from then on: a
	// link made in one row must not fold another.
	const [chosenRows, setChosenRows] = useState<string[] | null>(null);
	const openRows = chosenRows ?? (defaultOpen ? [openUrl] : []);
	const toggle = (url: string) =>
		setChosenRows(
			openRows.includes(url) ? openRows.filter((other) => other !== url) : [...openRows, url],
		);
	const listId = useId();
	const linked = linkedInStack(stack);

	return (
		<li data-testid="pr-stack" className="rounded border border-border">
			<button
				type="button"
				aria-expanded={open}
				aria-controls={listId}
				onClick={() => setChosen(!open)}
				className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left"
			>
				<Chevron open={open} />
				<Layers className="size-4 shrink-0 text-muted-foreground" aria-hidden />
				<span className="flex-auto shrink-0 text-sm">
					Stack of {rows.length}
					{linked !== null && (
						<span className="pl-1.5 text-muted-foreground text-xs">{linked} linked</span>
					)}
				</span>
				{open ? (
					<span
						className="min-w-0 truncate font-mono text-muted-foreground text-xs"
						title={baseRef}
					>
						{baseRef}
					</span>
				) : (
					<span className="flex min-w-0 items-center gap-1 overflow-hidden">
						{rows.map(({ card }) => (
							<PullRequestDot
								key={card.url}
								mark={prMark(card.pr)}
								of={forgeTerms(forge).ref(card.pr.number)}
							/>
						))}
					</span>
				)}
			</button>
			<ul id={listId} hidden={!open} aria-label="Pull requests of the stack">
				{rows.map((row, i) => (
					<StackedPullRequest
						key={row.card.url}
						row={row}
						isLast={i === rows.length - 1}
						open={openRows.includes(row.card.url)}
						shown={open}
						hasLinkMarks={linked !== null}
						onToggle={() => toggle(row.card.url)}
						onUnlink={onUnlink}
						linkField={
							sessionId && (
								<LinkToSession
									sessionId={sessionId}
									url={row.card.url}
									reference={referenceOf(row.card)}
									onLinked={onLinked}
								/>
							)
						}
					/>
				))}
			</ul>
		</li>
	);
}

/** Where a row of a stack starts, and how far a fork is indented from it. */
const ROW_X = 28;
const LANE = 16;

function StackedPullRequest({
	row: { card, isOwn, lane, lines, onto },
	isLast,
	open,
	shown,
	hasLinkMarks,
	onToggle,
	onUnlink,
	linkField,
}: {
	row: StackRow;
	isLast: boolean;
	open: boolean;
	/** The stack is unfolded. */
	shown: boolean;
	/** Some of the stack is linked to the session and some is not. */
	hasLinkMarks: boolean;
	onToggle: () => void;
	onUnlink: (one: Unlinked) => void;
	linkField: ReactNode;
}) {
	const { pr, link, forge } = card;
	const bodyId = useId();
	const paddingLeft = ROW_X + lane * LANE;
	return (
		<li data-testid={`pr-${pr.number}`} className="relative">
			{/* The guide hangs from the centre of the header's chevron. */}
			{!isLast && <span className="absolute inset-y-0 left-[14.5px] w-px bg-border" aria-hidden />}
			{lane === 0 && (
				<span
					className="absolute top-0 left-[14.5px] h-[16.5px] w-[11px] rounded-bl-md border-border border-b border-l"
					aria-hidden
				/>
			)}
			{lines.map((line) => (
				<ForkLine key={`${line.lane}:${line.from}`} line={line} />
			))}
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={onToggle}
				className="flex w-full items-center gap-1.5 py-1.5 pr-2 text-left"
				style={{ paddingLeft }}
			>
				<RowLabel card={card} open={open} isDimmed={pr.state !== 'open'} />
				{/* A slot on every row, so that the dots stay in one column. */}
				{hasLinkMarks && (
					<span className="flex size-3.5 shrink-0 text-secondary-foreground">
						{link && (
							<span role="img" aria-label={LINKED} title={LINKED}>
								<Link className="size-3.5" aria-hidden />
							</span>
						)}
					</span>
				)}
			</button>
			<div
				id={bodyId}
				hidden={!open}
				className="space-y-2 pt-0.5 pr-2 pb-2.5"
				style={{ paddingLeft }}
			>
				<CardBody
					card={card}
					shown={open && shown}
					branches={onto === null ? pr.headRef : `${forgeTerms(forge).ref(onto)} ← ${pr.headRef}`}
					hasCheckoutSessions={isOwn}
					onUnlink={onUnlink}
				>
					{linkField}
				</CardBody>
			</div>
		</li>
	);
}

const LINKED = 'Linked to this session';

/** A fork's line, from its icon down to the icon of the PR it sits on. */
function ForkLine({ line: { lane, from, to, into } }: { line: StackLine }) {
	// The left leg of a row's icon.
	const x = (of: number) => ROW_X + of * LANE + 3.5;
	const top = from === 'mark' ? 23 : 0;
	const end = to === 'mark' ? { height: 10 } : { bottom: into === null ? 0 : 9 };
	const half = into === null ? 0 : ((lane - into) * LANE) / 2;
	return (
		<>
			<span
				className="absolute w-px bg-border"
				style={{ left: x(lane), top, ...end }}
				aria-hidden
			/>
			{into !== null && (
				<>
					<span
						className="absolute bottom-0 h-[9px] rounded-br-md border-border border-r border-b"
						style={{ left: x(into) + half, width: half + 1 }}
						aria-hidden
					/>
					<span
						className="absolute top-[calc(100%-1px)] h-[9px] rounded-tl-md border-border border-t border-l"
						style={{ left: x(into), width: half }}
						aria-hidden
					/>
				</>
			)}
		</>
	);
}

/** One of a stack that is not linked to the session, and the one click that links it.
 *  Its forge confirms it first, as it does a pasted URL. */
function LinkToSession({
	sessionId,
	url,
	reference,
	onLinked,
}: {
	sessionId: string;
	url: string;
	reference: string;
	onLinked: () => Promise<void>;
}) {
	const link = useMutation({
		mutationFn: () => cmd.linkPullRequest(sessionId, url),
		onSuccess: (refused) => (refused === null ? onLinked() : undefined),
	});
	const refused = link.error ? formatError(link.error) : link.data;
	return (
		<div className="flex items-start gap-1.5 text-muted-foreground text-xs">
			<p
				role="status"
				className={`min-w-0 flex-1 break-words ${refused ? 'text-destructive' : ''}`}
			>
				{link.isPending ? 'Linking…' : (refused ?? 'Not linked to this session')}
			</p>
			<IconButton
				aria-label={`Link ${reference} to this session`}
				title="Link to this session"
				// Not `disabled`, which would drop the focus.
				aria-disabled={link.isPending || undefined}
				onClick={() => {
					if (!link.isPending) link.mutate();
				}}
			>
				<Link />
			</IconButton>
		</div>
	);
}

/** What the forge says of a pull request, under its title. */
function Details({ pr, branches }: { pr: PullRequest; branches: string }) {
	const state = STATE[stateOf(pr)];
	return (
		<>
			{/* Two lines rather than one that wraps: at 288px the branch pair alone
			    fills a line, and a wrap leaves its separators dangling. */}
			<p
				className="truncate font-mono text-muted-foreground text-xs"
				title={`${pr.baseRef} ← ${pr.headRef}`}
			>
				{branches}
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
		</>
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

/** The sessions a pull request is linked to, in any project. One that is linked to
 *  none can have the sessions of this checkout instead (F33). */
function Sessions({
	url,
	hasCheckoutSessions,
	shown,
}: {
	url: string;
	hasCheckoutSessions: boolean;
	shown: boolean;
}) {
	const { projectId } = useActiveProject();
	const projectsQ = useQuery({ queryKey: queryKeys.projects(), queryFn: () => cmd.listProjects() });
	const linkedQ = useQuery({
		queryKey: queryKeys.pullRequestSessions(url),
		queryFn: () => cmd.pullRequestSessions(url),
		enabled: shown,
	});
	if (linkedQ.isPending) return null;
	if (!linkedQ.data?.length) return hasCheckoutSessions ? <SessionsInCheckout /> : null;
	const nameOf = (id: string) => projectsQ.data?.find((p) => p.id === id)?.displayName;
	return (
		<SessionList
			heading="Linked sessions"
			sessions={linkedQ.data.map((s) => ({
				id: s.sessionId,
				title: s.sessionTitle,
				projectId: s.projectId,
				project: s.projectId === projectId ? undefined : nameOf(s.projectId),
			}))}
		/>
	);
}

/**
 * The sessions in this project working in the same checkout: where the PR
 * probably came from, a click away (F33). Matched by checkout, not branch, which
 * a session does not record; in the project's main checkout that is every session
 * that ran there, so the heading says checkout.
 */
function SessionsInCheckout() {
	const { projectId, projectRoot, root, worktrees } = useActiveCheckout();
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
	return (
		<SessionList
			heading="Sessions in this checkout"
			sessions={shown.map((s) => ({ id: s.id, title: s.title, projectId }))}
			more={here.length - shown.length}
		/>
	);
}

function SessionList({
	heading,
	sessions,
	more = 0,
}: {
	heading: string;
	sessions: { id: string; title: string; projectId: string; project?: string }[];
	more?: number;
}) {
	const navigate = useNavigate();
	return (
		<div className="space-y-0.5">
			<p className="text-muted-foreground text-xs">{heading}</p>
			<ul data-testid="pr-sessions">
				{sessions.map((s) => (
					<li key={s.id}>
						<button
							type="button"
							className="flex w-full items-baseline gap-1.5 rounded px-0.5 text-left text-secondary-foreground text-xs hover:text-foreground"
							onClick={() =>
								void navigate({
									to: '/projects/$projectId/sessions/$sessionId',
									params: { projectId: s.projectId, sessionId: s.id },
								})
							}
						>
							<span className="min-w-0 truncate">{s.title || 'Untitled session'}</span>
							{s.project && (
								<span className="max-w-1/2 shrink-0 truncate text-muted-foreground">
									{s.project}
								</span>
							)}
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

/** A PR's state in one dot (F33): `tabMark`, `cardMark` and `prMark` say which. `of`
 *  names the PR, where the dot is all there is of it. */
export function PullRequestDot({ mark, of }: { mark: PullRequestMark; of?: string }) {
	const { tone, label: state } = PR_MARK[mark];
	const label = of ? `${of} · ${state}` : state;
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
