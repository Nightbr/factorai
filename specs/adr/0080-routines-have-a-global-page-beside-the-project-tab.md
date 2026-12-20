# ADR-0080 — Routines have a global page beside the project tab

**Date.** 2026-12-20
**Status.** Accepted. Amends F22 § "The sidebar does not list routines
themselves" in what it permits, not in what it forbids: the sidebar gains a
navigation entry, and still lists no routine.

Related:
[ADR-0026 — a routine runs without a tab](0026-a-routine-runs-without-a-tab.md) ·
[ADR-0027 — deleting a session trashes its transcript](0027-deleting-a-session-trashes-its-transcript.md) ·
[ADR-0038 — the sidebar collapses to a flat rail](0038-the-sidebar-collapses-to-a-flat-rail.md)

## Context

Routines were per project (F22): a project's view has a `Sessions | Routines`
strip, and that is the only place a schedule can be seen or written. Two
questions had no single place to be answered:

- **What is scheduled, across factorai.** With routines in five projects, the
  answer was five pages.
- **What ran.** A routine's sessions are mixed into its project's session
  list, told apart only by the origin icon, and nothing lists them across
  projects. A routine's own row says only when it last ran.

Both are the human's job as the operating model states it — setting the rules
agents run under, and supervising what they did — and both were the hardest to
do for the feature that acts most on its own.

F22 had said the sidebar does not list routines, because the tree answers
*what is happening* and keeping its rows one kind of thing is what keeps the
drag, the grouping and the keyboard path tractable (ADR-0025).

## Decision

1. **A `/routines` page with two tabs, `Routines | Runs`**, selected by a route
   search param as the project view's are, so a link can land on either.
2. **The Routines tab is every project's list, grouped by project** in sidebar
   order, each section the same component a project's own tab draws. The
   project tab stays: it is the same list filtered to one project, and the two
   cannot drift because they are one component. The page has one editor, above
   the sections, with a **Project** select that is locked when editing — a
   prompt is written against one project's files.
3. **A run is a session a routine started**: a `session_routines` row whose
   session is indexed. A new read-only command, `list_routine_runs`, lists them
   across projects, newest start first, filtered by project and by routine,
   paged by 100. It returns `SessionSummary`, the shape every session list
   already speaks, so a row opens its session exactly as the sidebar does.
   - A run whose routine was deleted keeps its row (`routine_id` is nulled, not
     cascaded) and is labelled *Deleted routine*.
   - A run whose session was deleted, or whose project was removed, is not
     listed: there is nothing left to open.
   - A live run the index has not seen yet comes from the renderer's store, as
     the project view's pending rows do.
4. **The sidebar gains a `Routines` row** between the search box and the
   PROJECTS header, and the collapsed rail the same glyph under search. It is
   navigation, outside the tree: the tree still lists no routine.

## Consequences

- Skipped, capped and failed fires are **not** runs and are not listed: no
  session started, and there is no history table to list them from. The
  routine's own row keeps saying what happened last. A fire history would be
  a schema change and its own decision.
- `list_sessions_in` and `list_routine_runs_in` share their column list and row
  mapper, so a field added to `SessionSummary` reaches both lists or neither.
- The Runs tab pages with an offset. A run starting between two pages shifts
  the second by one row; the list is invalidated on `sessions:changed` and
  `routine:fire`, which refetches every loaded page from the start.
- The sidebar above the tree now holds one navigation row. Further global pages
  would join it there rather than in the tree.
