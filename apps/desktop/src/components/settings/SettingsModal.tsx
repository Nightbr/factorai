import {
	Button,
	Dialog,
	DialogContent,
	DialogTitle,
	IconButton,
	Input,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	SettingRow,
	Switch,
} from '@factorai/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { SurfaceBoundary } from '@components/layout/SurfaceBoundary';
import { AboutSection } from '@components/settings/AboutSection';
import {
	AgentsSection,
	BINARY_KEY,
	type BinaryProbe,
	SETTING_KEY,
} from '@components/settings/AgentsSection';
import { DictationSection } from '@components/settings/DictationSection';
import { KeyboardSection } from '@components/settings/KeyboardSection';
import { NotificationsSection } from '@components/settings/NotificationsSection';
import { type ForgeCliId, IntegrationsSection } from '@components/settings/IntegrationsSection';
import { ProfilesSection } from '@components/settings/ProfilesSection';
import { CHAT_WIDTHS, chatWidthOf } from '@lib/chatWidth';
import { formatError } from '@lib/errors';
import type { ShortcutAction } from '@lib/keymap';
import { queryKeys } from '@lib/queryKeys';
import {
	binaryOverride,
	channelOf,
	channelSetting,
	dirtySections,
	openTabOf,
	openTabSetting,
	prefsToSave,
	SETTINGS_SECTIONS,
	trackerOf,
	CATCHUP,
	CONCURRENT,
	type SettingsSection,
	type SettingsValues,
} from '@lib/settingsDraft';
import { cmd } from '@lib/tauri';
import { distro } from '@lib/wsl';
import { THEME_PREFS, themePrefOf } from '@lib/theme';
import { currentPrefs, usePrefsStore } from '@store/prefsStore';
import { checkAgentUpdate } from '@hooks/useAgentUpdates';
import { useUpdater } from '@hooks/useUpdater';
import type { AgentId, ClaudeCliStatus, UpdateChannel } from '@factorai/types';
import { AGENTS } from '@lib/agents';

const SECTION_LABELS: Record<SettingsSection, string> = {
	appearance: 'Appearance',
	keyboard: 'Keyboard',
	agents: 'Agents',
	profiles: 'Profiles',
	editor: 'Editor',
	confirmations: 'Confirmations',
	sessions: 'Sessions',
	notifications: 'Notifications',
	dictation: 'Dictation',
	routines: 'Routines',
	integrations: 'Integrations',
	advanced: 'Advanced',
	about: 'About',
};

/** The forge CLIs' override fields: where each lives in the draft and in
 *  SQLite, how to probe it, and which status to refresh once it is saved. */
const FORGE_BINARIES: {
	id: ForgeCliId;
	key: 'ghBinary' | 'glabBinary';
	setting: 'ghBinaryPath' | 'glabBinaryPath';
	validate: (path: string) => Promise<ClaudeCliStatus>;
	queryKey: readonly unknown[];
}[] = [
	{
		id: 'gh',
		key: 'ghBinary',
		setting: 'ghBinaryPath',
		validate: (path) => cmd.validateGhBinary(path),
		queryKey: queryKeys.ghCli(),
	},
	{
		id: 'glab',
		key: 'glabBinary',
		setting: 'glabBinaryPath',
		validate: (path) => cmd.validateGlabBinary(path),
		queryKey: queryKeys.glabCli(),
	},
];

interface SettingsModalProps {
	/** Which section is showing, or null for closed. Driven by `?settings=`. */
	section: SettingsSection | null;
	onSection: (section: SettingsSection) => void;
	onClose: () => void;
}

/**
 * The settings surface (specs/05-features.md F11, Q24).
 *
 * A **medium modal driven by the URL**: the session stays visible behind it,
 * Esc dismisses it, and `?settings=` gives deep links, reload survival and
 * browser-back-closes. Nav in a left column rather than a tab strip, because
 * Appearance and Advanced arrive later and a table of contents grows downwards
 * where a horizontal strip reflows.
 *
 * Split in two on purpose: this component is the shell, and the draft it edits
 * lives in `SettingsForm` below, which mounts only once the saved values are in
 * hand. So "cancel discards" is unmounting rather than a reset somebody has to
 * remember to write, and there is no frame in which the form shows defaults it
 * would then correct.
 */
export function SettingsModal({ section, onSection, onClose }: SettingsModalProps) {
	// Read during an event Radix owns, written by the form as it renders. A ref
	// rather than state: nothing on screen depends on it, and making it state
	// would re-render the shell on every keystroke in the form below it.
	const dirtyRef = useRef(false);

	// The one saved value that is not in `prefsStore`: Rust reads it, so it lives
	// in SQLite and arrives asynchronously (ADR-0013).
	// The saved values that are not in `prefsStore`: Rust reads them, so they
	// live in SQLite and arrive asynchronously (ADR-0013). One query for the
	// three of them, because the form mounts only once they are all in hand and
	// three pending states would be three ways to show a default first.
	const sqlite = useQuery({
		queryKey: queryKeys.setting('claudeBinaryPath'),
		queryFn: async () => ({
			claudeBinary: (await cmd.getSetting('claudeBinaryPath')) ?? '',
			codexBinary: (await cmd.getSetting('codexBinaryPath')) ?? '',
			routinesCatchupHours: (await cmd.getSetting('routinesCatchupHours')) ?? '',
			routinesMaxConcurrent: (await cmd.getSetting('routinesMaxConcurrent')) ?? '',
			routinesOpenTab: openTabOf(await cmd.getSetting('routinesOpenTab')),
			updateChannel: channelOf(await cmd.getSetting('updateChannel')),
			ghBinary: (await cmd.getSetting('ghBinaryPath')) ?? '',
			glabBinary: (await cmd.getSetting('glabBinaryPath')) ?? '',
			defaultTracker: trackerOf(await cmd.getSetting('issuesDefaultTracker')),
		}),
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
		enabled: section !== null,
	});

	if (!section) return null;

	return (
		<Dialog
			open
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<DialogContent
				data-testid="settings-modal"
				hideClose
				className="flex h-[47rem] max-h-[88vh] w-[60rem] max-w-[92vw] flex-col gap-0 overflow-hidden p-0"
				// **Click-outside does nothing while dirty.** It is the one dismissal
				// you trigger by accident, reaching for the terminal behind the modal —
				// unlike Esc and Cancel, which are deliberate and discard in silence.
				// The guard lives here rather than in the form because Radix asks the
				// content, so the form reports its dirty state up through a ref-free
				// piece of state.
				onPointerDownOutside={(e) => {
					if (dirtyRef.current) e.preventDefault();
				}}
				onInteractOutside={(e) => {
					if (dirtyRef.current) e.preventDefault();
				}}
			>
				<header className="flex shrink-0 items-center gap-1 border-b border-border px-4 py-2.5">
					<DialogTitle className="flex-1 font-medium text-sm">Settings</DialogTitle>
					<IconButton size="md" aria-label="Close settings" title="Close" onClick={onClose}>
						<X />
					</IconButton>
				</header>

				{sqlite.isPending ? (
					<p className="flex flex-1 items-center justify-center text-muted-foreground text-sm">
						Loading…
					</p>
				) : (
					<SurfaceBoundary
						name="Settings"
						survived="What was saved is not affected. Unsaved changes are lost."
					>
						<SettingsForm
							section={section}
							onSection={onSection}
							onClose={onClose}
							savedSqlite={
								sqlite.data ?? {
									claudeBinary: '',
									codexBinary: '',
									routinesCatchupHours: '',
									routinesMaxConcurrent: '',
									routinesOpenTab: false,
									updateChannel: 'stable',
									ghBinary: '',
									glabBinary: '',
									defaultTracker: null,
								}
							}
							dirtyRef={dirtyRef}
						/>
					</SurfaceBoundary>
				)}
			</DialogContent>
		</Dialog>
	);
}

interface SettingsFormProps {
	section: SettingsSection;
	onSection: (section: SettingsSection) => void;
	onClose: () => void;
	savedSqlite: Pick<
		SettingsValues,
		| 'claudeBinary'
		| 'codexBinary'
		| 'routinesCatchupHours'
		| 'routinesMaxConcurrent'
		| 'routinesOpenTab'
		| 'updateChannel'
		| 'ghBinary'
		| 'glabBinary'
		| 'defaultTracker'
	>;
	/** Where the shell reads "is there an edit" from, for its click-outside
	 *  guard. The form is the only thing that knows. */
	dirtyRef: RefObject<boolean>;
}

function SettingsForm({ section, onSection, onClose, savedSqlite, dirtyRef }: SettingsFormProps) {
	// Snapshotted once, on mount: this is what Cancel returns to and what the
	// dirty dots are measured against. A preference changed behind the modal (a
	// palette action or a shortcut can, with the modal open) is picked up next
	// time it opens rather than moving under an open draft, and Save writes only
	// the rows this draft changed, so it does not put that change back.
	const [saved] = useState<SettingsValues>(() => ({ ...currentPrefs(), ...savedSqlite }));
	const [draft, setDraft] = useState<SettingsValues>(saved);
	// One probe per agent (F30): a bad Codex path must not block Save because
	// of a Claude answer, and vice versa.
	const [probes, setProbes] = useState<Partial<Record<AgentId, BinaryProbe | null>>>({});
	// The forge CLIs' override probes, kept apart from the agents': `gh` and
	// `glab` are not agents, and their keys are not `AgentId`s (F33).
	const [forgeProbes, setForgeProbes] = useState<Record<ForgeCliId, BinaryProbe | null>>({
		gh: null,
		glab: null,
	});
	const setForgeProbe = (id: ForgeCliId, probe: BinaryProbe | null) =>
		setForgeProbes((all) => ({ ...all, [id]: probe }));
	const [saving, setSaving] = useState(false);
	// The row another section sent the human to Keyboard for.
	const [rebinding, setRebinding] = useState<ShortcutAction>();
	const [failure, setFailure] = useState<string | null>(null);
	const applyPrefs = usePrefsStore((s) => s.applyPrefs);
	const queryClient = useQueryClient();
	const { checkApp } = useUpdater();

	const dirty = dirtySections(saved, draft);
	dirtyRef.current = dirty.length > 0;
	// The draft goes when this unmounts, a crash included, and the modal must not
	// go on guarding it against a click outside.
	useEffect(
		() => () => {
			dirtyRef.current = false;
		},
		[dirtyRef],
	);

	// A path already known to be bad blocks Save with the reason beside it: the
	// point of validating before you depend on something is not writing it. A
	// path nobody has blurred yet is *unknown* rather than bad, so Save checks it
	// itself below instead of greying out over something you cannot see.
	const knownBad = AGENTS.some(({ id }) => {
		const probe = probes[id];
		return probe && !probe.status.installed && probe.path === binaryOverride(draft[BINARY_KEY[id]]);
	});
	const forgeBad = FORGE_BINARIES.some(({ id, key }) => {
		const probe = forgeProbes[id];
		return probe && !probe.status.installed && probe.path === binaryOverride(draft[key]);
	});
	const canSave = dirty.length > 0 && !knownBad && !forgeBad && !saving;

	function set<K extends keyof SettingsValues>(key: K, value: SettingsValues[K]) {
		setFailure(null);
		setDraft((prev) => ({ ...prev, [key]: value }));
	}

	async function save() {
		setSaving(true);
		setFailure(null);
		try {
			const paths: Partial<Record<AgentId, string | null>> = {};
			for (const { id, name } of AGENTS) {
				const path = binaryOverride(draft[BINARY_KEY[id]]);
				paths[id] = path;
				// Validate a path that has never been blurred — clicking Save straight
				// after typing must not write a path we have not checked.
				if (path && path !== binaryOverride(saved[BINARY_KEY[id]])) {
					const probe = probes[id];
					const status =
						probe?.path === path ? probe.status : await cmd.validateAgentBinary(id, path);
					setProbes((prev) => ({ ...prev, [id]: { path, status } }));
					if (!status.installed) {
						setFailure(`Nothing runnable at that path for ${name}.`);
						return;
					}
				}
			}
			const forgePaths: Partial<Record<ForgeCliId, string | null>> = {};
			for (const { id, key, validate } of FORGE_BINARIES) {
				const path = binaryOverride(draft[key]);
				forgePaths[id] = path;
				if (!path || path === binaryOverride(saved[key])) continue;
				const known = forgeProbes[id];
				const status = known?.path === path ? known.status : await validate(path);
				setForgeProbe(id, { path, status });
				if (!status.installed) {
					setFailure(`Nothing runnable at that path for ${id}.`);
					return;
				}
			}
			// **SQLite first.** The fallible store gates the infallible one, so a
			// failed write is a clean no-op with the draft still on screen and the
			// reason attached — rather than a half-apply where the renderer's
			// preferences took and the Rust-readable one didn't, with no way to tell
			// which (F11).
			for (const { id } of AGENTS) {
				const path = paths[id] ?? null;
				if (path !== binaryOverride(saved[BINARY_KEY[id]])) {
					await cmd.setSetting(SETTING_KEY[id], path);
					// What the binary resolves to now depends on it.
					await queryClient.invalidateQueries({ queryKey: queryKeys.agentCli(id) });
					// And what installed it, and so where its latest version is asked for.
					void checkAgentUpdate(queryClient, id);
				}
			}
			// The two the routine runner reads (F22). Written the same way and in
			// the same transaction-shaped order: SQLite first, preferences after.
			const catchup = CATCHUP(draft.routinesCatchupHours);
			if (catchup !== CATCHUP(saved.routinesCatchupHours)) {
				await cmd.setSetting('routinesCatchupHours', catchup);
			}
			const concurrent = CONCURRENT(draft.routinesMaxConcurrent);
			if (concurrent !== CONCURRENT(saved.routinesMaxConcurrent)) {
				await cmd.setSetting('routinesMaxConcurrent', concurrent);
			}
			if (draft.routinesOpenTab !== saved.routinesOpenTab) {
				await cmd.setSetting('routinesOpenTab', openTabSetting(draft.routinesOpenTab));
				// The routine editor reads the default under its own key.
				queryClient.setQueryData(
					queryKeys.setting('routinesOpenTab'),
					openTabSetting(draft.routinesOpenTab),
				);
			}
			// The channel the updater polls (ADR-0064). Checked straight away once
			// saved, so switching to alpha finds the newest alpha now rather than
			// in up to six hours — and the dev build's updater, which never runs,
			// stays off here too.
			const channelChanged = draft.updateChannel !== saved.updateChannel;
			if (channelChanged) {
				await cmd.setSetting('updateChannel', channelSetting(draft.updateChannel));
				// About reads the channel under its own key.
				queryClient.setQueryData(queryKeys.setting('updateChannel'), draft.updateChannel);
			}
			// The forge CLIs (F33, ADR-0082). Rust spawns them, so SQLite.
			for (const { id, key, setting, queryKey } of FORGE_BINARIES) {
				const path = forgePaths[id] ?? null;
				if (path === binaryOverride(saved[key])) continue;
				await cmd.setSetting(setting, path);
				await queryClient.invalidateQueries({ queryKey });
				// The same CLI reads the project's issues (F34).
				void queryClient.invalidateQueries({ queryKey: queryKeys.projectTrackers() });
				void queryClient.invalidateQueries({ queryKey: queryKeys.issues() });
			}
			if (draft.defaultTracker !== saved.defaultTracker) {
				await cmd.setSetting('issuesDefaultTracker', draft.defaultTracker);
				await queryClient.invalidateQueries({ queryKey: queryKeys.defaultTracker() });
			}
			queryClient.setQueryData(queryKeys.setting('claudeBinaryPath'), {
				claudeBinary: paths.claude ?? '',
				codexBinary: paths.codex ?? '',
				routinesCatchupHours: catchup ?? '',
				routinesMaxConcurrent: concurrent ?? '',
				routinesOpenTab: draft.routinesOpenTab,
				updateChannel: draft.updateChannel,
				ghBinary: forgePaths.gh ?? '',
				glabBinary: forgePaths.glab ?? '',
				defaultTracker: draft.defaultTracker,
			});
			applyPrefs(prefsToSave(saved, draft, currentPrefs()));
			if (channelChanged && !import.meta.env.DEV) checkApp();
			onClose();
		} catch (e) {
			setFailure(formatError(e));
		} finally {
			setSaving(false);
		}
	}

	return (
		<>
			<div className="flex min-h-0 flex-1">
				<nav
					aria-label="Settings sections"
					className="w-40 shrink-0 space-y-0.5 border-r border-border p-2"
				>
					{SETTINGS_SECTIONS.map((s) => (
						<button
							key={s}
							type="button"
							aria-current={s === section ? 'page' : undefined}
							data-testid={`settings-nav-${s}`}
							className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-sm transition-colors ${
								s === section
									? 'bg-secondary text-foreground'
									: 'text-muted-foreground hover:text-foreground'
							}`}
							onClick={() => {
								setRebinding(undefined);
								onSection(s);
							}}
						>
							<span className="min-w-0 flex-1 truncate">{SECTION_LABELS[s]}</span>
							{/* Which section holds the edit, not merely that one does: with
							    four sections and one Save button, "something is unsaved"
							    without "where" makes you click through the nav to find it. */}
							{dirty.includes(s) && (
								<span
									data-testid={`settings-dirty-${s}`}
									aria-label="unsaved changes"
									className="size-1.5 shrink-0 rounded-full bg-primary"
								/>
							)}
						</button>
					))}
				</nav>

				<div className="min-w-0 flex-1 overflow-y-auto px-5 py-3">
					{/* Under the nav, and under the draft: a section that will not draw
					    leaves the others reachable and their edits in hand. */}
					<SurfaceBoundary
						name="This section"
						survived={dirty.length > 0 ? 'Your unsaved changes are kept.' : undefined}
						resetKey={section}
					>
						{section === 'agents' && (
							<AgentsSection
								values={{ claude: draft.claudeBinary, codex: draft.codexBinary }}
								onChange={(agent, next) => set(BINARY_KEY[agent], next)}
								probes={probes}
								onProbed={(agent, probe) => setProbes((prev) => ({ ...prev, [agent]: probe }))}
								showUsage={draft.showUsage}
								onShowUsage={(v) => set('showUsage', v)}
								usageDisplay={draft.usageDisplay}
								onUsageDisplay={(v) => set('usageDisplay', v)}
							/>
						)}

						{/* No draft, no Save: this section writes as you click, which is why
						    it takes nothing from `draft` and gives nothing back (F25). */}
						{section === 'profiles' && <ProfilesSection />}

						{/* The other section with no draft — this one writes nothing at all
						    (F29). */}
						{section === 'about' && <AboutSection />}

						{section === 'editor' && (
							<div className="divide-y divide-border">
								<SettingRow
									label="Show diffs inline"
									htmlFor="settings-diff-inline"
									description="Unified rather than side by side. The diff viewer's own toggle sets this too."
								>
									<Switch
										id="settings-diff-inline"
										data-testid="settings-diff-inline"
										checked={draft.diffInline}
										onCheckedChange={(v) => set('diffInline', v)}
									/>
								</SettingRow>
								<SettingRow
									label="Open frontmatter in markdown"
									htmlFor="settings-frontmatter-open"
									description="The fields at the top of a document start expanded. The panel's own chevron still collapses it for that document."
								>
									<Switch
										id="settings-frontmatter-open"
										data-testid="settings-frontmatter-open"
										checked={draft.frontmatterOpen}
										onCheckedChange={(v) => set('frontmatterOpen', v)}
									/>
								</SettingRow>
							</div>
						)}

						{section === 'confirmations' && (
							<div className="divide-y divide-border">
								<SettingRow
									label="Ask before closing a running session"
									htmlFor="settings-confirm-close"
									description="Only while its agent is working — closing an idle session never asks."
								>
									<Switch
										id="settings-confirm-close"
										data-testid="settings-confirm-close"
										checked={draft.confirmCloseSession}
										onCheckedChange={(v) => set('confirmCloseSession', v)}
									/>
								</SettingRow>
								<SettingRow
									label="Ask when a middle-click closes a tab"
									htmlFor="settings-confirm-middle-click"
									description="Its own switch because a wheel-click has no aim to it."
								>
									<Switch
										id="settings-confirm-middle-click"
										data-testid="settings-confirm-middle-click"
										checked={draft.confirmCloseMiddleClick}
										onCheckedChange={(v) => set('confirmCloseMiddleClick', v)}
									/>
								</SettingRow>
								{/* What `needsQuitConfirm` does (ADR-0020): it asks only while an
								    agent is working, and there is no switch for it. */}
								<p
									className="pt-2.5 text-muted-foreground text-xs"
									data-testid="settings-quit-note"
								>
									Quitting asks first whenever an agent is working, because every live session ends
									with the app. That question has no switch.
								</p>
							</div>
						)}

						{section === 'appearance' && (
							<div className="divide-y divide-border">
								<SettingRow
									label="Theme"
									htmlFor="settings-theme"
									description="System follows your OS appearance and switches with it."
								>
									<Select value={draft.theme} onValueChange={(v) => set('theme', themePrefOf(v))}>
										<SelectTrigger
											id="settings-theme"
											data-testid="settings-theme"
											className="w-32"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{THEME_PREFS.map(({ id, label }) => (
												<SelectItem key={id} value={id} data-testid={`settings-theme-${id}`}>
													{label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</SettingRow>
								<SettingRow
									label="Chat width"
									htmlFor="settings-chat-width"
									description="Boxed centres the conversation in a reading column. Expanded uses the whole width of the session."
								>
									<Select
										value={chatWidthOf(draft.chatWidth)}
										onValueChange={(v) => set('chatWidth', chatWidthOf(v))}
									>
										<SelectTrigger
											id="settings-chat-width"
											data-testid="settings-chat-width"
											className="w-32"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{CHAT_WIDTHS.map(({ id, label }) => (
												<SelectItem key={id} value={id} data-testid={`settings-chat-width-${id}`}>
													{label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</SettingRow>
								<SettingRow
									label="24-hour clock"
									htmlFor="settings-clock24"
									description="Off shows AM/PM. Applies wherever the app prints a time — a routine's schedule, its next run, and the editor's own time field."
								>
									<Switch
										id="settings-clock24"
										data-testid="settings-clock24"
										checked={draft.clock24}
										onCheckedChange={(v) => set('clock24', v)}
									/>
								</SettingRow>
							</div>
						)}

						{section === 'keyboard' && (
							<KeyboardSection
								value={draft.keymapOverrides}
								focus={rebinding}
								onChange={(next) => set('keymapOverrides', next)}
							/>
						)}

						{section === 'routines' && (
							<div className="divide-y divide-border">
								<SettingRow
									label="Run missed routines for up to"
									htmlFor="settings-routines-catchup"
									description="How late a routine may still run when factorai was closed at its scheduled time. Missed runs coalesce into one. A routine can override this, and 0 means never run late."
								>
									<div className="flex items-center gap-1.5">
										<Input
											id="settings-routines-catchup"
											data-testid="settings-routines-catchup"
											className="w-16"
											type="number"
											min={0}
											max={168}
											placeholder="6"
											value={draft.routinesCatchupHours}
											onChange={(e) => set('routinesCatchupHours', e.target.value)}
										/>
										<span className="text-muted-foreground text-xs">hours</span>
									</div>
								</SettingRow>
								<SettingRow
									label="Routine sessions at once"
									htmlFor="settings-routines-concurrent"
									description="Ten projects with an hourly routine all come due at :00. The rest queue in due order and run late — they are not skipped."
								>
									<Input
										id="settings-routines-concurrent"
										data-testid="settings-routines-concurrent"
										className="w-16"
										type="number"
										min={1}
										max={16}
										placeholder="2"
										value={draft.routinesMaxConcurrent}
										onChange={(e) => set('routinesMaxConcurrent', e.target.value)}
									/>
								</SettingRow>
								<SettingRow
									label="Open routine sessions in a tab"
									htmlFor="settings-routines-open-tab"
									description="Each run's session appears in its project's tab strip, unselected, so it never takes the window from what you are doing. Off, a run shows only as a blue dot until you open it. A routine can override this."
								>
									<Switch
										id="settings-routines-open-tab"
										data-testid="settings-routines-open-tab"
										checked={draft.routinesOpenTab}
										onCheckedChange={(v) => set('routinesOpenTab', v)}
									/>
								</SettingRow>
							</div>
						)}

						{section === 'advanced' && (
							<div className="divide-y divide-border">
								{distro ? (
									<SettingRow
										label="Update channel"
										description="Manage updates in the Windows workspace."
									>
										<span className="text-sm text-muted-foreground">Windows</span>
									</SettingRow>
								) : (
									<SettingRow
										label="Update channel"
										htmlFor="settings-update-channel"
										description={
											draft.updateChannel === 'alpha'
												? 'Alpha builds from every commit that passes the checks on main, often several a day. Expect rough edges.'
												: 'Stable is promoted from an alpha by hand. Leaving alpha never downgrades: you move to stable with the next stable release.'
										}
									>
										<Select
											value={draft.updateChannel}
											onValueChange={(v) => set('updateChannel', channelOf(v))}
										>
											<SelectTrigger
												id="settings-update-channel"
												data-testid="settings-update-channel"
												className="w-32"
											>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{CHANNELS.map(({ id, label }) => (
													<SelectItem
														key={id}
														value={id}
														data-testid={`settings-update-channel-${id}`}
													>
														{label}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</SettingRow>
								)}
							</div>
						)}

						{section === 'integrations' && (
							<IntegrationsSection
								binaries={{ gh: draft.ghBinary, glab: draft.glabBinary }}
								onBinary={(id, v) => set(id === 'gh' ? 'ghBinary' : 'glabBinary', v)}
								probes={forgeProbes}
								onProbed={setForgeProbe}
								showPullRequests={draft.showPullRequests}
								onShowPullRequests={(v) => set('showPullRequests', v)}
								defaultTracker={draft.defaultTracker}
								onDefaultTracker={(v) => set('defaultTracker', v)}
								onLeave={onClose}
							/>
						)}

						{section === 'notifications' && (
							<NotificationsSection
								enabled={draft.notifyEnabled}
								kinds={draft.notifyKinds}
								onEnabled={(v) => set('notifyEnabled', v)}
								onKinds={(next) => set('notifyKinds', next)}
							/>
						)}

						{section === 'dictation' && (
							<DictationSection
								values={draft}
								onChange={set}
								onEditShortcut={() => {
									setRebinding('dictate');
									onSection('keyboard');
								}}
							/>
						)}

						{section === 'sessions' && (
							<div className="divide-y divide-border">
								<SettingRow
									label="Default session view"
									htmlFor="settings-session-view"
									description="Choose how agent sessions open. Tabs already in use keep their current view."
								>
									<Select
										value={draft.defaultSessionView}
										onValueChange={(v) =>
											set('defaultSessionView', v === 'chat' ? 'chat' : 'terminal')
										}
									>
										<SelectTrigger id="settings-session-view" className="w-32">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="terminal">Terminal</SelectItem>
											<SelectItem value="chat">Chat</SelectItem>
										</SelectContent>
									</Select>
								</SettingRow>
								<SettingRow
									label="Restore open tabs on launch"
									htmlFor="settings-restore-tabs"
									description="Reopens the session tabs you had. They come back stopped — quitting kills every process."
								>
									<Switch
										id="settings-restore-tabs"
										data-testid="settings-restore-tabs"
										checked={draft.restoreTabs}
										onCheckedChange={(v) => set('restoreTabs', v)}
									/>
								</SettingRow>
							</div>
						)}
					</SurfaceBoundary>
				</div>
			</div>

			<footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-2.5">
				{failure && (
					<p data-testid="settings-error" className="mr-auto text-destructive text-xs">
						{failure}
					</p>
				)}
				<Button variant="outline" size="sm" onClick={onClose}>
					Cancel
				</Button>
				{/* Save is the unsaved-changes indicator: disabled until something
				    differs from what is stored. */}
				<Button
					size="sm"
					data-testid="settings-save"
					disabled={!canSave}
					onClick={() => void save()}
				>
					{saving ? 'Saving…' : 'Save'}
				</Button>
			</footer>
		</>
	);
}

/** The channel picker's options, stable first because it is the default. */
const CHANNELS: readonly { id: UpdateChannel; label: string }[] = [
	{ id: 'stable', label: 'Stable' },
	{ id: 'alpha', label: 'Alpha' },
];
