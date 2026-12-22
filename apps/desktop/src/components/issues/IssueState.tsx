import type { Issue, IssueStateKind } from '@factorai/types';
import {
	Circle,
	CircleCheck,
	CircleDashed,
	CircleDot,
	CircleDotDashed,
	CircleSlash,
	CircleX,
	type LucideIcon,
} from 'lucide-react';
import { shownKey } from '@lib/issues';

/** Green is work going on, as everywhere else, and purple is work that landed,
 *  as on a merged PR. **Never amber**: an issue in
 *  triage waits for a team, not for you (DESIGN.md, the One Amber Rule). */
export const ISSUE_STATE: Record<IssueStateKind, { icon: LucideIcon; tone: string }> = {
	triage: { icon: CircleDotDashed, tone: 'text-secondary-foreground' },
	backlog: { icon: CircleDashed, tone: 'text-muted-foreground' },
	unstarted: { icon: Circle, tone: 'text-muted-foreground' },
	started: { icon: CircleDot, tone: 'text-status-working' },
	completed: { icon: CircleCheck, tone: 'text-done' },
	canceled: { icon: CircleX, tone: 'text-muted-foreground' },
	duplicate: { icon: CircleSlash, tone: 'text-muted-foreground' },
};

/** The mark, the key and the title: how an issue reads on one line, on a card and
 *  in the search results alike. */
export function IssueLine({ issue, repository }: { issue: Issue; repository: string | null }) {
	const { icon: Icon, tone } = ISSUE_STATE[issue.stateKind];
	return (
		<>
			<Icon className={`size-4 shrink-0 ${tone}`} aria-label={issue.stateName} />
			<span className="shrink-0 font-mono text-muted-foreground text-xs">
				{shownKey(issue, repository)}
			</span>
			<span className="min-w-0 flex-1 truncate text-sm" title={issue.title}>
				{issue.title}
			</span>
		</>
	);
}
