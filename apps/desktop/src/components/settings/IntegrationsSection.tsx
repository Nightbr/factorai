import type { ClaudeCliStatus, ForgeCliStatus } from '@factorai/types';
import { Button, Input, SettingRow, Switch } from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronRight, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { type ComponentType, type ReactNode, type SVGProps, useState } from 'react';
import IconGitHub from '~icons/simple-icons/github';
import IconGitLab from '~icons/simple-icons/gitlab';
import { openShellWithInput } from '@components/terminal/shells';
import { useActiveCheckout } from '@hooks/useActiveCheckout';
import { queryKeys } from '@lib/queryKeys';
import { binaryOverride } from '@lib/settingsDraft';
import { cmd, openExternally } from '@lib/tauri';
import type { BinaryProbe } from '@components/settings/AgentsSection';

const SIGN_IN = 'gh auth login';
const INSTALL_URL = 'https://cli.github.com';

interface IntegrationsSectionProps {
	/** The `gh` override field's text, verbatim — the parent's draft owns it. */
	ghBinary: string;
	onGhBinary: (next: string) => void;
	/** The last probe of the override, held by the parent because Save reads
	 *  it: a path known to be bad disables the button, as for the agents. */
	probe: BinaryProbe | null;
	onProbed: (probe: BinaryProbe | null) => void;
	showPullRequests: boolean;
	onShowPullRequests: (next: boolean) => void;
	/** Called once a shell has been opened for the sign-in, so the modal can get
	 *  out of the way of it. */
	onLeave: () => void;
}

/**
 * The forge CLIs factorai reads pull requests through (F11, F33, ADR-0082).
 *
 * factorai stores no token, so this section configures nothing secret: it says
 * where `gh` is, who it is signed in as, and how to fix it when it is neither.
 * Signing in is `gh`'s own flow, typed into a footer shell for the human to
 * run.
 */
export function IntegrationsSection({
	ghBinary,
	onGhBinary,
	probe,
	onProbed,
	showPullRequests,
	onShowPullRequests,
	onLeave,
}: IntegrationsSectionProps) {
	const gh = useQuery({
		queryKey: queryKeys.ghCli(),
		queryFn: () => cmd.checkGhCli(),
		// **Re-checked each time the section opens**: someone who just ran
		// `gh auth login` in a terminal comes back here to see it took. Not on a
		// poll — `gh auth status` reaches the network.
		staleTime: 0,
		refetchOnMount: 'always',
		refetchOnWindowFocus: false,
		retry: false,
	});

	return (
		<div className="space-y-4">
			{/* One group per kind of integration, headed like Profiles' agent groups.
			    Forges are the only kind today; issue trackers and the rest join as
			    groups of their own, each present only once it has a card (F11). */}
			<IntegrationGroup id="forges" title="Forge platforms">
				<GitHubCard
					status={gh.data}
					pending={gh.isPending}
					fetching={gh.isFetching}
					onRecheck={() => void gh.refetch()}
					ghBinary={ghBinary}
					onGhBinary={onGhBinary}
					probe={probe}
					onProbed={onProbed}
					onLeave={onLeave}
				/>
				<GitLabCard />
				<div className="divide-y divide-border">
					<SettingRow
						label="Show pull requests on sessions"
						htmlFor="settings-show-prs"
						description="A PR tab in the panel lists the pull requests on the branch of the checkout you are looking at. It asks gh once a minute while the tab is open."
					>
						<Switch
							id="settings-show-prs"
							data-testid="settings-show-prs"
							checked={showPullRequests}
							onCheckedChange={onShowPullRequests}
						/>
					</SettingRow>
				</div>
			</IntegrationGroup>
		</div>
	);
}

function IntegrationGroup({
	id,
	title,
	children,
}: {
	id: string;
	title: string;
	children: ReactNode;
}) {
	const headingId = `settings-integrations-${id}`;
	return (
		<section aria-labelledby={headingId} data-testid={headingId} className="space-y-2">
			<h3 id={headingId} className="text-muted-foreground text-xs uppercase tracking-wide">
				{title}
			</h3>
			{children}
		</section>
	);
}

/**
 * One integration as a card that folds to its header, the way an agent's card
 * does (F11, F30): the header answers "is it working", the body is for the
 * time it is not.
 */
function IntegrationCard({
	id,
	icon: Icon,
	name,
	version,
	badge,
	muted,
	open,
	onOpen,
	children,
}: {
	id: string;
	icon: ComponentType<SVGProps<SVGSVGElement>>;
	name: string;
	version?: string | null;
	badge?: ReactNode;
	muted?: boolean;
	open: boolean;
	onOpen: (open: boolean) => void;
	children: ReactNode;
}) {
	const bodyId = `settings-integration-${id}-body`;
	return (
		<div data-testid={`settings-integration-${id}`} className="rounded-md border border-border">
			{/* The disclosure pattern: the heading holds the button, not the other
			    way round, so it stays a heading for a screen reader. A raw button
			    because it is a full-width row, as the agent cards' header is. */}
			<h4 className="font-normal">
				<button
					type="button"
					aria-expanded={open}
					aria-controls={bodyId}
					data-testid={`settings-integration-${id}-toggle`}
					onClick={() => onOpen(!open)}
					className={`flex w-full items-center gap-2 px-3 py-2 text-left ${open ? 'border-b border-border' : ''} ${
						muted ? 'text-muted-foreground' : ''
					}`}
				>
					<ChevronRight
						className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`}
						aria-hidden
					/>
					<Icon className="size-4 shrink-0" aria-hidden />
					<span className="min-w-0 flex-1 truncate text-sm">{name}</span>
					{version && <span className="font-mono text-muted-foreground text-xs">{version}</span>}
					{badge}
				</button>
			</h4>
			<div id={bodyId} hidden={!open} className="divide-y divide-border px-3">
				{children}
			</div>
		</div>
	);
}

function GitLabCard() {
	const [open, setOpen] = useState(false);
	return (
		<IntegrationCard
			id="gitlab"
			icon={IconGitLab}
			name="GitLab"
			muted
			open={open}
			onOpen={setOpen}
			badge={
				<span className="rounded bg-secondary px-1 py-px text-muted-foreground text-xs uppercase tracking-wide">
					Later
				</span>
			}
		>
			<p className="py-2.5 text-muted-foreground text-xs">
				A later release reads GitLab merge requests through the glab CLI, the way GitHub&apos;s are
				read through gh. Nothing to set up yet.
			</p>
		</IntegrationCard>
	);
}

const STATE_BADGE: Record<ForgeCliStatus['state'], { label: string; tone: string }> = {
	connected: { label: 'Connected', tone: 'bg-status-working/15 text-status-working' },
	signedOut: { label: 'Not signed in', tone: 'bg-status-waiting/15 text-status-waiting' },
	unreachable: { label: 'Unreachable', tone: 'bg-secondary text-muted-foreground' },
	notInstalled: { label: 'Not detected', tone: 'bg-secondary text-muted-foreground' },
};

function GitHubCard({
	status,
	pending,
	fetching,
	onRecheck,
	ghBinary,
	onGhBinary,
	probe,
	onProbed,
	onLeave,
}: {
	status: ForgeCliStatus | undefined;
	pending: boolean;
	fetching: boolean;
	onRecheck: () => void;
	ghBinary: string;
	onGhBinary: (next: string) => void;
	probe: BinaryProbe | null;
	onProbed: (probe: BinaryProbe | null) => void;
	onLeave: () => void;
}) {
	const [checking, setChecking] = useState(false);
	const { projectId, root } = useActiveCheckout();
	const badge = status ? STATE_BADGE[status.state] : null;
	// **Open by itself when there is something to do**: `gh` not connected, or
	// an override set (the agents' rule). Collapsed when all is well. Once you
	// fold or unfold it, your choice stands.
	const [chosen, setChosen] = useState<boolean | null>(null);
	// The override as the modal opened with it, read once like an agent card's:
	// clearing the field must not fold the card out from under the cursor.
	const [hadOverride] = useState(() => binaryOverride(ghBinary) !== null);
	const needsYou = hadOverride || (status !== undefined && status.state !== 'connected');
	const open = chosen ?? needsYou;

	async function probeOnBlur() {
		const path = binaryOverride(ghBinary);
		if (!path) {
			onProbed(null);
			return;
		}
		if (probe?.path === path) return;
		setChecking(true);
		try {
			onProbed({ path, status: await cmd.validateGhBinary(path) });
		} catch {
			const none: ClaudeCliStatus = { installed: false, binaryPath: null, version: null };
			onProbed({ path, status: none });
		} finally {
			setChecking(false);
		}
	}

	function signIn() {
		if (!projectId || !root) return;
		openShellWithInput(projectId, root, SIGN_IN);
		onLeave();
	}

	const current = binaryOverride(ghBinary);
	const answer = probe && probe.path === current ? probe.status : null;

	return (
		<IntegrationCard
			id="github"
			icon={IconGitHub}
			name="GitHub"
			version={status?.version}
			muted={!pending && status?.state === 'notInstalled'}
			open={open}
			onOpen={setChosen}
			badge={
				badge &&
				!pending && (
					<span
						data-testid="settings-gh-state"
						className={`rounded px-1 py-px text-xs uppercase tracking-wide ${badge.tone}`}
					>
						{badge.label}
					</span>
				)
			}
		>
			<SettingRow
				label="GitHub CLI"
				description={
					pending
						? 'Looking…'
						: status?.binaryPath
							? 'factorai reads pull requests through gh and stores no token. Signing in is gh’s own.'
							: 'No gh binary found. Pull requests stay hidden until there is one.'
				}
				stacked
			>
				{status?.binaryPath ? (
					<p className="break-all font-mono text-secondary-foreground text-xs">
						{status.binaryPath}
						<span className="text-muted-foreground"> · {status.version ?? 'version unknown'}</span>
					</p>
				) : (
					!pending && (
						<p className="flex items-center gap-1.5 text-destructive text-xs">
							<TriangleAlert className="size-3.5 shrink-0" aria-hidden />
							Not found
						</p>
					)
				)}
			</SettingRow>

			{status && status.hosts.length > 0 && (
				<SettingRow label="Accounts" stacked>
					<ul className="space-y-0.5" data-testid="settings-gh-hosts">
						{status.hosts.map((h) => (
							<li
								key={`${h.host}:${h.login ?? ''}`}
								className="flex items-center gap-1.5 font-mono text-xs"
							>
								{h.ok ? (
									<Check className="size-3.5 shrink-0 text-status-working" aria-label="signed in" />
								) : (
									<X className="size-3.5 shrink-0 text-destructive" aria-label="not signed in" />
								)}
								<span className="text-secondary-foreground">{h.login ?? 'no login'}</span>
								<span className="text-muted-foreground">on {h.host}</span>
							</li>
						))}
					</ul>
				</SettingRow>
			)}

			{status && status.state !== 'connected' && (
				<NextStep
					status={status}
					canOpenShell={Boolean(projectId && root)}
					onSignIn={signIn}
					onRecheck={onRecheck}
					fetching={fetching}
				/>
			)}

			<SettingRow
				label="Override path"
				htmlFor="settings-gh-binary"
				description="Leave empty to keep auto-detecting. A path here is used as-is."
				stacked
			>
				<Input
					id="settings-gh-binary"
					data-testid="settings-gh-binary"
					// Empty, with the detected path as the placeholder — prefilling it
					// would pin auto-detection the first time Save is pressed (F11).
					placeholder={status?.binaryPath ?? '/path/to/gh'}
					spellCheck={false}
					autoComplete="off"
					className="font-mono text-xs"
					value={ghBinary}
					onChange={(e) => onGhBinary(e.target.value)}
					onBlur={() => void probeOnBlur()}
				/>
				{checking && <p className="text-muted-foreground text-xs">Checking…</p>}
				{!checking && answer && !answer.installed && (
					<p data-testid="settings-gh-binary-error" className="text-destructive text-xs">
						Nothing runnable at that path.
					</p>
				)}
				{!checking && answer?.installed && (
					<p className="flex items-center gap-1.5 text-primary text-xs">
						<Check className="size-3.5 shrink-0" aria-hidden />
						{answer.version ? `gh ${answer.version}` : 'Found, but it reported no version'}
					</p>
				)}
			</SettingRow>
		</IntegrationCard>
	);
}

/** What to do about a `gh` that cannot answer yet — one row, one action. */
function NextStep({
	status,
	canOpenShell,
	onSignIn,
	onRecheck,
	fetching,
}: {
	status: ForgeCliStatus;
	canOpenShell: boolean;
	onSignIn: () => void;
	onRecheck: () => void;
	fetching: boolean;
}) {
	const recheck = (
		<Button variant="outline" size="sm" onClick={onRecheck} disabled={fetching}>
			<RefreshCw className={fetching ? 'animate-spin' : undefined} aria-hidden /> Check again
		</Button>
	);

	if (status.state === 'notInstalled') {
		return (
			<SettingRow
				label="Install the GitHub CLI"
				description="Then check again. factorai finds it on your PATH, in a login shell, or in the usual install folders."
				stacked
			>
				<div className="flex flex-wrap gap-2">
					<Button size="sm" onClick={() => void openExternally(INSTALL_URL)}>
						Open cli.github.com
					</Button>
					{recheck}
				</div>
			</SettingRow>
		);
	}

	if (status.state === 'signedOut') {
		return (
			<SettingRow
				label="Sign in with gh"
				description={
					canOpenShell
						? 'Opens a terminal in this project with the command typed. Press Enter there to run it. The token stays with gh.'
						: 'Open a project first to get a terminal here, or run the command in any terminal.'
				}
				stacked
			>
				<div className="flex flex-wrap items-center gap-2">
					<code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-secondary-foreground text-xs">
						{SIGN_IN}
					</code>
					<Button
						size="sm"
						data-testid="settings-gh-sign-in"
						disabled={!canOpenShell}
						onClick={onSignIn}
					>
						Open a terminal
					</Button>
					{recheck}
				</div>
			</SettingRow>
		);
	}

	return (
		<SettingRow
			label="No host answered"
			description="gh is signed in but could not reach its host: offline, or a VPN is down. Pull requests stay hidden until it answers."
			stacked
		>
			{recheck}
		</SettingRow>
	);
}
