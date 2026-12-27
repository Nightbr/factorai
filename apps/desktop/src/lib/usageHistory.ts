import type { UsageLimit, UsagePeriod } from '@factorai/types';
import { formatFireTime, formatStamp } from '@lib/cron';
import { resetTime } from '@lib/usage';

/** The rules of F36's chart that need no React: which limits have one, where
 *  the pace leads, and what was used at a moment of a period. */

type PeriodSpan = Pick<UsagePeriod, 'startsAt' | 'resetsAt'>;

/** A limit whose percentages are saved: one with a length and a reset time, and
 *  not one of two that nothing tells apart (`services::usage_history`). */
export function hasHistory(
	limit: UsageLimit,
	all: readonly UsageLimit[],
): limit is UsageLimit & { windowMinutes: number; resetsAt: number } {
	return (
		limit.windowMinutes !== null &&
		limit.resetsAt !== null &&
		all.filter((l) => l.windowMinutes === limit.windowMinutes && l.scope === limit.scope).length ===
			1
	);
}

/** How far into a period `at` is, from 0 to 1. */
export function progress({ startsAt, resetsAt }: PeriodSpan, at: number): number {
	return Math.min(1, Math.max(0, (at - startsAt) / (resetsAt - startsAt)));
}

/** Before this much of a period has passed, its pace is noise. */
const TOO_EARLY = 0.1;

/**
 * Where a period ends up if the limit goes on being used as it was so far, as of
 * its last answer. Undefined too early in it, once it is over, with nothing used
 * and with nothing left to use.
 */
export function paceText(period: UsagePeriod, clock24: boolean, now: Date): string | undefined {
	const { at, percent } = period.points[period.points.length - 1];
	const passed = progress(period, at);
	if (passed < TOO_EARLY || period.resetsAt <= now.getTime()) return undefined;
	if (percent <= 0 || percent >= 100) return undefined;
	const atReset = Math.round(percent / passed);
	if (atReset < 100) return `At this pace, ${atReset}% at the reset`;
	const full = period.startsAt + ((at - period.startsAt) * 100) / percent;
	const when = resetTime(Math.min(full, period.resetsAt), clock24, now);
	return `At this pace, full ${when.startsWith('to') ? '' : 'on '}${when}`;
}

const WEEK = 7 * 24 * 60 * 60_000;

/** When a period starts and when the limit starts over, for the two ends of the
 *  chart: `Today 15:20`, and a date from a week up, whose ends are one weekday. */
export function periodEnds(
	{ startsAt, resetsAt }: PeriodSpan,
	clock24: boolean,
	now: Date,
): [start: string, reset: string] {
	const byDate = resetsAt - startsAt >= WEEK;
	const text = (at: number) =>
		byDate ? formatStamp(new Date(at), clock24) : formatFireTime(new Date(at), now, clock24);
	return [text(startsAt), text(resetsAt)];
}

/** A moment of a period: `Today 14:40`, `Tue 20:00`, and a date in a period in
 *  which a weekday comes back. */
export function momentText(period: PeriodSpan, into: number, clock24: boolean, now: Date): string {
	const length = period.resetsAt - period.startsAt;
	const at = new Date(period.startsAt + into * length);
	return length > WEEK ? formatStamp(at, clock24) : formatFireTime(at, now, clock24);
}

/** What was used `into` a period (0 to 1), on the line between the two answers
 *  around it. Undefined before the first answer and after the last. */
export function percentAt(period: UsagePeriod, into: number): number | undefined {
	const at = period.startsAt + into * (period.resetsAt - period.startsAt);
	const next = period.points.findIndex((p) => p.at >= at);
	if (next === -1) return undefined;
	const to = period.points[next];
	if (to.at === at) return to.percent;
	if (next === 0) return undefined;
	const from = period.points[next - 1];
	return Math.round(
		from.percent + ((to.percent - from.percent) * (at - from.at)) / (to.at - from.at),
	);
}

/** An SVG path through a period's answers, in a plot of `width` by `height`. A
 *  single answer is a dot, which a round cap draws on a line with no length. */
export function periodPath(period: UsagePeriod, width: number, height: number): string {
	const round = (n: number) => Math.round(n * 10) / 10;
	const spots = period.points.map(({ at, percent }) => {
		const x = round(progress(period, at) * width);
		const y = round((1 - Math.min(percent, 100) / 100) * height);
		return `${x} ${y}`;
	});
	return `M${spots[0]}${
		spots.length === 1
			? 'h0'
			: spots
					.slice(1)
					.map((s) => `L${s}`)
					.join('')
	}`;
}
