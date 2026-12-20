import { EmptyHero } from '@components/layout/EmptyHero';
import { RoutineEditor } from '@components/routines/RoutineEditor';
import { RoutineList } from '@components/routines/RoutineList';
import type { Project, Routine, RoutineInput } from '@factorai/types';
import { Button } from '@factorai/ui';
import { formatError } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { ClockFading, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';

/**
 * Every project's routines on one page (F22, the global Routines page): one
 * section per project that has any, in sidebar order, each the same
 * {@link RoutineList} a project's own tab draws.
 *
 * **One editor for the page**, above the sections, with a Project select. A
 * routine is edited where it was written — the same inline form — but the page
 * has one place a form opens, so a second `New routine` does not leave a
 * half-written one behind in another section.
 */
interface AllRoutinesProps {
	/** Every project, in sidebar order. */
	projects: Project[];
	/** The project a new routine starts in, when the page was opened for one. */
	preferredProjectId: string | undefined;
	startCreating: boolean;
	onCreatingOpened: () => void;
	onViewRuns: (routine: Routine) => void;
	highlightId: string | undefined;
}

export function AllRoutines({
	projects,
	preferredProjectId,
	startCreating,
	onCreatingOpened,
	onViewRuns,
	highlightId,
}: AllRoutinesProps) {
	const queryClient = useQueryClient();
	// Per project, under the key a project's own tab reads, so a write on either
	// page — or over the IDE bridge, through `routines:changed` — refreshes both.
	const lists = useQueries({
		queries: projects.map((p) => ({
			queryKey: queryKeys.routines(p.id),
			queryFn: () => cmd.listRoutines(p.id),
		})),
	});
	const loading = lists.some((q) => q.isLoading);
	const failed = lists.find((q) => q.isError)?.error;
	const sections = projects
		.map((project, i) => ({ project, routines: lists[i]?.data ?? [] }))
		.filter((s) => s.routines.length > 0);

	// A routine needs a folder to run in; a project whose folder is gone can
	// keep the routines it has, but is not offered for a new one.
	const choices = projects
		.filter((p) => !p.missing)
		.map((p) => ({ id: p.id, name: p.displayName }));
	// Editing locks the select on the routine's own project, which may be one
	// whose folder is gone — so the locked select is drawn from every project.
	const allChoices = projects.map((p) => ({ id: p.id, name: p.displayName }));
	const defaultProjectId =
		choices.find((c) => c.id === preferredProjectId)?.id ?? choices[0]?.id ?? null;

	/** `null` = closed, `'new'` = creating, otherwise the routine being edited. */
	const [editing, setEditing] = useState<'new' | Routine | null>(
		startCreating && defaultProjectId ? 'new' : null,
	);
	const [saveError, setSaveError] = useState<string | null>(null);
	// In an effect as well as the initial state, for `RoutinesView`'s reason:
	// `New routine` is reachable while this page is already showing.
	useEffect(() => {
		if (!startCreating) return;
		if (defaultProjectId) {
			setEditing('new');
			setSaveError(null);
		}
		onCreatingOpened();
	}, [startCreating, defaultProjectId, onCreatingOpened]);

	const save = useMutation({
		mutationFn: async (input: RoutineInput) => {
			if (editing && editing !== 'new') return cmd.updateRoutine(editing.id, input);
			return cmd.createRoutine(input);
		},
		onSuccess: async (_, input) => {
			setEditing(null);
			setSaveError(null);
			await queryClient.invalidateQueries({ queryKey: queryKeys.routines(input.projectId) });
		},
		onError: (e) => setSaveError(formatError(e)),
	});

	const openNew = () => {
		setSaveError(null);
		setEditing('new');
	};

	return (
		<div className="flex min-h-full flex-col gap-4 pb-2">
			{(sections.length > 0 || editing !== null) && (
				<p className="text-muted-foreground text-sm">
					A routine starts a session in its project on a schedule, with its prompt as the first
					message. Routines run while factorai is open.
				</p>
			)}

			{editing !== null && (editing !== 'new' || defaultProjectId) && (
				<RoutineEditor
					// Remounted per target so a form opened for one routine never
					// carries its fields into the next.
					key={editing === 'new' ? 'new' : editing.id}
					projectId={editing === 'new' ? (defaultProjectId ?? '') : editing.projectId}
					projectChoices={editing === 'new' ? choices : allChoices}
					routine={editing === 'new' ? null : editing}
					error={saveError}
					onCancel={() => {
						setEditing(null);
						setSaveError(null);
					}}
					onSave={async (input) => {
						await save.mutateAsync(input).catch(() => {});
					}}
				/>
			)}

			{loading && sections.length === 0 && (
				<p className="text-muted-foreground text-sm">Loading routines…</p>
			)}

			{failed && (
				<p className="text-destructive text-sm" data-testid="routines-error">
					Could not list every project's routines: {formatError(failed)}
				</p>
			)}

			{!loading && !failed && sections.length === 0 && editing === null && (
				<EmptyHero
					icon={<ClockFading />}
					title="No routines yet"
					description={
						choices.length > 0
							? 'A routine starts a session in one of your projects on a schedule, with its prompt as the first message. They run while factorai is open.'
							: 'A routine starts a session in a project on a schedule. Add a project first, then give it a routine.'
					}
					action={
						choices.length > 0 ? (
							<Button
								size="sm"
								className="gap-1.5"
								data-testid="new-routine-empty"
								onClick={openNew}
							>
								<Plus /> New routine
							</Button>
						) : undefined
					}
				/>
			)}

			{sections.map(({ project, routines }) => (
				<section
					key={project.id}
					className="flex flex-col gap-2"
					data-testid={`routines-section-${project.id}`}
				>
					<h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
						{project.displayName}
						{project.missing && (
							<span className="ml-2 font-normal normal-case tracking-normal text-destructive">
								folder not found
							</span>
						)}
					</h3>
					<RoutineList
						routines={routines}
						canRun={!project.missing}
						onEdit={(routine) => {
							setSaveError(null);
							setEditing(routine);
						}}
						onChanged={() =>
							queryClient.invalidateQueries({ queryKey: queryKeys.routines(project.id) })
						}
						onViewRuns={onViewRuns}
						highlightId={highlightId}
					/>
				</section>
			))}
		</div>
	);
}

/** Whether the page can offer `New routine` at all: a routine needs a project
 *  whose folder is on disk. */
export function canCreateRoutine(projects: Project[]): boolean {
	return projects.some((p) => !p.missing);
}
