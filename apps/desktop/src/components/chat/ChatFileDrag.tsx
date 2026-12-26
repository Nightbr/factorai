import {
	DndContext,
	DragOverlay,
	pointerWithin,
	PointerSensor,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
} from '@dnd-kit/core';
import { snapCenterToCursor } from '@dnd-kit/modifiers';
import { ContextMenuTrigger } from '@factorai/ui';
import { Paperclip } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { toastFailure } from '@lib/errorToast';
import { reasonOf } from '@lib/errors';
import { basename } from '@lib/paths';
import { events } from '@lib/tauri';
import { useChatStore } from '@store/chatStore';
import { usePanelStore } from '@store/panelStore';
import { stagePickedFiles } from './AttachedFiles';

function pathsFor(path: string) {
	const selected = usePanelStore.getState().selectedPaths;
	return selected.has(path) ? [...selected] : [path];
}

function stage(sessionId: string, paths: string[]) {
	try {
		useChatStore.getState().attach(
			sessionId,
			paths.map((path) => ({ path })),
		);
	} catch (error) {
		toastFailure('Could not attach to chat', error);
	}
}

// One context across the shell row, with the tab and sidebar gestures in
// their own nested contexts. Snapshot the selection and destination at lift.
export function ChatFileDragProvider({ children }: { children: ReactNode }) {
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
	const [drag, setDrag] = useState<{ sessionId: string; paths: string[] } | null>(null);
	return (
		<DndContext
			sensors={sensors}
			autoScroll={false}
			collisionDetection={pointerWithin}
			onDragStart={({ active }) => {
				const sessionId: unknown = active.data.current?.sessionId;
				if (typeof sessionId === 'string')
					setDrag({ sessionId, paths: pathsFor(String(active.id)) });
			}}
			onDragCancel={() => setDrag(null)}
			onDragEnd={({ over }) => {
				if (drag && over && over.id === drag.sessionId) stage(drag.sessionId, drag.paths);
				setDrag(null);
			}}
		>
			{children}
			<DragOverlay dropAnimation={null} modifiers={[snapCenterToCursor]}>
				{drag && (
					<span className="pointer-events-none inline-flex max-w-40 items-center gap-2 rounded border border-border bg-card px-2 py-1 text-sm shadow-md">
						<Paperclip className="size-3.5 shrink-0" />
						<span className="truncate">
							{drag.paths.length === 1 ? basename(drag.paths[0]) : `${drag.paths.length} items`}
						</span>
					</span>
				)}
			</DragOverlay>
		</DndContext>
	);
}

interface TriggerProps {
	sessionId: string | null;
	path: string;
	children: ReactNode;
}

// Register draggable rows only while there is somewhere to drop (PERF-10).
export function ChatTreeTrigger({ children, sessionId, path }: TriggerProps) {
	return sessionId ? (
		<DraggableTrigger path={path} sessionId={sessionId}>
			{children}
		</DraggableTrigger>
	) : (
		<ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
	);
}

function DraggableTrigger({ children, sessionId, path }: TriggerProps & { sessionId: string }) {
	const { listeners, setNodeRef, isDragging } = useDraggable({ id: path, data: { sessionId } });
	return (
		<ContextMenuTrigger
			asChild
			ref={setNodeRef}
			{...listeners}
			style={{ opacity: isDragging ? 0.45 : undefined }}
			aria-keyshortcuts="Alt+Enter"
			onKeyDown={(e) => {
				if (e.key === 'Enter' && e.altKey) {
					e.preventDefault();
					if (!e.repeat) stage(sessionId, pathsFor(path));
				}
			}}
		>
			{children}
		</ContextMenuTrigger>
	);
}

export function useFileDrop(sessionId: string, root: string | null, pending?: boolean) {
	const { node, setNodeRef, isOver } = useDroppable({ id: sessionId, disabled: !!pending });
	const [native, setNative] = useState(false);
	useEffect(() => {
		if (!root || pending) return;
		let cancelled = false;
		const listener = events
			.onFileDrag((event) => {
				if (cancelled) return;
				if (event.type === 'leave') {
					setNative(false);
					return;
				}
				// Tauri reports physical webview pixels. Hit-test in CSS pixels
				// so an open dialog over the composer also blocks a drop (F3).
				const { x, y } = event.position;
				const target = document.elementFromPoint(
					x / window.devicePixelRatio,
					y / window.devicePixelRatio,
				);
				const inside = Boolean(target && node.current?.contains(target));
				setNative(inside && event.type !== 'drop');
				if (inside && event.type === 'drop') {
					try {
						stagePickedFiles(sessionId, root, event.paths);
					} catch (error) {
						useChatStore.getState().edit(sessionId, { error: reasonOf(error) });
					}
				}
			})
			.catch((error: unknown) => {
				if (!cancelled) toastFailure('Could not enable file drops', error);
			});
		return () => {
			cancelled = true;
			void listener.then((stop) => stop?.());
		};
	}, [node, sessionId, root, pending]);
	return { setNodeRef, highlighted: isOver || native };
}
