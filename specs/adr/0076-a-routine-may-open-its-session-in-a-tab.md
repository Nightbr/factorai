# ADR-0076 — A routine may open its session in a tab

**Date.** 2026-12-20
**Status.** Accepted. Amends [ADR-0026](0026-a-routine-runs-without-a-tab.md)
§ 2 and § 3. The rule there becomes the default, and the human may choose
otherwise per routine.

Related:
[ADR-0013 — preferences storage split](0013-preferences-storage-split.md) ·
[ADR-0028 — an agent schedules work but does not unschedule it](0028-an-agent-schedules-work-but-does-not-unschedule-it.md) ·
[ADR-0030 — a routine fire is claimed before it is recorded](0030-a-routine-fire-is-claimed-before-it-is-recorded.md)

Specified in [F22](../05-features.md); issue #71.

## Context

ADR-0026 decided that a routine fire spawns its session into a hidden pooled
host with no entry in `tabs`. The reason still holds for most routines: "ten
projects with a morning routine is ten tabs you did not ask for", and the point
of scheduling work is that you are not there.

Some routines are made to be watched. A morning triage you want waiting in the
strip when you sit down, or a routine you just wrote and are still tuning. For
those, the human finds the session after every fire and opens it by hand. That
is busywork, and it repeats a decision the human already made when writing the
routine.

## Decision

**A routine runs without a tab by default. Each routine may say to open its
session in a tab instead, with an app-wide default that is off.**

1. **The setting has the same shape as catch-up.** `routines.open_tab` is a
   nullable column: NULL inherits the app-wide `settings` row
   `routines.open_tab`, and 0 or 1 is the routine's own answer. The app-wide row
   is stored only when it is on (`true`), the way `updates.channel` stores only
   `alpha`. The editor shows the effective value on its switch and offers *Use
   app default* once the routine has its own answer.

2. **The runner resolves it, not the renderer.** `routine:fire` and
   `routine_pending_fires` carry `openTab: boolean`, already resolved against the
   app-wide default when the event is built. The renderer never joins a fire
   against settings. `Run now` goes through the same `fire` path, so it cannot
   diverge.

3. **The tab is added, never selected.** When `openTab` is true, the session
   gets an ordinary entry in `tabs` as its PTY attaches, on its own project's
   strip. Nothing navigates and nothing takes focus: `useRoutineFires` already
   holds that an agent starting work you scheduled is not a reason to take the
   window. The host still starts in the routine pane, and clicking the tab moves
   it the way opening the session from a list does. From then on it is an
   ordinary F16 tab: it survives an exit and a quit, and only closing removes it.

4. **The invariant from ADR-0026 § 3 is unchanged.** A tab is an open session,
   and a session may run without one. This decision only changes which of those
   two a routine's session starts as.

5. **An agent may set it** over the IDE bridge, like any other field of a
   routine (ADR-0028). `createRoutine` and `updateRoutine` accept `openTab`, with
   `null` on update putting it back on the app-wide default. A value that is
   neither a boolean nor `null` is refused as a tool error and nothing is
   written, because reading `"true"` as "inherit" would reset a routine's own
   answer while reporting success.

## Consequences

- **With the default off and no override, nothing changes.** Every existing
  routine inherits through the NULL column, so an upgrade is invisible until
  someone switches it on.
- **A tab can now exist for a session nobody opened.** The tab strip already
  handled that for restored tabs. The origin icon on the tab says a routine
  started it.
- **The tab is labelled like any session tab before the index sees it.** The
  sidebar names a fresh routine session after its routine; the tab strip does
  not yet. This is the same label a human gets by opening the session from the
  list today, so it is not new, and it is worth fixing for both.
- **A fire follows the setting as it is each time its event is built.** Nothing
  about `openTab` is stored on the claim (ADR-0030). A fire that was decided but
  never started, because it was emitted before a window was listening or a
  reload interrupted it, is rebuilt from the routine's row and the app-wide
  default when the tick re-emits it and when the renderer drains
  `routine_pending_fires` on mount. A switch flipped in between applies to that
  fire: it follows the routine and the default as they are when the event is
  rebuilt, not as they were at the first emit. A fire held back by the
  concurrency cap has no event yet. It is built on the tick that has room for
  it, so it follows the setting at that moment.
- **Tabs accumulate, and nothing prunes them.** Every fire mints a new session
  id, so with the switch on every fire that starts adds one more entry to the
  persisted `tabs` list, and a session's exit does not remove it (F16). The
  overlap rule (F22) skips a fire while the routine's previous session is still
  live, so by the time a fire adds a tab the routine's previous one is already
  stopped. A routine that fires hourly, each run ending before the next is due,
  leaves 24 tabs a day on its project's strip until a human closes them. A
  stopped tab costs a place on the strip and nothing else: restored tabs come
  back stopped, nothing spawns on launch, and one starts again only when it is
  clicked. With *Restore open session tabs on launch* off (F11) the strip starts
  empty at the next launch. No cap and no replace-the-previous-tab rule is part
  of this decision.
