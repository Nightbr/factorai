import { useAttentionNavigation } from '@hooks/useAttentionNavigation';
import { type AttentionTarget, rankAttention } from '@lib/attention';
import { requestText } from '@lib/sessionIndicator';
import { UnreadMark, useUnreadSessions } from '@components/session/UnreadReply';
import {
	Command,
	CommandDialog,
	CommandFooter,
	CommandGroup,
	CommandHint,
	CommandInput,
	CommandItem,
	CommandList,
	CommandShortcut,
} from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
	ArrowLeft,
	ArrowRight,
	BellDot,
	ChevronRight,
	ClockFading,
	FolderPlus,
	type LucideIcon,
	MessageSquarePlus,
	PanelLeft,
	PanelRight,
	Power,
	Settings,
	SquareTerminal,
	SunMoon,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ProjectIcon } from '@components/layout/ProjectIcon';
import { StatusDot } from '@components/layout/StatusDot';
import { restartSession } from '@components/terminal/Terminal';
import { useSessionMarks } from '@hooks/useSessionMarks';
import { useKeymap } from '@hooks/useShortcuts';
import { useStartSession } from '@hooks/useStartSession';
import { type ShortcutAction, SHORTCUT_SPECS, displayChord } from '@lib/keymap';
import { type PaletteEntry, type PaletteGroup, rankPalette, rankProjects } from '@lib/paletteRank';
import { isMacOS } from '@lib/platform';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useActionRunnerStore } from '@store/actionRunnerStore';
import { usePaletteStore } from '@store/paletteStore';
import { useTerminalStore } from '@store/terminalStore';

/** How long typing must pause before the full-text index is asked. The title
 *  match runs on every keystroke; this is the slower half. */
const CONTENT_DEBOUNCE_MS = 200;

/** An action row's glyph. Keyed by action rather than kept in the registry,
 *  which is `lib/` and draws nothing. */
const ACTION_ICONS: Partial<Record<ShortcutAction, LucideIcon>> = {
	newSession: MessageSquarePlus,
	newSessionIn: MessageSquarePlus,
	nextAttention: BellDot,
	toggleFilePanel: PanelRight,
	toggleSidebar: PanelLeft,
	nextTab: ArrowRight,
	previousTab: ArrowLeft,
	openTerminal: SquareTerminal,
	addProject: FolderPlus,
	goToRoutines: ClockFading,
	switchTheme: SunMoon,
	openSettings: Settings,
	quit: Power,
};

/**
 * The command palette on `Mod+K` (F32, ADR-0081): sessions, projects and
 * routines. A session is found by its title or by what was said in it.
 *
 * Mounted once, in the shell. Its body mounts only while it is open, so the
 * workspace-wide read happens when somebody asks for it and is fresh each time.
 */
export function CommandPalette() {
	const open = usePaletteStore((s) => s.open);
	const setOpen = usePaletteStore((s) => s.setOpen);
	// Set when a row ran: it moved focus somewhere on purpose — a session's
	// terminal, a project page — and it must not be handed back to whatever
	// had it before. Escape leaves it unset, so focus goes back there, the
	// terminal included.
	const ran = useRef(false);
	// An action chosen in the palette, run once focus is back where it was:
	// it does what its chord does, and the chord is pressed from there
	// (ADR-0087).
	const pending = useRef<(() => void) | null>(null);
	const step = usePaletteStore((s) => s.step);

	return (
		<CommandDialog
			open={open}
			onOpenChange={(next) => {
				if (next) ran.current = false;
				setOpen(next);
			}}
			title="Search"
			onCloseAutoFocus={(event) => {
				// Always ours: Radix would focus a trigger this dialog does not
				// have, which leaves focus on `<body>`.
				event.preventDefault();
				const back = usePaletteStore.getState().returnFocus;
				if (!ran.current && back?.isConnected) back.focus();
				ran.current = false;
				const run = pending.current;
				pending.current = null;
				run?.();
			}}
		>
			{step === 'newSessionIn' ? (
				<ProjectStep
					onRan={() => {
						ran.current = true;
						setOpen(false);
					}}
				/>
			) : (
				<PaletteBody
					onRan={() => {
						ran.current = true;
						setOpen(false);
					}}
					onAction={(run) => {
						pending.current = run;
						setOpen(false);
					}}
				/>
			)}
		</CommandDialog>
	);
}

function PaletteBody({
	onRan,
	onAction,
}: {
	onRan: () => void;
	onAction: (run: () => void) => void;
}) {
	const navigate = useNavigate();
	const setStep = usePaletteStore((s) => s.setStep);
	const runners = useActionRunnerStore((s) => s.runners);
	const keymap = useKeymap();
	const mac = isMacOS();
	// The registry's palette actions that have an owner on screen right now
	// (ADR-0087): one with nowhere to run is not offered.
	const actions = useMemo(
		() =>
			SHORTCUT_SPECS.flatMap((spec) =>
				spec.palette === true && runners[spec.action]
					? [{ id: spec.action, label: spec.label, onEmpty: spec.paletteOnEmpty === true }]
					: [],
			),
		[runners],
	);
	const [query, setQuery] = useState('');
	const itemsQ = useQuery({
		queryKey: queryKeys.paletteItems(),
		queryFn: () => cmd.listPaletteItems(),
		staleTime: 0,
	});
	const projectsQ = useQuery({
		queryKey: queryKeys.projects(),
		queryFn: () => cmd.listProjects(),
	});
	const marks = useSessionMarks();
	const navigation = useAttentionNavigation();
	const unread = useUnreadSessions();
	const bySession = useTerminalStore((s) => s.bySession);
	const failures = useTerminalStore((s) => s.failures);
	const routineOrigins = useTerminalStore((s) => s.routineBySession);

	// What was said, through the same full-text index the search page reads
	// (F4). Its hits are sessions in the Sessions group, not a separate kind
	// of result: there is one thing to find, a session (ADR-0081).
	const trimmed = query.trim();
	const [settled, setSettled] = useState('');
	useEffect(() => {
		const t = setTimeout(() => setSettled(trimmed), CONTENT_DEBOUNCE_MS);
		return () => clearTimeout(t);
	}, [trimmed]);
	const contentQ = useQuery({
		queryKey: queryKeys.search(settled, null),
		queryFn: () => cmd.searchSessions(settled),
		enabled: settled !== '',
	});

	const result = useMemo(() => {
		const attention = trimmed
			? []
			: rankAttention({ bySession, failures }, [...unread.values()], projectsQ.data ?? []);
		return rankPalette({
			query,
			sessions: itemsQ.data?.sessions ?? [],
			projects: projectsQ.data ?? [],
			routines: itemsQ.data?.routines ?? [],
			attention,
			routineOrigins,
			// Only once they answer the query on screen: hits for the previous
			// words would rank against the new ones.
			contentHits: settled === trimmed && settled !== '' ? (contentQ.data ?? []) : [],
			actions,
		});
	}, [
		actions,
		query,
		trimmed,
		settled,
		itemsQ.data,
		projectsQ.data,
		contentQ.data,
		bySession,
		failures,
		routineOrigins,
		unread,
	]);

	// Said only once the content search has answered, so a query that matches
	// nothing by title does not flash "no match" before its content hits land.
	const nothing =
		result.sessions.length === 0 &&
		result.projects.length === 0 &&
		result.routines.length === 0 &&
		result.actions.length === 0 &&
		settled === trimmed &&
		!contentQ.isFetching;

	// cmdk's selection is controlled, so a new query starts on its best row
	// rather than wherever the highlight was in the last list.
	const firstOf: Record<PaletteGroup, string | undefined> = {
		sessions: result.sessions[0] && `session:${result.sessions[0].id}`,
		projects: result.projects[0] && `project:${result.projects[0].id}`,
		routines: result.routines[0] && `routine:${result.routines[0].id}`,
		actions: result.actions[0] && `action:${result.actions[0].id}`,
	};
	const firstValue = result.order.map((g) => firstOf[g]).find(Boolean) ?? '';
	const [selected, setSelected] = useState(firstValue);
	const [selectedFor, setSelectedFor] = useState(firstValue);
	if (selectedFor !== firstValue) {
		setSelectedFor(firstValue);
		setSelected(firstValue);
	}

	const openSession = (entry: PaletteEntry) => {
		if (entry.target) {
			onRan();
			navigation.select(entry.target, entry.label);
			return;
		}
		// **A stopped tab is a restart** (F16), as next / previous tab do: a
		// navigate alone lands on the pooled xterm's dead pane. A session with
		// no tab needs none — the session route starts it, as a sidebar click
		// does.
		const { tabs, bySession } = useTerminalStore.getState();
		if (tabs.some((t) => t.sessionId === entry.id) && !bySession[entry.id]) {
			restartSession(entry.id);
		}
		onRan();
		void navigate({
			to: '/projects/$projectId/sessions/$sessionId',
			params: { projectId: entry.projectId, sessionId: entry.id },
		});
	};

	const groups: Record<PaletteGroup, ReactNode> = {
		sessions: result.sessions.length > 0 && (
			<CommandGroup
				key="sessions"
				heading={trimmed || result.sessions[0]?.target ? 'Sessions' : 'Recent sessions'}
			>
				{result.sessions.map((entry) => (
					<CommandItem
						key={entry.id}
						value={`session:${entry.id}`}
						onSelect={() => openSession(entry)}
						data-testid={`palette-session-${entry.id}`}
					>
						<ProjectIcon name={entry.detail} size={16} />
						<span className="min-w-0 flex-1">
							<span className="block truncate">{entry.label}</span>
							{/* Found by what was said rather than by its title:
									    the excerpt is why it is here. */}
							{entry.snippet && (
								<span
									className="block truncate text-muted-foreground text-xs"
									data-testid={`palette-snippet-${entry.id}`}
								>
									{entry.snippet}
								</span>
							)}
						</span>
						<CommandShortcut className="max-w-[40%] truncate">{entry.detail}</CommandShortcut>
						{entry.target && <Reason reason={entry.target.reason} />}
						<UnreadMark id={entry.id} />
						<SessionMarkDot mark={marks[entry.id]} />
					</CommandItem>
				))}
			</CommandGroup>
		),
		projects: result.projects.length > 0 && (
			<CommandGroup key="projects" heading="Projects">
				{result.projects.map((entry) => (
					<CommandItem
						key={entry.id}
						value={`project:${entry.id}`}
						onSelect={() => {
							onRan();
							void navigate({ to: '/projects/$id', params: { id: entry.id } });
						}}
						data-testid={`palette-project-${entry.id}`}
					>
						<ProjectIcon name={entry.label} size={16} />
						<span className="min-w-0 flex-1 truncate">{entry.label}</span>
					</CommandItem>
				))}
			</CommandGroup>
		),
		routines: result.routines.length > 0 && (
			<CommandGroup key="routines" heading="Routines">
				{result.routines.map((entry) => (
					<CommandItem
						key={entry.id}
						value={`routine:${entry.id}`}
						onSelect={() => {
							onRan();
							void navigate({
								to: '/projects/$id',
								params: { id: entry.projectId },
								search: { tab: 'routines', routine: entry.id },
							});
						}}
						data-testid={`palette-routine-${entry.id}`}
					>
						<ClockFading aria-hidden className="size-4 shrink-0 text-muted-foreground" />
						<span className="min-w-0 flex-1 truncate">{entry.label}</span>
						<CommandShortcut className="max-w-[40%] truncate">
							{entry.enabled ? entry.detail : `${entry.detail} · off`}
						</CommandShortcut>
					</CommandItem>
				))}
			</CommandGroup>
		),
		actions: result.actions.length > 0 && (
			<CommandGroup key="actions" heading="Actions">
				{result.actions.map((action) => {
					const id = action.id as ShortcutAction;
					const Icon = ACTION_ICONS[id] ?? Settings;
					const spec = SHORTCUT_SPECS.find((s) => s.action === id);
					// The chord in force, as settings shows it. None on macOS
					// for Quit: the menu owns Cmd+Q there.
					const hotkey = spec?.linuxOnly === true && mac ? null : keymap[id];
					return (
						<CommandItem
							key={id}
							value={`action:${id}`}
							onSelect={() => {
								// A second step, not a run: the palette stays.
								if (id === 'newSessionIn') {
									setStep('newSessionIn');
									return;
								}
								const run = useActionRunnerStore.getState().runners[id];
								if (run) onAction(run);
							}}
							data-testid={`palette-action-${id}`}
						>
							<Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
							<span className="min-w-0 flex-1 truncate">{action.label}</span>
							{hotkey && (
								<CommandShortcut>{displayChord(id, hotkey, mac ? 'mac' : 'linux')}</CommandShortcut>
							)}
							{id === 'newSessionIn' && (
								<ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
							)}
						</CommandItem>
					);
				})}
			</CommandGroup>
		),
	};

	return (
		<Command label="Sessions, projects and routines" value={selected} onValueChange={setSelected}>
			<CommandInput
				value={query}
				onValueChange={setQuery}
				placeholder="Search sessions, projects, routines, actions…"
				data-testid="palette-input"
				// For the way back from the project step; on opening, Radix
				// focuses it anyway.
				autoFocus
			/>
			<CommandList data-testid="palette-list">
				{nothing && trimmed && (
					<p className="px-2 py-3 text-muted-foreground text-sm" data-testid="palette-empty">
						No session, project, routine or action matches.
					</p>
				)}
				{/* **The group holding the best match leads** (ADR-0087); with an
				    empty field, the fixed order with actions last. */}
				{result.order.map((group) => groups[group])}
			</CommandList>
			<CommandFooter data-testid="palette-footer">
				<CommandHint keys="↑↓">Navigate</CommandHint>
				<CommandHint keys="↵">Open</CommandHint>
				<CommandHint keys="Esc">Close</CommandHint>
			</CommandFooter>
		</Command>
	);
}

/**
 * The second step of "New session in…" (F32): pick the project. Backspace on
 * the empty field goes back to the search; Escape closes, as everywhere.
 */
function ProjectStep({ onRan }: { onRan: () => void }) {
	const [query, setQuery] = useState('');
	const setStep = usePaletteStore((s) => s.setStep);
	const startSession = useStartSession();
	const projectsQ = useQuery({
		queryKey: queryKeys.projects(),
		queryFn: () => cmd.listProjects(),
	});
	const projects = useMemo(
		() => rankProjects(query, projectsQ.data ?? []),
		[query, projectsQ.data],
	);
	const firstValue = projects[0] ? `project:${projects[0].id}` : '';
	const [selected, setSelected] = useState(firstValue);
	const [selectedFor, setSelectedFor] = useState(firstValue);
	if (selectedFor !== firstValue) {
		setSelectedFor(firstValue);
		setSelected(firstValue);
	}

	return (
		<Command label="New session in a project" value={selected} onValueChange={setSelected}>
			<CommandInput
				value={query}
				onValueChange={setQuery}
				placeholder="New session in…"
				data-testid="palette-input"
				// A new field, in a dialog that is already open: Radix focused
				// the first one only, on opening.
				autoFocus
				onKeyDown={(event) => {
					if (event.key === 'Backspace' && query === '') {
						event.preventDefault();
						setStep('root');
					}
				}}
			/>
			<CommandList data-testid="palette-list">
				{projects.length === 0 && projectsQ.data && (
					<p className="px-2 py-3 text-muted-foreground text-sm" data-testid="palette-empty">
						No project matches.
					</p>
				)}
				{projects.length > 0 && (
					<CommandGroup heading="New session in">
						{projects.map((entry) => (
							<CommandItem
								key={entry.id}
								value={`project:${entry.id}`}
								onSelect={() => {
									onRan();
									void startSession(entry.id);
								}}
								data-testid={`palette-new-session-${entry.id}`}
							>
								<ProjectIcon name={entry.label} size={16} />
								<span className="min-w-0 flex-1 truncate">{entry.label}</span>
							</CommandItem>
						))}
					</CommandGroup>
				)}
			</CommandList>
			<CommandFooter data-testid="palette-footer">
				<CommandHint keys="↑↓">Navigate</CommandHint>
				<CommandHint keys="↵">Start</CommandHint>
				<CommandHint keys="⌫">Back</CommandHint>
				<CommandHint keys="Esc">Close</CommandHint>
			</CommandFooter>
		</Command>
	);
}

function SessionMarkDot({
	mark,
}: {
	mark: ReturnType<typeof useSessionMarks>[string] | undefined;
}) {
	if (!mark) return null;
	return <StatusDot status={mark.status} background={mark.background} className="size-1.5" />;
}

function Reason({ reason }: { reason: AttentionTarget['reason'] }) {
	const labels = { ...requestText, error: 'Failed', unread: 'Unread reply', ready: 'Ready' };
	const color =
		reason === 'error'
			? 'text-destructive'
			: reason === 'unread' || reason === 'ready'
				? 'text-muted-foreground'
				: 'text-status-waiting';
	return <span className={`shrink-0 text-xs ${color}`}>{labels[reason]}</span>;
}
