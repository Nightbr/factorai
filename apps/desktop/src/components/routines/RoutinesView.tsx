import { EmptyHero } from '@components/layout/EmptyHero';
import { RoutineEditor } from '@components/routines/RoutineEditor';
import { RoutineList } from '@components/routines/RoutineList';
import type { Routine, RoutineInput } from '@factorai/types';
import { Button } from '@factorai/ui';
import { formatError } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClockFading, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';

/**
 * A project's routines (F22): the list, and the editor. The rows are
 * {@link RoutineList}, shared with the global Routines page.
 *
 * The list is the surface a schedule has to be able to explain itself from —
 * when it next runs, when it last did, and what went wrong if something did.
 * That is why `lastError` and a skipped fire get a line here rather than only a
 * toast: a toast is gone by the time you come back to the machine.
 */
interface RoutinesViewProps {
	projectId: string;
	/** False for a project whose folder is gone — `Run now` cannot spawn there,
	 *  the same rule the new-session button follows. */
	canRun: boolean;
	/** Arrived from the context menu's `New routine`, so the editor opens with
	 *  the list rather than after a second click. */
	startCreating: boolean;
	/** Clear the URL's `new` once the editor is open, so a reload or a
	 *  browser-back does not reopen an editor you cancelled. */
	onCreatingOpened: () => void;
	/** A routine to open in the editor once the list has loaded — the command
	 *  palette's way in (F32). `null` for none. */
	openRoutineId: string | null;
	/** Clear the URL's `routine` once its editor is open. */
	onRoutineOpened: () => void;
}

export function RoutinesView({
	projectId,
	canRun,
	startCreating,
	onCreatingOpened,
	openRoutineId,
	onRoutineOpened,
}: RoutinesViewProps) {
	const queryClient = useQueryClient();
	const routinesQ = useQuery({
		queryKey: queryKeys.routines(projectId),
		queryFn: () => cmd.listRoutines(projectId),
	});
	/** `null` = closed, `'new'` = creating, otherwise the routine being edited. */
	const [editing, setEditing] = useState<'new' | Routine | null>(startCreating ? 'new' : null);
	const [saveError, setSaveError] = useState<string | null>(null);
	// **In an effect as well as in the initial state**, because the menu item is
	// reachable from a project page already showing this tab — then the view does
	// not remount, the initial state never runs again, and `New routine` would
	// only clear the URL. Found by using it.
	useEffect(() => {
		if (!startCreating) return;
		setEditing('new');
		setSaveError(null);
		onCreatingOpened();
	}, [startCreating, onCreatingOpened]);

	// The palette's routine, once the list it lives in has arrived. A routine
	// deleted since the palette read it is simply not found, and the tab shows
	// the list.
	const routineToOpen = openRoutineId
		? routinesQ.data?.find((r) => r.id === openRoutineId)
		: undefined;
	useEffect(() => {
		if (!openRoutineId || !routinesQ.data) return;
		if (routineToOpen) {
			setEditing(routineToOpen);
			setSaveError(null);
		}
		onRoutineOpened();
	}, [openRoutineId, routinesQ.data, routineToOpen, onRoutineOpened]);

	const invalidate = () =>
		queryClient.invalidateQueries({ queryKey: queryKeys.routines(projectId) });

	const save = useMutation({
		mutationFn: async (input: RoutineInput) => {
			if (editing && editing !== 'new') return cmd.updateRoutine(editing.id, input);
			return cmd.createRoutine(input);
		},
		onSuccess: async () => {
			setEditing(null);
			setSaveError(null);
			await invalidate();
		},
		// The backend refuses a cron expression it cannot parse; that message is
		// the useful half of this form's validation and belongs on screen.
		onError: (e) => setSaveError(formatError(e)),
	});

	const routines = routinesQ.data ?? [];

	return (
		// `min-h-full`, not `h-full`: the hero wants the pane's height to centre
		// in, and a list longer than the pane must be allowed to exceed it — with
		// `h-full` the last rows sat under the scroller's own bottom padding
		// (2026-08-29, user report). `pb-2` keeps a little air under the final row
		// on top of the scroller's `pb-6`.
		<div className="flex min-h-full flex-col gap-4 pb-2">
			{/* The `New routine` button lives in the page header beside the project
			    name, where `New session` is — one action, one place, whichever list
			    you are on. */}
			{(routines.length > 0 || editing !== null) && (
				<p className="text-muted-foreground text-sm">
					A routine starts a session in this project on a schedule, with its prompt as the first
					message. Routines run while factorai is open.
				</p>
			)}

			{editing !== null && (
				<RoutineEditor
					projectId={projectId}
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

			{routinesQ.isLoading && <p className="text-muted-foreground text-sm">Loading routines…</p>}

			{!routinesQ.isLoading && routines.length === 0 && editing === null && (
				<EmptyHero
					icon={<ClockFading />}
					title="No routines yet"
					description="A routine starts a session in this project on a schedule, with its prompt as the first message. They run while factorai is open."
					action={
						<Button
							size="sm"
							className="gap-1.5"
							data-testid="new-routine-empty"
							onClick={() => {
								setSaveError(null);
								setEditing('new');
							}}
						>
							<Plus /> New routine
						</Button>
					}
				/>
			)}

			{routines.length > 0 && (
				<RoutineList
					routines={routines}
					canRun={canRun}
					onEdit={(routine) => {
						setSaveError(null);
						setEditing(routine);
					}}
					onChanged={invalidate}
				/>
			)}
		</div>
	);
}
