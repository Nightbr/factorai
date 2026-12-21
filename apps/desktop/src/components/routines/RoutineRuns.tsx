import { UnreadMark } from '@components/session/UnreadReply';
import { EmptyHero } from '@components/layout/EmptyHero';
import { StatusDot } from '@components/layout/StatusDot';
import type { Project, Routine, SessionSummary } from '@factorai/types';
import {
	Button,
	Select,
	SelectContent,
	SelectItem,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
} from '@factorai/ui';
import { useSessionMarks } from '@hooks/useSessionMarks';
import { formatStamp, routineSessionLabel } from '@lib/cron';
import { formatError } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { usePrefsStore } from '@store/prefsStore';
import { useTerminalStore } from '@store/terminalStore';
import { useInfiniteQuery, useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { History } from 'lucide-react';
import { useMemo } from 'react';

/** How many runs one page of the list holds. */
const RUNS_PAGE = 100;

/** `routine` filter value for the runs whose routine was deleted. Routine ids
 *  are UUIDs, so this cannot name a real one. */
const DELETED_ROUTINES = 'deleted';

const ALL = 'all';

/**
 * The Runs tab (F22, the global Routines page): every session a routine
 * started, across projects, newest first — and the live ones above them.
 *
 * **A run is a session**, so a row opens it the way the sidebar does, and what
 * it did is read there. Skipped and failed fires are not runs: nothing started,
 * and the routine's own row says so.
 */
interface RoutineRunsProps {
	projects: Project[];
	projectId: string | undefined;
	/** A routine id, or {@link DELETED_ROUTINES}. */
	routineId: string | undefined;
	onFilter: (next: { project: string | undefined; routine: string | undefined }) => void;
}

interface RunRow {
	sessionId: string;
	projectId: string;
	routineId: string | null;
	routineName: string | null;
	startedAt: number | null;
	title: string;
}

export function RoutineRuns({ projects, projectId, routineId, onFilter }: RoutineRunsProps) {
	const clock24 = usePrefsStore((s) => s.clock24);
	const marks = useSessionMarks();
	const bySession = useTerminalStore((s) => s.bySession);
	const origins = useTerminalStore((s) => s.routineBySession);

	const deleted = routineId === DELETED_ROUTINES;
	const filter = {
		projectId: projectId ?? null,
		routineId: deleted ? null : (routineId ?? null),
		deleted,
	};
	const runsQ = useInfiniteQuery({
		queryKey: queryKeys.routineRuns(filter),
		queryFn: ({ pageParam }) =>
			cmd.listRoutineRuns({
				projectId: filter.projectId,
				routineId: filter.routineId,
				deletedRoutines: filter.deleted,
				limit: RUNS_PAGE,
				offset: pageParam,
			}),
		initialPageParam: 0,
		getNextPageParam: (last, pages) =>
			last.length === RUNS_PAGE ? pages.length * RUNS_PAGE : undefined,
	});

	// The routine filter's options, from the same per-project queries the
	// Routines tab reads.
	const lists = useQueries({
		queries: projects.map((p) => ({
			queryKey: queryKeys.routines(p.id),
			queryFn: () => cmd.listRoutines(p.id),
		})),
	});
	const routines: Routine[] = useMemo(
		() =>
			lists
				.flatMap((q) => q.data ?? [])
				.filter((r) => projectId === undefined || r.projectId === projectId),
		[lists, projectId],
	);
	const projectName = useMemo(
		() => new Map(projects.map((p) => [p.id, p.displayName])),
		[projects],
	);

	const indexed = useMemo(() => runsQ.data?.pages.flat() ?? [], [runsQ.data]);

	// **Live runs the index has not seen yet** come from the store, as the
	// project view's pending rows do: a routine's session is live for a while
	// before its transcript exists, and that is the run most worth seeing. Never
	// for the deleted-routines filter — the store only knows routines that exist.
	const rows: RunRow[] = useMemo(() => {
		const known = new Set(indexed.map((s) => s.id));
		const pending: RunRow[] = Object.entries(origins)
			.filter(([sessionId]) => !known.has(sessionId) && bySession[sessionId] !== undefined)
			.map(([sessionId, o]) => ({
				sessionId,
				projectId: bySession[sessionId].projectId,
				routineId: o.routineId,
				routineName: o.routineName,
				startedAt: o.startedAt,
				title: routineSessionLabel(o, clock24),
			}))
			.filter(
				(r) =>
					!deleted &&
					(projectId === undefined || r.projectId === projectId) &&
					(routineId === undefined || r.routineId === routineId),
			);
		const fromIndex = indexed.map((s: SessionSummary) => ({
			sessionId: s.id,
			projectId: s.projectId,
			routineId: s.routineId,
			routineName: s.routineName,
			startedAt: s.routineStartedAt,
			// Untitled until Claude writes a transcript: the routine and when it
			// ran, as everywhere else — "Deleted routine" standing in for a name
			// that is gone.
			title:
				s.title ||
				(s.routineStartedAt !== null
					? routineSessionLabel(
							{ routineName: s.routineName ?? 'Deleted routine', startedAt: s.routineStartedAt },
							clock24,
						)
					: s.id),
		}));
		// Live first, then newest start — a stable sort keeps the query's order
		// among the rest.
		const live = (r: RunRow) => (bySession[r.sessionId] ? 0 : 1);
		// A project removed while this list is cached is gone from `projects`
		// before the refetch lands; its runs go with it, as the query's own join
		// would drop them.
		return [...pending, ...fromIndex]
			.filter((r) => projectName.has(r.projectId))
			.sort((a, b) => live(a) - live(b) || (b.startedAt ?? 0) - (a.startedAt ?? 0));
	}, [indexed, origins, bySession, clock24, deleted, projectId, routineId, projectName]);

	const filtered = projectId !== undefined || routineId !== undefined;

	return (
		<div className="flex min-h-full flex-col gap-3 pb-2">
			<div className="flex flex-wrap items-center gap-2">
				<Select
					value={projectId ?? ALL}
					onValueChange={(v) =>
						// A routine belongs to one project, so a project change drops a
						// routine filter that would now select nothing.
						onFilter({
							project: v === ALL ? undefined : v,
							routine: routineId === DELETED_ROUTINES ? routineId : undefined,
						})
					}
				>
					<SelectTrigger className="w-52" aria-label="Project" data-testid="runs-filter-project">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>All projects</SelectItem>
						{projects.map((p) => (
							<SelectItem key={p.id} value={p.id}>
								{p.displayName}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Select
					value={routineId ?? ALL}
					onValueChange={(v) =>
						onFilter({ project: projectId, routine: v === ALL ? undefined : v })
					}
				>
					<SelectTrigger className="w-52" aria-label="Routine" data-testid="runs-filter-routine">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>All routines</SelectItem>
						{routines.map((r) => (
							<SelectItem key={r.id} value={r.id}>
								{r.name}
							</SelectItem>
						))}
						{/* A routine filter pointing at one that no longer exists still
						    needs a label, or the trigger renders blank. */}
						{routineId !== undefined &&
							routineId !== DELETED_ROUTINES &&
							!routines.some((r) => r.id === routineId) && (
								<SelectItem value={routineId}>Unknown routine</SelectItem>
							)}
						<SelectSeparator />
						<SelectItem value={DELETED_ROUTINES}>Deleted routines</SelectItem>
					</SelectContent>
				</Select>
			</div>

			{runsQ.isLoading && <p className="text-muted-foreground text-sm">Loading runs…</p>}

			{/* A failed read is not "nothing ran": say what failed. */}
			{runsQ.isError && (
				<p className="text-destructive text-sm" data-testid="runs-error">
					Could not list runs: {formatError(runsQ.error)}
				</p>
			)}

			{!runsQ.isLoading && !runsQ.isError && rows.length === 0 && (
				<EmptyHero
					icon={<History />}
					title={filtered ? 'No runs match' : 'No runs yet'}
					description={
						filtered
							? 'No session was started by a routine under these filters.'
							: 'Each time a routine fires, the session it starts is listed here. Open one to see what it did.'
					}
				/>
			)}

			{rows.length > 0 && (
				<ul
					className="flex flex-col divide-y divide-border rounded-md border border-border bg-card"
					data-testid="routine-runs"
				>
					{rows.map((run) => (
						<li
							key={run.sessionId}
							className="flex items-center gap-3 transition-colors hover:bg-secondary"
							data-testid={`run-${run.sessionId}`}
						>
							<Link
								to="/projects/$projectId/sessions/$sessionId"
								params={{ projectId: run.projectId, sessionId: run.sessionId }}
								className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-4"
							>
								{/* The gutter is always there, so titles align whether or not
								    a run is live. */}
								<span className="flex w-2 shrink-0 justify-center">
									{marks[run.sessionId] && (
										<StatusDot
											status={marks[run.sessionId].status}
											background={marks[run.sessionId].background}
											className="size-1.5"
										/>
									)}
								</span>
								<span className="min-w-0 flex-1">
									<span className="block truncate text-sm">{run.title}</span>
									<span className="block truncate text-muted-foreground text-xs">
										{projectName.get(run.projectId) ?? run.projectId}
										{run.startedAt !== null && (
											<> · ran {formatStamp(new Date(run.startedAt), clock24)}</>
										)}
									</span>
								</span>
								<UnreadMark id={run.sessionId} />
							</Link>
							<span className="max-w-[40%] shrink-0 truncate pr-4 text-xs">
								{run.routineId && run.routineName ? (
									<Link
										to="/routines"
										search={{ tab: 'routines', routine: run.routineId }}
										className="text-muted-foreground hover:text-foreground hover:underline"
										data-testid={`run-routine-${run.sessionId}`}
									>
										{run.routineName}
									</Link>
								) : (
									<span className="text-muted-foreground/70 italic">Deleted routine</span>
								)}
							</span>
						</li>
					))}
				</ul>
			)}

			{runsQ.hasNextPage && (
				<div className="flex justify-center">
					<Button
						size="sm"
						variant="ghost"
						data-testid="runs-more"
						disabled={runsQ.isFetchingNextPage}
						onClick={() => void runsQ.fetchNextPage()}
					>
						Show more
					</Button>
				</div>
			)}
		</div>
	);
}
