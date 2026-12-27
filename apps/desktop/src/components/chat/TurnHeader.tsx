import type { AgentId } from '@factorai/types';
import { Button, cn } from '@factorai/ui';
import { ChevronRight } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { AgentMark } from '@components/layout/AgentMark';
import { agentName } from '@lib/agents';
import { formatAbsolute } from '@lib/format';
import { usePrefsStore } from '@store/prefsStore';
import { formatDuration } from './turns';

/** What a turn is doing, or how it ended. Null when the transcript does not
 *  say and the CLI is not working. */
export type TurnState = 'working' | 'waiting' | 'worked' | 'interrupted' | null;

/** Time since `since`, by this computer's clock. The transcript's can be
 *  ahead of it, so it never reads below zero. */
function Elapsed({ since }: { since: number }) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, []);
	return formatDuration(Math.max(0, now - since));
}

/** Names the agent once a turn, and says how long the turn took. Once it has
 *  ended, that line opens and folds its work (F3, ADR-0111). */
export const TurnHeader = memo(function TurnHeader({
	id,
	agent,
	startedAt,
	state,
	ms,
	since,
	open,
	onToggle,
}: {
	id: string;
	agent: AgentId | null;
	/** When the agent started on the turn. */
	startedAt: string | null;
	state: TurnState;
	/** How long an ended turn took, when that is known. */
	ms: number | null;
	/** When a running turn started, when that row is on the page. */
	since: number | null;
	open: boolean;
	/** Absent when the turn has nothing to fold. */
	onToggle?: (id: string) => void;
}) {
	const clock = usePrefsStore((s) => s.clock24);
	const time = Date.parse(startedAt ?? '');
	const took = ms === null ? '' : formatDuration(ms);
	const line =
		state === 'working' ? (
			since === null ? (
				'Working'
			) : (
				<>
					Working for <Elapsed since={since} />
				</>
			)
		) : state === 'waiting' ? (
			'Waiting for you'
		) : state === 'worked' ? (
			`Worked${took && ` for ${took}`}`
		) : state === 'interrupted' ? (
			`Interrupted${took && ` after ${took}`}`
		) : null;
	const ended = state === 'worked' || state === 'interrupted';
	return (
		<div className="mt-2 -mb-1 flex h-5 min-w-0 items-center gap-2 px-3 text-xs first:mt-0">
			{agent && <AgentMark agent={agent} aria-hidden />}
			<span className="font-medium">{agentName(agent) || 'Agent'}</span>
			{Number.isFinite(time) && (
				<time
					className="text-muted-foreground"
					dateTime={startedAt ?? undefined}
					title={formatAbsolute(time, clock)}
				>
					{new Date(time).toLocaleString(undefined, {
						hour: '2-digit',
						minute: '2-digit',
						hour12: !clock,
					})}
				</time>
			)}
			{line && (
				<>
					<span aria-hidden className="text-muted-foreground">
						·
					</span>
					{onToggle ? (
						<Button
							variant="quiet"
							className="h-5 gap-1 px-0 py-0 text-xs font-normal tabular-nums [&_svg]:size-3"
							aria-expanded={open}
							onClick={() => onToggle(id)}
						>
							{line}
							<ChevronRight className={cn(open && 'rotate-90')} />
						</Button>
					) : (
						// Figures of one width, so the clock does not move its own words.
						<span className={cn('tabular-nums', ended && 'text-muted-foreground')}>{line}</span>
					)}
				</>
			)}
		</div>
	);
});
