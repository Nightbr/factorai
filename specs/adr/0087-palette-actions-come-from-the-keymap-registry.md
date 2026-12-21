# ADR-0087 — Palette actions come from the keymap registry

**Date.** 2026-12-21
**Status.** Accepted. Builds on
[ADR-0081](./0081-mod-k-opens-a-command-palette.md), which left an Actions group
for a later slice, and on [ADR-0046](./0046-a-rebindable-keymap-and-a-menu-that-gives-up-cmd-w.md)'s
action map. Arises from [`05-features.md` § F32](../05-features.md) and issue
#116.

## Context

The `Mod+K` palette reached sessions, projects and routines, and ran nothing.
An action without a binding was mouse-only, and finding an action's chord meant
opening Settings › Keyboard. Issue #116 asks for an Actions group: the keymap's
actions with their chords, plus a few that have no chord today (open a
terminal, add a project, start a session in a named project).

Three things had to be decided: where an action is declared, how the palette
runs one, and which actions it may list.

## Decision

### One registry

An action is a row of `SHORTCUT_SPECS` (`lib/keymap.ts`), declared once. The
row says whether the palette lists it (`palette`) and whether the empty field
offers it (`paletteOnEmpty`). An action with no chord today is a row with
`defaultHotkey: null`: the palette reaches it, and its Settings › Keyboard row
is there for whoever wants to bind one. Nothing else lists actions.

### The palette runs the chord's own handler

`useShortcuts` already takes, from each owner, the handler for each action it
claims. It now also records that handler in a small store
(`actionRunnerStore`), bound or not, and drops it when the owner unmounts or is
switched off. The palette lists a registry action only while it has a handler,
and Enter runs that handler: the palette closes, focus goes back to what had it,
then the handler runs, as the chord pressed from there would.

So the palette and the chord cannot drift apart, and **availability is
ownership**: an action whose owner is not on screen is not listed. "New
session" is claimed only while a project is in front, "Open a terminal" by the
project's shell footer when it can open one, "Next tab" by the session strip
while it has another tab to step to.

A target-scoped claim (`useShortcuts(…, { target })`, "while this has focus")
is never recorded: once the palette is open, nothing it scopes to has focus.

### Only actions that mean the same thing wherever focus is

Search, Find in the viewer, Close the focused tab and Switch to tab 1–9 stay
chord-only. Each acts on "what has focus", and the palette has taken it; a row
that closes whichever tab had focus before the palette is a guess about what
the user meant. Next and Previous tab are listed: from the palette they always
step the session tabs, which is what they do everywhere but the file strip.

### The group holding the best match leads

While typing, the four groups are ordered by their best match, scored the same
way, ties in the fixed order (sessions, projects, routines, actions). So
"sett" puts Open settings first and a session's own title puts its session
first. A session found only by what was said has no title score and does not
pull its group up. With an empty field the order is fixed, and a short Actions
group (New session, New session in…, Open a terminal, Add a project) comes
last: the list you open on is about your work.

### "New session in…" is a second step of the same dialog

Enter on it swaps the list for the projects to start in, filtered as you type;
Backspace on the empty field goes back, Escape closes. One row however many
projects there are, rather than one row per project. Bound to a chord, the
action opens the palette at that step.

## Consequences

- Adding an action to the palette is one registry row and a handler in the
  owner that already exists, or in `useGlobalShortcuts` for a global one.
- Settings › Keyboard grows rows that ship unbound. They read "Unbound" until
  bound, which is what the section already showed for an action a user cleared.
- Group order changes from one query to the next. Accepted: the first row is
  always the best match, which is what Enter runs.
- A prefix mode (`>` for actions only, as code editors do) was considered and
  not built: actions would be invisible to anyone who does not know the prefix.
