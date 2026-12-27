import type { AgentId, Profile, UsageLimit } from '@factorai/types';
import { Button, cn } from '@factorai/ui';
import { useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { useId } from 'react';
import { AgentMark } from '@components/layout/AgentMark';
import { RefreshButton } from '@components/layout/RefreshButton';
import { openShellWithInput } from '@components/terminal/shells';
import { useActiveProject } from '@hooks/useActiveProject';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { type ProfileUsage, useProfileUsage, useUsageProfiles } from '@hooks/useUsage';
import { agentName, signInCommand } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { isNearlyUsed, limitName, resetTime, USAGE_FRESH } from '@lib/usage';
import { usePrefsStore } from '@store/prefsStore';

/**
 * Every profile's usage, by agent (F36). Mounted while the popover is open, so
 * opening it is what asks for the profiles the sidebar does not show.
 */
export function UsagePopover({ onLeave }: { onLeave: () => void }) {
	const profiles = useUsageProfiles();
	const usages = useProfileUsage(profiles, USAGE_FRESH);
	const { projectId, root } = useActiveProject();
	const settings = useSettingsModal();
	const queryClient = useQueryClient();
	const agents = [...new Set(profiles.map((p) => p.agent))];
	const canSignIn = Boolean(projectId && root);
	const signedOut = usages.some((u) => u.usage.state === 'signedOut');

	function signIn({ id, agent }: Profile) {
		if (!projectId || !root) return;
		openShellWithInput(projectId, root, signInCommand(agent), id);
		onLeave();
	}

	return (
		<div data-testid="usage-popover">
			<header className="flex h-9 items-center justify-between border-b border-border pr-2 pl-3">
				<h2 className="font-medium text-sm">Usage</h2>
				<RefreshButton
					label="Refresh usage"
					queryKey={queryKeys.usage()}
					// A CLI that is out is waited for. Invalidating would drop its answer
					// and start another beside it.
					onRefresh={() =>
						void queryClient.refetchQueries(
							{ queryKey: queryKeys.usage(), type: 'active' },
							{ cancelRefetch: false },
						)
					}
				/>
			</header>
			<div className="space-y-4 p-3">
				{agents.map((agent) => (
					<AgentGroup
						key={agent}
						agent={agent}
						usages={usages.filter((u) => u.profile.agent === agent)}
						onSignIn={canSignIn ? signIn : undefined}
					/>
				))}
				{signedOut && !canSignIn && (
					<p className="text-muted-foreground text-xs">Open a project to sign in.</p>
				)}
			</div>
			<footer className="flex h-7 items-center border-t border-border px-1.5">
				<Button
					variant="quiet"
					size="sm"
					className="h-5 px-1.5 text-xs"
					data-testid="usage-manage-profiles"
					onClick={() => {
						onLeave();
						settings.open('profiles');
					}}
				>
					Manage profiles
				</Button>
			</footer>
		</div>
	);
}

function AgentGroup({
	agent,
	usages,
	onSignIn,
}: {
	agent: AgentId;
	usages: ProfileUsage[];
	onSignIn?: (profile: Profile) => void;
}) {
	const heading = useId();
	return (
		<section aria-labelledby={heading} className="space-y-2.5">
			<h3 id={heading} className="flex items-center gap-1.5 text-muted-foreground text-xs">
				<AgentMark agent={agent} className="size-3" aria-hidden />
				{agentName(agent)}
			</h3>
			{usages.map((usage) => (
				<ProfileRow key={usage.profile.id} {...usage} onSignIn={onSignIn} />
			))}
		</section>
	);
}

function ProfileRow({
	profile,
	usage,
	onSignIn,
}: ProfileUsage & { onSignIn?: (profile: Profile) => void }) {
	const quiet = 'shrink-0 text-muted-foreground text-xs';
	return (
		<div data-testid={`usage-profile-${profile.id}`} className="space-y-1.5">
			<div className="flex min-h-5 items-center justify-between gap-2">
				<span className="truncate text-sm">{profile.name}</span>
				{usage.state === 'loading' && <span className={quiet}>Asking…</span>}
				{usage.state === 'noLimits' && <span className={quiet}>No plan limits</span>}
				{usage.state === 'signedOut' && (
					<Button
						variant="outline"
						size="sm"
						aria-label={`Sign in to ${profile.name}`}
						disabled={!onSignIn}
						onClick={() => onSignIn?.(profile)}
					>
						Sign in
					</Button>
				)}
			</div>
			{usage.state === 'failed' && (
				<p className="flex gap-1.5 text-muted-foreground text-xs">
					<TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
					{usage.why}
				</p>
			)}
			{usage.state === 'limits' &&
				usage.limits.map((limit) => (
					// Two limits can have one name: not every CLI says what each is for.
					<LimitRow key={`${limitName(limit)}:${limit.resetsAt}:${limit.percent}`} limit={limit} />
				))}
		</div>
	);
}

/** A limit's name, how much is used, a bar of the same, and when it starts over
 *  (DESIGN.md § Usage). */
function LimitRow({ limit }: { limit: UsageLimit }) {
	const clock24 = usePrefsStore((s) => s.clock24);
	const full = isNearlyUsed(limit);
	return (
		<div className="space-y-1 text-muted-foreground text-xs">
			<div className="flex items-baseline gap-2">
				<span className="min-w-0 truncate">{limitName(limit)}</span>
				{limit.resetsAt !== null && (
					<span className="shrink-0 opacity-70">resets {resetTime(limit.resetsAt, clock24)}</span>
				)}
				<span className={cn('ml-auto tabular-nums', full ? 'text-destructive' : 'text-foreground')}>
					{limit.percent}%
				</span>
			</div>
			<div className="h-1 overflow-hidden rounded-full bg-secondary" aria-hidden>
				<div
					className={cn('h-full rounded-full', full ? 'bg-destructive' : 'bg-muted-foreground')}
					style={{ width: `${Math.min(limit.percent, 100)}%` }}
				/>
			</div>
		</div>
	);
}
