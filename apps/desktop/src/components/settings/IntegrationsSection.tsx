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
import { openOutside } from '@lib/openOutside';
import { cmd } from '@lib/tauri';
import type { BinaryProbe } from '@components/settings/AgentsSection';

/** Which forge CLI a card, a draft field or a probe is about. */
export type ForgeCliId = 'gh' | 'glab';

/** What differs between the two forge cards; everything else is shared. */
interface ForgeCli {
	id: ForgeCliId;
	/** The card's test id and the `settings-integration-<card>` it lives in. */
	card: 'github' | 'gitlab';
	name: string;
	icon: ComponentType<SVGProps<SVGSVGElement>>;
	cliName: string;
	/** What the forge calls them, for the sentences that say what is hidden. */
	items: string;
	signIn: string;
	installUrl: string;
	installLabel: string;
	queryKey: readonly unknown[];
	check: () => Promise<ForgeCliStatus>;
	validate: (path: string) => Promise<ClaudeCliStatus>;
}

const FORGES: ForgeCli[] = [
	{
		id: 'gh',
		card: 'github',
		name: 'GitHub',
		icon: IconGitHub,
		cliName: 'GitHub CLI',
		items: 'Pull requests',
		signIn: 'gh auth login',
		installUrl: 'https://cli.github.com',
		installLabel: 'Open cli.github.com',
		queryKey: queryKeys.ghCli(),
		check: () => cmd.checkGhCli(),
		validate: (path) => cmd.validateGhBinary(path),
	},
	{
		id: 'glab',
		card: 'gitlab',
		name: 'GitLab',
		icon: IconGitLab,
		cliName: 'GitLab CLI',
		items: 'Merge requests',
		signIn: 'glab auth login',
		installUrl: 'https://gitlab.com/gitlab-org/cli#installation',
		installLabel: 'Open the glab install guide',
		queryKey: queryKeys.glabCli(),
		check: () => cmd.checkGlabCli(),
		validate: (path) => cmd.validateGlabBinary(path),
	},
];

interface IntegrationsSectionProps {
	/** Each override field's text, verbatim — the parent's draft owns them. */
	binaries: Record<ForgeCliId, string>;
	onBinary: (id: ForgeCliId, next: string) => void;
	/** The last probe of each override, held by the parent because Save reads
	 *  them: a path known to be bad disables the button, as for the agents. */
	probes: Record<ForgeCliId, BinaryProbe | null>;
	onProbed: (id: ForgeCliId, probe: BinaryProbe | null) => void;
	showPullRequests: boolean;
	onShowPullRequests: (next: boolean) => void;
	/** Called once a shell has been opened for the sign-in, so the modal can get
	 *  out of the way of it. */
	onLeave: () => void;
}

/**
 * The forge CLIs factorai reads pull and merge requests through (F11, F33,
 * ADR-0082).
 *
 * factorai stores no token, so this section configures nothing secret: it says
 * where `gh` and `glab` are, who they are signed in as, and how to fix it when
 * they are neither. Signing in is the CLI's own flow, typed into a footer shell
 * for the human to run.
 */
export function IntegrationsSection({
	binaries,
	onBinary,
	probes,
	onProbed,
	showPullRequests,
	onShowPullRequests,
	onLeave,
}: IntegrationsSectionProps) {
	return (
		<div className="space-y-4">
			{/* One group per kind of integration, headed like Profiles' agent groups.
			    Forges are the only kind today; issue trackers and the rest join as
			    groups of their own, each present only once it has a card (F11). */}
			<IntegrationGroup id="forges" title="Forge platforms">
				{FORGES.map((forge) => (
					<ForgeCard
						key={forge.id}
						forge={forge}
						binary={binaries[forge.id]}
						onBinary={(next) => onBinary(forge.id, next)}
						probe={probes[forge.id]}
						onProbed={(next) => onProbed(forge.id, next)}
						onLeave={onLeave}
					/>
				))}
				<div className="divide-y divide-border">
					<SettingRow
						label="Show pull requests on sessions"
						htmlFor="settings-show-prs"
						description="A tab in the panel lists the pull requests (merge requests on GitLab) on the branch of the checkout you are looking at. It asks gh or glab once a minute while the tab is open."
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

const STATE_BADGE: Record<ForgeCliStatus['state'], { label: string; tone: string }> = {
	connected: { label: 'Connected', tone: 'bg-status-working/15 text-status-working' },
	signedOut: { label: 'Not signed in', tone: 'bg-status-waiting/15 text-status-waiting' },
	unreachable: { label: 'Unreachable', tone: 'bg-secondary text-muted-foreground' },
	notInstalled: { label: 'Not detected', tone: 'bg-secondary text-muted-foreground' },
};

function ForgeCard({
	forge,
	binary,
	onBinary,
	probe,
	onProbed,
	onLeave,
}: {
	forge: ForgeCli;
	binary: string;
	onBinary: (next: string) => void;
	probe: BinaryProbe | null;
	onProbed: (probe: BinaryProbe | null) => void;
	onLeave: () => void;
}) {
	const query = useQuery({
		queryKey: forge.queryKey,
		queryFn: forge.check,
		// **Re-checked each time the section opens**: someone who just signed in
		// in a terminal comes back here to see it took. Not on a poll — the CLI's
		// auth status reaches the network.
		staleTime: 0,
		refetchOnMount: 'always',
		refetchOnWindowFocus: false,
		retry: false,
	});
	const status = query.data;
	const pending = query.isPending;
	const fetching = query.isFetching;
	const onRecheck = () => void query.refetch();
	const [checking, setChecking] = useState(false);
	const { projectId, root } = useActiveCheckout();
	const badge = status ? STATE_BADGE[status.state] : null;
	// **Open by itself when there is something to do**: the CLI not connected, or
	// an override set (the agents' rule). Collapsed when all is well. Once you
	// fold or unfold it, your choice stands.
	const [chosen, setChosen] = useState<boolean | null>(null);
	// The override as the modal opened with it, read once like an agent card's:
	// clearing the field must not fold the card out from under the cursor.
	const [hadOverride] = useState(() => binaryOverride(binary) !== null);
	const needsYou = hadOverride || (status !== undefined && status.state !== 'connected');
	const open = chosen ?? needsYou;

	async function probeOnBlur() {
		const path = binaryOverride(binary);
		if (!path) {
			onProbed(null);
			return;
		}
		if (probe?.path === path) return;
		setChecking(true);
		try {
			onProbed({ path, status: await forge.validate(path) });
		} catch {
			const none: ClaudeCliStatus = { installed: false, binaryPath: null, version: null };
			onProbed({ path, status: none });
		} finally {
			setChecking(false);
		}
	}

	function signIn() {
		if (!projectId || !root) return;
		openShellWithInput(projectId, root, forge.signIn);
		onLeave();
	}

	const current = binaryOverride(binary);
	const answer = probe && probe.path === current ? probe.status : null;

	return (
		<IntegrationCard
			id={forge.card}
			icon={forge.icon}
			name={forge.name}
			version={status?.version}
			muted={!pending && status?.state === 'notInstalled'}
			open={open}
			onOpen={setChosen}
			badge={
				badge &&
				!pending && (
					<span
						data-testid={`settings-${forge.id}-state`}
						className={`rounded px-1 py-px text-xs uppercase tracking-wide ${badge.tone}`}
					>
						{badge.label}
					</span>
				)
			}
		>
			<SettingRow
				label={forge.cliName}
				description={
					pending
						? 'Looking…'
						: status?.binaryPath
							? `factorai reads ${forge.items.toLowerCase()} through ${forge.id} and stores no token. Signing in is ${forge.id}’s own.`
							: `No ${forge.id} binary found. ${forge.items} stay hidden until there is one.`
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
					<ul className="space-y-0.5" data-testid={`settings-${forge.id}-hosts`}>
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
					forge={forge}
					status={status}
					canOpenShell={Boolean(projectId && root)}
					onSignIn={signIn}
					onRecheck={onRecheck}
					fetching={fetching}
				/>
			)}

			<SettingRow
				label="Override path"
				htmlFor={`settings-${forge.id}-binary`}
				description="Leave empty to keep auto-detecting. A path here is used as-is."
				stacked
			>
				<Input
					id={`settings-${forge.id}-binary`}
					data-testid={`settings-${forge.id}-binary`}
					// Empty, with the detected path as the placeholder — prefilling it
					// would pin auto-detection the first time Save is pressed (F11).
					placeholder={status?.binaryPath ?? `/path/to/${forge.id}`}
					spellCheck={false}
					autoComplete="off"
					className="font-mono text-xs"
					value={binary}
					onChange={(e) => onBinary(e.target.value)}
					onBlur={() => void probeOnBlur()}
				/>
				{checking && <p className="text-muted-foreground text-xs">Checking…</p>}
				{!checking && answer && !answer.installed && (
					<p data-testid={`settings-${forge.id}-binary-error`} className="text-destructive text-xs">
						Nothing runnable at that path.
					</p>
				)}
				{!checking && answer?.installed && (
					<p className="flex items-center gap-1.5 text-primary text-xs">
						<Check className="size-3.5 shrink-0" aria-hidden />
						{answer.version ? `${forge.id} ${answer.version}` : 'Found, but it reported no version'}
					</p>
				)}
			</SettingRow>
		</IntegrationCard>
	);
}

/** What to do about a CLI that cannot answer yet — one row, one action. */
function NextStep({
	forge,
	status,
	canOpenShell,
	onSignIn,
	onRecheck,
	fetching,
}: {
	forge: ForgeCli;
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
				label={`Install the ${forge.cliName}`}
				description="Then check again. factorai finds it on your PATH, in a login shell, or in the usual install folders."
				stacked
			>
				<div className="flex flex-wrap gap-2">
					<Button size="sm" onClick={() => openOutside(forge.installUrl)}>
						{forge.installLabel}
					</Button>
					{recheck}
				</div>
			</SettingRow>
		);
	}

	if (status.state === 'signedOut') {
		return (
			<SettingRow
				label={`Sign in with ${forge.id}`}
				description={
					canOpenShell
						? `Opens a terminal in this project with the command typed. Press Enter there to run it. The token stays with ${forge.id}.`
						: 'Open a project first to get a terminal here, or run the command in any terminal.'
				}
				stacked
			>
				<div className="flex flex-wrap items-center gap-2">
					<code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-secondary-foreground text-xs">
						{forge.signIn}
					</code>
					<Button
						size="sm"
						data-testid={`settings-${forge.id}-sign-in`}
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
			description={`${forge.id} is signed in but could not reach its host: offline, or a VPN is down. ${forge.items} stay hidden until it answers.`}
			stacked
		>
			{recheck}
		</SettingRow>
	);
}
