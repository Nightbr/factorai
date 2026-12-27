import type { AgentId, Profile, Project, UsageLimit } from '@factorai/types';
import type { LiveTerminal } from '@store/terminalStore';
import { formatFireTime } from '@lib/cron';

/** The rules of F36 that need no React: whose usage, which limit, and when to
 *  ask again. */

const MINUTE = 60_000;
/** How old an answer may get while the window is visible. */
export const USAGE_MAX_AGE = 5 * MINUTE;
/** The same when there is a reason to expect a new one: a turn has ended, or
 *  the popover opened. */
export const USAGE_FRESH = MINUTE;
/** From here a limit is drawn in red (DESIGN.md § Usage). */
const NEARLY_USED = 90;

/** The profile the footer shows for `agent`: the open project's when the project
 *  runs that agent, else the agent's default. */
export function usageProfile(
	agent: AgentId,
	project: Pick<Project, 'profileId'> | undefined,
	profiles: readonly Profile[],
): Profile | undefined {
	const own = profiles.filter((p) => p.agent === agent);
	return own.find((p) => p.id === project?.profileId) ?? own.find((p) => p.isDefault);
}

/** The limit that stops you first: the one with the most used. */
export function closestLimit(limits: readonly UsageLimit[]): UsageLimit | undefined {
	return limits.reduce<UsageLimit | undefined>(
		(top, limit) => (top && top.percent >= limit.percent ? top : limit),
		undefined,
	);
}

export function isNearlyUsed(limit: UsageLimit): boolean {
	return limit.percent >= NEARLY_USED;
}

/** `5-hour limit`, `Weekly limit`, `Weekly limit, Opus`. */
export function limitName({ windowMinutes, scope }: UsageLimit): string {
	const name = windowMinutes === null ? 'Limit' : `${windowName(windowMinutes)} limit`;
	return scope ? `${name}, ${scope}` : name;
}

/** `today 18:40`, `Fri 20:00`: when a limit starts over, mid-sentence. */
export function resetTime(at: number, clock24: boolean, now = new Date()): string {
	return formatFireTime(new Date(at), now, clock24).replace(/^To/, 'to');
}

function windowName(minutes: number): string {
	if (minutes === 7 * 24 * 60) return 'Weekly';
	if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}-day`;
	if (minutes % 60 === 0) return `${minutes / 60}-hour`;
	return `${minutes}-minute`;
}

/** Whether to ask again, for an answer that came at `askedAt`. A turn that
 *  ended since makes it old sooner. */
export function isUsageDue(askedAt: number, turnEndedAt: number | undefined, now: number): boolean {
	const age = now - askedAt;
	return age >= USAGE_MAX_AGE || (age >= USAGE_FRESH && (turnEndedAt ?? 0) > askedAt);
}

/** The sessions whose turn ended between two states of `terminalStore`: they
 *  were working and are not any more, or are gone. */
export function endedTurns(
	before: Readonly<Record<string, LiveTerminal>>,
	after: Readonly<Record<string, LiveTerminal>>,
): string[] {
	return Object.keys(before).filter(
		(id) => before[id].status === 'working' && after[id]?.status !== 'working',
	);
}
