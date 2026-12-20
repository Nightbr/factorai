import { AgentTouched } from '@components/routines/AgentTouched';
import type { Routine } from '@factorai/types';
import { Button, cn, IconButton, Switch } from '@factorai/ui';
import { describeSchedule, formatFireTime } from '@lib/cron';
import { formatRelative } from '@lib/format';
import { cmd } from '@lib/tauri';
import { usePrefsStore } from '@store/prefsStore';
import { Link } from '@tanstack/react-router';
import { History, Pencil, Play, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

/**
 * One project's routines as rows (F22): what each runs, when it next will, what
 * happened last time, and the controls.
 *
 * Shared by a project's Routines tab and the global Routines page, so the two
 * cannot drift on what a routine row says or does. The editor and the empty
 * state belong to whichever page holds the list.
 */
interface RoutineListProps {
	routines: Routine[];
	/** False for a project whose folder is gone — `Run now` cannot spawn there,
	 *  the same rule the new-session button follows. */
	canRun: boolean;
	onEdit: (routine: Routine) => void;
	onChanged: () => Promise<unknown>;
	/** The global page's `View runs`: its Runs tab, filtered to this routine.
	 *  Absent on a project's own tab, which has no Runs tab. */
	onViewRuns?: (routine: Routine) => void;
	/** A routine to bring into view and mark, arriving from a run's routine
	 *  name on the Runs tab. */
	highlightId?: string;
}

export function RoutineList({
	routines,
	canRun,
	onEdit,
	onChanged,
	onViewRuns,
	highlightId,
}: RoutineListProps) {
	const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
	/** What the last `Run now` on a row did, when it did not start anything.
	 *  Kept per row rather than as one banner: the answer is about that routine,
	 *  and it belongs where the button is. */
	const [runNote, setRunNote] = useState<Record<string, string>>({});

	return (
		<ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-card">
			{routines.map((routine) => (
				<RoutineRow
					key={routine.id}
					routine={routine}
					canRun={canRun}
					highlighted={routine.id === highlightId}
					confirmingDelete={confirmingDelete === routine.id}
					runNote={runNote[routine.id]}
					onRunNote={(note) =>
						setRunNote((prev) => {
							const next = { ...prev };
							if (note) next[routine.id] = note;
							else delete next[routine.id];
							return next;
						})
					}
					onEdit={() => onEdit(routine)}
					onViewRuns={onViewRuns ? () => onViewRuns(routine) : undefined}
					onConfirmDelete={() => setConfirmingDelete(routine.id)}
					onCancelDelete={() => setConfirmingDelete(null)}
					onChanged={onChanged}
				/>
			))}
		</ul>
	);
}

interface RoutineRowProps {
	routine: Routine;
	canRun: boolean;
	highlighted: boolean;
	confirmingDelete: boolean;
	/** Why the last `Run now` started nothing, if it started nothing. */
	runNote: string | undefined;
	onRunNote: (note: string | null) => void;
	onEdit: () => void;
	onViewRuns: (() => void) | undefined;
	onConfirmDelete: () => void;
	onCancelDelete: () => void;
	onChanged: () => Promise<unknown>;
}

function RoutineRow({
	routine,
	canRun,
	highlighted,
	confirmingDelete,
	runNote,
	onRunNote,
	onEdit,
	onViewRuns,
	onConfirmDelete,
	onCancelDelete,
	onChanged,
}: RoutineRowProps) {
	const clock24 = usePrefsStore((s) => s.clock24);
	const ref = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (highlighted) ref.current?.scrollIntoView({ block: 'nearest' });
	}, [highlighted]);
	return (
		<li
			ref={ref}
			className={cn('flex items-center gap-3 px-4 py-3', highlighted && 'bg-secondary/60')}
			data-testid={`routine-${routine.id}`}
			data-highlighted={highlighted || undefined}
		>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="truncate font-medium">{routine.name}</span>
					{/* An agent can write a schedule now (ADR-0028), so the row has to be
					    able to say one did — beside the name, where "what is this" is
					    already being answered. */}
					<AgentTouched
						createdBySessionId={routine.createdBySessionId}
						lastModifiedBySessionId={routine.lastModifiedBySessionId}
						changedAt={routine.createdAt}
						clock24={clock24}
					/>
					{!routine.enabled && (
						<span className="shrink-0 text-muted-foreground text-xs">disabled</span>
					)}
				</div>
				<div className="text-muted-foreground text-xs">
					{describeSchedule(routine.cron, clock24)}
					{routine.enabled && routine.nextRunAt !== null && (
						<> · next {formatFireTime(new Date(routine.nextRunAt), new Date(), clock24)}</>
					)}
				</div>
				{runNote ? (
					<div
						className="text-muted-foreground text-xs"
						data-testid={`routine-run-note-${routine.id}`}
					>
						Did not run — {runNote}
					</div>
				) : (
					<RunState routine={routine} />
				)}
			</div>

			{confirmingDelete ? (
				// Deleting is irreversible, so it asks — and says the thing that is
				// least obvious about it: a session it already started keeps running.
				<div className="flex shrink-0 items-center gap-2">
					<span className="text-muted-foreground text-xs">
						Delete this routine? A session it started keeps running.
					</span>
					<Button size="sm" variant="ghost" onClick={onCancelDelete}>
						Cancel
					</Button>
					<Button
						size="sm"
						variant="destructive"
						data-testid={`routine-delete-confirm-${routine.id}`}
						onClick={async () => {
							await cmd.deleteRoutine(routine.id);
							onCancelDelete();
							await onChanged();
						}}
					>
						Delete
					</Button>
				</div>
			) : (
				<div className="flex shrink-0 items-center gap-1">
					{/* `inline-flex`, not a bare span: an inline wrapper sits on the text
					    baseline, which put `Run now` a pixel or two below the three
					    icons beside it (2026-08-29, user report). The wrapper exists
					    at all because a disabled button swallows the tooltip. */}
					<span
						className="inline-flex"
						title={canRun ? 'Run now' : 'No project folder on disk — cannot start a session here'}
					>
						<IconButton
							size="md"
							aria-label={`Run ${routine.name} now`}
							disabled={!canRun}
							data-testid={`routine-run-${routine.id}`}
							onClick={async () => {
								// **Always says what happened.** A run that the overlap
								// skip or the cap declined used to return null and show
								// nothing at all, which reads as a broken button.
								const result = await cmd.runRoutineNow(routine.id);
								onRunNote(result.outcome === 'started' ? null : result.message);
								await onChanged();
							}}
						>
							<Play />
						</IconButton>
					</span>
					{onViewRuns && (
						<IconButton
							size="md"
							aria-label={`View runs of ${routine.name}`}
							title="View runs"
							data-testid={`routine-view-runs-${routine.id}`}
							onClick={onViewRuns}
						>
							<History />
						</IconButton>
					)}
					<IconButton size="md" aria-label={`Edit ${routine.name}`} onClick={onEdit}>
						<Pencil />
					</IconButton>
					<IconButton
						size="md"
						aria-label={`Delete ${routine.name}`}
						data-testid={`routine-delete-${routine.id}`}
						onClick={onConfirmDelete}
					>
						<Trash2 />
					</IconButton>
					{/* Stops future fires and nothing else — it never kills a session
					    that is already running, because that is not what a switch
					    means. Set apart from the icons by more than their own gap:
					    it is a different kind of control, and the one beside it is
					    Delete. */}
					<Switch
						className="ml-2"
						aria-label={`${routine.enabled ? 'Disable' : 'Enable'} ${routine.name}`}
						data-testid={`routine-toggle-${routine.id}`}
						checked={routine.enabled}
						onCheckedChange={async (enabled) => {
							await cmd.setRoutineEnabled(routine.id, enabled);
							await onChanged();
						}}
					/>
				</div>
			)}
		</li>
	);
}

/** The third line of a row: what happened last time, and only when something
 *  did. A routine that has never run says nothing rather than "never run". */
function RunState({ routine }: { routine: Routine }) {
	if (routine.lastError) {
		return (
			<div className="text-destructive text-xs" data-testid={`routine-error-${routine.id}`}>
				Last run failed: {routine.lastError}
			</div>
		);
	}
	const skippedLast =
		routine.lastSkippedAt !== null &&
		(routine.lastRunAt === null || routine.lastSkippedAt > routine.lastRunAt);
	if (skippedLast && routine.lastSkippedAt !== null) {
		return (
			<div className="text-muted-foreground text-xs">
				Skipped {formatRelative(routine.lastSkippedAt)} — the previous session was still running
			</div>
		);
	}
	if (routine.lastRunAt !== null) {
		const when = formatRelative(routine.lastRunAt);
		// **The last run opens its session** (F22, the global page). The answer
		// to "what did it do last night" is one click from the line that says
		// it ran.
		return routine.lastSessionId ? (
			<div className="text-muted-foreground text-xs">
				Last run{' '}
				<Link
					to="/projects/$projectId/sessions/$sessionId"
					params={{ projectId: routine.projectId, sessionId: routine.lastSessionId }}
					className="underline decoration-dotted underline-offset-2 hover:text-foreground"
					data-testid={`routine-last-run-${routine.id}`}
				>
					{when}
				</Link>
			</div>
		) : (
			<div className="text-muted-foreground text-xs">Last run {when}</div>
		);
	}
	return null;
}
