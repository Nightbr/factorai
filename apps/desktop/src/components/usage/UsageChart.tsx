import type { UsageLimit, UsagePeriod } from '@factorai/types';
import { cn } from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { type PointerEvent, useCallback, useState } from 'react';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { isNearlyUsed, limitName } from '@lib/usage';
import {
	momentText,
	paceText,
	percentAt,
	periodEnds,
	periodPath,
	progress,
} from '@lib/usageHistory';
import { usePrefsStore } from '@store/prefsStore';

/** The plot, in the pixels it has in the popover. */
const WIDTH = 294;
const HEIGHT = 56;

/**
 * One limit over its current period, on top of the last few (F36, ADR-0115).
 * Every period is drawn from its start to its reset, so that the same place in
 * each is the same moment of it.
 */
export function UsageChart({
	profileId,
	limit,
}: {
	profileId: string;
	limit: UsageLimit & { windowMinutes: number; resetsAt: number };
}) {
	const { windowMinutes, scope } = limit;
	const history = useQuery({
		queryKey: queryKeys.usageHistory(profileId, windowMinutes, scope),
		queryFn: () => cmd.usageHistory(profileId, windowMinutes, scope),
		retry: false,
	});
	const clock24 = usePrefsStore((s) => s.clock24);
	const [into, setInto] = useState<number>();
	// The popover grows towards the top and may have to scroll.
	const reveal = useCallback(
		(chart: HTMLElement | null) => chart?.scrollIntoView({ block: 'nearest' }),
		[],
	);

	const periods = history.data ?? [];
	const past = periods.slice(0, -1);
	const current = periods.at(-1);
	const span = { startsAt: limit.resetsAt - windowMinutes * 60_000, resetsAt: limit.resetsAt };
	const now = new Date();
	const [start, reset] = periodEnds(span, clock24, now);
	const sentence =
		into === undefined
			? current && paceText(current, clock24, now)
			: momentText(span, into, clock24, now);

	/** The answer nearest to the pointer, whichever period it is from. */
	function follow(e: PointerEvent<SVGSVGElement>) {
		const box = e.currentTarget.getBoundingClientRect();
		const pointer = (e.clientX - box.left) / box.width;
		const spots = periods.flatMap((p) => p.points.map(({ at }) => progress(p, at)));
		if (spots.length === 0) return;
		setInto(spots.reduce((a, b) => (Math.abs(b - pointer) < Math.abs(a - pointer) ? b : a)));
	}

	return (
		<figure ref={reveal} data-testid="usage-chart" className="mt-2 mb-3 space-y-1 text-xs">
			{/* There when it is empty too: nothing moves under the pointer, and the
			    chart has its height before the history is read. */}
			<figcaption className="min-h-4">{sentence}</figcaption>
			<svg
				role="img"
				aria-label={summary(limit, current, past)}
				viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
				className="block w-full overflow-visible"
				fill="none"
				strokeLinecap="round"
				strokeLinejoin="round"
				onPointerMove={follow}
				onPointerLeave={() => setInto(undefined)}
			>
				{/* The whole plot takes the pointer, not just what is painted. */}
				<rect width={WIDTH} height={HEIGHT} fill="transparent" />
				<path d={`M0 0H${WIDTH}M0 ${HEIGHT}H${WIDTH}`} className="stroke-border" />
				<text y={13} className="fill-muted-foreground text-xs" opacity={0.7}>
					100%
				</text>
				{into !== undefined && (
					<path d={`M${into * WIDTH} 0V${HEIGHT}`} className="stroke-muted-foreground" />
				)}
				{past.map((period) => (
					<path
						key={period.resetsAt}
						data-testid="usage-chart-past"
						d={periodPath(period, WIDTH, HEIGHT)}
						strokeWidth={1.5}
						className="stroke-muted-foreground opacity-60"
					/>
				))}
				{current && <Current period={current} nearlyUsed={isNearlyUsed(limit)} />}
			</svg>
			<div className="flex justify-between text-muted-foreground">
				<span>{start}</span>
				<span>{reset}</span>
			</div>
			<div className="flex min-h-4 gap-3 text-muted-foreground" data-testid="usage-chart-legend">
				{history.isError && 'Could not read what was used before.'}
				{current && (
					<Key className={isNearlyUsed(limit) ? 'bg-destructive' : 'bg-foreground'}>
						{into === undefined ? 'This period' : reading(current, into)}
					</Key>
				)}
				{past.length > 0 && (
					<Key className="bg-muted-foreground opacity-60">
						{into === undefined ? `Past ${past.length}` : pastReading(past, into)}
					</Key>
				)}
				{history.isSuccess && past.length === 0 && <span>Past ones show here later.</span>}
			</div>
		</figure>
	);
}

function Current({ period, nearlyUsed }: { period: UsagePeriod; nearlyUsed: boolean }) {
	const last = period.points[period.points.length - 1];
	const tone = nearlyUsed ? 'text-destructive' : 'text-foreground';
	return (
		<g className={tone} data-testid="usage-chart-current">
			<path d={periodPath(period, WIDTH, HEIGHT)} stroke="currentColor" strokeWidth={2} />
			<circle
				cx={progress(period, last.at) * WIDTH}
				cy={(1 - Math.min(last.percent, 100) / 100) * HEIGHT}
				r={4}
				fill="currentColor"
				strokeWidth={2}
				className="stroke-popover"
			/>
		</g>
	);
}

function Key({ className, children }: { className: string; children: string }) {
	return (
		<span className="flex min-w-0 items-center gap-1.5">
			<span aria-hidden className={cn('h-0.5 w-3 shrink-0 rounded-full', className)} />
			<span className="truncate tabular-nums">{children}</span>
		</span>
	);
}

function reading(period: UsagePeriod, into: number): string {
	const percent = percentAt(period, into);
	return percent === undefined ? 'None' : `${percent}%`;
}

/** The latest first. */
function pastReading(past: readonly UsagePeriod[], into: number): string {
	const seen = past.flatMap((p) => percentAt(p, into) ?? []).reverse();
	return seen.length === 0 ? 'Past, none' : `Past ${seen.map((n) => `${n}%`).join(', ')}`;
}

/** What the lines say, for someone who does not see them. */
function summary(
	limit: UsageLimit,
	current: UsagePeriod | undefined,
	past: readonly UsagePeriod[],
): string {
	const last = (p: UsagePeriod) => `${p.points[p.points.length - 1].percent}%`;
	const name = limitName(limit);
	if (!current) return `${name}, nothing saved yet`;
	const now = `${name}, ${last(current)} used in this period`;
	if (past.length === 0) return now;
	return `${now}. Last seen in the past ones, latest first: ${past.map(last).reverse().join(', ')}`;
}
