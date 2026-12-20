import { AllRoutines, canCreateRoutine } from '@components/routines/AllRoutines';
import { RoutineRuns } from '@components/routines/RoutineRuns';
import type { Project } from '@factorai/types';
import { Button } from '@factorai/ui';
import { queryKeys } from '@lib/queryKeys';
import { flattenProjects, viewRows } from '@lib/sidebarTree';
import { cmd } from '@lib/tauri';
import { useSidebarStore } from '@store/sidebarStore';
import { useQuery } from '@tanstack/react-query';
import { Link, createRoute, useNavigate } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { rootRoute } from './__root';

/** The page's two lists (F22). In the URL, as the project view's are, so a
 *  run's routine name and a routine's `View runs` can land on the right one. */
type RoutinesTab = 'routines' | 'runs';

interface RoutinesSearch {
	tab?: RoutinesTab;
	/** Open the editor on arrival, then dropped — the project view's `new`. */
	new?: true;
	/** On the Routines tab, the routine to bring into view; on Runs, the
	 *  routine filter (a routine id, or `deleted`). */
	routine?: string;
	/** On Runs, the project filter; on Routines, where a new routine starts. */
	project?: string;
}

/**
 * Every project's routines, and the sessions they started (F22, the global
 * Routines page, reached from the sidebar's `Routines` row).
 *
 * The project view keeps its own Routines tab; this page is the same list for
 * every project at once, plus the one view a single project cannot give — what
 * ran, across all of them.
 */
function RoutinesPage() {
	const { tab, new: startCreating, routine, project } = routinesRoute.useSearch();
	const navigate = useNavigate();
	const sort = useSidebarStore((s) => s.sort);
	const sidebarQ = useQuery({
		queryKey: queryKeys.sidebar(),
		queryFn: () => cmd.listSidebar(),
	});
	// **Sidebar order**, whatever the sort mode says: the page is read against
	// the column beside it.
	const projects: Project[] = useMemo(
		() => flattenProjects(viewRows(sidebarQ.data ?? [], sort)),
		[sidebarQ.data, sort],
	);
	const current: RoutinesTab = tab ?? 'routines';

	const clearNew = useCallback(
		() =>
			void navigate({
				to: '/routines',
				search: { tab: 'routines', project, routine },
				replace: true,
			}),
		[navigate, project, routine],
	);

	return (
		<main className="flex h-full flex-col">
			<header className="flex shrink-0 items-start gap-4 px-6 pt-6 pb-4">
				<div className="min-w-0 flex-1">
					<h2 className="font-semibold text-lg">Routines</h2>
					<p className="text-muted-foreground text-xs">Scheduled sessions in every project</p>
				</div>
				{/* One action in one place, as on a project page. From Runs it goes
				    to the Routines tab first, because that is where the form opens. */}
				<span title={canCreateRoutine(projects) ? undefined : 'Add a project first'}>
					<Button
						size="sm"
						className="gap-1.5"
						data-testid="new-routine"
						disabled={!canCreateRoutine(projects)}
						onClick={() =>
							void navigate({
								to: '/routines',
								search: { tab: 'routines', new: true, project },
								replace: true,
							})
						}
					>
						<Plus /> New routine
					</Button>
				</span>
			</header>

			<div
				className="flex shrink-0 items-center gap-1.5 px-6 pb-3"
				role="tablist"
				aria-label="Routines"
			>
				<RoutinesTabButton tab="routines" label="Routines" current={current} />
				<RoutinesTabButton tab="runs" label="Runs" current={current} />
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
				{current === 'routines' ? (
					<AllRoutines
						projects={projects}
						preferredProjectId={project}
						startCreating={startCreating === true}
						onCreatingOpened={clearNew}
						onViewRuns={(r) =>
							void navigate({ to: '/routines', search: { tab: 'runs', routine: r.id } })
						}
						highlightId={routine}
					/>
				) : (
					<RoutineRuns
						projects={projects}
						projectId={project}
						routineId={routine}
						onFilter={(next) =>
							void navigate({
								to: '/routines',
								search: { tab: 'runs', project: next.project, routine: next.routine },
								replace: true,
							})
						}
					/>
				)}
			</div>
		</main>
	);
}

function RoutinesTabButton({
	tab,
	label,
	current,
}: {
	tab: RoutinesTab;
	label: string;
	current: RoutinesTab;
}) {
	const active = tab === current;
	return (
		<Link
			to="/routines"
			search={{ tab }}
			role="tab"
			aria-selected={active}
			data-testid={`routines-tab-${tab}`}
			className={`rounded-md border px-2 py-0.5 font-medium text-xs transition-colors ${
				active
					? 'border-border bg-secondary text-foreground'
					: 'border-border/50 text-muted-foreground hover:bg-secondary/50 hover:text-foreground'
			}`}
		>
			{label}
		</Link>
	);
}

const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);

export const routinesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/routines',
	// Every param optional, as on every route, so route-agnostic navigation
	// (the `?file=` viewer param) can update search without knowing this one.
	validateSearch: (search: Record<string, unknown>): RoutinesSearch => ({
		tab: search.tab === 'runs' ? 'runs' : search.tab === 'routines' ? 'routines' : undefined,
		new: search.new === true || search.new === 'true' ? true : undefined,
		routine: text(search.routine),
		project: text(search.project),
	}),
	component: RoutinesPage,
});
