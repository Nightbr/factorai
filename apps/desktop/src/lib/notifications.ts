/**
 * Desktop notifications, as a thing any part of the app can send (F31,
 * ADR-0079).
 *
 * Three pieces, none of which knows what a session is:
 *
 * - **the kinds** (`NOTIFICATION_KINDS`): every notification the app can send,
 *   each with its own switch in Settings › Notifications;
 * - **a notice**: one thing worth telling the human, handed in by whatever
 *   noticed it;
 * - **the rules every notice goes through**: its kind's switch, whether it is
 *   still true a moment later, and coalescing, so that several arriving
 *   together are one banner.
 *
 * **Adding a notification is a row in the table and a call to `notify()`**
 * (`hooks/useNotificationCenter`). The switch appears in Settings by itself,
 * its default applies to everybody who never touched it, and nothing in the
 * preferences store, the settings draft or the section has to learn its name.
 * Sessions are the first source (`lib/sessionNotifications`), not the shape of
 * the thing.
 *
 * Pure on purpose, like `settingsDraft`: these rules decide whether the OS
 * interrupts somebody, which is worth pinning in vitest rather than
 * discovering from a banner.
 */

/**
 * Every notification the app can send, in the order Settings lists them.
 *
 * `source` groups kinds that come from the same place: it words the summary
 * when several notices of one source arrive together. `defaultOn` is what a
 * kind does for somebody who never set it, and changing it here changes it for
 * exactly those people.
 */
export const NOTIFICATION_KINDS = [
	{
		id: 'session-blocked',
		source: 'session',
		defaultOn: true,
		label: 'When a session is blocked on a decision',
		description:
			'The agent asked a question, or needs a permission or a sign-in, and cannot go on without you.',
	},
	{
		// The id predates `session-blocked` and is a stored key: whoever switched
		// it off keeps it off (ADR-0097).
		id: 'session-needs-input',
		source: 'session',
		// The unread ring already says so in the window, and a turn ending is not
		// a reason to leave what you are doing (ADR-0097).
		defaultOn: false,
		label: 'When a session finishes its turn',
		description: 'The agent stopped and waits for your next message.',
	},
	{
		id: 'session-exited',
		source: 'session',
		defaultOn: true,
		label: 'When a session ends by itself',
		description: 'Its process exited and you did not close it.',
	},
	{
		id: 'session-awaiting-process',
		source: 'session',
		// The calm state on purpose (ADR-0077): nothing is asked of you and the
		// agent wakes itself. Somebody who wants to know anyway can say so.
		defaultOn: false,
		label: 'When a session waits on a background process',
		description:
			'The agent started a script and wakes itself when it finishes. Nothing is asked of you yet.',
	},
] as const satisfies readonly {
	id: string;
	source: string;
	defaultOn: boolean;
	label: string;
	description: string;
}[];

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]['id'];
type NotificationSource = (typeof NOTIFICATION_KINDS)[number]['source'];

/** How a summary of several notices from one source is titled. A source added
 *  to the table above is a type error here until it has its words. */
const SOURCE_SUMMARY: Record<NotificationSource, (count: number) => string> = {
	session: (count) => `${count} sessions want you`,
};

/**
 * The kinds somebody has switched away from their default, and **only** those.
 *
 * The same shape as `keymapOverrides` and for the same reason: what is stored
 * is the difference from the table, so a kind added in a later release starts
 * at its own default for everybody, and a default we change still reaches
 * whoever never chose.
 */
export type NotificationKindOverrides = Partial<Record<NotificationKind, boolean>>;

/** The two preferences Settings › Notifications edits. Spelled out here rather
 *  than picked off `Prefs`, so this file stays free of store imports. */
export interface NotificationPrefs {
	/** The master switch over every kind. */
	notifyEnabled: boolean;
	notifyKinds: NotificationKindOverrides;
}

/** A kind's own switch, as it stands: the override, or the table's default.
 *  What Settings shows, whatever the master switch says. */
export function kindSwitch(overrides: NotificationKindOverrides, kind: NotificationKind): boolean {
	const override = overrides[kind];
	if (typeof override === 'boolean') return override;
	return NOTIFICATION_KINDS.find((k) => k.id === kind)?.defaultOn ?? false;
}

/** Whether a kind may fire at all: the master switch gates every one. */
export function kindEnabled(prefs: NotificationPrefs, kind: NotificationKind): boolean {
	return prefs.notifyEnabled && kindSwitch(prefs.notifyKinds, kind);
}

/**
 * The overrides after one switch is flipped. A kind set back to its default is
 * removed rather than stored, so "nothing changed" is one value and not two.
 */
export function withKindSwitch(
	overrides: NotificationKindOverrides,
	kind: NotificationKind,
	on: boolean,
): NotificationKindOverrides {
	const next = { ...overrides };
	delete next[kind];
	if (kindSwitch(next, kind) !== on) next[kind] = on;
	return next;
}

/** Two sets of overrides that switch every kind the same way. Compared as what
 *  each *produces*, so an override equal to the default is not an edit. */
export function sameKindSwitches(
	a: NotificationKindOverrides,
	b: NotificationKindOverrides,
): boolean {
	return NOTIFICATION_KINDS.every(({ id }) => kindSwitch(a, id) === kindSwitch(b, id));
}

/**
 * What a click on a banner opens. A union so the next source can add its own
 * destination; it travels in the notification's own `extra`, so the click
 * needs no table of what was sent, and a banner that outlives a reload still
 * knows where it points.
 */
export type NotificationTarget = { type: 'session'; sessionId: string; projectId: string };

/** Read a target back out of a clicked notification's `extra`. Null for a
 *  summary, and for anything that is not a target we know: an `extra` is data
 *  from outside the type system by the time it comes back. */
export function targetOf(extra: unknown): NotificationTarget | null {
	if (typeof extra !== 'object' || extra === null) return null;
	const { type, sessionId, projectId } = extra as Record<string, unknown>;
	if (type === 'session' && typeof sessionId === 'string' && typeof projectId === 'string') {
		return { type, sessionId, projectId };
	}
	return null;
}

/** One thing worth telling the human, as whatever noticed it hands it in. */
export interface Notice {
	/** Keep decisions above the summary cutoff (F31). */
	needsDecision?: boolean;
	kind: NotificationKind;
	/** What it is about. A later notice with the same subject replaces an
	 *  earlier one inside a window: a session that needed you and then exited
	 *  is one piece of news, and it is the second. */
	subject: string;
	title: string;
	body: string;
	/** Its line in a summary of several, where there is no title of its own. */
	summary: string;
	/** What a click opens, or null for "just bring the window forward". */
	target: NotificationTarget | null;
	/**
	 * Asked when the window closes, not when the notice arrived: false drops
	 * it. This is where a source says "no longer true" or "you are looking at
	 * it". A second and a half is long enough for either to change.
	 */
	stillRelevant: () => boolean;
}

/** How long notices are held before one banner goes out. Long enough that four
 *  sessions finishing together are one banner, short enough that a banner is
 *  still news. */
export const COALESCE_MS = 1500;

/**
 * Holds notices for one window and hands them over together.
 *
 * **A fixed window opened by the first notice, not a debounce.** A debounce
 * restarts on every arrival, so a steady trickle would postpone the banner for
 * as long as it lasted.
 */
export function createBatcher(
	flush: (notices: Notice[]) => void,
	delayMs: number = COALESCE_MS,
): { push: (notice: Notice) => void; cancel: () => void } {
	let held = new Map<string, Notice>();
	let timer: ReturnType<typeof setTimeout> | undefined;

	return {
		push(notice) {
			// Deleted first so a replacement moves to the end: the summary lists
			// subjects in the order their news arrived.
			held.delete(notice.subject);
			held.set(notice.subject, notice);
			if (timer !== undefined) return;
			timer = setTimeout(() => {
				timer = undefined;
				const notices = [...held.values()];
				held = new Map();
				flush(notices);
			}, delayMs);
		},
		cancel() {
			if (timer !== undefined) clearTimeout(timer);
			timer = undefined;
			held = new Map();
		},
	};
}

/** A banner, ready for the OS. `target` is null for a summary: a click on that
 *  brings the window forward and chooses nothing, since choosing one of
 *  several is the human's call. */
export interface Banner {
	title: string;
	body: string;
	target: NotificationTarget | null;
}

/** How many notices a summary names before it counts the rest. A banner is a
 *  few lines; the app is where the full list lives. */
const SUMMARY_LINES = 4;

/**
 * Turn a flushed batch into at most one banner.
 *
 * A notice is dropped when its kind is switched off or when it is no longer
 * relevant. What is left is one banner about one thing, or one summary of
 * several.
 */
export function composeBanner(notices: Notice[], prefs: NotificationPrefs): Banner | null {
	const kept = notices.filter(
		(notice) => kindEnabled(prefs, notice.kind) && notice.stillRelevant(),
	);
	if (kept.length === 0) return null;
	if (kept.length === 1) {
		const [only] = kept;
		return { title: only.title, body: only.body, target: only.target };
	}

	const sources = new Set(
		kept.map((notice) => NOTIFICATION_KINDS.find((k) => k.id === notice.kind)?.source),
	);
	const [source] = sources;
	const title =
		sources.size === 1 && source
			? SOURCE_SUMMARY[source](kept.length)
			: `${kept.length} notifications`;
	kept.sort((a, b) => Number(Boolean(b.needsDecision)) - Number(Boolean(a.needsDecision)));
	const lines = kept.slice(0, SUMMARY_LINES).map((notice) => notice.summary);
	const rest = kept.length - lines.length;
	if (rest > 0) lines.push(`and ${rest} more`);
	return { title, body: lines.join('\n'), target: null };
}
