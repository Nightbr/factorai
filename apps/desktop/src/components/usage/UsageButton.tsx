import { Button, cn, IconButton, Popover, PopoverContent, PopoverTrigger } from '@factorai/ui';
import { Gauge, TriangleAlert } from 'lucide-react';
import { type ReactElement, useRef, useState } from 'react';
import { AgentMark } from '@components/layout/AgentMark';
import { ProgressRing } from '@components/layout/ProgressRing';
import { SurfaceBoundary } from '@components/layout/SurfaceBoundary';
import { UsagePopover } from '@components/usage/UsagePopover';
import {
	type ProfileUsage,
	useFooterProfiles,
	useProfileUsage,
	useUsageRefresh,
} from '@hooks/useUsage';
import { agentName } from '@lib/agents';
import { closestLimit, isNearlyUsed, limitName, resetTime, USAGE_MAX_AGE } from '@lib/usage';
import { usePrefsStore } from '@store/prefsStore';

/**
 * How much of each agent's plan is used, at the foot of the sidebar
 * (specs/05-features.md F36). In the collapsed rail it is one button.
 *
 * The switch is read out here so that, off, nothing below it is mounted and no
 * CLI is started to ask.
 */
export function UsageButton({ rail = false }: { rail?: boolean }) {
	const show = usePrefsStore((s) => s.showUsage);
	if (!show) return null;
	return (
		// Its own boundary: a crash here costs this strip and not the project list
		// above it (F17, ADR-0093).
		<SurfaceBoundary name="Usage" compact className="mb-2">
			<Usage rail={rail} />
		</SurfaceBoundary>
	);
}

function Usage({ rail }: { rail: boolean }) {
	useUsageRefresh();
	const [open, setOpen] = useState(false);
	const clock24 = usePrefsStore((s) => s.clock24);
	const usages = useProfileUsage(useFooterProfiles(), USAGE_MAX_AGE);
	// An API key has no plan to use up, so there is nothing to say about it.
	const shown = usages.filter((u) => u.usage.state !== 'noLimits');
	if (shown.length === 0) return null;

	const summary = `Usage: ${shown.map((u) => describe(u, clock24)).join('. ')}`;
	return (
		<UsageCard open={open} onOpenChange={setOpen} rail={rail}>
			{rail ? (
				<IconButton
					size="md"
					aria-label={summary}
					title={shown.map((u) => `${agentName(u.profile.agent)} ${figure(u)}`).join(' · ')}
					data-testid="rail-usage"
					className={cn(
						QUIET_FOCUS,
						shown.some(nearlyUsed) && 'text-destructive focus-visible:text-destructive',
					)}
				>
					<Gauge />
				</IconButton>
			) : (
				<Button
					variant="quiet"
					aria-label={summary}
					data-testid="sidebar-usage"
					className={cn('h-full min-w-0 gap-3 px-1.5 py-0 font-normal text-xs', QUIET_FOCUS)}
				>
					{shown.map((u) => (
						<Entry key={u.profile.agent} usage={u} title={describe(u, clock24)} />
					))}
				</Button>
			)}
		</UsageCard>
	);
}

/** No ring (DESIGN.md, Usage): closing the card gives this button focus back, and
 *  a box round the strip would stay there. The keyboard's focus is the tone. */
const QUIET_FOCUS =
	'focus-visible:text-foreground focus-visible:ring-0 focus-visible:ring-offset-0';

/** The strip the button sits in, and the card it opens. */
function UsageCard({
	open,
	onOpenChange,
	rail,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	rail: boolean;
	children: ReactElement;
}) {
	// Closed to go somewhere else, which takes focus itself: the shell a sign-in
	// opens, so that Enter runs what is typed there, or Settings.
	const left = useRef(false);
	return (
		<Popover open={open} onOpenChange={onOpenChange}>
			<footer
				data-testid="sidebar-footer"
				className={cn(
					'flex h-9 shrink-0 items-center border-t border-border',
					rail ? 'justify-center' : 'px-1.5',
				)}
			>
				<PopoverTrigger asChild>{children}</PopoverTrigger>
			</footer>
			<PopoverContent
				side={rail ? 'right' : 'top'}
				align={rail ? 'end' : 'start'}
				sideOffset={rail ? 12 : 6}
				aria-label="Usage"
				className="w-80"
				onCloseAutoFocus={(e) => {
					if (left.current) e.preventDefault();
					left.current = false;
				}}
			>
				<UsagePopover
					onLeave={() => {
						left.current = true;
						onOpenChange(false);
					}}
				/>
			</PopoverContent>
		</Popover>
	);
}

function Entry({ usage, title }: { usage: ProfileUsage; title: string }) {
	const { agent } = usage.profile;
	const circle = usePrefsStore((s) => s.usageDisplay === 'circle');
	const unknown = usage.usage.state === 'signedOut' || usage.usage.state === 'failed';
	const limit = usage.usage.state === 'limits' ? closestLimit(usage.usage.limits) : undefined;
	return (
		<span
			title={title}
			data-testid={`usage-${agent}`}
			data-state={usage.usage.state}
			className={cn(
				'flex items-center gap-1.5 tabular-nums',
				nearlyUsed(usage) && 'text-destructive',
			)}
		>
			{/* The ring's room is there before the first answer: nothing moves when it
			    comes. The figure is in the title and in the button's label. The sizes
			    are `!` because a Button makes every icon in it 14px. */}
			<span className={cn('relative grid place-items-center', circle && !unknown && 'size-5.5')}>
				{circle && limit && (
					<ProgressRing
						progress={limit.percent / 100}
						size={22}
						stroke={2}
						className="absolute inset-0 size-5.5!"
						data-testid="usage-ring"
					/>
				)}
				<AgentMark
					agent={agent}
					aria-hidden
					className={cn(
						usage.usage.state !== 'limits' && 'opacity-50',
						circle && !unknown && 'size-3!',
					)}
				/>
			</span>
			{unknown ? <TriangleAlert aria-hidden /> : !circle && figure(usage)}
		</span>
	);
}

function nearlyUsed({ usage }: ProfileUsage): boolean {
	return usage.state === 'limits' && usage.limits.some(isNearlyUsed);
}

/** The short form: a percentage, or the word for having none. */
function figure({ usage }: ProfileUsage): string {
	switch (usage.state) {
		case 'limits':
			return `${closestLimit(usage.limits)?.percent}%`;
		case 'signedOut':
			return 'signed out';
		case 'failed':
			return 'unavailable';
		default:
			return '';
	}
}

/** The long form, on one line: a `title` in WebKitGTK draws no second one. */
function describe({ profile, usage }: ProfileUsage, clock24: boolean): string {
	const who = `${agentName(profile.agent)} · ${profile.name}`;
	if (usage.state === 'failed') return `${who} · ${usage.why}`;
	if (usage.state === 'signedOut') return `${who} · Signed out`;
	const limit = usage.state === 'limits' ? closestLimit(usage.limits) : undefined;
	if (!limit) return who;
	const used = `${who} · ${limitName(limit)} ${limit.percent}% used`;
	return limit.resetsAt === null ? used : `${used} · resets ${resetTime(limit.resetsAt, clock24)}`;
}
