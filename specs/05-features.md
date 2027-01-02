# Features

For each feature: behavior, UI, backend touchpoints, edge cases.

---

## F1 — Project list

**A project is a folder you added.** Not a directory Claude happens to have
worked in — see [ADR-0011](adr/0011-a-project-is-a-folder-in-the-workspace.md),
which is the contract this section implements. `~/.claude/projects/` is a
**discovery source**: we read it to find out which folders Claude has been used
in, and it takes an explicit act of yours to turn one of those into a project.

Two tables, two owners. `projects` is what you added and only your actions
write it; `discovered_projects` is what an agent's store contains and only the
scan writes it. Everything else in this section falls out of that split, most of
all the fact that **removing a project sticks** — the scan has nothing to put
back.

**Behavior.** On launch, show the workspace **in the order the user put it in** —
one ordered list of rows, where a row is either a project or a **group** holding
projects, and a group expands (ADR-0025).
A folder Claude has never run in is an ordinary project with no sessions yet; a
folder Claude has worked in that you never added does not appear at all, and
nothing announces it.

**UI.** Sidebar section. Each row: a collapse/expand chevron, the project
avatar **badged with the status dot** when any terminal in it is live, the
display name, and — on hover — a `+` for a new session. The badge sits on the
avatar's corner rather than as another item in the row: at four possible elements
(chevron, avatar, name, dot, `+`) the row was already reading as a toolbar, which
is also why the reorder gesture added no sixth element and no grip.

The sidebar is **resizable** by the same handle mechanism as the file panel —
one `PanelResizer` told which edge it sits on, since the sign of the drag is
all that differs. Width persists (180–480px). The session count was dropped from the row: it
competed with the status dot for the end of the row, and it is not what you
scan a sidebar for.

### Windows and WSL workspaces

On Windows the top bar names the host for the whole window (ADR-0098).
**Windows** opens a menu of installed WSL distributions. Listing them is
on demand and leaves stopped distributions stopped. Choosing one opens a
separate window for it and can start the distribution. That window names
the distribution. The Windows window stays open with its tabs and sessions.

Choosing a folder under `\\wsl.localhost\<distro>\` or `\\wsl$\<distro>\`
in the Windows project picker offers to open it in a window for that
distribution. Cancelling leaves both workspaces alone. With confirmation
the distribution adds the Linux path and navigates to it. Within a WSL
window, pick folders from that distribution. The Windows drive belongs in
the Windows window, where the native watcher runs. The old WSLg drive
warning is gone.

Losing the connection leaves the current view in place, shows the error
and offers **Reconnect**. Only this action retries. Reconnecting reloads
the window, so the control warns about unsaved edits before doing so.

### Collapsed — the rail

**It collapses to a 48px rail rather than to nothing** ([ADR-0038](adr/0038-the-sidebar-collapses-to-a-flat-rail.md)),
because it is the app's navigation and a navigation column you dismissed is an
app with no way to change what you are looking at. The toggle sits in the
sidebar's own search row, left of the Search trigger — this column's state, not window
chrome, which is what the file-tree toggle in `TopBar` is. The two are
deliberately asymmetric for that reason.

`collapsed` is a boolean beside `width`, not a width of zero: a width is how
much sidebar you want and this is whether you want one at all, so **expanding
restores the width you dragged**. The resizer is not rendered while collapsed,
and there is no drag-to-collapse — the clamp keeps its 180px floor. The toggle
is instant, with no width transition: every frame of one is a resize event, and
a PTY resize per frame is a `SIGWINCH` storm at the agent.

The rail holds, top to bottom: the toggle; a search icon; **one glyph per
project, groups flattened away**, each its avatar badged with the status dot
F10 already puts there. The overflow menu ADR-0038 gave it, for indexing, the
updater and the zoom controls, went when those moved to the file panel's footer
(F12, 2026-12-26). At its foot is one button for each agent's usage (F36).

**The rail routes. It does not expand.** Clicking a glyph goes to that project
and leaves the sidebar at 48px; the search icon opens the command palette
(F32), the same dialog the expanded row's Search opens. What a 48px column cannot show
— a project's sessions — a **hover card** shows: the same list the expanded row
draws, from the same component, plus that row's `+`. Right-click gives the same
project menu minus the reordering, which is off while collapsed along with its
keyboard path.

**The toggle is therefore the only control that expands the sidebar, and it is
mouse-only** until roadmap item 5 picks the bindings for it and the file-tree
toggle together.

### Ordering

**Every project sits where you dragged it.** A project has no position of its
own: it has a **row** in `sidebar_rows`, and the row has a `sort_order` scoped to
its parent (ADR-0025, which supersedes ADR-0023 for this). Written by
`reorder_sidebar` — not a client preference, so it is per-machine and survives
reindexing (the indexer writes `discovered_projects`, never these tables, guarded
by a test).

`projects.sort_order` held this until migration 0012. It could not survive groups:
an ordinal on the project row means "position at the top level" or "position
inside my group" depending on a *different* column, and order split across two
tables cannot interleave a group row with a loose project — which would have
reinstated the two-tier list this section had just flattened.

**This replaced pinning**, which stood here until 2026-08-26 as a hover icon plus
a context-menu row, floating a block of projects to the top above a headerless
divider. A pin is a one-bit approximation of an ordering: it can say "this
matters" and nothing else, and it forced the list into two tiers that the sort
control then had to mean the same thing inside both of. One hand-ordered list has
no tiers and nothing to reconcile. Migration 0011 dropped the column and seeded
the ordinals from `pinned DESC, display_name ASC`, so the decision behind an
existing pin is carried forward as a position rather than thrown away.

**The sort control offers `Manual`, `Name` and `Recent`**, in the `ArrowUpDown`
menu in the section header alongside Expand all / Collapse all. `Manual` is the
default and reads `sort_order`. The other two are **views over the same list**:
they derive an order from fields the row already carries and write nothing.
`Recent` derives from `last_session_at`, with projects Claude has never run in
sorting last — "never used" is not "used most recently". All three go through one
pure exported `sortProjects`, so the rule is testable without a render.

**The drag is live in `Manual` only.** Under `Name` or `Recent` there is no
sensor, no key handler and no `Move up` / `Move down` in the row's menu: a
derived order has nowhere for a drop to land, and the ordinal a drop would write
is invisible behind the rule overriding it. Letting a drop silently switch the
mode to `Manual` was considered and rejected — a 4px slip on a click would then
change a mode nobody asked to change. The menu rows are **absent rather than
disabled**, because the thing blocking them is a sort mode in a different menu
and a greyed row invites a hunt for it.

**The gesture is dnd-kit, pointer-based** ([ADR-0016](adr/0016-dnd-kit-for-pointer-based-reordering.md)),
with the 4px activation distance that keeps a click a click. Listeners sit on the
**whole row** rather than a grip, and the sortable node is the whole `<li>`, so an
expanded project lifts with its session list instead of leaving it behind under
whatever row takes its place. The row's `<Link>` carries `draggable={false}`: a
native anchor is draggable by default and that drag is the HTML5 one, which is
dead in this shell on macOS. The lift is tonal plus a hairline ring, not a
shadow — see `DESIGN.md`.

**The keyboard path is `Alt`+ArrowUp / `Alt`+ArrowDown**, on the row rather than
the link so it fires wherever focus sits inside the row, announced by
`aria-keyshortcuts`. Not dnd-kit's `KeyboardSensor`: it takes the space bar to
lift, and space on a project row means *open this project*. `SessionTabs` made
the same call first (F16). `Move up` / `Move down` in the context menu are the
discoverable form of the same move and go through the same code.

**The write is one command for the whole tree**, and it **rejects a stale set**:
the row ids it is handed must be exactly the sidebar's rows, each once, or nothing
is written and it errors — so an arrangement computed against a tree that has
since changed cannot be applied. Extended to two levels, that check also catches a
row named at two levels at once, which a per-scope check cannot see. One command
rather than a scoped pair is what makes moving a project *between* groups a single
atomic write. The renderer writes optimistically and restores its snapshot on that
error, and it **pauses the sidebar poll for the duration of the drag**, so no
row can move, appear or vanish under the pointer mid-gesture.

**A newly added project lands at the top** of the top level, via
`MIN(sort_order) - 1` rather than renumbering. F1 already navigates to the project
you just added, and sending you to a row below the fold is the wrong end of the
list. Ordinals therefore go sparse; `list_sidebar` tie-breaks on `display_name` so
the order stays deterministic, and only `reorder_sidebar` renumbers densely from
zero. `add_project` is idempotent by path, so it must not give a re-added folder a
second row either.

**Two commands read the workspace, and they answer different questions.**
`list_sidebar` returns the tree and is the sidebar's; `list_projects` stays flat
and alphabetical for the tab strip, the project route, the import dialog and
search, which all want a list of projects rather than an arrangement. The tree
carries **no ordinals** across the boundary — the order is the array's order,
because the stored numbers are sparse and must not become arithmetic the renderer
does.

Neither the `+` nor the chevron wears button chrome: a filled hover background
behind a 14px glyph in a dense row reads as a widget when all it is is an
affordance. Both sit muted at rest and take full colour only under the cursor. On
the **selected** project the `+` stays visible without hovering — that is the row
you start work in, so the affordance shouldn't need hunting for.

### Groups

**A group is a row that holds projects** — Pro, Perso, Side projects. It is where
the pinned block went: a group you named is a better answer to "these three
matter" than a boolean was, and unlike a pin it says *why* they are together.

**Ungrouped projects are not a group.** They stay at the top level, interleaved
with the group rows, so the sidebar is one ordered list where some rows expand. A
synthetic "Ungrouped" container was the alternative and it makes a fresh workspace
display a group nobody created.

**The row**: a chevron, the name, and a count **only when collapsed** — where it
is the one thing that can say what is inside; expanded it would repeat what you
can see while competing with the name at 180px. No avatar, because `ProjectIcon`
is a project's mark, hashed from its name, and a group is not a project. No `+`, because there is no cwd
to start a session in and a button that had to pick one of the group's projects
for you is worse than no button. The name is set in the header's 12px uppercase,
so a group reads as a quiet heading over the project names it contains rather than
competing with them.

**An empty expanded group renders one muted "Drop a project here" row, and that
row is the drop target.** The placeholder and the affordance are the same thing.
It has to be its own droppable — the group's `<li>` is already a sortable under
the group's row id, and dnd-kit cannot share an id — so it registers as
`empty:<rowId>` and the sidebar strips the prefix, which makes dropping there
resolve to exactly the same move as dropping on the group's header. Without it an
empty group would be unreachable by drag, since `SortableContext` has no item
inside it to collide with. An empty group **stays**: you made the container on
purpose.

**No sub-groups**, and it is the schema that says so —
`CHECK (kind = 'project' OR parent_id IS NULL)`. In the database rather than only
in the commands, so nesting cannot be written whichever command has a bug.

**Hold a project over another to group them.** Resting a dragged project on
another one for `GROUP_DWELL_MS` (800ms) changes what the drop means: instead of
inserting beside it, the drop creates a group holding both, with its name editor
open. A ring fills on the target row from 300ms, then the row takes an accent
ring and reads "New group" — so the change of meaning is visible *before* it
commits, which is what actually prevents accidents rather than the wait being
long. Moving off the row cancels. The ask was 2000ms; 800 was chosen because
creating a group is reversible and two seconds of holding a button reads as the
app having hung.

There is **no offer over a group row**, and none when either the row in hand or
the row under it is already inside a group: grouping those would need nesting. In
each of those cases the drop does the useful thing instead — files into the group,
or places beside the row.

**A group row is three drop zones, and the space below the list is a fourth.**
Its top quarter means *before the group*, its bottom quarter *after it*, and the
middle half *into it*; an ordinary row is two zones split at the middle. The
position comes from where the pointer sits within the row, not from which
direction the drag came — so the line drawn before the drop and the tree written
after it are the same value. A group row that only ever meant "into" left every
position near a group unreachable: a project could not be put between two groups
or after the last one. And the area below the last row is its own droppable
meaning **the end of the top level**, because dnd-kit's collision detection always
resolves to some row — so without it a drop near the bottom snapped into whichever
container happened to be last.

**The dwell means one thing: create a group.** It is timed only where a hold would
do that — over a loose project, with a loose project in hand. It used to also
spring a collapsed group open, which put the same filling ring over the one row
where a group will *not* be created. Spring-open is gone and is not missed: the
middle of a collapsed group row is already "into", so the drop works without
expanding anything.

**Nothing displaces, and the drag is carried by an overlay.** The list does not
rearrange itself to open a gap — a 2px accent line on the target's edge says where
the drop lands, and dropping *into* a group marks the group row with an accent
ring instead of a line. dnd-kit's `verticalListSortingStrategy` was tried first
and is wrong here twice over: it assumes a flat list of equal-height siblings,
which a tree whose children live inside their group's `<li>` is not (it drew rows
on top of each other and let a dragged row overflow into the group below), and it
*moved the row being aimed at* — fatal for a gesture whose whole point is resting
on a row. What you are carrying is a **compact chip** in a `DragOverlay`, narrower
than a row so it never covers the target or the marks drawn on it; the source row
stays in place at 40% opacity. **A group collapses for the duration of its own
drag**, so every draggable thing in the sidebar is one row rather than a
four-row block, and re-opens on drop.

**One gesture files and reorders, because the drop target decides the level.**
Dropped on a top-level row, the moved row joins the top level there; dropped on a
row inside a group, it joins that group; dropped on a group's own header, it goes
to the top of that group. A **group** being dragged only ever moves among the
top-level rows.

**The keyboard is a different operation, deliberately.** `Alt`+arrows *walks* the
list rather than aiming at a target, so it has its own rule: up from a group's
first child leaves the group, landing just above it; down from its last child
leaves below it; stepping into an **expanded** group above or below enters it at
the near end; a **collapsed** group is stepped over, for the same reason its
children are not drop targets. Routing the nudge through the drag's rule made
`Alt`+ArrowUp on a first child a permanent no-op — the row above a first child is
the group's header, and dropping there means the top of the group it was already
at the top of.

**Removing a group returns its projects to the top level in the group's own
position**, keeping the order they had inside it, so the list looks like the
group's box was erased rather than like its contents were flung to one end. It
un-files; it never deletes. Silent when the group is empty and confirmed when it
holds projects — exactly `remove_project`'s rule: a dialog only where something
real is at stake.

**Groups dissolve under `Name` and `Recent`.** Those modes show every project in
one derived list, the ones inside collapsed groups included. A group row is part
of the arrangement, and these two are a way to *find* a row rather than a way to
view the arrangement — sorting within and among groups instead would make the
control mean one thing at the top level and another inside, which is the
criticism this section already makes of the old pinned block. Switching mode
therefore changes the sidebar's shape, which is the cost.

**Expansion joins `sidebarStore.expanded`**, one shared array, no version bump:
projects stay keyed by **project** id and groups are keyed by **row** id. Keying
uniformly by row id would invalidate every persisted project id and collapse
everyone's sidebar once, for no benefit, since a project has exactly one row.
`expandAll` / `collapseAll` mean projects *and* groups.

The scrolling list reserves a right-hand gutter so those hover buttons never
sit under the scrollbar.

**The row's context menu** (`ContextMenu` in `@factorai/ui`, the same primitive
the file tree's menu reuses — F12) carries **Move up** / **Move down** under
`Manual`, **Reveal in file manager**, a separator, and **Remove Project**. An
earlier draft of this section rejected a right-click menu outright, on the
grounds that nothing in the app teaches anyone to right-click and that building
the system for one action (pin) would drag "Reveal in file manager" along with
it. **That reasoning has expired** and this paragraph supersedes it: Remove has
nowhere else sane to live, and the two Move rows are the keyboard's complete
answer to a gesture a mouse would otherwise own. A fifth hover target in a 180px
row is a misclick waiting to happen on a row with no undo. Remove sits below the
separator and away from everything else: it is otherwise a slip from Reveal, and
only one of the two is reversible.

**Removing a project.** It drops the folder from the workspace and purges this
project's rows from the index. Nothing under `~/.claude` is touched — ADR-0004
— so no work is destroyed; adding the folder back re-parses it from transcripts
that never moved.

It does **not ask first**, and does not offer an undo. Nothing on disk changes
and recovery is Add Project… away, so a dialog on every removal would be
friction on exactly the action this whole model exists to make possible — you
will do it thirty times the week you upgrade. The cost of a misclick is a
re-parse.

The **one exception is a live session**. Then it confirms, names the count, and
on confirm kills those PTYs and closes their tabs before removing the row. The
alternative is `claude` still running with no row and no tab to reach it by,
which is precisely the invisible-agent state ADR-0005's quit guard exists to
prevent. If a kill fails the removal is abandoned rather than completed: the
tab is where you can still see the process, so keeping it is the safe failure.
Removing the project you are currently looking at navigates home.

The section header carries a sort control: **Recent** (the backend's
`last_session_at DESC` order, left exactly as returned rather than re-derived
client-side) or **Name**, plus **Expand all** / **Collapse all**. Sort and
expansion persist in `sidebarStore` — unlike the file tree's expanded *paths*,
which go stale when a directory is deleted, a project id stays valid.

**Adding a folder — two doors, one action.** The `FolderPlus` in the section
header is a **menu**: **Add Project…** opens the native directory picker, and
**Import from Claude Code…** / **Import from Codex…** open the dialog below on
that agent's store. All of them call `add_project` with a path; there is one
concept in the data model and nothing special about an agent-derived project
once it is in. Every agent factorai knows has its item whether or not it is
installed — an item that appears when a probe answers moves the menu under the
cursor. One that is not installed is marked *not installed* and stays enabled:
the dialog reads the store on disk, not the binary, and history outlives an
uninstall or a CLI that is not on this `PATH`. A menu rather than two icons because the
header is 180px at its narrowest and already carries the sort control.

The chosen folder becomes a project and the app navigates to it, where the
existing `+` starts the first session. Adding and starting stay separate
actions: adding is cheap and reversible, starting a session is neither.

**The empty state is the main pane's, not the sidebar's** (ADR-0067). With no
project, the index route renders the first-run hero instead of "Select a
project": the wordmark, **No projects yet**, one line — *Add any folder, or
bring in the ones Claude Code or Codex already knows.* — and the two doors as
two Door Tiles of one size (DESIGN.md § Door Tile, ADR-0068): **Add a folder**
(*Any folder on this machine*) and **Import history ▾** (*From Claude Code or
Codex*, with both agents' marks), the second a menu of the same agent items as
the header's, each with its mark. The block sits at the optical centre of the
pane, a little above the geometric one. It is the one screen
where the way out is the only thing worth saying, so it is said in the middle
of the window at the size of a decision; the sidebar keeps only a muted *No
projects yet.* so its list does not read as one still loading. The two
tiles breathe together under the first-run halo (DESIGN.md § First-Run
Halo), which holds still under reduced motion and fades on the tile you
hover or focus.

Both are the same tile because neither is second: which door is right depends on
whether an agent has already worked in the folder. The copy leads with "No
projects yet", not with what `~/.claude` contains: an empty workspace has
nothing to do with what an agent has.

**No agent found** — neither probe finds a CLI — adds one muted line under the
tiles: *No agent found. Install one, or set its path in Settings → Agents.*, the
last words a link to that section, and under it **Install Claude Code** and
**Install Codex** (F30 § "Installing an agent"). Only an agent that can be
installed has a button. With none, the line reads *Install
Claude Code or Codex, or set its path in…*. Adding stays
enabled: a folder is a folder, and this is where the missing agent is
cheapest to learn about, and to put right. A failed add shows its error under the tiles here,
and in the sidebar header once there is a list to put it over.

The collapsed rail keeps its single `FolderPlus` (the picker) at zero
projects; the hero beside it is the fuller version of the same offer.

**Import dialog.** Opened for one agent — `list_import_candidates { agent }`,
`'claude'` when absent — and titled for it, never a merge of two stores. One
row per folder that agent has worked in, each a checkbox with its full path,
session count and last activity — enough to answer "is this the one I mean".
Read from the store rather than the index precisely because the index only
covers the workspace. Claude's rows come from `read_dir` + `stat`, never
parsed, so it opens instantly however much history is there. Codex keeps no
per-folder directory, so its rows are the `cwd` of each rollout's first line
(F30 § "Discovery"), counted per folder by thread with sub-agent threads left
out — one line read per rollout, still nothing parsed in full. With nothing to
import the dialog says *Claude has no project history on this machine yet.* /
*Codex has…*.

- A **filter box** matches on the whole path, not the display name: with a dozen
  repos the names collide long before the paths do.
- **Select all** is three-valued. A partial selection shows a dash, because an
  empty box would say something false about what clicking does. Already-open
  rows are excluded from its counts, so it doesn't read as perpetually partial.
- **Already-open rows are shown, checked and disabled**, not filtered out — the
  list then answers "is this one already in?" rather than leaving you wondering
  whether it's missing. Same stance as the disabled `+` on a missing project:
  disable rather than remove, so there is somewhere to hang the explanation.
- A folder that is **gone from disk** is dimmed and labelled, and still
  importable. Every transcript survives; only starting a session is impossible.
- Rows are **newest-first**, which is what "is this the one I mean" usually turns
  on. No sort control: with a filter and a select-all already in a dialog you
  use twice, a third knob earns less than it costs.
- Importing runs the adds **sequentially**. Each one kicks off an index of its
  folder, and firing a dozen scans at one SQLite connection is how the first run
  that matters feels broken.

`@factorai/ui` gained a `Checkbox` for this (`@radix-ui/react-checkbox`). It is
paired with `Label htmlFor` rather than nested inside a `<label>`: a Radix
checkbox renders a `<button>`, which is not a labelable element, so the wrapping
form would associate nothing and swallow the click.

Adding is also what makes a folder **searchable**: indexing is gated on the
workspace, so `add_project` kicks off a scan of that folder on a background
thread, reporting through the `indexer:progress` events the footer already
shows. A store with thousands of turns would otherwise block the command.

The project's id is a **uuid**, and the folder's canonical path is what makes it
unique. Adding a folder twice is a no-op returning the existing project, so
neither the picker nor the import dialog can make duplicates; the path is
**canonicalized first**, so a symlink or a `..` lands on the row it should.
`display_name` and `sort_order` are left alone on conflict — re-adding a project
must not silently rename or unpin it.

Cancelling the picker is an answer, not a failure — nothing happens and nothing
is said. A folder that can't be a project reports in a line under the section
header rather than a toast: it belongs to the button that caused it, and clears
the next time that button is pressed.

"Can't be a project" is: not absolute, not a directory, or **a path no agent has
history for that isn't on disk**. That last clause is doing real work. From the
picker a missing path is always a mistake, since you can only browse to a folder
that exists. From the import dialog it isn't: the folder was deleted, every
transcript survived, and reading that history is the whole reason the row is
offered. One rule covers both without a flag the caller can get wrong — and it
still rejects a typo, which no store has ever heard of.

**Backend.** `list_projects()`, `add_project()`, `remove_project()`,
`list_import_candidates()`, `reorder_projects()`, `resolve_project_path()`.
`list_projects` joins the workspace to its discovered directories and aggregates
`session_count` / `last_session_at` per query rather than storing them — they
change whenever the indexer runs, and a stale count is worse than a join.

**Edge cases.**
- **A project whose folder is gone** → the row dims to half opacity, gains a
  quiet `missing` label, and carries the full path in its tooltip (the next
  question is always "moved from where?", which a display name can't answer).
  Both `+` entry points disable, and the project page's `New session` disables
  with the path shown in `destructive` under the title.

  It is a `missing` column on `projects`, **set by the indexer's scan** — not
  computed per `list_projects` call, which is polled and would put a stat on
  every project in a hot path to answer a question that changes when someone
  deletes a directory. The flag clears on a later scan, so a restored
  folder needs no wiped database, and `add_project` clears it too — that command
  has just canonicalized the directory, so it knows better than a stale flag
  does.

  There is no longer a third state to distinguish it from. A project is a
  folder, so `real_path` is never null; "we never learned where this is" is now
  a property of a *discovered directory*, and one that can't be added until it
  resolves.

  Dimmed rather than struck through or badged in red: the row is still worth
  opening, since every transcript under `~/.claude/` is still there. Only
  *starting* is impossible. And the `+` is **disabled rather than removed** —
  a control that vanishes leaves nowhere to hang the explanation.

  The backend guard stays regardless: `portable_pty`'s `CommandBuilder::cwd`
  does not fail on a missing directory, it silently starts the child in
  `$HOME`, which files the session under the wrong project. The flag is the
  affordance; the guard is the invariant.
- **Claude runs somewhere new** → the watcher sees it and, if the folder is in
  the workspace, indexes it. If it isn't, the event is dropped **silently**.
  There is no badge, no count and no nudge: projects arriving uninvited is the
  thing this design removes, and the import dialog reads the store fresh every
  time it opens, so nothing is lost by staying quiet.

  The watcher still watches the whole tree recursively and filters late. That is
  deliberate: a folder you added and have never run Claude in has no store
  directory to watch until its first session exists, and only a recursive watch
  on the parent notices that appearing.
- `~/.claude/projects/` (or `~/.codex/sessions/`) doesn't exist → nothing to
  import, which is not an error. The first-run hero offers Add a folder beside
  the import door, and points at installing an agent when neither is found.

---

## F2 — Session list

**Behavior.** Show title, relative timestamp, turn count and a status
indicator. The sidebar and project page use the same ordering
(`compareSessions`). Put pins first. Within each block, list open tabs in
strip order, then tabless live sessions by newest creation, then closed
history by latest update. Break timestamp ties by session id. Output,
status and acknowledgements cannot reorder open rows. Opening, closing,
pinning and deliberately moving a tab can. The backend still orders by
pin and recency. Only the renderer knows the open tabs and live PTYs.

**UI.** Sidebar (or full pane when on `/projects/$id`). Click → open
session view. Keyboard: ↑/↓ to navigate, Enter to open.

An expanded project lists its **10 most relevant** sessions inline: **pinned
first**, then open sessions, then recent history. Running-first
is the point of the second key — what an agent is doing *now* matters more than
what you touched last, so a live session stays above an idle one even when it is
the stalest by timestamp. Anything beyond the ten is an `N more…` link to the
project page, rather than an unbounded list in a narrow column. `N` counts
top-level sessions only: sub-agents are not in the sidebar's list, so they are
not in its count either — four sessions and one sub-agent is four rows and no
link, not four rows and `1 more…`.

**Pinned rows are never what the cap drops.** The ten slots cap the *unpinned*
remainder, so a project with twelve pins lists twelve rows — the user's own
doing, and visible on screen. A pin you can be pushed out of view by is not a
pin.

**Backend.** `list_sessions(project_id)`.

**The status dot has its own 32px column on the project page, always reserved**
(2026-08-29, user feedback, narrowed and then widened across several rounds —
`DESIGN.md` § Status Dot has the metric and why). It used to sit inline before the title, so a
running session's name started 16px right of an idle one's and the list read as
ragged. The disclosure gutter already worked this way for sub-agents; this is
the same rule one level in. The routine origin icon moved to the right-hand
badge column for the same reason. The sidebar's rows are unchanged — their dot
is right-aligned, so the names already line up.

**Title precedence.** A session's name comes from the first of these that
exists, checked in this order:

1. **`custom-title`** — what Claude Code's `/rename` writes
   (`{"type":"custom-title","customTitle":"…"}`). A name you chose yourself, so
   it wins outright; renaming again appends another line and the last one is
   current.
2. **`ai-title`** — Claude's own generated name (`aiTitle`), rewritten as the
   session develops. An `ai-title` written *after* a rename must not displace
   it, which is why precedence is decided at the end rather than by whichever
   line comes last.
3. First 60 characters of the first user message.
4. The session id's first 8 characters.

An empty or whitespace-only rename falls through rather than blanking the row.

**Sub-agent rows.** A Claude sub-agent transcript or a Codex child rollout
(`subagent_of` set, see `specs/02-data-model.md`) is folded into the project
page **under the session that spawned it**, and is **collapsed by default**.

- The parent row gets a disclosure chevron in a left gutter and an
  `agent-count` badge. The count is not decoration: while the group is shut it
  is the only thing that says the agents exist. A session with none gets no
  chevron, but the gutter is still reserved, so titles line up in one column
  either way.
- Expanding indents the agents **past** the parent's title rather than level
  with it — nesting you can't see isn't nesting — and each carries a
  `sub-agent` badge and a `read-only` label where a parent has its chevron.
- Those two sit **right-aligned**, so every row's badge shares a column. They
  used to sit inline after the title, which truncates, so the badge landed at a
  different x on every row.
- The disclosure toggle is a sibling of the row's `Link`, never a child: a
  button inside an anchor is invalid and the two fight over the click.
- Expansion is per-session, **local to the page and not persisted** — same
  stance F12 takes for the file tree, and for the same reason.

Show deeper descendants in the same collapsed group as their nearest
top-level ancestor. Groups order by the parent's recency. An **orphaned** sub-agent (parent
transcript deleted) keeps its marking and leads its own group: filing it under
a parent that isn't in the list would hide it completely, and it is still
readable. `groupSessions` in `lib/sessionGroups.ts` is that fold, unit-tested
apart from the rendering.

The sidebar's inline ten-session list **excludes** sub-agents — its slots are
for sessions you can go back into, and the project page is where the nested
rows live.

**Edge cases.**
- Session file is huge (>100MB) → still index, just lazily.

### Pinning a session

**Right-click a session row or its tab → `Pin session`, or the pin button in the
session header.** A pinned session leads its project's list — in the sidebar's inline list
and on the project page — where recency can no longer push it below the fold. It
is the answer to "the session I keep coming back to keeps sinking", which until
now was solved by leaving a tab open.

**One bit, not an ordinal.** A project's position in the sidebar is a stored
ordinal you drag (F1, ADR-0023/0025); a session's is not, and the difference is
the shape of the list. A session list is dozens of rows sorted by a recency that
moves every turn, with rows arriving from the indexer and leaving when a
transcript does — there is no hand order to preserve, so the whole requirement
is *exempt this row from recency*. Migration 0015's comment says this, because
the next reader arrives holding migration 0011, which removed exactly such a bit
from `projects`.

**Ordering.** Use the same tab, tabless and history order inside both
the pinned and unpinned blocks.

**A pinned parent takes its sub-agents with it.** The sort key is the *group's*
pin, not the row's: `list_sessions` orders by it and the renderer's
`groupSessions` only nests, so a sub-agent travels above unpinned sessions while
never being pinned itself. Sub-agents cannot be pinned — they are not sessions
you go back into.

**Where the control is.** The session's menu and its header, and no third.

- **The session's context menu**, first item — `Pin session` / `Unpin
  session`. The same menu opens on the sidebar row and on the session's tab
  (F16). The row itself carries no button: an affordance on every row of a
  ten-row list is ten affordances competing with the titles, and the boundary
  between the blocks is what says which rows are pinned.
- **The session header**, as an icon-only button for the session you are looking
  at. That is the session you know you want kept, and the sidebar's inline list
  only reaches ten rows, so a pin made days ago is otherwise a fact only the list
  holds. **At rest it shows the state, on hover the action**: a filled pin means
  pinned and an outline pin means not, and pointing at it swaps in what the click
  will do — `PinOff` over a pinned session, the filled pin over an unpinned one.
  Shape carries the state, so colour is confirmation rather than the only signal.
  Absent for a sub-agent, which cannot be pinned.

The project page has no toggle: it ranks with the sidebar's comparator and
names the two blocks (`Pinned` / `Recent`, drawn only when both exist). A group
is ranked by its leading row, so sub-agents move with their parent.

**The boundary is the mark, not a per-row icon.** In the sidebar a rule between
the two blocks; on the project page, where every row already has a rule under it,
the two captions. Two pins with nothing between them and the rest of the list
read as a broken sort. A pin that failed is a toast with the reason
(§ "Error UX"), from the row's menu and from the session header alike.

**Backend.** `set_session_pinned(session_id, pinned)`, then `sessions:changed`
for the project — every list on screen is a `list_sessions` too. `pinned` rides
on `SessionSummary`, joined in the same query for the reason the checkout and
routine marks are: every row that draws it needs it on first paint.

**Indexed sessions only.** A session spawned but never messaged has no
transcript (ADR-0008) and so no row to keep a pin on; it is already at the top of
the list by the live-first rule, so a pin there would buy nothing. Pinning one is
`NotFound` rather than a silent no-op — a pin that quietly did not happen is a
mark you would believe you had made.

**Lifetime.** `session_pins` (migration 0015) is the one session-adjacent table
that carries a foreign key: unlike `session_worktrees` and `session_routines`,
which are written at spawn before the `sessions` row exists, a pin can only be
made from a row that is already listed. `ON DELETE CASCADE` is then the whole of
its lifetime — deleting a session takes its pin, and so does the indexer's reap
when a transcript disappears. A session restored from the trash comes back
unpinned.

### Copying a session's transcript path

**Right-click a session row or its tab → `Copy transcript path`.** The absolute path of the
session's `.jsonl`, on the clipboard. It is the file you feed to another agent,
to `jq`, or to a bug report, and there is no other way to get it from inside the
app: deriving it by hand means knowing that Claude names a project's directory
by dropping the leading `/` from its path and replacing the rest with `-`.

**Backend.** `session_transcript_path(session_id)`, addressed by the store key
recorded when the session was indexed — so a sub-agent's nested
`<parent>/subagents/<id>.jsonl` is right too. The path comes back whether or not
the file is still there; a transcript that has moved since the last scan is one
of the reasons someone is asking where it lives.

**The row or the tab reports, not the menu.** The menu has closed by the time the
clipboard write returns, so whichever it was opened on wears a tick for a moment
after, the same mark the file tree's rows use (F12). When either half refuses there is no tick, and a toast
gives the reason: a copy that failed unsaid is a stale path pasted into the bug
report.

### Deleting a session

**Right-click a session row or its tab → `Delete session` → confirm.** The row is
in the sidebar's inline list under an expanded project — the surface you are
already on when a stale session is in your way. The project page's rows do not
carry the menu yet.

**What it does** (ADR-0027): moves the transcript
`<store dir>/<session-id>.jsonl` to the operating system's trash, along with the
`<session-id>/` directory holding its sub-agent transcripts, and drops the
session's index rows — `sessions`, `messages`, `session_worktrees`,
`session_routines` — in one transaction. `sessions:changed` follows, so the
project page and the sidebar agree without waiting for a poll.

**The trash, not `unlink`.** This is the only action in the app that removes a
user's own work, so it is recoverable by the means they already know, and the
dialog says so rather than warning that nothing can be undone. Restoring the
file from the trash restores the session: the next scan re-indexes it and the
row comes back with its title.

**Backend.** `delete_session(session_id)`. It refuses — `InvalidInput` — while
the session has a live PTY. That is not the path the UI takes: the renderer kills
first, exactly as `useRemoveProject` does, because a kill that fails must leave
the tab standing rather than orphan a running `claude` (ADR-0005).

**Confirming is not optional, and the dialog changes with the session.**

- Idle: names the session and says the transcript goes to the trash.
- Running: says the session will be **stopped** first, and the button reads
  `Stop & delete`. Losing a running agent is a different loss from losing a
  finished transcript, and the button that does it says so.
- With nested Claude sub-agents, name how many go with it. Codex child
  rollouts are separate files and stay readable as orphans.

**The menu stays short: `Pin session`, `Copy transcript path`, a separator, and
`Delete session`.** Opening the session is already the click, so a menu padded
out to look like the project row's would be decoys around the one destructive
thing. That item is `destructive`, the same marking `Remove Project` carries,
and it sits alone below the separator. A tab's menu is this one with `Close
session` added (F16).

**Edge cases.**
- Deleting the session you are looking at navigates to the project page. Same
  rule `useRemoveProject` applies, for the same reason: a route pointing at a
  transcript that is gone renders an error where a list should be.
- Deleting a session with an open tab closes the tab. A tab is only removed by
  closing, and deleting the session *is* closing it.
- A **sub-agent** row has no `Delete session`. It is not a session you can go
  back into, its file belongs to its parent's directory, and deleting one alone
  would leave a hole its parent's transcript still references. Delete the parent.
- The trash can refuse — a store on a filesystem without one, a `$HOME` on
  another mount. The error is shown and **nothing is deleted**; there is no
  `unlink` fallback, since quietly turning a recoverable delete into a permanent
  one is the surprise the decision exists to avoid.
- **The delete drops the tab before the trash answers**, so the dialog belongs to
  the strip and not to the tab it was opened from. A refusal still says why, even
  when that was the last tab.
- A session with no transcript yet (spawned, never messaged — ADR-0008) has
  nothing to delete. Its sidebar row has no menu, and on its tab the item is off.
  Closing the tab is what disposes of it.

---

## F3 — Session view (terminal-first)

**Behavior.** Opening an ordinary session starts the embedded terminal (F5)
and shows the view chosen in Settings → Sessions (F11), initially **Terminal**.
The header names the project and session, and its **Session view** select
switches between Terminal and Chat (ADR-0102). The view it opens takes the
focus. Closing it without a choice changes nothing.
Both views share the same live terminal and checkout. Switching views keeps
the terminal connected and preserves scrollback. A sub-agent remains read-only.

### Chat in an agent session

Keep the view per open tab and the unsent draft per session in memory,
including across Codex id adoption. Opening Chat reads the latest conversation once the session is
indexed. Follow new records at the bottom, leave a reader of earlier messages
in place and offer a way back to the latest.

**Chat has two widths**, chosen in Settings → Appearance (F11). **Boxed**, the
default, centres the conversation in a reading column and keeps the composer on
the same measure. **Expanded** gives both the whole width of the session pane,
inside a 24px margin on each side, and everything in the conversation fills it:
prose, code, tables, tool rows and their cards, question cards. Your own message
stays a bubble at the right, as wide as its text and at most 85% of that width.
A reader at the latest reply stays there when the width changes. The sub-agent transcript and
the Markdown preview (F7) keep their own column.

The conversation is one timeline, read backwards in bounded pages. An earlier
page joins above the rows on screen and never replaces them. It is read before
the reader reaches the top, or at once when the rows do not fill the pane, and
what is on screen does not move. Say so when it cannot be read, and wait for
the reader to retry. A page starts at a message, so a run of tools is not cut
in two. Widen a window until its page is full, up to 16 MiB: Claude Code writes
a tool's image twice in one record, so a few screenshots can fill a window.
Rows stay when the latest page moves on. When more arrived than one page holds,
start again from the latest page rather than hide a gap.

Show the speaker and time, render assistant Markdown with the unread reader's
rules for web links and web images, and fold tool activity into disclosures. Summarise
a question in plain language and retain its input in the disclosure. Name the
agent once a turn, in a header above what it said and did. A reply shows its
copy action and its time under it, on hover or keyboard focus. A
human message carries no name, because its side says who wrote it: it sits at
the right of the column, and shows its copy action, date and time under it on
hover or keyboard focus. File
links in replies and standalone `@path` lines in a message can open the
viewer at a line on click. Resolve them inside the active checkout through
the file tree. An `@path` line outside it shows as a reference that does not
open. Never fetch an image from the web, and never open a linked file on
render. The images a reply names are the one thing read from the disk without
a click, and only from the folders below. Allow
copying a message or code block. Skip internal instructions, reasoning and
metadata. Mark transcript interruptions as notices. Claude Code records some
turns the human did not type as shown, in marker tags. A background task's
notification is a notice with its summary, never a message from the human. Say
whether the task completed, failed or was stopped. News of one that has not
ended, a sub-agent waiting on its own tasks included, never claims success.
What arrives while Claude Code works is recorded as an attachment and not as a
turn. Show those notifications and the human's own messages where they
arrived, and skip the ones marked internal or from another agent. A
notification inside a turn does not name the agent again. A
slash command or a `!` command reads as it was typed, and what it printed is a
result of its own that opens, outside the agent's runs.

**A message shows the images it was sent with**, above its text, for both CLIs.
Take them from the transcript, one at a time, after the page itself has loaded.
Every frame has one size, before and after its image arrives, so the page does
not move under the reader. Clicking one opens the larger preview. Remove the
CLI's `[Image #1]` markers from the start of the text, where they only repeat
the images. Keep one inside a sentence, and give its image that name. An image
that cannot be shown says so in its frame. One the transcript only links to is
never fetched. Leave literal image labels in plain text alone.

**A reply shows the images it names** (ADR-0125). An agent shows a picture by
writing where it is, so its path alone left the human to find the file. Take a
code span that is a path, the target of a link or of `![…](…)`, and an absolute
path in plain words, when it ends in `png`, `jpg`, `jpeg`, `webp` or `gif`. A
name in a code block is a sample or a log and shows nothing. Read up to 16
images a reply, 8 MiB each, from these folders only:

- the session's folder and the checkouts of its repository;
- the temporary folder, where agents keep their scratch files;
- the agent's own folder, its profile's.

A relative path is looked up in the checkout the session works in (F21), then in
the folder it started in. Put the images under the paragraph, list or table that
names them, and leave the path as it was written. Each has a frame of one size,
twice that of a sent image and never enlarged, and clicking it opens the larger
preview. The page says which images are there when it is read, so a frame never
comes or goes under the reader. A path that is outside, or whose file is gone,
stays text with no frame. A file that is there and cannot be shown says so in
its frame. A newer reply that names the same path reads the file again, and an
older one shows what is there now. A sub-agent's report and the unread reader
(F10) show no images.

Colour a labelled code block with the viewer's grammars and theme (F7). A
label is a language id, an alias or an extension. Colour a `diff` or `patch`
block by line with the git hues. Leave a block with no label, or one no
grammar answers to, in plain text. An open tool disclosure colours its code
the same way. Show the plain text at once and add colour when
the grammar has loaded, with no reflow. Selecting or copying gives back the
code as written, tabs included.

**A tool call reads as what it did**, a verb and a target, for the tools of
both CLIs:

| Tool | The row says | Opening it shows |
|---|---|---|
| Shell command | the agent's description, then the command itself | the whole command and its output |
| Read | the file, its folder and the lines asked for | the file's own code, with its line numbers apart |
| Edit, write, patch | the file and the lines added and removed | the diff that was applied |
| Search, list | the pattern and where | the output |
| Web fetch, web search | the address or the query | the prompt and the output |
| Sub-agent | its description and type | the prompt, and the report as Markdown |
| Plan or to-do list | how many steps are done, and the current one | the steps |
| Anything else, MCP included | the tool's name, its server and what it was about | the input as JSON and the output |

A description is the agent's claim about a command, so the command is always
beside it. Codex can wrap calls in a script. Name the command only when it is
the script's one call, and always show the script. An edit takes its diff from
the hunks Claude Code records with the result, and from the call's own input
when there are none. Give no line counts for an edit that failed or was cut.

**An image a tool returned shows in its output**, whichever tool it was. Take
it from the transcript, which holds what the agent saw: the file it was read
from can sit outside the checkout, change or be gone. Read it only when the row
opens, never with the page, and drop it when the row closes. Text that came
with it stays above it. Clicking it opens a larger preview. An image the
transcript only links to is never fetched and keeps the placeholder `[Image]`.
One that cannot be shown says so in its place.

The verb tells the truth about the state: "Running" while the agent works,
"Ran" once there is a result, and the plain verb when the call failed or has
no result. A failed call says so in the row. Claude Code answers a call it put
in the background at once, so that row says it started, never that it is done.

Three or more finished calls between two messages fold into one sentence, such
as "Read 2 files, ran a command", with the number that failed. A call that runs
or waits for approval stays outside the fold, and a question never enters one.
What the reader opened stays open when new records arrive or a run folds. A row
about one file in the checkout also opens it in the viewer, at its line.

**A turn says how long it took, and folds to its answer once it is over**
(ADR-0111). A turn is what the agent did between two moments it stopped. It
opens at a message of the human, or after the turn before it ended, which is
how a background task wakes the agent. It closes where the CLI recorded its
end: Claude Code's `turn_duration` record, Codex's `task_complete` for a turn
that is not inside another, or an interruption, which Claude Code records as a
message and Codex as a `turn_aborted` event. The human's next message closes
a turn whose end was never recorded.

The agent's header carries the turn's state after the name and the time the
agent started on it:

| The turn | The header says | The time is |
|---|---|---|
| The CLI works on it | `Working for 12s` | counted from the turn's first record, by this computer's clock, and never below zero |
| The CLI waits for an answer or an approval | `Waiting for you` | |
| It ended | `Worked for 2m 17s` | the CLI's own count |
| It was interrupted | `Interrupted after 41s` | the span of its records |

A turn the human's next message closed reads `Worked for` with the span of its
records. When that message came while the agent worked, the rest of the turn
is timed from its own records too: the CLI counts such a turn from its first
prompt, which is the time of neither part. A turn whose first record is above
the loaded page says `Working`, `Worked` or `Interrupted` with no time, unless
the CLI counted one: the time arrives with the earlier rows. Every ended turn
shows its time, a one-line answer included. Durations read `42s`, `2m 17s`,
`1h 3m 5s`.

The clock and the CLI's count are two measures. The clock counts every second
since the turn's first record, a wait for the human included. The count is the
CLI's own and can be shorter, so `Worked for` may read less than the clock did.
It reads more when the turn began at a record Chat does not show.

The header is there as soon as the CLI works on a turn that has a row, before
the agent's first record. A turn that ended before the agent said or did
anything has no header. The last turn says nothing after its time when its end
was never recorded and the CLI neither works nor waits. It stays that way when
the CLI works again after it sat at its prompt, or starts: what the CLI does
next is another turn, and the header waits for the row that says so.

An ended turn is folded. What still shows is what the human wrote and decided,
what they were told and the agent's closing reply: their messages, what their
own command printed, a question with its answer and the words that led into
it, a background task's notice and any other notice, and every reply after the
agent's last call. A turn that ended on a call keeps its last reply. The
header's line opens the turn and folds it again, by click or from the keyboard.
It is a control with a chevron only when the fold hides something. An opened
turn reads as a running one does, its runs of calls still folded into their
sentence.

A turn that runs is never folded. The turn the reader follows folds when its
end is read, unless a row of it is open or they had left the latest row since
the last read, by scrolling or by opening a turn above: then it stays open,
because what someone is reading does not close under them. Turns read from history arrive folded. Chat forgets which
turns were opened when it leaves the screen, as it forgets the rows the reader
opened.

Enter sends a prompt, or queues it while the agent cannot take one (see "The
queue"). Shift+Enter adds a line. Leave IME composition alone.
A stopped agent keeps its draft, and Enter says "Session stopped". If the CLI
needs a decision, show the reason above the composer. When only input left in
Terminal is in the way, say so and how to clear it. The header's Session view
select is the one way to Terminal, so the composer repeats no button for it.
Keep the draft on errors.
A turn that ended with a script, an agent or a server still running takes a
prompt like any other (ADR-0110). Claude Code reports `working` for as long as
one runs, so the quiet terminal is the evidence there (F10). A title alone
never is. A failed turn leaves a prompt that takes a message as well (ADR-0116).
Terminal typing, a paste or history recall can leave unsent input. Refuse to
append a Chat prompt to it until submission or cancellation in Terminal.
Claude Code can put a message back in its prompt when it is interrupted. Refuse
there too, and say how to clear it (ADR-0116).
A number typed at a question or an approval is an answer, not unsent input.
Keep this guard on the PTY across renderer reloads, without saving any text.
A successful write hands input to the CLI and returns the reader to the
latest page. Only the transcript confirms a turn.

For a verified live question show the choices and descriptions in Chat
(ADR-0103). Start without a selected answer. Allow keyboard selection, a
custom single-line reply and multiple choices when the question allows
them. Keep each choice local until the user presses the answer button.
A custom reply can take several rows of the terminal. Check all of them against
what was typed, and allow a space or nothing where a row ends.
Advance one question at a time and preserve the CLI's final review when
it has one. With several questions offer previous and next arrows beside the
count, and the left and right keys outside a text field (ADR-0108). An arrow
answers nothing. Keep an unsent choice for the return, and start from the
answer the CLI already has. The review marks a skipped question "Not
answered". Codex has no review, so hold its last answer until the others are
given. Show the recorded result when it arrives. Claude Code can show a
question long before it records it. When the record is missing, read the
question from the live prompt and offer the same card (ADR-0106). Preserve the ordinary
message draft throughout. No interactive answers on earlier questions, unmatched
prompts, title-only signals, permission requests or sign-in dialogs.
On interruption or a changed prompt offer Terminal with no automatic retry.

Stage file and folder references from the tree and line ranges from the
viewer while in Chat. Drag one or more tree rows onto the composer (ADR-0016),
or use Alt+Enter on the focused row. Both gestures use the same selection as
the context menu. The picker accepts any file on this computer (ADR-0121), such
as a PDF in Downloads, and a native drop on the composer any file or folder. A drop
elsewhere does nothing. Keep the whole batch out if a path is unsupported
or exceeds the 32 item limit.
A reference from outside the checkout is labelled "Outside project" and is sent
by its full path. A click previews a file, and shows a folder in the file
manager. The CLI reads it as it would the same path typed in Terminal, which
Claude Code does without asking. The tree, the `@` lookup and the viewer cannot stage one, except for lines
of a file that is already attached that way.
Type `@` at a word boundary to look up files. Use the same bounded directory
listings as the tree. Arrows select, Tab enters a directory, Enter attaches
the highlighted item, and Escape leaves a literal mention. Choosing an item
removes only the lookup text and stages a reference. A lookup never sends.

Type `/` at a word boundary to look up the skills this session can run, as its
own CLI lists them (ADR-0107). Codex also opens the list with `$`. Show each
skill's name, argument hint, source and description. Leave out the CLI's
built-in commands, which can open a dialog that only Terminal shows, and skills
a person cannot call. Match names and aliases, prefixes first. Arrows select.
Enter, Tab or a click inserts the call the CLI reads, `/name` or `$name`, with a
space for arguments. Escape leaves the text. A second `/` makes it a path and
closes the list.

**Enter belongs to the message whenever the list has nothing to add**: the call
is already complete, no skill matches, the list is loading, or it failed. A
match from the middle of a name is offered without being selected, so `/help`
goes to the CLI while Tab or an arrow still reaches `team:ask-for-help`. So is
every match for one of the CLI's own commands typed in full: `/plugin` is not
`plugin-authoring`. Ask the CLI on the first `/`, then keep the answer per
agent, profile and folder and refresh it when it is over a minute old. When it
cannot answer, say why.

Offer removable references and a way to inspect a file before sending. Send paths with optional inclusive line numbers
alongside the text, once, on explicit submission. Recheck existence in the
backend, and F20 scope, including linked worktrees and symlinks, for all but the
references chosen outside the checkout. Refuse one of those that is a symlink. No file
contents are copied into a prompt by the renderer.

Attach up to four PNG, JPEG or WebP images, up to 8 MiB each, as part of
the 32 items. Only the native picker, a native drop and a paste can stage an
image outside the project. Label those images clearly. Show a thumbnail, a
larger preview on demand and a remove button. Wait until local previews
load before enabling Send. Let the user remove an unreadable image without
losing the draft. On Send, let the CLI load
each image via its own paste handler. Wait for the image markers in the
live prompt before continuing. Submit the prompt once, even for an
image-only turn. If the CLI can't confirm a paste, stop and offer
Terminal to inspect or clear any partial draft. Never resend on timeout.

**Pasting an image in the message attaches it** (ADR-0109): a screenshot, an
image copied in another app, or image files copied in the file manager. It is
saved as a file first, because the CLI loads images by path. Hold Send until it
is attached. When the clipboard has text as well, paste the text. When it has
one picture in several formats, attach it once. If the image cannot be used,
say why and keep the draft.

### The queue

**A message sent while the agent cannot take one waits its turn** (#249,
ADR-0116): while it works or starts, asks for something, or holds unsent input
in Terminal. The button reads **Queue** exactly when Enter would queue, and
there is no setting. Each ready prompt takes the next message, in order, one a
turn, with its files and images. This does not need Chat, or the session, on
screen. A queue holds up to 50 messages. One that could not be sent as it is, too
long or with a missing file, stays a draft with the reason.

**The tray** sits between the reason and the composer, and only when something
waits. Its header folds it and says `Queued · N` with what it waits for, such as
"Waits for your answer to the permission". Folded, it also names the next
message. A row shows its message on one line, a chip for its files, its images
or its skill, and **Delete**. **Clear** asks once, with the number.

**It stops when a turn does not finish.**

| Header | When | Goes on with |
| --- | --- | --- |
| `Paused · interrupted` | the turn was cut, from Chat's agent or in Terminal, or its request was dismissed | **Resume** |
| `Paused · failed` | the turn ended on an error | **Resume** |
| `Held · session stopped` | no process runs | a restart, then **Resume** |
| `Held · restarted` | another process took the session, also after an app restart | **Resume** |

While it is stopped, a row's **Send** sends that message alone, and a new message
at a ready prompt goes at once. Neither resumes the rest.

**A message that could not be sent keeps its place** with the reason and
**Retry**, and nothing goes past it. One whose delivery was cut by a reload or a
quit may be in the conversation already. It says so and is never sent again by
itself.

A CLI command can open a dialog instead of starting a turn, and no report says
so. After such a message the next goes only to an empty prompt on the screen.
Without one it stays, and says to close what is open in Terminal.

Closing the tab keeps the queue, and the close question names how many messages
wait. Deleting the session deletes them. They follow a Codex session to its
adopted id (ADR-0062). A pasted image that a message refers to outlives the
daily sweep. Nothing outside the Chat view shows a queue.

### Session controls

**The header has a close `×`**, an `IconButton` at the right
end, swapping to a labelled `Restart` when no PTY is live. Closing kills the
process, disposes the pooled xterm and navigates back to the project — which
is why it is a `×` and not the `Stop` it used to be: `Square` says "halt
something you stay parked on". It opens `CloseSessionConfirm`, the **same
component** a tab's `×` opens (F16), because two confirms for one act drift
apart — and until 2026-08-16 they had, the tab asking and the header not
asking at all. The dead branch needs no confirm and gets none. A kill that
fails still navigates away and **keeps** the session in `terminalStore`, so
the project page's status dot goes on telling the truth about a PTY that may
still be running.

**A git branch badge sits between the project name and the session title**
(added 2026-08-17) — the `GitBranch` glyph plus the branch name, muted, no
border and no background. It says where you are; it is not a control, and
nothing about it is clickable. A long name truncates at `12rem` rather than
pushing the close button around, with the full name on hover, following the
session id beside it.

It is **absent entirely** in all three of the states that are not "on a
branch", none of which is an error: the project has no repository
(`git_status` resolves `repoRoot: null` rather than rejecting — see F13), the
status has not loaded yet, or the repository has no branch to name. That last
case covers both a detached `HEAD` and an unborn branch, and `GitStatus`
carries no head SHA to tell them apart — so the badge stays quiet rather than
guessing "detached". Showing the SHA would need a new field on `GitStatus`.

**It does not reuse `useGitStatus`.** That hook is gated on the right panel
being open, because the Changes tab and the tree's decorations are its only
consumers and closing the panel should stop its 3s working-tree walk dead. The
badge is visible whether or not the panel is, so it has its own observer
(`useGitBranch`) on the **same query key** — one cache entry and one request
per project, two cadences. The badge polls at 30s and on window focus: a branch
changes when someone runs `git checkout`, not on every keystroke the agent
makes. It takes the project path as an argument rather than reading the active
project, so a session opened from search still names its own repository.

**Sub-agent sessions are the exception, and read-only.** A sub-agent
transcript can never be resumed — `claude --resume` probes for a top-level
`<id>.jsonl` and an agent id has none, so "opening" one as a terminal would
spawn a fresh `claude` under the agent's id. Instead the session view swaps
the terminal for a paged transcript rendering: `get_session_tail` (last 100
events, widened by "show earlier"), meta events skipped, message bodies
flattened the way the indexer flattens for FTS. No Stop/Restart buttons —
there is no process. Plain stateless rows honour the freeze that killed the
v1 event viewer:

> **History note.** M1 shipped a full JSONL event viewer (`EventLog` /
> `EventCard`). It was removed in `c6374d6`: mounting 100+ stateful React
> components in a single paint froze the WebKitGTK webview on Linux even
> with tail-pagination. The session view is now terminal-first. The original
> surfaces that rendered session content were
> search results (F4), which show short `snippet()` excerpts, and the
> sub-agent transcript view — both cheap to render and bounded.

**Backend.** Chat uses `read_chat`, `read_chat_image`, `save_pasted_image`,
`send_chat`, `chat_question_input`, `chat_image_input`, `list_skills`, the queue
commands and the `chat:queue` event
(ADR-0102, ADR-0103, ADR-0104, ADR-0106, ADR-0107, ADR-0109, ADR-0110, ADR-0111,
ADR-0116, ADR-0125).
`get_session_tail(session_id, limit)` is
what the sub-agent transcript view reads, and it resolves a sub-agent's
transcript through its parent's directory for Claude or its own indexed
rollout path for Codex. Wait for the session list before launching a terminal
from a deep link so a child cannot start a second agent.

There was an offset-paged `get_session` beside it, kept "available for future
use" after the viewer went. It was never called again and was **deleted on
2026-08-16** (roadmap item 9). Said plainly so it isn't re-added by reflex: a
command that reads a transcript by offset is the shape of the viewer the
history note above says not to rebuild. If a search-hit context preview ever
wants a bounded window around a hit, that is a new command with a hit position
in its signature, not this one restored.

**Edge cases.**
- Malformed line in JSONL → skip and log during indexing; never fatal.

---

## F4 — Full-text search

**Behavior.** Search across the workspace by message body. Keep it simple: one
query string, optional filter to a single project, ranked results. A hit
opens the session in its current or default view (F3) without scrolling
to a particular message.

**Scope: added folders only** (ADR-0011). Indexing is gated on the workspace, so
a conversation in a folder you never added was never parsed and there is nothing
of it to find. This is a real loss of reach and is worth stating plainly: before
ADR-0011 search covered every folder Claude had ever touched, and the moment you
most want that is the moment you can't remember which folder it was. The
recovery path is to add the folder, which re-parses it with progress, and then
search. If that proves to be the wrong trade in use, the fix is small — un-gate
indexing and drop the `project_id IS NOT NULL` clause in `services/search.rs`.

**UI.** The command palette (F32, ADR-0081): while you type, its Sessions
group takes the sessions this index finds, under the title matches, each with
its excerpt. The `/search` route stays, with a field of its own, for a link
that carries a query; it lists hits grouped by session, each with a `snippet()` excerpt and the
matched role. Click a hit → navigate to that session (opens its terminal).

**A hit names its project, not just its session.** Results are workspace-wide,
and a session title on its own doesn't place a conversation: two projects
routinely hold a "Fix the flaky test". The row leads with the project's
`ProjectIcon` and display name — the same name-hashed icon the sidebar and the
tab strip are scanned by — then the session title, then the matched role. The
project's folder is the row's hover title.

**Backend.** `search_sessions(query, project_id?, limit)` → FTS5 over
`messages_fts`, joined to `messages` on the rowid it reads through
(ADR-0053), with `snippet()` + `bm25()` ranking. Returns up to `limit`
(default/cap 200) hits, each
`{ sessionId, projectId, projectName, projectPath, title, role, snippet }`
(`title` JOINed from `sessions`, `projectName` / `projectPath` from `projects`,
for the result label). `projectPath` travels for the row's hover title; the icon itself is hashed
from `projectName` (ADR-0072), so it matches the sidebar's by construction. The
FTS index stores no per-event position, so hits carry no `event_index`.

`messages_fts` carries **no `session_id` and no `project_id` column** — both
live on `messages`, which the query joins on `messages_fts.rowid`. `session_id`
moved there in migration 0020 so that deleting a session's rows is an index
lookup rather than a scan of the whole index (ADR-0053); `project_id` went
earlier and for a different reason. It used to, holding the
encoded directory name, which was stable; a workspace id is not, since removing
a project and adding it back mints a new one and every stored row would be
stale. The project is resolved through `sessions` → `discovered_projects` →
`projects` instead — indexed joins, always current (a renamed project is named
correctly in hits indexed before the rename), and the same joins are what scope
the search: they are inner, and a directory with no `project_id` isn't in the
workspace.

**Edge cases.**
- Empty / whitespace query → clear results, no command call.
- FTS special characters → the query is passed as a quoted FTS string so a
  stray `"` or `*` can't error the match.
- Index not yet built (cold start) → results are simply empty until the
  initial scan completes; the sidebar already surfaces `indexer:progress`.

---

## F5 — Embedded terminal

**Behavior.** Launch `claude` (or `claude --resume <id>`) inside an
xterm.js terminal, backed by a PTY in Rust.

**UI.** Main pane, under F3's header — which holds the only controls there, including close `×` (or `Restart` when the process is dead). No toolbar. This line
used to advertise "Resume/Restart, Kill, Copy selection, Search-in-terminal
(`Cmd+F`)". `SearchAddon` is loaded but nothing drives it, so `Cmd+F` is a
keyboard-scheme item (roadmap item 5), not a shipped one.

**Copying a selection** (2026-09-26), in the agent's terminal and the footer
shell alike, since both are one pooled xterm:

- **`Cmd+C` on macOS, `Ctrl+Shift+C` elsewhere**, only while something is
  selected. With no selection the chord goes to the PTY, and a Linux `Ctrl+C`
  is never taken: it is the interrupt.
- **Right-click with a selection copies it** and clears it, instead of opening
  a menu. With no selection the native menu opens as before, and on WebKitGTK
  that menu is how you paste. Its own `Copy` could never work: it is greyed
  out, because the selection lives in xterm's rendered layer rather than its
  textarea.
- Both go through `copyText`, the Tauri clipboard plugin, because WebKitGTK
  refuses `navigator.clipboard.writeText`.

**`Shift+Enter` writes a line break** (2026-10-12), in both terminals. xterm
encodes it exactly like `Enter`, as `\r`, so Claude Code sent the prompt. It now
writes `\n`, the byte `Ctrl+J` sends, which Claude Code inserts as a newline. In
the footer shell readline runs `\n` like `Enter`, so nothing changes there; the
`ESC CR` other terminals use for this would have switched bash into vi mode.
Never while an input method is composing: that key belongs to the IME.

**No scrollbar, and the grid fills the pane** (2026-08-18). Both came out of one
report — a white bar down the right of every session on macOS — and they are
three separate faults that happened to stack in the same 30px.

- **Colour.** The app declared no `color-scheme`, so WebKit painted every
  platform-drawn widget for a white page: scrollbars above all, but also the
  caret, `::selection` and native control internals. Now `dark` on `:root` and
  `light` on `[data-theme="light"]` in `@factorai/ui`, which fixes the same bar
  in the sidebar, file tree, Changes list and viewer.
- **Presence.** `xterm.css` ships `.xterm-viewport { overflow-y: scroll }`, so
  unlike every other scrolling surface in the app the bar was permanent rather
  than on demand. Whether you saw it at all was a *user* setting:
  `AppleShowScrollBars` defaults to Automatic, which means the opaque legacy
  scrollbar when a mouse is attached and the auto-fading overlay one otherwise.
  Now hidden outright (`scrollbar-width: none`). Scrolling still works — wheel,
  trackpad, keyboard — and drawing nothing is what Terminal.app and iTerm2 do.
  This is the one surface exempt from roadmap item 16 (#23)'s "visible enough to be
  usable": that constraint is about panels you navigate by position, and a
  terminal's scroll position is transient.
- **Width, which was neither of the above.** The scrollbar overlaid the grid
  rather than shrinking it (`.xterm-viewport` is `position: absolute; inset: 0`
  over `.xterm-screen`). The dead strip was `@xterm/addon-fit` reserving 14px for
  an **overview ruler** — the decoration minimap — that we never draw in and
  cannot switch off: xterm 5.5.0 spells that option `overviewRulerWidth`, the
  addon reads a nested `overviewRuler.width` from a later core, and the
  `|| 14` fallback therefore fires every time. That cost about two columns of
  every terminal on every platform. The addon is gone; `Terminal.tsx` sizes the
  grid itself from rendered geometry, with `proposeGeometry` as a pure, tested
  function. Measured on the browser lane: the grid went from 983px to 999px of
  1002px available, the remaining 3px being sub-cell remainder.

**The last column, at a fractional zoom** (2026-08-20). Characters cut in half
down the right edge of the pane at 120%. Neither the sizing above nor a lost
column: xterm's DOM renderer sets each row to exactly the grid's width with
`overflow: hidden`, then makes the text fill it by giving every span a
`letter-spacing` of `cellWidth - measuredCharWidth`. The two inputs are measured
differently — `cellWidth` from `OffscreenCanvas.measureText` (nominal, and
zoom-invariant), `measuredCharWidth` from laying out 32 characters and reading
the **integer** `offsetWidth`. At zoom 1 that run reads 250px for 249.61 and the
correction comes out negative, so the text is narrower than the grid; at 1.2 it
reads 249 for 249.51 and the correction is positive, so every character is drawn
0.0157px too wide. Over 130 columns that is 2px more text than the row will
show, and the last glyph loses a quarter of itself. Whether it happens is a coin
flip on where `32 x advance` falls against an integer — in WebKitGTK, zooms 1.2
and 1.5 clip and 1.0 and 2.0 don't, which is why this never reproduced at 100%.

The fix is 8px of horizontal slack on the row's clip box rather than a chase
after the metric — the terminal's own `p-2`, which the container now also
declares `overflow-hidden` so the spill cannot leave the pane. Measured in the
renderer under WebKitGTK at zoom 1.2: the worst row (114 spans, a colour change
per character) went from 3.11px past its clip box to 4.88px inside it. Rows
still clip vertically, deliberately: nothing accumulates down a column, and a
tall glyph should be cut rather than bleed into the row below.

Each site carries the full reasoning — the two CSS files and the sizing section
of `Terminal.tsx`.

**One xterm per session, and it never leaves the document** (2026-08-28).
Terminals are pooled: one xterm instance per session, kept for the app's
lifetime, so reopening a session shows its scrollback and its output keeps
arriving while you are looking at something else. What changed is where the
pooled host *lives*. It used to be appended to the pane on mount and
`removeChild`'d on unmount; now every host that has been shown stays in the
pane, stacked, and switching session toggles `visibility`.

The report was **the wheel not scrolling the terminal after a tab switch, on
macOS** — clicking into the terminal restored it, and Linux could not reproduce
it. The strip and the session route share one pane element (switching tab
re-renders `SessionView`, it does not remount it), so the only thing that moved
was the host: measured in the browser lane, six disconnections from the document
per switch. WebKit on macOS routes wheel events on its scrolling thread against
the document's **wheel event region**, built from nodes whose wheel handlers were
registered while connected; a subtree that leaves the document drops out of it,
and xterm's wheel listener lives on `.xterm` inside the host. The scrolling
thread then never hands the event to the page — until a click forces the
main-thread hit test that rebuilds the region, which is exactly the workaround
the report describes. WebKitGTK has no scrolling thread and no region, so the
same DOM churn is invisible on Linux.

Two things were wrong on every platform as well, quietly. A detached element
measures `offsetHeight` 0, and xterm's `Viewport._innerRefresh` keeps running in
the background as output arrives: it recorded that 0 as the viewport height, and
its `scrollTop` write — which a detached element ignores — left
`_ignoreNextScrollEvent` latched `true`, so the first wheel tick after coming
back was swallowed. `visibility` rather than `display: none` because a hidden box
still has layout: the background terminal stays the pane's size and is already
correct when you switch to it, while being neither hit-testable nor focusable.

The pooled xterm is also `open()`ed on a host that is already in the pane, so its
first char-size and render-dimension measurements are taken against a real
layout instead of being corrected by the first fit.

**Hidden output (PERF-04).** Keep parsing bytes, updating scrollback and
acknowledging writes while the renderer is paused. When scrolling
requests another empty selection and the last selection was already
empty, leave the hidden rows alone. A real selection change, including
a clear, must still reach the renderer. On return, show the current
buffer on the first visible frame. Keep the existing focus and
scroll-to-bottom behaviour.

A hidden terminal that is resized, such as the one under Chat, still fits its
pane. xterm redraws it later than it changes the grid, so a fit measures the
cell from the grid the screen was drawn at, not from the current one.

**Backend.** `terminal_spawn`, `terminal_write`, `terminal_resize`,
`terminal_kill`. `terminal:data` events stream output. The same reader parses
`OSC 0` titles out of that stream to tell working from waiting-for-input — see
F10, which owns the rule.

**Edge cases.**
- `claude` not in PATH → three-tier discovery (PATH → login shell →
  candidate probe) per `03-backend-rust.md`. Only fail if all three miss;
  surface the error with a "Set claude path" override hint. Native Windows
  looks for an executable (`.exe`) on `PATH` and in known install folders,
  skipping the login shell. WSL uses Linux discovery, and passes over what it finds on
  a Windows drive (`/mnt/<letter>/`). WSL puts Windows' `PATH` after the distribution's,
  and the script that npm leaves there starts nothing in Linux. An override can name one.
- **`claude` found but nothing *it* runs is** → the session's own `PATH` is
  resolved from the login shell, not inherited from this GUI process, because a
  GUI process has never sourced an rc file and so has neither Homebrew nor any
  version-manager shim in it. Without that, hooks fail with `/bin/sh: bash:
  command not found`, stdio MCP servers fail their handshake with `-32000`, and
  a `statusLine` command fails with no banner at all. See
  `03-backend-rust.md` § `TerminalManager`. **Verify this from a
  Finder-/launcher-started build**: `pnpm dev` from a terminal inherits a healthy
  `PATH` and hides the bug entirely, which is the likeliest way to get a false
  pass on it.
- Process dies → `terminal:exit` event flips status to Stopped; UI shows
  "Process exited (code 1)".
- Window resize during high output → fit + resize requests are coalesced.
- **Window close with live PTYs** → mandatory confirm dialog. Quitting
  always kills all live children (SIGTERM → 500ms → SIGKILL). No orphan
  zombies, ever. The user can cancel the close.

**Links in terminal output — there are two kinds, and both go through one
gate** (the second wired 2026-08-17).

- **Regex-detected URLs**, found in the text by `WebLinksAddon`.
- **OSC 8 hyperlinks**, which the program *declares* by wrapping text in an
  escape sequence. These do **not** go through `WebLinksAddon` at all; xterm
  routes them to `options.linkHandler`, which is a separate wiring.

Both resolve to `onLinkActivated`: **modifier-click only** — Claude Code is a
TUI, and a bare click lands on interactive output often enough that opening a
browser on one would be an ambush — and then out through the shell plugin, never
`window.open`. The same gate for both deliberately: two kinds of link in one
terminal disagreeing about what a click means is worse than either rule alone,
and the ambush argument does not weaken because the program marked the text.

**One click, one open.** A program with mouse reporting on (Claude Code turns
on SGR `?1006h`) receives every click xterm sees unless the selection is being
forced, which is Shift on Linux and Alt on macOS. Ctrl and Cmd do not hold the
click back, so a Ctrl-click on a link reached the program as well as
`onLinkActivated`, and Claude Code opened the link a second time: two browser
tabs (#80). So while the program reads clicks, a Ctrl/Cmd-press **on a link**
is stopped before xterm reports it (`linkClickGuard.ts`): the link opens once,
through us, and the program never sees that press or its release. Every other
click, a plain click on a link included, still goes to the program. "On a
link" comes from the `hover` / `leave` callbacks of all three link paths:
regex URLs, OSC 8 and F19's file paths.

**A click still reaches the program after the window reloads.** A program asks
for the mouse once, as it starts, and the xterm that heard it goes with the
renderer. Rust remembers which modes are on and the new xterm is given them
(ADR-0120). Before that, a session that survived a reload took keys and ignored
every click, on a question or a permission prompt too.

**Leaving `linkHandler` unset was a crash, not a gap.** xterm's own default for
OSC 8 calls `window.confirm` — and `tauri-plugin-dialog`'s injected init script
unconditionally replaces `window.confirm` with
`invoke('plugin:dialog|confirm')`, a command **plugin-dialog 2.7.1 does not
register** (it registers only `open`, `save`, `message`; `dialog:allow-confirm`
survives as a deprecated alias to `allow-message`). So it rejected with *"not
allowed by ACL"*, and before F17's window-level fix that rejection blanked the
whole app. Had it somehow resolved, the default then calls `window.open`, which
is the wrong destination in a webview anyway.

Two consequences worth keeping:

- **`window.confirm` and `window.prompt` are unusable in this app**, from our
  code or anyone's. oxlint's `no-restricted-globals` denies both, so ours cannot
  come back; a dependency's cannot be stopped that way, only survived — which is
  what F17's classification now does. Use a `Dialog` from `@factorai/ui`
  (`components/dialog/CloseSessionConfirm` is the pattern).
- **Claude Code emits OSC 8**, which was an open question in roadmap item 15.
  Confirmed from the CLI binary itself (v2.1.233) rather than deduced from the
  crash — it carries a helper that is nothing but an OSC 8 emitter:

  ```js
  function link(url) {
    if (enableANSIColors)
      return `\x1B[1m\x1B]8;;${url}\x1B\\${url}\x1B]8;;\x1B\\\x1B[22m`;
  ```

  Note `claude --help` emits none, so a casual check says the opposite; the
  login screen is a different code path. So the "true OSC 8" half of item 15 is
  answered and wired, and what remains there is the *file*-link half.

**A third kind of link — a path — is F19**, and it is not OSC 8 either: the CLI
marks up URLs and never paths, so paths are matched by a link provider over the
buffer. Same modifier gate, different destination — the viewer rather than the
shell. F19 owns that rule; this section owns the two URL paths.

---

## F6 — Resume & new session

**Behavior.** Both are the same act: point a PTY at a session id. Opening a
session view spawns `claude` for that id (F5) — resuming it if it has a
transcript, claiming the id if it doesn't. There is no separate resume
button.

**New session** means factorai picks the id first. `start_session(projectId)`
returns it, the UI navigates to
`/projects/$projectId/sessions/$sessionId`, and the terminal mounts and
spawns exactly as it does for an existing session. The id is real from t=0,
so the route is linkable and the status dot works before `claude` prints a
byte. See ADR-0008.

**UI.** Two entry points, both landing you in the new session's terminal
with the cursor focused:

- Sidebar: a `+` on each project row, revealed on hover/focus. It is a
  sibling of the row's `<Link>`, not nested inside it.
- Project view: a `New session` button in the header, which is also what the
  "no sessions yet" empty state offers.

Both are **disabled** when the project's `realPath` is null, with a tooltip
saying so. That is the case that would otherwise misfile: with no cwd to pass,
`claude` boots in `$HOME` and the session lands under a *different* project
than the row that was clicked.

A `realPath` that resolved once but has since been deleted is **not**
pre-disabled — `list_projects` reports the `cwd` recorded in the transcript and
never stats it. `terminal_spawn` refuses that spawn instead, and `Terminal`
prints the error in the pane. **This has to be enforced in the backend**:
`portable_pty`'s `CommandBuilder::cwd` does not fail on a missing directory, it
just starts the child somewhere else — `$HOME` — which silently produces
exactly the misfiling the disabled button exists to prevent. Found in QA, see
the guard in `spawn_with_argv`.

Pre-disabling the button for that case wants a `missing` flag on `Project`,
which F1's grayed-out missing-project state needs anyway; it belongs there, not
here. The backend guard means the worst outcome meanwhile is a clear error
rather than a session in the wrong project.

`Cmd/Ctrl + N` (see "Keyboard shortcuts") is not wired yet.

**Reachability before indexing.** A new session has no `sessions` row until
`claude` writes its transcript and the watcher reindexes, so the project view
**and the sidebar's expanded session list** union `list_sessions` with the live
terminals for that project that have no row yet, showing them at the top as
`New session` with a status dot (`pendingSessions` in `lib/sessionGroups.ts`,
shared by both). Without that union a session you navigate away from is
unreachable until you type in it — and the sidebar, which is where you look for
a session *under its project*, said `No sessions yet` about a project with a
running PTY. The sidebar's per-project count stays index-derived. The session
header shows `New session` until a title exists rather than a bare UUID.

Once the transcript is indexed, `sessions:changed` is what replaces the
pseudo-row with the real one and puts the derived title on the tab — see
`specs/04-frontend.md` § "Projects and sessions: no store". Nothing here may
rely on a poll to notice: the tab strip has none.

**Edge cases.**
- Clicking `+` twice: the second click returns the still-unmessaged session
  from the first, not a second `claude`.
- Abandoning a new session (stop it without typing): it leaves the store, the
  pseudo-row disappears, and nothing was written to `~/.claude`. Returning to
  that URL later claims the id again and boots a working session.
- A session id in the URL that is neither indexed nor live behaves the same
  way — the probe finds no transcript, so it starts rather than errors.

> **Fork removed.** Earlier drafts specced a "fork from event N" feature
> (`fork_session`, copy JSONL up to a chosen event uuid). It was cut from
> the MVP: its only sensible entry point was a right-click on an event in
> the JSONL viewer, and that viewer was removed (see F3). Forking is not on
> the post-MVP list either unless a concrete need resurfaces.

**Backend.** `start_session(projectId)` plus
`terminal_spawn({ sessionId, projectId, cwd })`. The `--resume` vs
`--session-id` choice is the backend's, made by probing for the transcript —
see `specs/03-backend-rust.md` § "Session ids".

---

## F7 — File viewer

**Behavior.** Open a file from the tree (F12) with syntax highlighting, in
Monaco (ADR-0007 — this supersedes the CodeMirror 6 plan).

**Amended by [F26](#f26--editing-and-saving-a-file).** This section said
"read-only" and described a viewer with no edit affordance at all. A text file is
now editable in place with an explicit Save; everything below about how a file is
*opened, resolved, rendered and refreshed* is unchanged, and F26 owns the rest —
the save flow, drafts, the changed-on-disk rule, and the four cases that stay
read-only (binary, truncated, invalid UTF-8, and a diff).

**UI.** A **pane with its own strip of open files**, hosted two ways and
chosen by measurement (ADR-0037). `FileView` stays self-contained and
host-agnostic, which is what makes three hosts possible at all.

- **A column of its own**, between the session and the file panel, whenever the
  shell can hold four columns:
  `shellWidth ≥ sidebarWidth + MIN_SESSION_WIDTH + MIN_VIEWER_WIDTH +
  panelWidth + gutters`, with a 40px dead band so dragging a window edge across
  the threshold does not strobe the layout. `lib/viewerLayout.ts` is the whole
  rule and it is pure.
- **A split under the tree** inside the file panel when it cannot, at the
  panel's own second remembered width — 288px is a good tree and a bad split.
- **The session's floor is 400px** and the viewer's is the same. The session is
  what this app exists to show, so it is the one with a floor the panels cannot
  be dragged through; `MAX_PANEL_WIDTH`'s fixed 600 is gone, and the ceiling is
  now the shell minus everything that is not the panel.
- **Tabs.** One strip, one set of open files **per checkout** (F21) — the paths
  are absolute, so a project with two worktrees is two sets — persisted and
  restored on launch. A single click in the tree or in the Changes list opens a
  *preview* tab, italic, that the next single click replaces; a double-click on
  the row or on the tab pins it. A tab remembers the mode it was read in, so
  one path is one tab whether you came from the tree or from a Changes row.
  `?file=` remains the active file and keeps every property it had: deep link,
  reload and HMR survival, browser-back closes the viewer, and F19's terminal
  links and F20's IDE bridge arrive through it.
- **The viewer survives a navigation** ([ADR-0042](adr/0042-the-open-file-rides-across-a-navigation.md)).
  Switching session, starting a new one, or moving between a project and its
  sessions leaves the pane showing what it was showing: `file` and `diff` are
  carried by a middleware on the root route, rather than by a `search` prop on
  each of the links that navigate. Not `line` / `col` — a position is a one-shot
  instruction to reveal something, not a property of the file being open. The
  two ways out are untouched: a close has already dropped the tab, which is what
  tells the middleware not to carry the file, and browser-back is a history pop,
  which never runs a middleware at all.
- **A change of checkout re-seeds it instead** (F21). The strip is per checkout,
  so when a session in a linked worktree comes to the front the pane shows
  *that* checkout's last file, as it was left, preview included.
- **A change of project closes what it cannot show**
  ([ADR-0043](adr/0043-a-project-switch-does-not-carry-the-open-file.md)).
  The viewer is isolated per project: switching to a project with no file of its
  own on record leaves the pane empty rather than showing the file the last
  project was reading, and that path is never adopted into the new project's
  strip.
- **A change of checkout closes another checkout's file**
  ([ADR-0076](adr/0076-a-checkout-switch-does-not-carry-another-checkouts-file.md)).
  Inside one project, a file carried across is kept only when it belongs to the
  checkout coming to the front — the deepest known checkout whose folder holds
  the path, so a worktree nested in the project's folder counts as its own. A
  file opened in one worktree therefore never lands in another worktree's
  strip, and closing it in one session cannot leave it open in another. A deep
  link survives the two-step resolve of a session in a worktree (the project's
  folder, then the worktree once `gitWorktrees` answers), because the worktree
  owns the file it names. A file outside every checkout has no owner and is
  kept.
- **The modal is the expand, not the default** (ADR-0037). It is reached from
  the pane's header and from nowhere else, for a file too wide to read in a
  column, and closing it puts the file back in the pane rather than closing it.
- Modal header: file name, dimmed parent directory, then copy-path,
  reveal-in-file-manager, open-in-default-app and close — all four **in flow
  on one row**. `DialogContent` takes `hideClose` for this: its built-in close
  button is absolutely positioned at `right-4 top-4` and can never share a
  baseline with a dialog's own toolbar. The pane's own strip carries two
  controls beside the tabs — expand and close — in **one** 36px row rather than
  a header under the tabs, because that column can be 400px wide.
- **`Escape` closes the file the pane is showing** (2026-09-16, user ask;
  [ADR-0047](adr/0047-escape-closes-the-file-tab-that-has-focus.md)).
  From **anywhere in the pane** — the editor, the rendered markdown, a diff, an
  image, the tab strip, the expand control — and from nowhere else: focus in the
  pane is the whole scope, so the terminal keeps its `Escape` and so does every
  surface outside the pane. This reverses the narrower rule ADR-0037 shipped
  with, on the report that a key working only on a tab chip reads as a key that
  does not work — what a reader has focus on is the *file*. **Find takes the
  first press** while its widget is open, so searching and then leaving is
  `Escape`, `Escape`. `Escape` on a tab chip that is **not** the one showing
  closes *that* tab and moves focus to the tab taking its place, so a run of
  them closes a run of tabs rather than dropping focus on `<body>` after the
  first. An unsaved draft answers to F26 exactly as it does for the `×`, closing
  the last tab closes the viewer the way its `×` does, and the other ways out
  are unchanged: the `×`, a middle-click, and `Mod+W` (F28).
- **An open lands focus in the pane** (2026-09-16, user ask;
  [ADR-0048](adr/0048-a-human-open-lands-focus-in-the-viewer.md)). The
  gesture that opens a file is a click somewhere else — a tree row, a Changes
  row, a commit's file list, a `Ctrl`-click on a path in the terminal — so
  without this every key the pane owns is unreachable until the reader clicks
  the file they just asked for: `Escape` closes nothing, `Mod+W` closes the
  *session* tab, and the find forward never fires. Focus goes to the pane
  itself, the same element a close gives it back to, and **not** into Monaco: a
  file is editable in place (F26) and a caret nobody asked for turns a stray
  keystroke into a draft. Two opens do **not** take it, because nobody made
  them: the checkout re-seed above, and the agent's own `openFile` over the IDE
  bridge (F20), which arrives while the human may be typing to the agent that
  sent it. Focus already inside the pane stays where it is, so clicking a tab
  chip leaves the strip focused and the expanded modal keeps what Radix gave it.
- **Reveal is a different question from Open in default app**, which is why it
  is a second control and not a rename of the first. Open hands the file to
  whatever application owns its type; reveal answers *where does this live* —
  and only usefully if the file itself is **selected**, so the reader is not
  left finding the row again in a directory of two hundred.
  `reveal_in_file_manager` (specs/03-backend-rust.md § `reveal`, ADR-0033) does
  the selecting; the label takes the platform's own name for the thing,
  "Reveal in Finder" on macOS, "Reveal in File Explorer" on Windows and
  "Reveal in file manager" on Linux, because a
  control named something other than the menu item a reader already knows is
  one they have to read twice.
- **A failed reveal is a toast** (§ "Error UX"). The two ways it fails are a
  file deleted while it was on screen and a desktop with no file manager at all,
  and neither is distinguishable from a dead button. So is a file or a link that
  no application would open.
- **Right-clicking a tab opens the file's menu** (`FileTabMenu`, #68): Reveal,
  Open in default app, Copy path (absolute), labelled exactly as in the tree's
  menu (F12). It is how the split pane reaches the file manager without
  expanding first — attaching a PDF to an email is reveal, then drag from the
  file manager — and it leaves the pane header as Expand and nothing else.
  File actions only: pinning and closing keep their gestures on the tab. The
  outcome is a transient tick or cross on the tab, as on a tree row, since the
  menu has closed by then; a reveal marks only its failure. `Shift+F10` or the
  Menu key opens it on a focused tab.
- **Footer: `language · size · line count`, as one string**, with the markdown
  toggle to its left and "add to agent context" (F20) at the right. It is a
  `@container` and it degrades in a fixed order, because the viewer's column can
  be dragged to 400px where every label spelled out wants ~570: below 36rem the
  agent control keeps its glyph and drops its label, below 22rem the markdown
  toggle does the same, and the metadata truncates last. Both controls keep a
  `title`, and the agent control's *answer* — "Added to context", "The agent is
  not connected" — is never hidden, whatever the width.
- **`read-only` is gone from the footer** (2026-09-07, user ask). Nothing in the
  viewer is editable and nothing in it suggests otherwise, so the word was a
  fifth item competing for the width the file's own facts need. The label
  survives where it still says something: the project route's CLAUDE.md pane,
  which sits beside an editable one.
- The two footer controls are `Button variant="quiet"` with a 12px glyph, the
  shape `ShellFooter` uses for `+ Terminal` — not `ghost`, whose hover block
  read as the one widget in a row of metadata.
- **F26 adds Save to this row**, and the width order above absorbs it: with the
  agent control it is one of the two things here that *do* something rather
  than describe, so they sit together at the right and keep their glyphs
  longest. The
  `read-only` word comes back only where it is now load-bearing — a file that
  cannot be edited, with the reason (binary, truncated, invalid UTF-8, a plan) —
  which is a different label from the constant one removed on 2026-09-07.
- Monaco config: line numbers on, minimap **off** (noise at modal width),
  **word wrap on** with `wrappingIndent: 'indent'` so reading a file never
  means scrolling sideways, and `automaticLayout: true` — Monaco measures its
  container on create, and inside a dialog that is mid-open-animation that
  measures zero.

**Video and audio** (2026-09-21, user ask;
[ADR-0056](adr/0056-the-asset-protocol-carries-media-one-file-at-a-time.md)).
A fourth branch in `FileView`'s dispatch, beside the image and the PDF: `mkv`,
`mp4`, `m4v`, `mov`, `webm`, `avi`, `ogv`, `mpg`, `mpeg`, `wmv`, `flv`, `m2ts`
and `mts` mount a `<video>`, and `mp3`, `wav`, `flac`, `aac`, `ogg`, `opus`,
`m4a` and `wma` mount an `<audio>`. Before this they reached `read_file`, hit a
null byte in the first 8KB, and got the binary card — the one that says "Cannot
preview binary file", which is a true sentence about the wrong problem.

- **The bytes do not cross the bridge** (ADR-0057). `probe_media` answers with a
  verdict and a URL, and the element fetches the file itself from a **loopback
  HTTP server** that serves the ranges it asks for. This is the one preview
  command that reads no more than 512 bytes: a 2GB recording costs a `stat` and
  a short read. That command is the only thing that publishes a file, so a URL
  the webview can fetch exists only for a file a human opened; the URL names an
  opaque id and carries the run's bearer token, never a path.
  **Not a custom protocol** — ADR-0056 shipped one and ADR-0057 measured why it
  cannot work: WebKitGTK plays media through GStreamer, which never sees a
  scheme handler the WebView registered, so `<video src="asset://…">` fails
  while `fetch()` of the same URL returns the whole file. The server starts on
  the first media file of a run and not before.
- **Routing is by extension and the verdict is the bytes'**, as it is for an
  image — but the verdict is a *looser* one, and ADR-0056 says why. A container
  the sniff cannot name is still played, with the type its extension implies,
  because the webview's demuxer is better than ours. Only bytes that positively
  identify as something else — a picture, a PDF, an archive, an executable,
  text — fall to the binary card. **`.ts` is not in the table**: it is MPEG-TS
  everywhere else and TypeScript in every project this app opens.
- **`.svg` and `.gif` are unchanged** — both are pictures here, for the reasons
  `read_image` already gives.
- **Native controls, and our own footer.** Transport, volume, buffering and
  fullscreen are the webview's, which means they look like GTK on Linux and like
  WebKit on macOS and are correct on both. The footer is `ImageView`'s row:
  `mime · dimensions · duration · size` as one truncating span, with **Open in
  default app** at the right, degrading in the order the footer rules above set
  — the action keeps its glyph longest and the metadata truncates last. Audio
  drops the dimensions. Dimensions and duration are read off the element on
  `loadedmetadata`, never parsed in Rust, for the reason `ImageView` reads
  `naturalWidth`: the browser is about to work it out anyway.
- **Audio is the same view with no picture.** A centred card — the file's own
  icon, its name, the controls beneath — on the stage an image gets. A `<video>`
  element plays a `.wav` perfectly well and shows a black rectangle doing it,
  which reads as a broken video rather than a sound file.
- **Nothing plays until asked.** `preload="metadata"` so the footer can fill,
  no autoplay, no loop, and no position remembered between opens. A single click
  in the tree opens a preview tab, and a preview tab that starts making noise is
  the wrong default in a window whose foreground job is a terminal. `Space` and
  the arrows reach the native controls once the element has focus; the pane
  keeps `Escape`, `Mod+W` and the tab steps, none of which the controls claim.
- **A format the webview cannot decode says which and why.** On the element's
  `error` the player is replaced by a card. `ABORTED` is ignored — it is what a
  close looks like. `NETWORK` says the file may have been moved or deleted.
  Everything else names the container and points at the app that can open it —
  **but only once the transport has been asked**. The element's own code cannot
  tell a missing file from an unplayable one: a file that has gone since the
  probe makes the protocol answer `404`, and the element reports an unusable
  response as `SRC_NOT_SUPPORTED`, the same code it gives a container it cannot
  demux. So the card first fetches one byte and reads the status, and any
  refusal is reported as a file that went away. Blaming the codec for a deleted
  file would be the wrong sentence in an app where an agent moves files under
  the reader; a status that cannot be had at all leaves the codec reading to
  stand. Both carry the
  binary card's own **Open in default app**, and the footer stays — the file's
  facts are still true. This is not hypothetical and it is not uniform:
  **Matroska does not demux in WKWebView at all**, so a `.mkv` that plays on
  Linux gets this card on macOS. There is no transcoding fallback — ADR-0056's
  consequences cover what that would have cost.
- **A webview with no decoders at all never gets an element**
  ([ADR-0059](adr/0059-a-dead-web-process-is-reloaded-not-left-on-screen.md)).
  That state does not produce an error to show — it *kills the web process*, so
  there is no `error` event and the card above never renders. `MediaView`
  therefore asks first: `canPlayType` for five types any working build
  recognises, and only if **all** of them answer empty does it draw the card
  instead of the player, with a sentence blaming the build rather than the file.
  **A check on the webview, never on the file** — `.mkv` answers empty on a
  healthy WebKitGTK and plays anyway, so a per-file version of this would ground
  the one format the card above exists for.
- **On Linux the decoders ship with the app**
  ([ADR-0058](adr/0058-the-appimage-carries-its-own-gstreamer-plugins.md)).
  WebKitGTK decodes through GStreamer, the AppImage carries its own WebKit and
  therefore its own `libgstreamer`, and that library relocates its plugin search
  to the directory it was loaded from — so the host's plugins are unreachable
  from inside the bundle and *every* element goes missing, not some. WebKit does
  not survive that: it connects a signal to the `NULL` factory and the web
  process dies, which is a frozen window rather than the card above. So the
  bundle carries the plugins (`bundleMediaFramework`), and the release workflow
  asserts the elements exist on the runner before building, because the plugin
  copies whatever that machine has and checks nothing. **What plays is pinned at
  release time**, not read from the user's system.
- **Expanding does not mean two players.** `ViewerPane` and `FileViewerModal`
  are both mounted while the modal is open, each rendering its own `FileView`,
  which is invisible for text and two decoders for media. Each host names itself
  through a context; the player that is not on screen pauses and records its
  `currentTime`, and the one taking over resumes at it. Expand and collapse are
  seamless rather than a restart, and nothing changes for text, images or PDFs.
- **In a diff, media shows the working copy and says so.** Gated on
  `diffEditsWorktree(mode)`, which is the existing answer to "does this mode put
  the file on disk on the right": `unstaged` and `head` play it, under a muted
  line reading **"Working copy — media files are not compared"** with the
  inline / side-by-side toggle hidden — absent rather than disabled, because it
  belongs to the editor this does not mount. `staged`, a commit range and F18's
  supplied sides keep the binary message, because those bytes are git objects
  and the asset protocol can only serve a path. A file **deleted** in the
  worktree reaches the probe and is refused by it, so it lands on the binary
  card saying the path is not there — which is a truer sentence than "cannot
  preview binary file" for a file that is simply gone.

**Find — `Cmd/Ctrl+F`** (shipped 2026-09-09). Monaco's own find widget, and
**this section claimed it for a year while it did nothing.** The claim was
untrue for the same reason JSON rendered unhighlighted, one level up:
`editor.api` registers the editor and its API and *no* editor contributions,
and find is a contribution. `monaco.ts` now imports
`monaco-editor/features/find/register` — the feature entry point rather than
`contrib/find/browser/findController`, because it registers the same
contribution *and* carries an upstream patch that takes the widget's controls
out of the tab order while it is hidden. Every service the controller asks for
is already registered by `standaloneServices`, so this one costs nothing but
its own weight. [ADR-0007](adr/0007-monaco-for-the-file-viewer.md)
lists the find widget among the affordances Monaco gives free; that was written
before anyone pressed the key, and it is true only with the import.

- **Monaco's whole keymap, not just the one key.** `F3` / `Shift+F3`,
  `Cmd+G` / `Cmd+Shift+G`, `Ctrl+H` for replace, `Alt+C` / `Alt+W` / `Alt+R`
  for the toggles. All of it is **editor-scoped**, the way `Cmd/Ctrl+S` is
  (F26), so none of it reaches a focused terminal and none of it waits on the
  keyboard scheme in roadmap item 5. Roadmap item 14 (#22)'s *global* `Cmd+G` still
  has to not fire while the find widget has focus, which its own entry already
  says.
- **The pane forwards the key.** Monaco's binding fires only when the editor
  has focus, and the pane has a tab strip and an expand control above it, so
  `ViewerPane` catches `Cmd/Ctrl+F` and opens the widget. Monaco stops the
  event when it handles it itself, so the forward only ever runs for a
  keystroke the editor never saw.
- **`Escape` closes the widget before it closes the expand modal.** Radix
  listens on the document in the capture phase and would otherwise win the
  race against Monaco's editor-level handler, taking the widget and the
  expanded view in one keystroke. Gated on the widget being open, so the first
  `Escape` closes find and the second closes the modal. **In the pane the same
  two presses close find and then the file** (ADR-0047): the gate is this same
  question asked of the same handle, and what the second press reaches is the
  pane's own handler rather than Radix's.
- **Replace and Replace All are kept**, and Monaco hides both on a read-only
  file, which is the four cases F26 already computes. They are buffer edits:
  one `Ctrl/Cmd+Z` back, the tab marks itself dirty, and Save still asks before
  overwriting a change nobody has read. No separate confirmation.
- **The search survives an editor that is re-created**, the way the scroll and
  the selection do. Monaco's `FindController` contributes `saveViewState`, but
  what it saves is the widget's view zone geometry — not whether the widget is
  open and not the query — so the query rides in a ref beside `viewStateRef`.
  The toggles need nothing: Monaco keeps `matchCase` / `wholeWord` / `isRegex`
  in its own storage service, so `Aa` stays pressed across a new editor.
- **Monaco's `find` defaults are kept.** `addExtraSpaceOnTop` scrolls a blank
  row in so the widget never covers line 1, which matters most in a 400px
  column; `seedSearchStringFromSelection` puts the selected symbol in the field
  on open.
- **The diff editor gets find too** (F8, F13), free with the same import, on
  the modified side — reviewing a diff is where you go looking for a symbol,
  and since F26 § "Editing a diff" it is also the side you may be typing in.
- **The widget wears the app's palette, in colour only.** ~20 documented
  `editorFind*` / `editorWidget*` / `input*` keys in `defineTheme` beside the
  seven that were already there; the current match carries the accent at full
  strength with the hue as its border, every other match the same tint at 16%.
  Its *geometry* stays Monaco's — a 24px field where `DESIGN.md` says 32px —
  because the theme keys are API and the widget's internal class names are not.
- **On a truncated file, find searches what was read**, and says nothing extra
  about it: the footer already reads `read-only — truncated` whenever that is
  true. Searching the file that is actually on disk is roadmap item 13 (#21)'s job.
- **The widget needs its icon font, and that is a second import** (fixed
  2026-09-09, found in the real window). `features/codicon/register` is CSS
  only — an `@font-face` for `codicon.ttf` and a class per glyph. Without it the
  widget draws and searches correctly and every one of its nine buttons is a
  tofu box, because Monaco's glyphs are private-use codepoints: a missing font
  is not a missing icon, it is nine identical rectangles.
- **The editor's host element is `relative`, and that is load-bearing** (fixed
  2026-09-09, found in the real window). Monaco renders its hovers — the
  tooltips on the find widget's buttons — into the element handed to
  `monaco.editor.create`, positioned `absolute` at the target's page position
  *minus that element's own*. A `static` container is not the offset parent
  those coordinates assume, so the tooltip resolved against whatever positioned
  ancestor the shell offered and landed above the viewer entirely. The diff
  editor's host carries it for the same reason.

**Find in the rendered markdown preview** (shipped 2026-09-09, user ask).
Monaco's widget belongs to an editor, and a preview is a DOM tree — so the
preview gets `FindBar`, the app's own, **drawn as the widget's twin**: same
corner, same 34px height, same 24px field, same order of controls, same
`1 of 9`, same `Enter` / `Shift+Enter` / `Escape`. A reader toggling between
source and preview should not be able to tell which of the two bars is ours,
which is why this one takes Monaco's field metrics rather than the app's 32px
(`DESIGN.md` § Inputs). It is the shape roadmap item 23's PDF bar takes.

- **The paint is a CSS Custom Highlight registration, not `<mark>` wrappers.**
  The document belongs to `react-markdown`, and wrapping its text nodes is an
  edit React undoes on its next render — silently, and only sometimes. A
  highlight is a set of `Range`s held beside the DOM, so nothing in the tree
  changes and clearing it is one `delete`. Two registrations: the accent at
  full strength for the current match, the same hue at a tint for the rest,
  which is the pair the editor's widget takes. A webview without the API loses
  the tint and keeps the count, the stepping and the scroll.
- **Whole-word is Monaco's rule, not `\b`.** `\b` is a transition between a
  word character and a non-word one, so `\b\(b\)\b` never matches `(b)`.
  Monaco asks whether the character on each side of the match is a word
  character, which matches `(b)` between spaces and still refuses `find` inside
  `finder`.
- **The bar searches whatever is rendered**, frontmatter panel included, which
  is why it is hosted beside `MarkdownView` rather than inside it. It publishes
  the same handle the editor does, so the pane's forward and the modal's
  `Escape` gate work over a preview knowing nothing about which one is mounted —
  and only one ever is, since the editor is unmounted for a preview.
- **No replace.** The preview is a rendering; the buffer it renders is edited in
  the source view, which has Monaco's.
- **The SVG preview does not get one**, and neither do an image or a PDF. An SVG
  preview is an `<img>` of a data URI — there is no text in it to find. The
  PDF's own find bar is roadmap item 23.

**Language detection resolves through Monaco's own registry** — extension,
then exact filename (`Dockerfile`, `Makefile`) — rather than a second
hand-written table beside `lib/fileIcon.ts`. The footer's label is Monaco's
own alias, so `rust` reads `Rust`.

**JSON is registered by hand, and the reason is worth keeping** (fixed
2026-08-17). `basic-languages` carries ~80 Monarch grammars and JSON is the one
common language missing from it — css, html, javascript and typescript are all
there, but JSON ships solely as a language *service*. So `.json` was absent
from the registry entirely, fell through to `plaintext`, and every JSON file
rendered unhighlighted with `Plain Text` in the footer.

The obvious fix does not work: importing the JSON feature's `register` installs
the full mode, whose `jsonMode` statically imports the code-action, hover and
completion providers, which pull editor contributions `editor.api` carries no
services for — the viewer then dies on open with `[createInstance]
CodeActionController depends on UNKNOWN service actionWidgetService`. Turning
the features off via `setModeConfiguration` does **not** help, because ESM
imports are static: the modules load whether or not their providers are used.

So `monaco.ts` registers the language itself and attaches only
`createTokenizationSupport`, the one piece free of the editor's DI graph — it
imports nothing but `jsonc-parser` and returns a plain `TokensProvider`. That
is exactly the syntax highlighting wanted and nothing else: no worker, no
IntelliSense, no red squiggles on a file the reader cannot edit anyway. It is
registered with `supportComments: true` and with `.jsonc` / `.json5` added to
Monaco's extension list, so a commented config tokenises its comments as
comments. **This was invisible to both `tsc` and the smoke suite** and was
found by opening a `.json` file in the dev app; `tests/smoke/file-viewer.spec.ts`
now guards it.

**Markdown.** A `.md` file opens **rendered** (`react-markdown` +
`remark-gfm`, so GFM tables work), with a footer toggle to "View source" and
back. Raw HTML in the document is *not* rendered — react-markdown's default —
so an embedded `<script>` stays inert text; we deliberately don't add
`rehype-raw`. Styling is `@tailwindcss/typography`'s `prose` classes tuned to
the app palette. Links:

- `http(s):` / `mailto:` → handed to the OS, never navigating the webview out
  of the app.
- relative → resolved against the file's own directory and opened **in the
  viewer**, so a README's link to `docs/guide.md` just works.
- `#anchor` → ignored for now.

**Images in a rendered document go through `read_image` too** (fixed
2026-08-19). `![logo](docs/logo.png)` had been rendering as a broken image, and
no amount of correct markdown would have fixed it: a relative `src` is a path on
disk, and the webview has no filesystem origin to resolve one against. So the
`img` handler resolves the `src` the same way a link's `href` is resolved and
reads the bytes through the same command the image viewer uses, arriving as a
`data:` URL — which keeps the "one route into the filesystem" property below
rather than opening the asset protocol for this.

- **A remote `src` is left alone.** The webview can fetch that itself, and a
  shields.io badge in a README is the common case.
- **An SVG comes back through `read_file`**, since it has no magic bytes for
  `read_image` to accept — the same split `SvgPreview` already makes, and it
  gets the same `encodeURIComponent` data URL for the same reason.
- **A missing file leaves its alt text**, in a dashed placeholder, rather than a
  silent gap: the extension may have lied and the backend refused the bytes, and
  either way the caption is the only thing left that says what was meant to be
  there.
- **`data:` and `file:` srcs never arrive.** react-markdown's default URL
  sanitiser replaces them with an empty string, and we keep that default — an
  empty `src` renders the placeholder, because `<img src="">` re-requests the
  document itself.
- **The fragment and query are dropped and percent-escapes decoded**, because a
  `src` is a URL and its target here is a path: `![](my%20logo.png)` is a file
  with a space in its name.

A leading `/` resolves as a **filesystem** path, for images and links alike.
There is no site root here to be relative to, so `/home/me/diagram.png` means
that file.

**Frontmatter is lifted out and laid out as fields** (added 2026-08-24,
ADR-0022). A `---` block at the top of a document is metadata, not prose, and
react-markdown has no plugin for it: the fences parsed as thematic breaks or a
setext heading and every field ran together into one paragraph — the metadata was
on screen and unreadable, which is worse than showing it properly or not showing
it at all. So `splitFrontmatter` takes the block off before remark sees the
document, and it becomes a panel above the prose.

- **Only a closing block counts, and only at the very start.** A document whose
  first line is `---` and which never fences again opens with a thematic break,
  and treating that as broken frontmatter would put a card on every one of them.
  Either fence closes it (`---` or `...`), CRLF and a leading BOM included, and an
  empty block gets no panel — there is nothing to show.
- **It is parsed as YAML, by `yaml`** — not by a regex over `key: value` lines.
  A quoted value with a colon in it, a block scalar, an inline list and a nested
  map are all ordinary in the documents this viewer is pointed at, and a subset
  parser reads those *wrongly* rather than failing on them. Fields keep the order
  they were written (`mapAsMap`, since a plain object reorders integer-like keys).
- **The panel is collapsible, and which way it starts is a preference**
  (`frontmatterOpen`, default open — F11). Somebody working through a spec wants
  `status` and `owner` on screen; somebody reading a document whose frontmatter is
  bookkeeping wants the prose to start at the top of the pane. The chevron is a
  **peek and is not written back** to the preference, unlike the diff viewer's
  inline toggle: that one is a reading mode you stay in, and a setting edited by
  accident is worse than one more click. Collapsed, the header carries the field
  count; open, it does not restate what the reader is looking at.
- **Four shapes, and no more.** A scalar is text, a list is a row of chips in the
  neutral hue (the coloured chips mean something by their colour — they are git
  refs), a nested map is an indented field list of its own, and `null`, an empty
  string, an empty list and an empty map are all *no value* — an em dash, because
  a blank cell reads as a rendering that gave up. A `2026-08-24` stays the string
  the author typed: the core schema this parses under does not make it a date.
- **A URL value is a link handed to the OS**, the same two schemes a markdown link
  hands over and no others. The frontmatter of a spec is where its tracking issue
  lives.
- **A block that will not parse keeps its source**, under a one-line reason, in
  the dashed frame a missing image and a broken mermaid fence get. So does a block
  that parses to something other than a mapping — a bare list is valid YAML and has
  no fields to lay out.

**A `mermaid` fence renders as a diagram** (added 2026-08-24, ADR-0021). The
documents this viewer is pointed at are the ones an agent writes and the ones a
repository already has, and a diagram left as its own source is the one kind of
content where the rendered view is *worse* than the source view — `specs/`
and `specs/adr/` in this repo are the worked example.

- **Only a `mermaid` fence counts.** A fence labelled `mmd`, or one with no label, is
  a code block and stays one. Guessing at unlabelled fences would turn any file
  whose first line reads `graph TD` into a rendering attempt.
- **Mermaid is loaded only when a document has one.** It is ~2.5MB, larger than
  Monaco, and it sits behind a dynamic import a level below the viewer's own
  chunk — opening a README with no diagram in it does not pay for it. See
  `components/viewer/mermaid.ts`.
- **The diagram is drawn in the app's palette**, resolved from the CSS custom
  properties at render time rather than from a second copy of the palette:
  mermaid seeds its derived colours with `khroma`, which cannot parse the
  `oklch()` our tokens are written in, so `mermaidTheme.ts` converts them. The
  seeds are neutral on purpose — a node is the raised surface a code block is,
  not the brand amber. A diagram is content, and content coloured like chrome
  reads as chrome.
- **A fence mermaid cannot parse keeps its source**, under a one-line error, in
  the same dashed frame a missing image gets. Mermaid's own error rendering is
  a bomb glyph with nothing to say which fence produced it, and it is turned
  off (`suppressErrorRendering`) so the failure can be reported in place.
- **Diagrams are rendered, not interactive.** No pan, no zoom; a wide diagram
  scrolls sideways in its own container. `click` directives are inert, because
  `securityLevel` stays at its `strict` default — the same stance as not adding
  `rehype-raw`.
- **A fence occupies no space until its diagram lands.** Same call as
  `LocalImage`, same reason: a placeholder that reflows the page a frame later
  is worse than a beat of nothing.

**Opening.** A **single** click on a file row opens the viewer; directories
still toggle. "Open in default app" moved into the viewer header — it used to
be the tree's double-click, which can't coexist with click-to-open, because
the first click of a double-click opens the modal and the second lands on its
overlay.

**State.** The open file lives in the URL as `?file=<absolute path>`,
validated on the **root** route so every route inherits it (the viewer is
app-level, mounted in `__root` beside `QuitConfirm`). That means reload and
HMR reopen the file, browser-back closes it, and the tab system grows out of
the same place — `?file=` becomes a list of open paths. See
`hooks/useFileViewer.ts`.

**Freshness.** Two halves, both added 2026-08-31, because an agent edits the
file you are reading and the viewer used to show neither the edit you had
closed the file on nor the one landing in front of you.

**Opening re-reads**, and so does switching paths inside the viewer. Every
on-disk read behind it (`read_file`, `read_image`, `read_pdf`, a rendered
document's inline images, and the worktree side of an F13 diff) has
`staleTime: 0`; only a git object named by a full SHA is cached for the life of
the process. These all read with `staleTime: Infinity` on the reasoning that a
file open in the viewer is a snapshot and the refresh path is reopening it. The
second half did not hold: with the key never stale, a reopen was answered from
the cache, so an edit stayed invisible for `gcTime` (5 minutes).
`lib/viewerQuery.ts` holds the two policies.

**And the open file is watched** — `watch_file` on open, `unwatch_file` on
close, `file:changed` in between (see `03-backend-rust.md` § `FileWatch` for the
directory watch, the 250ms debounce and the path-scoped release).
`hooks/useWatchedOpenFile.ts` owns the subscription, mounted at the shell where
`?file=` lives, and invalidates the three read namespaces for the event's path —
its own path, not the one on screen, so a notification that arrives after the
reader has moved on refreshes a cache entry nobody is reading.

**The subscription's lifetime is exactly the viewer's**, which is the whole
reason this is two commands rather than a watcher pointed at the project: with
no file open there is no debouncer thread and no inotify descriptor. Q17 decided
against a watcher for the **tree** and that stands — a recursive watch on an
arbitrary project directory means ignore rules, per-project lifecycle and
inotify limits, and one open file has none of those. The wrong answer is worse
here, too: a stale row in a tree is a row you can click, while stale contents
look exactly like current ones.

**Nothing moves under the reader.** `refetchOnWindowFocus` stays off, so
alt-tabbing refreshes nothing; and a refresh that *does* arrive keeps the place
you were in — the Monaco host saves `saveViewState()` (scroll, selection, folds)
before it disposes the editor and restores it into the new one, keyed by path so
the next file starts clean. A `&line=` position still wins, but only when it is
one the reader has not been sent to yet, so a refresh no longer re-jumps to a
line a terminal link asked for ten minutes ago.

**Backend.** `read_file(path, max_bytes?)` and `read_image(path, max_bytes?)`
— see specs/03-backend-rust.md § `files`.

**Images are rendered**, in an `<img>` fed a `data:` URL from `read_image`.
Three decisions behind that:

- **Base64 through a command, not the asset protocol.** The protocol wants a
  static path scope and the paths here are "whatever project you opened".
  `read_file` already validates this ground, so reusing the command boundary
  costs a 33% encoding overhead and buys not having a second route into the
  filesystem.
- **Routed by extension, decided by magic bytes.** The viewer sends a path to
  `read_image` when `iconKeyFor()` calls it an image — reusing the file tree's
  own classifier so the icon and the viewer can never disagree, and avoiding
  reading a 200MB video to discover it isn't a picture. The *verdict* is the
  backend's, from the file's first bytes: a `.png` that is really a PDF is
  refused and falls back to the binary card, rather than handing the renderer
  a broken image with no explanation. (`RIFF` needs bytes 8..12 too — it is
  also `.wav` and `.avi`.)
- **Oversized images are refused, not truncated**, at a 16MB cap of their own
  — larger than the text cap because a photo legitimately is, and still a cap
  because base64 inflates it again on the way across. Half a PNG is not a
  smaller PNG, it is a decode error, so the "Show anyway" affordance that
  makes sense for text is deliberately absent here.

`svg` is **not** in that set: it maps to its own icon key, has no magic bytes,
and is already legible as source. Rendering it is a separate decision.

**Image controls** live in the view's own footer, not the modal header — the
header's actions are generic (copy path, open externally, close) and belong to
whatever hosts `FileView`.

- **Zoom** steps *multiplicatively* (×1.25), between 0.25 and 8. Additive
  steps would be a quarter of the image at 1× and three percent of it at 8×;
  a constant ratio is a constant apparent step. Deliberately wider than the
  webview zoom in F15 (0.5–2), which rescales the whole UI — this one exists
  to look at a screenshot's pixels. The wheel zooms without a modifier, since
  the pane has nothing else to scroll. **Scale 1 is *fit*, not natural size**:
  the `<img>` keeps `object-contain`, so a huge screenshot starts scaled down
  and a favicon starts alone.
- **Pan** is a pointer drag, enabled only above fit, with `setPointerCapture`
  so a fast drag that leaves the pane keeps panning. The stage is
  `overflow-hidden` with a transform rather than a scroll container — native
  scrollbars would fight the drag for the same gesture. Double-click resets;
  so does clicking the readout, which resets **zoom and pan together**, since
  a reset that left the image in a corner wouldn't look like one.
- **Copy** puts a PNG on the system clipboard.

**The clipboard needs Tauri, and finding that out cost a round trip.** The
obvious implementation is `clipboard.write()` with a `ClipboardItem`. It does
not work: **WebKitGTK doesn't implement `ClipboardItem`**, the promise rejects,
and nothing reaches the clipboard. Verified rather than assumed — after a
web-API copy, `xclip -t TARGETS` still offered text targets only.

**Text goes the same way, since 2026-09-10.** `navigator.clipboard.writeText`
used to work in this webview and stopped: WebKitGTK 2.52 rejects it with
`NotAllowedError: The request is not allowed by the user agent or the platform
in the current context` even straight out of a click handler. So every copy of
text — a SHA, a path, a file's contents, a crash report — goes through
`copyText` in `lib/tauri`, which is the plugin under Tauri and the web API in
the browser-only lane. The permission is
`clipboard-manager:allow-write-text`.

So copy goes through `tauri-plugin-clipboard-manager`, handed **raw RGBA** via
`Image.new`. Not the PNG bytes we already hold: `Image.fromBytes`/`fromPath`
make Tauri decode, which needs its `image-png` feature and *still* wouldn't
cover jpeg or webp. A canvas has already decoded the image for us, so RGBA is
free and format-agnostic — every format copies the same way. The web API is
kept for the browser-only lane, where Chromium does implement it.

No ADR for the new plugin: it is the same class of decision as the shell,
dialog, fs, process and store plugins, none of which took one. The failure
mode is what earns the write-up here, not the dependency.

A refused clipboard write is a toast with the reason, and no tick. A silent
failure means pasting stale content somewhere else and not knowing.

**PDFs are rendered too**, by pdf.js, page by page onto canvas (ADR-0018).

The webview will not do this for us. WKWebView has Apple's PDF viewer built in
and WebKitGTK has nothing, so the one-line `<iframe>` renders on macOS and shows
a blank pane on Linux — F16's drag-and-drop bug with the platforms swapped. So
pdf.js is bundled, along with its worker and the four asset sets it resolves at
runtime (standard fonts, CMaps, WASM decoders, ICC profile), because there is no
network here for any of them to come from. `vite/pdfjsAssets.ts` stages them into
`public/pdfjs/`; ADR-0018 has the rest.

- **Routed by extension, decided by magic bytes**, the same split images get.
  `pdf` is an icon key like any other, so the file tree's icon and the viewer's
  choice cannot disagree. `read_pdf` refuses anything not starting `%PDF-`, and
  a `.pdf` that is really a zip lands on the binary card rather than inside
  pdf.js's parser, which would fail with a sentence about document structure.
- **Its own chunk, below the viewer's.** `FileView` reaches `PdfView` through
  `React.lazy`, so opening a source file loads Monaco and not a PDF
  implementation. `ImageView` stays a static import: a few hundred lines, no
  dependency.
- **Oversized is refused, not truncated**, at 32MB — larger than the image cap
  because a scan legitimately is, and no "Show anyway", because half a PDF is
  not a shorter document.
- **Continuous vertical scroll**, all pages in one scroll container. Every page
  is measured at scale 1 in one pass before anything rasterises, so its box is
  reserved up front and the scrollbar is honest from the first paint; only the
  pages within one of the current page hold a canvas, and the rest keep their
  empty box. A 400-page document costs what a 4-page one does, which is the
  whole reason this isn't `ImageView` with a page number bolted on.
- **Crisp, and fast to zoom.** Canvases rasterise at `devicePixelRatio × zoom`.
  A zoom step re-renders, and a render already in flight is cancelled rather
  than awaited — pdf.js rejects the cancelled one, which is the normal case and
  not an error.
- **Text is selectable**, through pdf.js's text layer over each page. Its
  positioning rules are upstream's, copied into `pdfTextLayer.css` rather than
  imported: `pdf_viewer.css` is 6347 lines of Firefox's own viewer — `:root`
  blocks, XFA widgets, `button` rules — and pulling all of it in to get 145
  lines would land in this app's cascade. A colocated test reads the installed
  package and fails if the copy drifts. There is no find bar yet; see
  roadmap item 63 (#26).
- **100% on open** — one CSS pixel per PDF point, the page at its authored size.
  Fit-width was built first and dropped on the user's call (2026-08-19): a scale
  derived from the pane is a different number in every pane, so the same document
  opens looking different depending on where the panel divider is, and "100%" is
  the one reading that means something without knowing the pane. A page wider
  than the pane can therefore start off-screen to the right; the stage scrolls
  both ways. Zoom steps ×1.25 between 0.5 and 4 — narrower than the image
  viewer's 0.25–8, which exists to look at a screenshot's pixels. Clicking the
  readout returns to 100%.
- **The wheel scrolls; Cmd/Ctrl+wheel zooms.** Deliberately the opposite of the
  image viewer, where a bare wheel zooms because that pane has nothing to
  scroll. This one is a document. Cmd +/− stays with F15's webview zoom.
- **Pages are white paper on the dim stage**, not recoloured for the dark
  theme. A PDF is a fixed-layout artefact; inverting it would turn every
  photograph and chart in it into a negative.
- **An encrypted PDF asks for its password**, in the pane, and forgets it when
  the viewer closes — reopening asks again. A wrong one re-prompts with
  "Incorrect password." Nothing is stored: this app writes no secrets.

**Two bugs found building this, both invisible to type checking.** A single
`GlobalWorkerOptions.workerPort` is *one* Worker and pdf.js takes ownership of
it, so tearing one document down killed the next with "PDFWorker.create - the
worker is being destroyed" — a `workerSrc` URL gives each document its own.
And the fit-width scale this
originally opened at was read off a ref during render, where it is still null on
the render that mounts the pane, so every document opened at 100% instead — with
no error anywhere. Measuring it honestly took `ResizeObserver` state, since the
stage also reads zero wide while the modal is still animating open, the same trap
Monaco's `automaticLayout` note describes. Fit-width is gone now (above), but
both halves of that are true of anything else that measures this pane.

**A changed `.pdf` in the Changes tab keeps `DiffView`'s binary dead end.**
Diffing two rendered documents is a feature of its own — which side, aligned
how, what counts as a change — and it is in roadmap item 63 (#26), not here.

**Edge cases.**
- Binary (null byte in the first 8KB) → "Cannot preview binary file (N
  bytes)" plus an open-in-default-app button. The same card, with the reason
  swapped, is where a failed image read lands.
- Over the 5MB cap → footer says `truncated` and offers "Show anyway", which
  refetches uncapped. Capped and uncapped reads are separate query keys, so
  the second read actually happens.
- Path gone since the tree listed it → "File not found. The tree may be out
  of date — try refreshing it." (the tree has no watcher, by F12's design).
- Empty file → its editor, since it can be typed in (F26). Where it cannot, in a
  preview or read-only, "This file is empty."

---

## F8 — Diff viewer

**Behavior.** Given a file path and two revisions, render a diff in either
inline (unified) or side-by-side mode.

**Amended by [F26](#f26--editing-and-saving-a-file) (2026-09-09).** This
section said "Read-only", and that is true of the sides that are git objects and
false of the one that is a file: `unstaged` and `head` both put the **working
tree** on the right, and it is editable there exactly as it is in the file view.
F26 § "Editing a diff" owns the rule and [ADR-0041](adr/0041-the-worktree-side-of-a-diff-is-the-editable-one.md)
the reasoning; everything below about *what is diffed and how it is rendered* is
unchanged.

**UI.** A third mode of `FileView`, inside the existing viewer modal — not a
separate surface (F7 keeps `FileView` self-contained and host-agnostic for
exactly this). Footer toggle: Inline ↔ Split, persisted.

**How it is opened.** `?file=<path>&diff=staged|unstaged|head`. The only thing
producing those URLs today is the Changes tab (F13) — the earlier plan was a
right-click on an event in the JSONL viewer, and that viewer is gone (F3). Do
not build a diff surface with nothing to open it.

**Backend.** `git_blob(path, head|index)` for the git sides and `read_file` for
the worktree side. Monaco's `createDiffEditor` (ADR-0007) computes the diff from
the two strings.

> **`file_diff` was dropped.** The original spec had Rust precompute a hunk list
> with the `similar` crate, for a renderer that would draw hunks itself. ADR-0007
> replaced that renderer with Monaco, which diffs two strings natively — so the
> command had no consumer and was never built. Removed in ADR-0009.

**Edge cases.**
- Both sides identical → "No changes" rather than an empty editor.
- A side that doesn't exist at its revision (added / deleted file) → rendered as
  empty. `git_blob` returns `None`, which is an answer, not an error.
- Binary on either side → the "cannot preview binary" card, not a diff.
- Very large file → both sides obey `read_file`'s 5MB cap and its `truncated`
  flag; a truncated diff says so rather than lying by omission.
- A side that cannot be written says which kind it is in the footer —
  `index — read-only`, `commit — read-only`, `deleted — read-only` — rather than
  presenting an editor that silently swallows keystrokes (F26).
- The footer names a commit range as `<short> ↔ <short>`. It used to name it
  nothing at all: the label came from a lookup with three entries and F18 can
  open a fourth kind of mode.

---

## F9 — CLAUDE.md & plans

**Rewritten by [F26](#f26--editing-and-saving-a-file).** This section used to
own editing: "CLAUDE.md is editable in-app", an explicit Save with a dirty
indicator, and a diff modal for the changed-on-disk case. All three are now
general — every text file gets them — so F26 holds the model and this section
keeps only what is genuinely specific to these two kinds of file.

**Behavior.** Per project, `CLAUDE.md` and any `.claude/plans/*.md` are files the
tree opens. Editing needs no switch for one path any more, because it is on for
every text file.

**Plans stay read-only, and that is now a deliberate exception** rather than a
side effect of nothing being editable. They are working documents Claude writes
while it thinks; a human editing one mid-plan is editing the agent's scratch
paper, and the footer says `plan — read-only` so it reads as a rule rather than a
missing feature. The path test is `.claude/plans/*.md` under the project.

**Not a side panel tab.** Q18 turned this claimant away because `CLAUDE.md` has a
cheaper home, and that reason is untouched by the strip later growing a third tab
for F18 — the strip is hardcoded either way, and a Memory tab would be a worse
version of something the tree already does.

**What is left to build here** is one button: with no `CLAUDE.md` in the project,
the tree offers **Create CLAUDE.md**, which writes a stub through `write_file`
and opens it. One button writing one known path — not file management (F26 §
"What this does not do").

**Backend.** `list_plans`, `read_plan`. `read_claude_md` and `write_claude_md`
are dropped: the tree reads a path and `write_file` writes one, and a per-file
command pair would be a wrapper the day after it landed.

**Edge cases.**
- No CLAUDE.md → "Create CLAUDE.md" writes a stub.
- A plan opened from the tree → read-only, with the reason in the footer.
- Everything about saving, drafts and on-disk conflicts → F26.

---

## F10 — Status indicators

**Rewritten 2026-08-18** from the clarify-needs interview, on user feedback that
the green dot only means "connected" and cannot tell working from finished. The
previous version of this section described four states derived from "output flow
+ prompt detection" on a 200ms tick. All of that is changed: two of its four
states were never emitted by any code, and the mechanism it named is not the one
that works. The reasoning is here rather than in a commit message; the decision
is [ADR-0015](adr/0015-session-status-from-the-terminal-title.md).

**What it solves.** A live PTY is not one state. Claude is either doing
something, or it has handed back and is waiting for you, and the whole point of
supervising several sessions is knowing which is which without opening each one.
Today every live session is one green dot, which is why closing a session that
finished ten minutes ago still warns you that "any work in progress is lost".

### Behaviour

Four states, for sessions with a live PTY only:

| State              | Means                                                   | Colour            |
| ------------------ | ------------------------------------------------------- | ----------------- |
| `working`          | Claude is doing something                               | green             |
| `awaiting_process` | A background command started by Claude is still running | amber waveform |
| `waiting_input`    | Claude has stopped; it is your turn                     | amber             |
| `stopped`          | the process is gone                                     | grey              |

There is no `idle`: the title cannot distinguish "alive with nothing pending"
from "stopped and waiting for you", so the enum does not pretend otherwise.
`awaiting_process` (added 2026-12-20, issue #75,
[ADR-0077](adr/0077-session-status-reads-the-process-tree-when-the-title-is-idle.md))
is not that state either. It is the one split the title cannot make and the
process tree can: Claude ended its turn with a `run_in_background` command
still running, and it will wake itself when the command exits. There is
no `running` either — the name is now `working`, because its *meaning* changed
and a silent redefinition is worse than a rename. A live PTY sitting at the
prompt used to be `running`; it is `waiting_input`.

### Backend — Claude status reports (ADR-0082)

The [capture matrix](../scripts/qa/osc-status.md) defines two paths.
Only the live Claude PTY reader may answer the first exact OSC 7501 query
at startup, before forwarding the chunk to xterm. The same reader owns a
hidden or tabless session. Replaying a buffer cannot generate input.

- No successful negotiation means the title and process rules below still apply.
- After an answer, plain titles lose their glyph. Wait for a valid root
  report from `claude-code`. Silence, malformed frames, foreign reports and
  child events cannot replace that root. Initial absence and root clear mean
  unknown. Exit always wins and restart forgets all state.
- A root block carries a separate request for permission, a question, sign-in
  or generic input. Only a newer valid root or exit removes it. This is a
  display hint. No report, banner or read action grants permission.
- Check the process tree for idle, done, error and blocked roots. A
  qualifying shell means `awaiting_process` even with a request. Without
  one, idle, done, error and blocked roots read `waiting_input`, and a
  working root with no working child reads `working`.
- **A working root with a working child** (ADR-0089). Claude keeps its root
  `working` until a background child clears, during the turn and after it.
  The PTY decides whether the turn is over. It is busy after about 1 s of
  output with no gap over 500 ms, or at once when the root changes to
  `working`. It is quiet after 3 s without output. While it is quiet, output
  within 150 ms of input or a resize is echo and does not count. The process
  tree is read only once the PTY is quiet:

  | PTY | Under `claude` | Status |
  | --- | --- | --- |
  | busy | anything | `working` |
  | quiet | a qualifying Bash-tool shell | `awaiting_process` |
  | quiet | a reported agent child | `awaiting_process` |
  | quiet | only a server or a shell past the cap without a matching report | `waiting_input` |
  | quiet | a reported shell child the tree cannot classify | `waiting_input` |
  | quiet | only children of an unknown kind, nothing in the tree | `awaiting_process` |

  A child's kind comes from its ID: `b` and 8 lowercase letters or digits
  is a background shell, `a` and 16 hex digits an agent (Claude Code
  2.1.353, `scripts/qa/osc-status.md`). Any other ID is of an unknown kind.
  Child IDs identify records within a PTY only. Never infer a PID from one.

Keep the root idle, done or error signal, and the action-required title of a
Codex that sends no report (F30), separately for F28. Include changes in the
atomic status event and snapshot even when execution and the pending request
stay the same. They affect navigation, and F31 announces that title as a
request (ADR-0097). They never affect the work guards.

### Backend — legacy title fallback

Claude Code sets the terminal title through `OSC 0` and encodes its own state in
the first character:

```
ESC ] 0 ; ✳ Claude Code   BEL      idle
ESC ] 0 ; ◐ Claude Code   BEL      working    (◐ ◑ alternating, 960ms)
ESC ] 0 ; ✳ Date command  BEL      idle again, title now names the turn
```

So the rule, in `TerminalManager`'s reader as bytes arrive — no polling, no tick:

- first char is `✳` (U+2733) → `waiting_input`
- any other non-empty first char → `working`
- no title yet, or a payload we cannot parse → **hold the previous state**
- from `terminal_spawn` until the first title (~300ms) → `working`
- `terminal:exit` → `stopped`

**The rule is inverted on purpose: enumerate the idle marker, treat everything
else as working.** Only `✳` is load-bearing, so any spinner glyph — present or
future — reads correctly. The alternative is to enumerate the *spinner*,
and that is dead on arrival: the frames an enumeration would match are braille
(U+2800–U+28FF), and against 2.1.234 not one braille codepoint exists in the
binary. An enumerated glyph set also goes stale silently — nothing announces
that the set stopped matching — and we have exactly one source for this state,
so it has to be the one that cannot go stale.

**Two spinners exist and they are different.** The title animates `◐ ◑`
(U+25D0/U+25D1); the TUI *body* spinner is `· ✢ ✳ ✶ ✻ ✽`. Note that `✳` appears
in the body set, so a rule written against the body spinner would read idle
mid-spin. This rule reads the title and nothing else.

### Backend — the process tree, when the title is idle

Added 2026-12-20 (issue #75,
[ADR-0077](adr/0077-session-status-reads-the-process-tree-when-the-title-is-idle.md)).
`✳` means idle, and *which* idle is the process tree's call. `services/proc_tree.rs`
reads the PTY child's tree and classifies it as `Work`, `Server`, `Stale` or
`None` (ADR-0089). It is `Work`, and the session is `awaiting_process`, when all
of these hold for at least one child of `claude`:

- it is a **Bash tool command**. Recognise a shell sourcing
  `…/shell-snapshots/snapshot-…` in its arguments. A command can replace
  that shell with `exec`. Also recognise a direct child with stdout
  or stderr pointing to Claude's task output path,
  `…/claude-<uid>/<project>/<session UUID>/tasks/b<8 characters>.output`
  ([ADR-0090](adr/0090-bash-commands-after-exec.md)). Never read the
  file or its contents. Unmarked helpers such as MCP servers and LSPs
  do not count.
- it is a **direct child** of `claude`;
- **no process in its subtree listens on a fixed TCP port**. A dev server the
  agent started in the background is not something it waits on. A port in the
  kernel's ephemeral range does not count, because a test's own server asks for
  any free port. A port below 32768 is never ephemeral, whatever the range says
  ([ADR-0100](adr/0100-a-server-listens-on-a-fixed-port-and-keeps-listening.md));
- it is **younger than 30 minutes**, or Claude is still reporting
  **this Bash task** as working ([ADR-0091](adr/0091-age-of-reported-shells.md)).
  At and beyond the cap, match the task ID on stdout or stderr to a
  working Bash child ID from this PTY. Compare the leaf of the report
  ID. No matching ID means no exception. A cleared report, an unrelated
  command, an agent or an unknown child cannot extend a watcher.

The age must still be readable. Check for listeners even on the first
observation of a reported task past the cap. A report alone never proves
a command is alive. The same rules protect a command during a request,
whose indicator still takes priority.

A listening shell makes it `Server` and an expired one `Stale`, unless another
shell is `Work`. Otherwise the session is `waiting_input`. **Every doubt
answers `waiting_input`**: a false calm mark hides a session that is blocked
on you.

A shell is `Server` only while it listens, until every sample for 10 s has
found the same port open. From then on it is `Server` for the rest of its life and is
not checked again. A gap of more than 5 s between samples, such as a turn,
starts the 10 s again (ADR-0100).

**Legacy limit without negotiation.**
The title reads `✳` while a permission prompt is open, and when Claude ends
its turn with a question. If a background shell that passes the four tests
above is alive then, the session shows the waveform while it waits on you,
for as long as the shell lives, up to the 30 minute cap. Neither the title nor
the process tree can tell the two apart, with no explicit reason available. See
ADR-0077 § Consequences, Negative.

On the legacy path the tree is read on the title's change from working to idle, then every 1.5s
while the title stays idle, so the dot turns amber when the script exits.
Never while working. Linux and WSL read `/proc`; macOS reads libproc and
`sysctl`, with `lsof` for listening sockets. **Claude only**: Codex sessions
(F30) are not read.

**Nothing has to be configured, and nothing is written anywhere.** No hooks, no
settings file, no environment changes, no cooperation from the CLI beyond what it
already does — which is what makes this safe under
[ADR-0004](adr/0004-claude-dir-is-read-only.md).

### UI

Show `awaiting_process` with a steady amber activity waveform on each
surface that displays the status (ADR-0088). Its accessible name and
tooltip are “Waiting on a background process”. When the command ends,
follow the next execution state.

An explicit request wins over every ordinary status, including a session
waiting for its next prompt (ADR-0082). The session row, tab and header name
it. The badge shows a filled amber diamond. The header and tooltip name the
background process when both are present. Project roll-ups include sessions
with no tab. The command palette also considers a request to be waiting on
you. These are display choices. Guards always read execution.

- Sidebar session rows, and sidebar project rows aggregating their sessions
  **attention first** — `request > waiting_input > awaiting_process > working > unknown > stopped`. Same
  precomputed-lookup shape as F13's folder dots, but "worst" means a different
  thing here: for a changed file it is severity, for a session it is who is
  blocked, and the answer is you. A project row ranked `working` first — which
  is how this was built until a screenshot showed it — reads as "busy" when four
  of its sessions are blocked, hiding every one of them. The reverse mistake is
  milder: amber while four sessions hammer away still points at the one to act
  on. A working session resolves itself; a waiting one does not.
- The session header, with the same status indicator.
- **Tab avatars, badged** on the corner, reusing `ProjectIcon`'s existing badge.
  This retires F16's "the avatar, not a status dot" reasoning, which rested on
  every tab being a live PTY and so a row of identical green; that is no longer
  what a live PTY means.

**No status mark animates.** A thin steady outer ring, in the colour of the
mark it surrounds, indicates an unseen reply. The execution mark inside keeps
its meaning (DESIGN.md § Status Dot). Aggregate project badges continue to report execution and requests.

**Tooltip.** The state plus relative last activity: `Waiting for input · 12s
ago`.

### What it unblocks

`CloseSessionConfirm` is shown **only** when the session is `working` or
`awaiting_process`: closing the second kills its background script (ADR-0077),
and `working_count` counts it for the quit guard on the same grounds.
`waiting_input` and `stopped` close without a dialog, which is the ask this
feature came from. `QuitConfirm` is untouched and stays mandatory — losing every
live session at once is a different act, and ADR-0005 decided it.

A request by itself closes like a prompt. A concurrent qualifying command
still requires the usual confirmations. Dismissing a banner, reading the
session and clicking a notification cannot answer the CLI.

### Edge cases

- **A title we don't recognise holds the previous state**, so a Claude release
  that changes the marker degrades to whatever the session last was — and a
  session that never emits a title stays `working`, which is exactly today's
  behaviour. This feature cannot regress the dot to something false; it can only
  stop improving it.
- App closed with live terminals → kill-on-quit means there are none to restore,
  so nothing is stale on next launch.
- Sub-agent transcripts (`subagentOf`) have no PTY and no status dot.

### Verification

Byte fixtures captured from a real session pin the parser: the working→idle
edge, an unknown glyph holding state, and no title staying `working`. Fixtures
are platform-independent by construction, so they prove the parser on both
macOS and Linux CI. `scripts/qa/osc-probe.sh` re-checks the *CLI* — run it after
a Claude update, or on a platform we haven't tried, and read the OSC timeline it
prints.

**Why this is not platform-specific.** factorai pins `TERM=xterm-256color`
itself, so Claude Code's view of its terminal is identical on macOS and Linux and
never reflects the host OS. In the CLI, the title's glyphs are module constants
selected by `isAnimating` with no platform branch, and the writer emits
`SET_TITLE_AND_ICON` with no `TERM`, `isTTY` or platform guard. Elsewhere in that
same file glyphs *are* chosen per platform (`macos ? "⏺" : "●"`), so the absence
here is informative rather than lucky.

### Considered and not built

Kept because each is a thing the next reader will otherwise investigate again.

- **`needs_permission`, via `OSC 777`.** Verified working: `claude --settings
  '{"preferredNotifChannel":"ghostty"}'` makes the CLI emit
  `ESC ] 777 ; notify ; Claude Code ; <message> BEL`, and the messages are
  `Claude needs your permission to use <tool>` (6s after the prompt opens),
  `Claude Code needs your approval for the plan`, `Claude Code wants to enter
  plan mode` and `Claude is waiting for your input`. Dropped by choice: it is a
  fourth state, a settings file to inject, and `CLAUDE_CODE_DISABLE_NOTIFICATION_PRESENCE_CHECK=1`
  in the child env to defeat the CLI's "are you away from the terminal" gate.
  Reinstating it is additive.
- **`OSC 9;4` progress.** `terminalProgressBarEnabled` (default on) is documented
  in the CLI's own settings schema as "Emit OSC 9;4 progress sequences during
  long operations", and `4;3;` / `4;0;` do bracket a turn exactly. But they only
  appear when the CLI believes it is talking to iTerm2, which means spoofing
  `TERM_PROGRAM` — lying to every child process about its terminal — to learn
  what the title already says.
- **`OSC 21337 TAB_STATUS`.** The CLI has a *structured* status protocol:
  `indicator=#rrggbb;status=Working…;status-color=#rrggbb`, with three states
  `idle | busy | waiting`. It is gated on a function compiled to
  `return !1`, so it is dead code in 2.1.234. **This is the upgrade to take when
  it ships** — it removes the glyph rule entirely and hands us `waiting` as a
  first-class state.
- **Claude Code hooks.** `PermissionRequest`, `Notification` and `Stop` give
  typed events instead of English message text, and would work for sessions run
  outside factorai. But hooks cannot be defined through `--settings`, so it means
  writing into `~/.claude/settings.json` or a project's
  `.claude/settings.local.json`, plus an inbound IPC channel from hook process to
  app. Not worth it for three states the title already provides.
- **Inferring pending questions from transcript tails.** The live request
  signal is independent of whether someone has read a reply (ADR-0082).

### Unread replies (ADR-0083)

Each top-level Claude or Codex session has a read position. A nonblank
timestamped assistant text message advances activity. User input, tool-only
events, reasoning, titles, file timestamps, terminal output, notifications
and status changes do not. Sub-agent transcripts have no separate marker.
On first install or upgrade, history through that instant starts read,
including history discovered later. A newer reply starts unread even if the
session has never been opened, ran without a tab or has stopped.

Mark unseen replies on the status dot, waveform or request diamond in the
sidebar, project list, tab, header, routine runs and palette. When there is
no execution mark, give the unread ring a neutral centre. The ring takes the
colour of its centre. Keep an accessible text alternative. Seeing the current
reply removes the ring without affecting execution, attention or row order. Read the latest
reply from the project list or session header without starting a process.
The read-only view renders the reply as Markdown (GFM) and keeps single line
breaks. Raw HTML shows as literal text.
Web links open in the browser; relative links and images stay text.
The read-only view holds the version opened even if another reply arrives.

Only a visible, focused window can acknowledge a reply. Either the read-only
view has painted that reply, Chat shows the end of it, or the selected terminal
is visible at the live end and shows its ending. A covered, detached, offscreen
or scrolled-back terminal or Chat cannot acknowledge it.

The terminal shows what the agent made of the reply's markdown, so compare the
letters and digits of both and ignore link targets: Claude paints a link as
`text` or `text (url)` depending on the terminal, and Codex as `text (url)`.
Match the last 80. If they are not there, because a table cell wrapped for
example, accept the last block or table cell of at least 12 letters or digits.
Shorter blocks may follow that one, so the ring can clear just before they
paint. Try once more without the numbers of ordered lists, since Claude
numbers a nested list with letters.
A reply shorter than 12 must be all there is on its rows and open with its
bullet or its text, so that "No" never matches a word in the CLI's own text or
a tool's result. Without a match the ring stays and the read-only action
clears it. Acknowledge only that exact version.
Reading never sends input, clears an outstanding request, changes execution
or relaxes a close or quit guard. F31 settings and banner delivery have no
effect. F30 adoption uses the indexed thread id, never a provisional id.

---

## F11 — Settings

**Rewritten 2026-08-17** from the clarify-needs interview roadmap item 4 was
gated on, and **shipped 2026-08-20**. The previous version of this section named
a `/settings` route, four sections and `tauri-plugin-store`; all three are
changed, and the reasoning is below rather than in a commit message.

**What the build settled that the design left open** — three things, each in its
section below: what `installed` means when `--version` doesn't answer, what Save
does with a path nobody blurred, and where the restore switch is actually
honoured.

**The problem it solves is not "the app needs settings".** It is that **three
features in a row have arrived needing somewhere to put a preference and found
nowhere** — the close-confirm toggles, item 31's release channel, and the diff
mode default that had to be parked in `panelStore` with a comment apologising for
it. That is what makes this worth a surface rather than three one-off toggles.

### Where preferences live — three places, on purpose

| What | Where | Why |
| --- | --- | --- |
| Layout state — widths, open/closed, which tab, expanded paths | `panelStore` / `sidebarStore` / `zoomStore`, localStorage | Nobody sets a panel width in a settings page; they drag it |
| User preferences the renderer alone reads | **`prefsStore`** (`factorai.prefs`), localStorage | Synchronous, so no hydration flash |
| Anything **Rust** must read | the SQLite `settings` table | Rust already has the pool, and it is ACID |
| A credential | the system keychain, or a private file where there is none | Never a preference store, and never SQLite (ADR-0094) |

See [ADR-0013](adr/0013-preferences-storage-split.md), which also records
why **`tauri-plugin-store` is removed** rather than finally used.

**`prefsStore` is a fourth store, not a merger of the other three.** The line is
layout versus preference, and it is worth stating because F12 currently promises
the opposite: its `open`/`width` were going to migrate "when F11 lands", written
when `prefsStore` was going to be the only persisted store. They don't. A dragged
width in a preferences file buys nothing and costs a migration.

**One thing does move:** `diffInline`, which is a genuine preference that ended
up in a layout store. It migrates with a **one-time read-across** — `prefsStore`
adopts the value out of `factorai.panel` on first hydration, then `panelStore`
bumps to v2 and drops the key. A boolean is small, but silently resetting a choice
someone made is not the kind of small that is fine.

### The surface

**A medium modal, driven by the URL.**
`?settings=appearance|keyboard|claude|profiles|editor|confirmations|sessions|notifications|routines|advanced|about`,
validated on the root route exactly as `?file=` already is. That is deliberately
both things: the modal keeps the session visible behind it and dismisses on Esc,
and the URL gives deep links, reload/HMR survival and browser-back-closes — which
were the only real arguments for a route.

**Medium, not near-fullscreen.** `FileViewerModal` is that size because Monaco
needs the room. Three short sections in a full-window sheet is settings floating
in empty space. **60 by 47rem (960 by 752px at 100% zoom)**, capped at 92% of the
window's width and 88% of its height. It was 52 by 32rem until 2026-12-22, when
Integrations had grown to three cards and opening one always scrolled: the height
is what one open card needs once its CLI is signed in, or when it is not
installed. A signed-out card, or two open, still scrolls.

**Nav in a left column**, so Appearance and Advanced drop in later without
reflowing a horizontal strip. Not `Tabs`: the panel's strip is three peers you
switch between constantly, this is a table of contents.

**A gear in `TopBar`**, right side, left of the panel toggle. Not a footer:
settings is app-level chrome rather than session or project chrome. Item 6's window controls sit at the
window's outer edge on both platforms, so the gear moves once by a fixed offset
when that lands rather than competing for the same pixels.

**`Cmd/Ctrl+,` is listed in § "Keyboard shortcuts" and is deliberately not wired
by this feature.** Roadmap item 5 replaces the per-shortcut `useEffect` pattern
with a scheme, and adding a seventh one-off that item 5 would immediately delete
is the churn that item exists to end — it would also have to get the
terminal-focus rule right on its own, which is item 5's hard half. The gear is the
discoverable way in, which is the one that matters; the binding arrives with item 5.

### Save, and what that makes load-bearing

**An explicit Save for the whole modal, with Cancel discarding.** Nothing is
written until you press it.

- **Save is disabled until something changes**, so the button *is* the
  unsaved-changes indicator.
- **A dot marks any nav section holding an edit.** With three sections and two
  coming, "something is unsaved" without "where" makes you click through the nav
  to find it — that is the specific failure a multi-section form with one Save
  button invites.
- **Esc and Cancel discard silently.** Both are deliberate gestures that already
  mean "back out", and a confirm-to-discard on top of Cancel is a small absurdity.
- **Click-outside does nothing while dirty.** It is the one dismissal you trigger
  by accident, reaching for the terminal behind the modal.

**An honest wrinkle:** a `Switch` that flips but does not apply until Save is
making a promise it has not kept. That is common in save-based settings and
workable, but it is *why* the two affordances above are not decoration — they are
what keeps the control from lying.

**Save writes SQLite first**, then `prefsStore`. The fallible store gates the
infallible one, so a failed write is a clean no-op with the draft still on screen
and the reason attached — rather than a half-apply where the renderer's
preferences took and the Rust-readable one didn't, with no way to tell which.

### Sections — four

**Claude.** *Superseded 2026-09-22 by F30 § "Settings — the Agents section":
the section becomes one card per agent, and every rule below is kept and
parameterised on the agent. `?settings=claude` stays as an alias of
`?settings=agents`.*

- The detected binary and version as read-only text, from `check_claude_cli` —
  which has been on the bridge since M0 **with no callers at all**, so this is its
  first consumer.
- An override field, **empty, with the detected path as placeholder**. This is the
  one trap in the feature: **prefilling it with the detected path would silently
  convert "auto-detect" into a pinned path** the first time Save was pressed for
  any unrelated reason. Then the day `claude` moves — an npm update, a version
  manager switch — the app points at a path that no longer exists while the
  three-tier probe that would have found it is being overridden by a value nobody
  chose. Unset is a real state and it means "keep probing".
- **Validates on blur** with the same `version_for()` probe the detector uses,
  showing the version or the failure inline. An invalid path **disables Save** with
  the reason: the point of validating before you depend on it is not writing it.
- **Save re-checks a path nobody blurred.** Typing and clicking Save straight
  after would otherwise write a path that had never been probed — blur is where
  the *feedback* happens, not where the guarantee lives. A path already known bad
  greys the button out; an unknown one is checked by Save itself, which fails with
  the reason and writes nothing.
- **A resolved path whose `--version` fails is accepted, and says so.**
  `installed` means the binary resolved, not that it answered: a wrapper script or
  a hanging `--version` is a real state, and letting a version probe veto a binary
  that spawns sessions perfectly well would be the same mistake as `check_cli`
  ignoring the override. The row reads "Found, but it reported no version" and
  Save is enabled.
- **Running sessions are unaffected** and the row says so. The binary is resolved
  at spawn, so there is nothing to restart, and offering to kill live Claude
  sessions as a side effect of editing a text field would be a strange place to put
  that question.
- **A saved override rules out an install** (F30 § "Installing an agent"). It is
  the answer with no fallback, so the agent would be installed and still not
  found. The card says to clear it and save first.

**Editor.** The diff-mode default (inline vs side-by-side), arriving out of
`panelStore`. **The diff footer's own toggle writes the same value**, which it
already did — flipping it there is a choice about how you read diffs, and two
places disagreeing about what "default" means would be worse than one that both
set. A toggle made behind an open modal is picked up the next time it opens
rather than moving under a draft.

Beside it, **whether a markdown document's frontmatter panel starts open** (F7,
default on). This one is the mirror of the diff toggle and deliberately so: the
panel's chevron does *not* write back here, because it is a peek at one document
rather than a mode you stay in.

**Confirmations.** Two switches, both **on by default**: closing a session with
the `X`, and closing a tab by middle-click. They were roadmap item 22 until it
folded into item 4 — they were blocked on *this* surface and nothing else, so the
two ship together — which is also
what gives this modal enough content to be worth opening, and what proves
`SettingRow` against a real group rather than one text field.

**Sessions.** **Default session view** offers Terminal (the initial choice)
and Chat. Save applies the preference when an agent session is next opened,
including restored tabs on first visit. Open tabs keep their own view.
Switching views in the header leaves the saved preference alone. Sub-agents
keep their read-only transcript and shell panes remain terminals.

The switch **Restore open tabs on launch** is on by default
(F16). **Honoured at `terminalStore`'s hydration**, by dropping the persisted
tabs on the way in rather than declining to write them on the way out — so the
switch describes *launch*, and nothing has to be remembered at quit. Turning it
back on does not bring that list back: those tabs were not open, so the next
launch restores what you had then, and a shadow copy of a list nobody is looking
at would be a second source of truth for one boolean's sake. Added 2026-08-18, and it is the one section here whose feature shipped
first — restore landed unconditionally because this surface did not exist yet, so
the switch arrives after the behaviour and must default on or it changes what
people already have. The heading is *Sessions* rather than *Startup* because the
unit of work in this app is a session and this is where the next per-session
preference goes; a startup section would describe when a preference applies
rather than what it applies to.

**Notifications.** Added 2026-12-20 with F31, directly after Sessions because it
is about the same unit of work: how a session reaches you when you are
elsewhere. A master switch, **on by default**, then one switch per kind of
notification, drawn from F31's table rather than written out here, so a kind
added there has its row without this section changing. The kind switches are
disabled, not hidden, while the master is off, and keep their values. Last, a
**Send test** button with one line saying where the OS keeps its own switch.
The button sends at once, not on Save, and ignores the switches above it: it
tests whether a banner can reach you at all, which is the only answer there is
to a permission the OS will not report (F31 § "Permission"). `prefsStore`,
because only the renderer reads them. The issue this came from put the switch
in Sessions; the owner asked for a section of its own.

**Dictation.** Added 2026-12-26 with F35, after Notifications. Five rows:

- **Dictation**, on by default. Off, Chat has no microphone button and the
  shortcut does nothing. The rows below keep their values and are disabled, except
  for deleting a model, which is when its disk space is wanted back.
- **Shortcut** shows the keys in force, an unsaved edit included. **Edit** opens
  Keyboard with that row focused, so there is one place that records a chord.
- **Microphone**: the system default, or one of those connected. The list is read
  again each time it opens. One that was chosen and is not connected keeps its
  name in the row, which says that the default is used until it is back.
- **Speech model**: two radio rows, each with what it is for, its maker and
  licence, and **Download** with its size, the progress with **Cancel**, or
  **Delete**. These write as you click, like Profiles, and leave no dot. Which
  model is chosen waits for Save. Choosing one does not download it, and
  downloading one does not choose it.
- **Language**: what Whisper is told, **Detect automatically** by default. It is
  disabled for Parakeet, which takes no hint, and keeps its value meanwhile.

On a computer that cannot run the models only the first row is there, off and
disabled, and says why.

**Appearance.** One switch, added 2026-08-29: **24-hour clock**, on by default.
Off shows AM/PM. It is what every surface that prints a clock reads — a
routine's schedule, its next run, the graph's absolute timestamps and the
routine editor's own time field, which is a hand-built control precisely so it
can follow this rather than the browser's locale (F22). This is the section
that was "absent until it has content".

Above it, since item 32 (#28): **Theme**, a `Select` of System, Light and Dark,
`system` by default. System follows the OS appearance and switches with it,
without a reload; a choice holds against the OS. Like every row it applies on
Save. `prefsStore`, because only the renderer reads it; see
[`04-frontend.md`](./04-frontend.md) § Theming for how it is applied.

Between the two, since #241: **Chat width**, a `Select` of Boxed and Expanded
(F3). `boxed` by default, which is what Chat did before the choice existed, so
nobody's conversation moves until they ask. `prefsStore` again, and preferences
saved without the key read as Boxed. **Switch chat width** in the command
palette (F32) moves to the other value and saves it at once, as Switch theme
does.

**Keyboard.** One row per bindable action, added by F28 and sitting directly
after Appearance because both are app-wide chrome you set once, before the
sections that are about the agent. It is the only section whose rows are
*recorded* rather than typed or switched, and the one where Save is doing the
most work: a reassignment steals the chord from whichever action held it, and
that row goes blank in the draft — recoverable by Cancel right up until Save.
See F28 for the map behind it.

**Routines.** Two numbers and a switch, added by F22 and all in the SQLite table
because **Rust** reads them — `RoutineRunner` does, on every tick. *Run missed routines
for up to N hours* is the app-wide catch-up default a routine may override, where
`0` means never run late; *routine sessions at once* is the concurrency cap, and
its description says the thing that is not obvious — the rest **queue and run
late**, they are not skipped. Both are text fields normalised on save the way the
binary override is: a value that is not a whole number in range is treated as
unset rather than written, because a cap of `NaN` reaches the scheduler.
*Open routine sessions in a tab* is the app-wide default for whether a fire puts
its session on the strip, unselected
([ADR-0076](adr/0076-a-routine-may-open-its-session-in-a-tab.md)). It is **off by
default** and stored as no row when off, the way `updates.channel` stores
stable; a routine may override it.

**Integrations.** Added 2026-12-21 for #92, between Routines and Advanced: the
services factorai reads pull and merge requests (F33, ADR-0082) and issues (F34,
ADR-0094, ADR-0096) from.

**Each service once.** Two groups, headed like Profiles' agent groups:
**Connections** holds one card per service, whatever is read through it, and **On
sessions** holds what sessions do with them. Amended 2026-12-22 for #177: the
groups were kinds of integration, and GitHub would have been in two of them.

A card is **folded to its header the way an
agent's card is** (F30): chevron, mark, name, what it provides ("Pull requests,
issues", "Merge requests", "Issues"), version, badge. A card **opens by
itself when it needs you** (its CLI not connected, or an override set) and
starts folded when all is well; once you fold or unfold it, your choice stands
while the modal is open.

Two cards are drawn from one component: **GitHub**, through
`gh`, and **GitLab**, through `glab` (#142). Each shows the CLI it found, its version, a badge for the
state (`Connected`, `Not signed in`, `Unreachable`, `Not detected`) and one line
per account the CLI's auth status lists, each marked signed in or not. Under
that, the one next step for a state that is not `connected`:

| State | Next step |
|---|---|
| `notInstalled` | **Open cli.github.com** (GitHub) or **Open the glab install guide** (GitLab) in the browser, and **Check again** |
| `signedOut` | `gh auth login` or `glab auth login` and **Open a terminal**, which opens a footer shell in the project in front (F23) with the command **typed and not run** once its prompt is drawn (typed sooner, the terminal echoes it once and the line editor again), and closes the modal so Enter is yours; and **Check again** |
| `unreachable` | **Check again** |

factorai never runs the sign-in itself and never sees its token: the CLI stores
it. With no project in front there is no footer to open a shell in, so the
button is disabled and the row says to run the command in any terminal.

Each card also carries its **override path**, the same field the agents' cards
have, validated on blur and stored as `github.binary` or `gitlab.binary`. The
state is read **each time the section opens**, not on a poll, because the auth
status goes to the network.

Under On sessions, first a switch: **Show pull requests on sessions**, on by default,
in `prefsStore` because only the renderer reads it (ADR-0013). Off, the panel
has no PR tab and nothing asks `gh` or `glab` about pull requests. PRs are still
linked to their sessions, by the transcript and by the agent, and are there when it
is on again.

The third card is **Linear** (#93, ADR-0094). There is no CLI to
lean on, so this is the one place factorai takes a credential: a **personal API
key**, in a password field, with a link to the page of Linear's settings that
creates one and a line saying the Read permission is enough. **Connect** checks
the key with Linear and only then keeps it. A refused key stays in the field to
be corrected, and a connection that already existed is left as it was.

The card names Windows Credential Manager in a native Windows workspace.
In a WSL window it describes the Linux keychain in that distribution. Only
Linux falls back to a private file when there is no keychain (ADR-0098).

**This card writes as you click, like Profiles**: it takes nothing from the
draft, shows no dirty dot, and Cancel does not undo it.

| State | Badge | The card shows |
|---|---|---|
| `notConnected` | Not connected | the key field |
| `connected` | Connected | the workspace, its `linear.app/…` address and the user, and **Disconnect** |
| `keyRejected` | Key refused | the same, that Linear refused the key, and the field for a new one |
| `unreachable` | Unreachable | the same, what went wrong, and **Check again** |
| `keyUnavailable` | Key unavailable | the same, what the keychain said, **Check again**, and the field |

**A key kept in the private file** (a Linux system with no keychain) adds a
notice in every state: the key is unencrypted, and how to move it (a GNOME
Keyring or KWallet with a default keyring, then disconnect and connect again). The card counts that as
needing you, so it opens by itself.

**Disconnect** deletes the key and always ends disconnected. When the keychain
would not delete it, the card says the key may still be stored and to revoke it in
Linear. There is no confirmation: nothing in Linear changes, and a new key
connects again. Like the forge cards, the state is read each time the section
opens, not on a poll.

Under On sessions, after the switch, **Default issue tracker**: Linear, GitHub,
GitLab, By remote (GitHub or GitLab) or None, for the projects that do not choose
their own. GitHub, GitLab and By remote leave out the projects hosted elsewhere
(F34). It is part of the draft and waits for Save. Stored as `issues.default_tracker`; until it is saved once it reads Linear
when Linear is connected and None when it is not.

**Advanced.** Added 2026-09-23, directly above About, with one row: the **update
channel**, a `Select` of Stable and Alpha (F14, ADR-0064). A SQLite setting,
because the update check that reads it runs in Rust; stable is written as *no row*,
so switching back leaves the table as it was. Its description changes with the
choice — alpha says it builds from every green commit on `main`, stable says
leaving alpha never downgrades and you move at the next stable release. Saving a
change runs a check at once outside a dev build.

**About.** The tenth section, added 2026-09-16 and **last in the nav**: the mark,
the name, the build this copy came from, the licence and the people in it. It is
the second section that edits nothing — Profiles is the other — so it can never
be dirty and never shows a dot, and it is last because a table of contents puts
the thing that sets nothing at the bottom. See F29.

**A section is dropped until it has content.** This heading read "three, not
four" until Sessions arrived, and the count is not the point — having content is.
Appearance arrived with the clock setting and Advanced with the update channel;
the theme joined Appearance with its own roadmap item. An empty section reads as
a bug.

**Theme shipped as its own item (32, #28), not as a row of this one**, because a
theme control was three unbuilt things — something to set the attribute, a
second Monaco theme, and Q8's palette→xterm mapper — plus a light-mode pass over
every surface. That pass, on 2026-10-07, corrected the markdown preview (it was
`prose-invert`, near-white on white), the git status colours (fixed Tailwind
500s, under 3:1 on white) and the light Monaco diff; F18's light lane colours
were judged at a 6px pitch and held as written.

**Q3 still stands:** no projects-dir override. `CLAUDE_HOME` is the escape hatch,
and adding a setting for it means superseding Q3 rather than quietly filling in the
Advanced section.

### Backend

`get_setting` / `set_setting`, keyed by a **mirrored `SettingKey` union** — see
[`03-backend-rust.md`](./03-backend-rust.md) § `settings`. The keys: the claude
and codex binary paths, the default agent, F22's `routines.catchup_hours`,
`routines.max_concurrent` and `routines.open_tab`, F14's `updates.channel`
(ADR-0064), F33's `github.binary` and `gitlab.binary` (ADR-0082), and F34's
`issues.default_tracker`.

The override is read by **`find_claude_binary(override)`** rather than
`TerminalManager`'s existing `binary_override` field. That field is documented for
tests, and `check_cli()` calls the finder directly — reusing it would leave the
Claude section reporting "not installed" while spawning worked fine, which is the
one inconsistency this section must not ship with.

### Edge cases

- **No override set, detection failing** → the detected line says so, and the
  field's placeholder falls back to a plain hint. This is the state the section
  exists for.
- **An override pointing at something that is not Claude** → rejected on blur, Save
  disabled. It cannot be persisted.
- **A saved override** is checked for a newer release at once, as another install can have
  another owner (F30 § "An agent with a newer release"). It is one request, and Save
  does not wait for it.
- **An override that was valid and later stops being** → sessions fail to spawn with
  the existing error. The section shows the probe failing next time it is opened;
  clearing the field restores auto-detection.
- **A hand-edited `?settings=nonsense`** → falls back to the first section rather
  than rendering an empty pane, the same rule `?diff=` follows for an unknown mode.
- **Reload with unsaved changes** → the draft is gone, because the draft is not in
  the URL. Consistent with Cancel, and the alternative is persisting state the user
  had not committed.
- **First run** → every preference is at its default and Save is disabled. Opening
  and closing settings writes nothing.

---

## F12 — Project file tree

**Behavior.** Browse the active project's directory on disk in a right-hand
panel. One level loads at a time, when you expand it.

**UI.** `FileTreePanel` lives in the **app shell**, not a route: it stays
open when you go from a project's session list into a session, which is
where a file tree earns its keep — next to a running terminal. Which
project it shows follows the route (`/projects/$id` or
`/projects/$projectId/sessions/$sessionId`); a route with neither says
"Select a project to browse its files."

- **A 36px footer runs along its bottom edge, on every tab**, and under the
  viewer when the panel is split (ADR-0037): indexing progress, or the updater
  when nothing is being indexed (F14), then the zoom controls (F15). It was the
  sidebar's until 2026-12-26 (#231). It is outside the tabs' crash boundary
  (F17), so a tab that will not draw does not take the updater with it. **It
  closes with the panel**, which is closed until someone opens it: an update is
  then in Settings, About (F29), and indexing says nothing.
- Toggled from the `PanelRight` button at the right of the app top bar.
  Open state and width persist (see below). No keyboard shortcut yet:
  `Ctrl+B` is readline's back-a-char and tmux's prefix, so binding it would
  break typing in the embedded claude terminal.
- **The button does not brighten while the panel is open** — changed 2026-08-20
  on user feedback, and it did until then. Every icon in the top bar is one
  colour, `IconButton`'s default; the open state rides on `aria-pressed` and on
  the fact that a 288px panel is either there or it is not. The colour was
  restating the unmissable, and once F11's gear landed beside it the two
  neighbouring icons disagreed about what a header icon looks like.
- **The tabs are icons, and all of them show their names or none does.** Changed
  2026-12-22 (Q18): drawing only the open tab's name moved the other tabs on
  every click. lucide `Files`, `FileDiff` and `GitGraph`, each with its name as
  `aria-label` and tooltip, so a hover and a screen reader say it whether or not
  the word is drawn. The active tab sits on the `secondary` ground. **The names
  appear when every one of them fits**, with the widest count (`99+`) and the
  widest set of buttons (Files has three) counted in, so neither the open tab nor
  the count decides it. **Measured, not a breakpoint**: the font is the system's,
  and the names differ by tens of pixels between machines. An invisible copy of
  the header at its widest is what the header's width is compared with. It comes
  to a panel of roughly 340px for three tabs and 480px for five, so at the
  default 288px the strip is icons.
- **Changes carries the checkout's count of changes** beside its icon (`99+` past
  99), whatever tab is open: the rows the Changes groups count, so a
  partly-staged file counts once per group. The tooltip and a screen reader get
  it as words (`Changes · 3 changes`, via `aria-describedby`); the accessible
  name stays `Changes`. It reads the status the tree's decorations already poll,
  so it costs no query.
- Panel header: a `Files | Changes | Graph` tab strip (F13, F18), plus `Issues`
  for a project with an issue tracker (F34) and `PR` on a
  GitHub checkout (F33), then collapse-all,
  refresh, close. **Refresh spins while its refetch is in flight** — added
  2026-08-20; before that a click on a large repository was indistinguishable
  from a click on nothing until rows changed, or didn't. It watches
  `useIsFetching` on the same key it invalidates, so the spin reports work rather
  than reassuring on a fixed timer, and it stops on a **rotation boundary**
  (`animationiteration`, not a timeout): a 20ms refetch is one clean turn instead
  of a one-frame flash ending at an arbitrary angle, and a slow one is a whole
  number of turns. Both the Files and Graph buttons use it; Changes has no button
  because it polls at 3s. The tree keeps its layout, spacing, icons and indentation
  exactly as they are — no indent guides, no folder icons, no compact folders,
  no hover actions. The only thing git adds to the tree is **paint**:
  - a changed file's name takes a status colour (modified, untracked,
    conflicted), from the same `git_status` query the Changes tab uses;
  - a directory containing changes gets a dot — including while expanded, so a
    deep tree still shows which subtree the change is in, and a collapsed one
    tells you where to expand without expanding;
  - `ignored` entries (`node_modules`, `target`, `dist`) are dimmed. The flag
    rides on `DirEntry` from `list_dir`, so this costs no extra call.

  Outside a git repository none of the above renders and the tree looks exactly
  as it does today.
- Row: chevron for directories, language icon for files (ADR-0006), name,
  and a link glyph on symlinks. Single click selects; a directory also
  toggles. Single click on a file **opens the viewer** (F7) — not the OS
  default app: "Open in default app" lives in the viewer's header instead,
  via `plugin-shell`'s `open` (`shell:allow-open` is already granted),
  because the first click of a double-click has already opened the modal
  and the second lands on its overlay.
- **Right-click opens a menu on the row** (`FileRowMenu`), which is how the
  row can have no hover actions and still let you do more than open a file —
  at 288px a permanent control is a permanent accident. Right-clicking also
  **selects** the row, unless it is part of a selection already, which it then
  acts on (F20): what is acted on has to be what you can see. Below
  **Add to agent context** (F20), in order:
  - **Open** — the viewer, same as a click. Disabled on a directory.
  - **Open in default app** — `openExternally`. Enabled on a directory, where
    it hands the folder to the file manager.
  - **Reveal in Finder** / **Reveal in File Explorer** / **Reveal in file manager** — `reveal_in_file_manager`
    (ADR-0033), the same call and label as the viewer's header (F7). Enabled on
    a directory, which comes up selected in its parent. A failure is a toast;
    success marks nothing, because the file manager coming forward already says
    so (#68).
  - **Copy** — `copy_files`: the files themselves on the system clipboard, for a
    file manager or an email to paste. On a selection it copies all of it and says
    how many. Folders too, and the root row when it is the one clicked: in a
    selection of others it is left out. All or nothing: one that is gone is a
    toast that names it, and the clipboard keeps what it had. A symlink is copied as
    what it points to. In a WSL window the paths are the ones Windows opens
    (ADR-0098).
  - **Paste** — copies the files on the system clipboard into the folder that was
    clicked, or beside the file, below. The root row has it. Disabled with nothing
    to paste, and on a folder that links out of the project. In a WSL window it says
    so when the distribution cannot read them.
  - **Copy contents** — the file as text. Disabled, *with the reason in the
    label*, for a directory, a binary, or a file `read_file` returned
    truncated: half a file on the clipboard that looks like a whole one is
    worse than no row at all. The read happens when the menu opens, through
    the viewer's own cache entry, so the disabled state is the truth rather
    than a guess. An image copies as an image (`copyImageFile`), reaching the
    same clipboard bridge the viewer's Copy-image button uses.
  - **Copy absolute path** — `entry.path` verbatim, no `~` collapsing: a path
    you copy is a path you paste into a shell.
  - **Copy relative path** — against the project root, POSIX separators, no
    leading `./`. The root row itself is `.`.

  - **New file…**, **New folder…** — opens a row to name one in, below: inside
    the folder that was clicked, or beside the file. The root row has them.
    Disabled on a folder that links out of the project, which the tree does not
    show the inside of.
  - **Duplicate** — copies it beside itself, below. On a selection it acts on all
    of it and says how many. Disabled on the root row.
  - **Rename…** — turns the row's name into a field, below. It names one file, so
    it acts on the row you clicked however many are selected. Disabled on the
    root row.
  - **Delete** — moves it to the trash after asking, below. Last, and in the
    destructive colour. On a selection it acts on all of it and says how many:
    `Delete 3 items`. Disabled on the root row.

  A copy is acknowledged by a **transient tick on the row**, the pattern the
  viewer's copy-path button already uses: the menu has closed by then, so it
  cannot say so itself. One the clipboard refused is a toast (§ "Error UX").
- **Renaming happens in the row** (#283, ADR-0126). `Rename…` in the menu, or
  **F2** while the row has focus, puts a field where the name is, with the name
  selected up to its extension and a folder's selected whole.
  - Enter renames, and so does leaving the field, as for a sidebar group (F1).
    Another window coming forward is not leaving it: the field waits with what was
    typed. Escape puts the name back.
  - **A refused name keeps the field open with what you typed**, and the reason
    under it: an empty name, one with a path separator, one that is taken, or
    whatever the disk said. Leaving the field with a refused name gives up.
  - **Nothing is ever replaced.** Changing only the case of a name works where
    the disk folds case.
  - It is a rename on disk and not `git mv` (F13, ADR-0009). A symlink is renamed
    itself.
  - **What was on the old path follows**: open tabs, in every checkout; the file
    in the viewer; unsaved edits, whether their tab shows or not; the selection;
    and the folders open under a renamed folder. A diff becomes the file, because
    git still knows it by its old name. The editor opens again on the new path,
    so its undo history and scroll position start over, and a decrypted file
    locks again (F27). The AWS profile chosen for it stays chosen. A path already in a chat draft or typed to an agent is
    text, and stays as it was.
  - **A decrypted file with unsaved edits is not renamed**, and neither is a folder
    it is in. Its text exists only in the view that shows it (F27), so it is the one
    edit that cannot follow. The reason under the field says to encrypt or discard
    it.
  - **What the new name still had from a file that is gone** is dropped: its tab,
    and edits to it that were never saved.
  - **A folder something is using asks first**: a running session that was started
    in it or has moved into it, or a linked worktree it holds (F21). The dialog
    names each and says what breaks, and `Rename anyway` goes on. Cancel goes back
    to the field.
- **A new file or folder is named before it exists** (#285, ADR-0126). The folder
  opens, with a row for the new one at its top that is only a field.
  - **Nothing is written before Enter.** Escape gives it up, and so does leaving
    the field, unlike a rename: a half-typed name is not a file anybody asked for.
  - A name is refused as for a rename, with the reason under the field and the text
    kept. An empty one is too.
  - Leaving it with a click does what the click was for: the row stays until the
    press has ended, so nothing moves under the pointer.
  - A new file is empty and opens in the viewer in a tab that stays (ADR-0037), as
    source and with the caret in it. A new folder is selected, closed, and has
    focus.
  - Unsaved edits left by a file of that name that has gone are kept, since they
    are the only copy. F26's banner says that the file on disk is another.
  - One name, not a path: `a/b/c.ts` does not make the folders on the way.
- **A copy is named after the original** (#286, ADR-0126): `notes copy.md`, then
  `notes copy 2.md`, up to the first free one. The mark goes before the extension; a
  folder has none, whatever dots are in its name, and nor does a link to one.
  - It is what is on disk. Unsaved edits stay with the original (F26).
  - A folder is copied with everything in it, permission bits are kept, and a
    symlink is copied as one.
  - It gets its name once it is whole. While a large one is being made, the folder
    it is built in, `.factorai-copy-…`, can show in the tree, dimmed like anything
    git ignores. One that fails leaves nothing behind, and a toast says why; the
    others of a selection still go on. Quitting in the middle leaves that folder.
  - The copies are selected, and the first has focus. Not when the selection was
    changed meanwhile, or another checkout is on screen.
- **Pasting copies, and never moves** (#288, ADR-0126). It takes files copied in the
  file manager and files copied with the tree's own Copy, and nothing else: an image
  or a text on the clipboard is not a file.
  - A name that is taken gets the next one, as for Duplicate, and so does the rest:
    what a folder's copy holds, and what a failure leaves.
  - A folder cannot be pasted into itself or into a folder inside it.
  - The folder opens, the copies are selected, and the first has focus.
  - **The row asks what is on the clipboard each time the menu opens.** On macOS it
    asks only what kind of thing that is, and the click reads it: the system can ask
    the person about an app that reads the clipboard by itself, and a right-click is
    not a wish to paste.
- **Deleting is a move to the OS trash, and it always asks** (#284, ADR-0126).
  `Delete` in the menu, or **Cmd+Backspace** on macOS and **Delete** elsewhere
  while the row has focus.
  - One dialog, whatever was picked: the name, or the count and the first five
    names, relative to the root; that it goes to the trash and can be restored from
    there; **which files have unsaved edits**, decrypted ones too (F27), since the
    trash does not hold those; and what a folder in use loses, as for a rename.
  - A selection is reduced first. The root row is left out of it, and a folder
    takes what is selected inside it along, so it is one item.
  - **Nothing outside the checkout on screen is ever in it.** The selection is
    dropped when the tree shows another checkout or project.
  - A symlink goes itself, and its target stays.
  - **Then what was open on it closes**: its tabs in every checkout, with the next
    tab shown as for a single close, and its unsaved edits are dropped. Focus goes
    to the folder the row was in.
  - **A trash that refuses is a failure, never a permanent delete** (ADR-0027). The
    rest of a selection still goes. What stayed keeps its tabs and its edits, and
    a toast gives the reason and how many stayed. Windows asks its own question
    about a file its recycle bin cannot take, and a yes there deletes for good.
  - There is no undo here: the trash is the way back.
- **The row's keys work while a row has focus**, and the menu shows them. They
  are not in the keymap (F28), whose actions are the whole window's. A click on a
  file gives focus to the viewer (ADR-0048), so after one they need the row to
  have it back: a right-click, a modified click or Tab does that.
- **The WebView's own context menu is suppressed on app chrome**
  (`useNativeContextMenu`), because it is a browser's: measured on WebKitGTK
  2.52.3, right-clicking the panel or the sidebar draws `Back · Forward ·
  Stop · Reload · Inspect Element`. `Reload` there drops every pooled xterm.
  Two exceptions keep it: **the terminal**, where the native menu is a live
  `Cut · Copy · Paste` and pasting into the prompt is the only mouse-driven
  paste a session has (F5), and **text fields**. macOS is unverified.
- Root row is the project's display name, expanded the first time the tree
  is shown for that project. Collapse-all collapses the root too, and
  isn't undone on the next render.
- Resizable by dragging the panel's left edge, 200–600px, keyboard
  accessible via arrow keys on the separator. The scrolling area reserves a
  right-hand gutter so rows never run under the scrollbar — which a long tree
  or a large change set will otherwise produce.

**Backend.** `list_dir(path, root?)` — see specs/03-backend-rust.md
§ `files` for the sorting, `.git` exclusion, entry cap and symlink rules.
`rename_path(path, newName)`, `create_path(parent, name, isDir)`,
`duplicate_path(path)`, `paste_files(paths, into)` and `trash_paths(paths)` —
§ `file_ops`. `copy_files(paths)`, `clipboard_offer()` and `clipboard_files()` —
§ `clipboard`.

**State.** `panelStore` (zustand). `open`, `width` and the tab persist to
localStorage; expanded paths are per-project and deliberately **not**
persisted — a path that existed last session may be gone, and rehydrating
a tree of stale paths is worse than starting collapsed.

**Corrected 2026-08-17.** This used to say the store "migrates behind
`prefsStore` / `tauri-plugin-store` when F11 lands". It doesn't, on both counts:
`tauri-plugin-store` is removed entirely (ADR-0013), and F11 draws the line at
layout versus preference — a width you dragged is not something you set in a
settings page, so it stays here. What *does* leave is `diffInline`, which was
parked here for want of anywhere better and is a real preference; it moves to
`prefsStore` with a one-time read-across, and this store bumps to **v3** to drop
the key (it was already at v2, for `detailHeight`'s raised default).

**Freshness.** No watcher. Each directory query has a 15s staleTime and
opts into refetch-on-window-focus (the app default is off), plus the
explicit refresh button. Pointing a recursive watcher at arbitrary project
directories means ignore rules, per-project watcher lifecycle and inotify
limits — its own feature, not a side effect of this one.

**Edge cases.**
- Project has no resolvable path → "Project folder not found on disk."
  The toggle keeps working.
- Unreadable directory → inline `permission denied` row in the tree, not a
  toast.
- Directory over the cap → trailing "… N more entries" row, so truncation
  is visible rather than silent.
- Symlink out of the project → shown with a dimmed chevron, never expanded.
- Empty directory → `empty` row, so an expanded node never looks stuck.

---

## F13 — Changes tab (git status)

**Behavior.** The right-hand panel's second tab lists what has changed in the
active project's repository, and clicking a row opens the diff. Read-only about
*git*: factorai shows you what the agent did, it does not stage, discard or
commit — the terminal beside it already does that better. See ADR-0009.

**That is about the repository, not about the file.** Since 2026-09-09 the
working-tree side of the diff a row opens is editable, and Save writes the file
(F26 § "Editing a diff", ADR-0041). Nothing here touches the index or history;
what changes is the *contents* of a file already changed, which is the same
`write_file` the tree's own rows reach.

**UI.** A `Files | Changes` tab strip in the panel header (the slot F12 left for
it), which **F18 appended `Graph` to** rather than reordering, so Changes keeps
its position. Files is the default; the last tab
chosen persists app-wide in `panelStore`, alongside `open` and `width`. The strip
**never** switches itself because a file changed — the panel sits next to a
terminal you are typing into.

Three groups, in order, each with a count and hidden when empty:

- **Merge Changes** — conflicted paths. First, because during a rebase they are
  the only thing that matters.
- **Staged Changes** — HEAD ↔ index.
- **Changes** — index ↔ worktree.

A row is: file-type icon (the F12 icon set), dimmed parent path, `/`, basename,
`+N −M`, and a status letter. A partly-staged file appears in **both** groups
with its own counts in each — one row per (path, group), which is the only
version where the numbers are true.

**The path leads and the filename ends the run, with the ellipsis between
them** — `frontend/apps/web/src/featu…/person.ts`. Both halves are one 14px
line, the path dimmed and the name at full contrast, and they shrink in
sequence rather than in proportion: the path collapses first, all the way to
nothing if the filename alone needs the row, and only once it is gone does the
filename itself truncate. So the name a row is *for* survives every panel width
down to the width of that name, while the prefix that tells two `index.ts` rows
apart takes whatever is left; a fully collapsed path leaves its separator
behind, so the row reads `/0011-a-project-is-a-…` rather than as a bare name.
Filenames do not line up in a column as a result — each starts where its own
path ended — and that is the trade: the counts and the status letter stay
pinned to the right edge, so the columns that *are* scanned vertically still
are. The full path is in the row's `title`.

Status letters follow git and take their colour from the theme, not from new
hex values — the `--git-added` / `--git-modified` / `--git-deleted` /
`--git-renamed` tokens, which have a value per theme: `M` modified, `A` added, `D` deleted, `R` renamed (the row's
`title` shows `new ← old`; inline it would be a second full path in a row that
already leads with one), `U` untracked, `C` conflicted.

**Scope.** The whole repository, found by walking up from the project root — so
a project inside a monorepo shows changes above itself, displayed relative to
the project as `../packages/types/index.ts`. This matches what an agent actually
does: run in `apps/desktop`, edit `packages/types`.

**Opening a diff.** A row sets `?file=<path>&diff=staged|unstaged|head` on the
URL — the same `__root`-validated param F7 already uses, so reload and HMR
reopen the diff and browser-back closes it. `FileViewerModal` stays the only
host; `FileView` gains a diff mode using Monaco's `createDiffEditor`, with the
inline/split toggle in the footer. The pair depends on the row's group:
`staged` = HEAD ↔ index, `unstaged` = index ↔ worktree, `head` = HEAD ↔ worktree
for conflicted rows (markers and all — there is no 3-way merge editor and no
resolve action).

Left and right sides come from `git_blob(path, head|index)` and `read_file`.
**This is the feature that wires Monaco's `editor.worker` through Vite's
`?worker` import** — the file viewer deliberately ships worker-less, and a diff
editor without a worker computes its diff on the main thread.

**Freshness.** One shared `git_status` query per project, polled every **3s
while the panel is open** — either tab, because the tree's decorations read the
same data — and nothing at all when the panel is closed. TanStack pauses
intervals when the window is hidden, so a backgrounded app is silent. No
watcher: `.git/index` churns mid-operation and would need debouncing back into
what polling already does (Q17's reasoning, same conclusion).

**A diff's two sides age separately.** `head` and `index` are moving names —
commit or stage and the blob under them is a different object — so both sides
of a working-tree diff, and the worktree read itself, re-read on open exactly
as F7's viewer does. Only an F18 range, whose ends are full SHAs, is cached for
the life of the process.

**Backend.** `git_status`, `git_blob` — see `03-backend-rust.md` § `git`.

**Folder dots are a precomputed lookup, not a scan.** From one status result,
build a single `Map<dirPath, status>` by walking each changed path's ancestors
up to the **repository** root — not the project root, since a project inside a
monorepo has changes above it — worst-status-wins (conflicted > untracked >
modified); a folder row is then an O(1) lookup. The builder is a pure function
(`buildDecorations`), tested without rendering anything.
The obvious alternative — `changes.some(c => c.path.startsWith(dir))` inside the
row — is O(rows × changes) on **every render** of a tree that re-renders on every
poll. VS Code solves the same problem by indexing decorations in a
`TernarySearchTree` and deriving a folder's badge from `findSuperstr(uri)` (a
subtree query) over entries flagged `propagate`; we don't need a trie because our
change set arrives as one array we can index once.

**Edge cases.**
- Not a git repository → the tab stays present and says so. The strip must not
  reflow as you move between projects.
- Clean repo → "No changes" rather than three empty headings.
- Huge change set → capped at 500 rows, with a trailing "… N more changes" row,
  mirroring the file tree's truncation row rather than silently showing a
  prefix. (VS Code says "Too many changes were detected. Only the first N
  changes will be shown" at 10 000; the shape of the message is right, the
  number is ours — see `03-backend-rust.md` § `git`.)
- New directory of untracked files → one row per file, not one row for the
  directory. That is the common agent action and it should be legible.
- Binary file → no line counts, and the diff opens the existing "cannot preview
  binary" card rather than a diff of nothing.
- File deleted from disk between the poll and the click → the diff shows an
  empty right side, which is what deleted means; it is not an error.
- Detached HEAD / mid-rebase / empty repo with no commits → all report normally;
  an empty repo simply has no HEAD side, so everything is an addition.

---

## F14 — Auto-update (OTA)

**Behavior.** The app checks for a new release, downloads it and verifies its
signature in the background. On Linux and macOS it replaces the application
on disk, then announces that a restart will use it. Nothing restarts itself
(ADR-0010).

**Windows** (ADR-0098). Alpha and stable both include the x64 NSIS installer
and its updater signature. The manifest must name that installer under
`windows-x86_64`. A PR test installer is a separate unsigned CI artifact.
Windows installation exits the running process, so only download in the
background. Keep the verified bytes in memory until the user chooses Restart,
including the usual confirmation when an agent is working. Quitting otherwise
discards the download. Only the local Windows window checks for updates. Ask
the user to close any other factorai windows before running the installer, so
sessions in those windows keep their own quit confirmations.

**UI.** Two controls now, showing one state. The original is in the **file
panel's footer** (F12), and goes with the panel (it moved out of `TopBar` when
the session tabs took that space, F16, and out of the sidebar's footer on
2026-12-26, #231); the settings modal's About section carries the same control, because that is where a version is read and the next
question after "which version am I on" is "is there a newer one" (F29). They are
one updater — the phase, the staged version and the one-install-per-run guard
live in `updaterStore`, owned by a single runtime hook in `AppShell`
([ADR-0050](adr/0050-the-updaters-state-is-a-store-not-a-hook.md)) — so
neither can be checking while the other says ready, and neither starts a check
by being mounted. **That ADR also fixed a live bug this paragraph used to hide:**
the badge was mounted twice, inline in the sidebar's footer and inside the
collapsed rail's overflow menu, and while it owned its own state each opening of that menu
started a fresh check with a fresh guard, re-downloading a release already staged. At rest it is a quiet, clickable
"Check for updates" — a label that checks now rather than waiting for the
6-hour poll, so the updater is observable instead of merely promised; it reports
"Checking…", then either the badge below or "Up to date" for a few seconds
before settling back. Only a staged version earns the accent:

> `⟳ Update ready`

**A failure is said out loud when someone is waiting on it** (ADR-0065): a
check you asked for that fails raises *Could not check for updates*, and an
update that was found and then could not be downloaded or installed raises
*Could not install X.Y.Z* whether or not anyone asked — both as an error toast
carrying the reason, one at a time (a repeat replaces the one showing). A
background lookup that fails stays silent and retries on the next poll; the
label falls back to "Check for updates" either way. Added 2026-09-25, after
the alpha pointer 404'd every download for a day and nothing on screen said so.

**The label was shortened — decided 2026-08-17, and actually in the code on
2026-08-18.** That gap is the point of this paragraph now: this text described the
short label as done, `UpdateBadge.tsx` had not been touched since 2026-08-14, and
nothing noticed for a day because the badge only renders when an update is
*staged* — so the first person to see it was a user, on the release that shipped
the fix for something else. A spec that says "fixed" is not a fix; F14 was wrong
about its own code.

The bug: the label read `⟳ v0.2.0 ready · Restart`, from a flex button with three
children, no `min-w-0` and nothing able to truncate — so its content set a
min-content width the footer cannot shrink. It wants roughly 175px beside
`ZoomControls`, has about 156px at a 288px sidebar, and about 48px at the 180px
floor, so it **clipped the zoom controls instead of degrading**. Measured on the
report: 174px of badge against a cell that ended at 157.

What the code now does, in the order the space runs out:

1. The label is `Update ready`. The **version moved into the tooltip**, which also
   stops it growing when item 31's channels make `v0.10.0-alpha.2` a plausible
   version, and `· Restart` went with it — a glowing button and a tooltip saying
   "click to restart" are already two ways of saying so.
2. `inline-flex` + `max-w-full` + `truncate` mean the badge hugs its content but
   can never be wider than its cell, so it shortens instead of running under its
   neighbour.

A third step hid the label below ~120px of cell, which is what the sidebar's 180px
floor left. The file panel's floor is 256px and the whole label fits there, so the
step went with the move.

**The badge does not resize the footer.** The row is a fixed 36px (`h-9`, the
file panel header's height) rather than one that hugs its content — fixed
2026-08-20. The badge is 24px tall and everything else in the footer is 18px or
less, so the footer grew by 6px the moment an update staged itself: the column
shifting under you to announce something the badge was already announcing, and a
second, wordless way of saying the same thing that the width work above went to
some trouble to keep quiet.

**With a newer agent, the badge opens a list** (F30 § "An agent with a newer
release"). Alone, factorai's own update keeps the badge above and its one click. When
an agent has a newer release the badge is the button of a popover, with one row each:
`factorai 0.62.0` with **Restart**, which confirms as below, and
`Claude Code 2.1.0 → 2.3.0` with **View**, which opens the agent's card. Its label is
`Update ready` while factorai's is staged, in the accent, and `Agent update` in the
footer's quiet tone otherwise: nothing waits on an agent's release. The list's foot has
**Check again**.

**In a WSL window only that list is here.** factorai's own update belongs to the Windows
window, so there is nothing in this place until an agent of the distribution has a newer
release, and nothing again once it is updated. A list that empties while it is open keeps
`Agent update` on its button.

Checking and downloading are silent by design. An announcement you can't act on
yet ("downloading 43%…") is noise beside a running agent, and the useful moment
is the one where a restart would actually gain you something.

**Restarting is a quit.** `relaunch()` tears the process down and takes every
live PTY with it — but it never fires `CloseRequested`, so the quit guard
(ADR-0005) never sees it, and a working Claude session would die without a
word. So the badge runs the same confirmation on the same terms — literally the
same terms, since 2026-08-21: `needsQuitConfirm` and `quitConfirmSentence` in
`lib/quitConfirm.ts` decide for both doors (ADR-0020). Since 2026-09-16 it is
also literally the same dialog: `RestartConfirm` is one component driven by
`updaterStore`, so the About row's restart cannot become the door that forgets
to ask.

> Restart to update? factorai 0.2.0 is ready. An agent is working in 1 of 4 live
> sessions. Restarting terminates all 4 — work in progress is lost. This cannot
> be undone — the update will also apply on its own the next time you quit and
> reopen.
>   [Later]   [Restart & kill sessions]

**With nothing working it restarts immediately, no dialog** — including when
live sessions are sitting at their prompt, which is the common case for an app
left open beside finished work. Unlike the quit path there is no `kill_all()` to
run first: `relaunch()` ends the process and takes the PTYs with it.

**Cadence.** On launch, then every 6 hours. factorai is meant to sit open for
days beside running agents, so launch-only would rarely fire. One install per
run: once a version is staged, further checks would re-download the same
release. The agents' versions are asked for at the same times, and by every control
that says "Check for updates".

**Channels** ([ADR-0064](adr/0064-alpha-builds-itself-and-stable-is-a-promoted-alpha.md),
2026-09-23). Two, and one build serves either — the channel is a preference, not a
separate artefact:

| Channel | Manifest | What ships there |
|---|---|---|
| **Stable** (default) | `releases/latest/download/latest.json` | an alpha promoted by hand (`promote.yml`), rebuilt from the same commit |
| **Alpha** | `releases/download/alpha-channel/latest.json` | every commit Quality passes on `main`, as a `vX.Y.Z-alpha.N` prerelease |

The setting is `updateChannel` (`updates.channel`), in **Settings › Advanced**
(F11); unset or unknown is stable. Saving a change checks straight away rather than
waiting for the poll. **Leaving alpha never downgrades**: the comparator is the
plugin's default `update > current`, so a `0.50.0-alpha.2` install set to stable
finds nothing until `0.50.0` ships, and the setting's description says so. A
downgrade would meet a database an older build cannot read — migrations only go
forward. About (F29) names the channel, and the crash report (F17) carries it.

**Backend.** The check is a Rust command, `check_update`, because the plugin's JS
`check()` cannot be given an endpoint and a channel is exactly a choice of
endpoint. It reads the setting, points `updater_builder()` at that channel's
manifest, and puts the `Update` it finds in the webview's resource table under the
plugin's own type; the renderer wraps the id in the plugin's JS `Update`, so
download, signature verification against the public key in `tauri.conf.json`, and
install are still the plugin's. It answers `{ channel, update, installOnRestart }` — `update` null
when that channel has nothing newer. `tauri.conf.json` still names the stable URL,
which is what an install that predates channels polls.
`tauri-plugin-process` provides `relaunch()`. Both are imported **lazily** and
behind `isTauri()`, so browser-only dev and Playwright never load them and the
hook is simply inert there.

**Edge cases.**
- **Development builds never check.** `pnpm dev` runs an unpackaged binary
  whose version (`0.49.0`, the next stable) sorts below that stable's alphas, so without a guard the updater finds an
  update on every launch, downloads the bundle, and offers to restart the
  developer into a release build of the code they are currently editing.
- Offline, or the endpoint is unreachable → stays silent. The app works, it's
  just not the newest; the error is logged, not surfaced.
- Already on the latest version → `check()` resolves null, nothing renders.
- Signature mismatch → the plugin refuses the install and it surfaces as an
  error state, which renders nothing. That is the failure mode we want: no
  update beats an unverified one.
- A `.deb` install has no update path at all — which is why Linux ships
  AppImage only (ADR-0010).
- macOS bundles are signed with a Developer ID certificate and notarized, with
  the ticket stapled (ADR-0069), so a first install opens with no Gatekeeper
  step and the privacy grants a user makes survive every later release. The
  first Developer ID release orphans the grants made under the old self-signed
  signature (ADR-0034) once, and its release notes say so.
- **Replacing the bundle in place is an App Management operation**, and macOS
  allows it without asking because the updater and the app it replaces are
  signed by the same team (ADR-0069). The update *from* a self-signed build
  into the first Developer ID one can still ask once. A refusal fails the
  install, not the app.

---

## F15 — Zoom

**Behavior.** Scale the whole app up or down, persisted across launches.

**UI.** Three controls in the file panel's footer (F12), beside the updater: `−`,
the current level, `+`. Clicking the level resets to 100% — the affordance
every browser has, and it saves a third button in a 256px footer. Each button
disables at its limit (50% / 200%), which is how clamping shows up to a user.

**Why the webview, not CSS.** `getCurrentWebview().setZoom()` rather than a CSS
transform or a root font-size: the embedded terminal draws to a canvas sized
from its container, so webview zoom makes it reflow properly — the container's
`ResizeObserver` refits xterm and the new cols/rows reach the PTY — whereas a
transform would scale a bitmap and blur the text while lying to the PTY about
its size.

**The controls set the level; the app shell applies it** (`useWebviewZoom`). The
panel is closed by default and takes the controls with it, so a level they applied
themselves would come back at launch only once somebody opened the panel.

**Backend.** None of ours. `core:webview:allow-set-webview-zoom` in
`capabilities/default.json`; the API is imported lazily and skipped outside
Tauri, so browser-only dev and Playwright exercise the control's state without
a webview to scale.

**Edge cases.**
- Repeated steps drift in floating point (`0.8 - 0.1` is `0.7000000000000001`),
  which would render as `70.00000000000001%` and never compare equal to the
  floor. `clampZoom` rounds to one decimal.
- A persisted value that isn't a finite number (an older build, a hand-edited
  store) falls back to 100% rather than propagating `NaN` into `setZoom`.

**Not wired: keyboard shortcuts.** `Cmd/Ctrl +/-/0` are the obvious bindings
and Tauri offers `zoomHotkeysEnabled` as a one-line config, but the embedded
terminal has first claim on keystrokes — the same reasoning that keeps `Ctrl+B`
off the file-tree toggle (Q15). It belongs to the keybinding pass.

---

## F16 — Session tabs

**Behavior.** The top bar carries a tab per **open session**, for switching
between agents without going through the sidebar.

**A tab is an open session. The dot says whether it is running. A tab goes when
you close it, and only then.** Rewritten 2026-08-18, and this paragraph used to
say the opposite: "a tab is a running PTY, not an open document", with the strip
driven straight off `terminalStore.bySession` so a tab went the moment its
process exited, however it exited. That was an honest picture of what was
running and a dishonest one of what you had open — and the app already disagreed
with itself about which of those the strip was for. The session route
deliberately does *not* navigate away when a process exits, so you could sit
reading `[process exited]` with `Restart` under your hand while the strip had
already deleted that session's tab.

What the three sentences buy, in order:

- **Open, not live**, so a tab survives an exit — and survives a quit, which is
  what makes restoring the strip on launch mean anything at all.
- **The dot carries the difference**, and nothing else does. F10 gave
  `StatusDot` a `stopped` colour and `ProjectIcon` a corner badge to put it in;
  both were wired and neither had ever been drawn in a tab, because under the old
  invariant a stopped tab could not exist. No second treatment — no dimming, no
  italics: the tab keeps its size, weight and colour, and the badge goes grey.
- **Only closing removes**, from either surface. That is the whole rule for how
  a tab disappears; there is no other way and no timeout.

The strip still renders nothing at all when nothing is open, so the bar looks
untouched until the first session — which is now "until the first session ever"
rather than "until the first one today".

**Amended 2026-08-29 by F22 (routines).** The rule loses its converse: a tab is
an open session, **and a session may run without one**. `tabs` is no longer a
superset of `terminalStore.bySession` — a routine's session runs with a hidden
pooled xterm and no tab until a human opens it, at which point it becomes an
ordinary tab and everything above applies to it unchanged. What this costs is
that `bySession` no longer answers "does this have a tab", which several surfaces
had been entitled to assume; see ADR-0026 § Consequences.

**UI.** Project avatar, session title, and a close button that appears on hover
or on the active tab; a permanent row of `×` is a row of accidents waiting.

**Sized to be read — changed 2026-08-18 on user feedback.** The label is
`text-sm`, the same size as the sidebar's rows and the commit subject rather
than the 12px the strip shipped with, and a tab may reach **240px** before the
title truncates, up from 176px. At the old pair a tab showed ~18 characters of
a title claude derived from a first message, which is routinely not enough to
tell two sessions in one project apart; 240px and 14px gives ~25. The tab stays
`h-7.5` — the avatar (16px) and the close `×` (14px) moved up with the label
too, so a wide tab reads as one object instead of text with specks beside it. The
cap is still a *cap*: width follows the title, so a short one still makes a short
tab.

**The bar, the mark and the tab each grew 2px on the same feedback**, a follow-up
once the labels were bigger: `TopBar` 40 → 42px (`h-10.5`), the brand mark 16 →
18px (`size-4.5`), a tab 28 → 30px (`h-7.5`). A 40px bar was cut for a 12px
label, and 14px text in it left the strip looking packed rather than roomy. Two
pixels is deliberately the smallest change that reads: it is measured in the
running app, not asserted — 42 / 18 / 30 — because Tailwind's fractional spacing
steps are derived rather than enumerated, and a class that does not exist fails
silently by rendering the default.

**The avatar, badged with the status dot.** The avatar answers the question you
actually have with several tabs open — which project is this one? The project's
name joins the title in the tooltip. A session too new to be indexed shows its
short id, matching the session header.

The badge was added 2026-08-18, and this paragraph used to argue against it:
"every tab is a live PTY by definition, so a dot on each would be a row of green
saying nothing". That was true while a live PTY was one state. F10 made it three,
so the row of dots now says which session wants you — which is the most useful
thing the tab strip can tell you, since it is the surface you are already looking
at. Same corner badge as `ProjectIcon`, not a second mechanism.

- **Reorder** by dragging, with **dnd-kit** — pointer events, never the OS drag
  session. **Changed 2026-08-18 on a user report, and the report was macOS-only.**
  This shipped as ~40 lines of native HTML5 drag-and-drop, and this bullet used to
  justify that as the cheaper side of a trade against a ~30KB dependency. The
  trade was decided on Linux, where it works. On macOS it does nothing at all:
  Tauri's own drag-drop handler reports every drag session on the window as
  handled, and wry then never forwards it to WKWebView, so the page sees
  `dragstart` and nothing after it. You pick a tab up, it dims, and it will not
  move. ADR-0016 has the call sites and the three ways out; the one taken keeps
  native file-drop available for the app and moves the strip off the OS gesture
  entirely.

  What that changes to look at:
  - **The tab you drag is the tab**, not a snapshot of it. The old code dimmed
    the source and dragged a cloned drag image, because the browser snapshots the
    element *after* `dragstart` returns — so the dimming landed on the image and
    you dragged a near-invisible sliver of an inactive tab that paints no
    background. dnd-kit translates the real element: it lifts, with a shadow and
    above its neighbours, and they slide under it.

    **Translated, and only translated.** dnd-kit publishes the active item's
    transform through `adjustScale(translate, over.rect, activeNodeRect)`, so its
    `scaleX` is the ratio of the tab you are over to the tab you are holding —
    meant for a `DragOverlay` that morphs into the target's box, and pure
    distortion when the element itself is what moves: with tabs sized by their
    titles, dragging a short one onto a long one visibly zoomed it. The style is
    `CSS.Translate.toString`, never `CSS.Transform.toString`. Reported and fixed
    2026-08-18, hours after the migration, which is the sort of thing a bounding
    box in a test can assert and a screenshot review cannot.
  - **The order commits on drop, and the preview is a transform.** Before, every
    `dragover` rewrote the list, which needed `dropIndex`'s midpoint rule to stop
    two tabs flickering under a stationary cursor — swap the moment they touch and
    the one you swapped with is now under the pointer, which swaps them back.
    `closestCenter` plus `horizontalListSortingStrategy` is that rule now, so both
    the arithmetic and its unit tests are gone. What you see mid-drag is the same
    thing either way: the arrangement you would get, rather than a drop you have
    to make to find out.
  - **Releasing outside the strip still keeps the previewed order** rather than
    snapping back. The strip has been showing that arrangement the whole way, so
    reverting on release would undo something you had already watched happen.
  - **A press is a click until it has travelled 4px.** dnd-kit suppresses the
    `click` after a drag it activated, which is right — a drag must not also
    navigate — and would otherwise mean clicking a tab no longer switches session.
  - **Dragging to the strip's edge scrolls it**, which the HTML5 implementation
    could not do at all.
- **`Alt`+`←` / `Alt`+`→` moves the focused tab** one place, because a
  drag-only reorder is unreachable without a mouse. Not dnd-kit's
  `KeyboardSensor`: it lifts an item with the space bar, and space on a
  `role="tab"` already means *activate this tab*. A nudge needs no mode, and
  `aria-keyshortcuts` on the tab is where a screen reader finds it.
- **Right-clicking a tab opens the session's menu**, the one its sidebar row has
  (F2): `Pin session`, `Copy transcript path`, `Close session`, a separator, and
  `Delete session`. One component draws both, so the same session never offers
  two different things. `Close session` is the tab's own, and it takes the `×`'s
  path: it asks exactly when the `×` does. Opening the menu selects nothing and
  restarts nothing, a stopped tab included. The `Menu` key or `Shift+F10` opens
  it on a focused tab.

  A session with no index row — spawned and never messaged, or its transcript is
  gone — can only be closed. The other three items are off rather than absent, so
  the menu keeps one shape.
- **Overflow** scrolls horizontally, with the scrollbar hidden (at 42px it
  would eat a third of the strip) and a wheel handler mapping vertical scroll
  onto it — otherwise the wheel does nothing over the header and the tabs read
  as stuck. Switching session scrolls the new active tab into view.
- **Order** appends at the end and is **persisted** — see "Restored on launch"
  below. This bullet used to end "persisting it would be meaningless: quitting
  kills every PTY (ADR-0005), so there are no tabs to restore", which was true
  only for as long as a tab *was* a PTY. ADR-0005 is untouched; what changed is
  that a tab now outlives the process.

**Closing kills the session, and asks first while its agent is working** — same
terms as the quit guard: an unattended `claude` is real money, and closing one
mid-task loses its work. `needsCloseConfirm` owns *when*, and the dialog it
guards, `components/dialog/CloseSessionConfirm`, is **shared with the session
header** (F3): one component and one predicate, so the two surfaces cannot come
to disagree about what the act is called, when it is worth asking about, or
whether it is at all. This paragraph read "so it always asks" until 2026-08-18,
stale since F10 gave the strip a status to consult. A **stopped** tab has no
process to kill and so closes without a question.

On confirm the tab is dropped immediately rather than waiting for
`terminal:exit`; we know what we just did, and a tab that waits for an event is
a tab that lingers forever if the event is missed. A **failed** kill keeps the
tab, since the PTY may well still be running.

**Clicking a stopped tab restarts it.** It disposes the pooled xterm and spawns
against the same session id — which is exactly what the header's `Restart` does,
so the strip is a restart button for a tab you are not on and for the one you
are, with no exception carved out for the active tab. The cost is the exit
message and the scrollback of a session that just died. The case where that
matters is the one where you are already looking at it, and there the exit
message is on screen with `Restart` beside it; reaching this by clicking the tab
is a deliberate act, not a stray one.

**Edge cases.**
- Closing the tab you're looking at navigates to its project; closing any other
  leaves you where you are.
- A session that exits on its own **keeps its tab**, greyed, with no dialog —
  you didn't ask for it to close, so there is nothing to confirm and nothing to
  remove. This bullet used to end "takes its tab with it".

### Restored on launch

**User ask, 2026-08-17; built 2026-08-18.** The tabs you had open come back when
you restart the app. This is what the invariant above was changed for.

**Restored tabs are stopped, and nothing spawns on launch.** Kill-on-quit is
non-optional and this does not reopen it (ADR-0005, Q10): every PTY died at quit,
so there is no process to bring back. The alternative — respawning
`claude --resume` for each tab at launch — was rejected, and not for the reason
it is usually given. It is not API cost: a resumed `claude` loads its transcript
and sits at a prompt, spending nothing. It is that N tabs means N processes, N
sets of MCP servers, and N runs of claude's own `SessionStart` hooks, which match
`resume` — arbitrary code, run before you have looked at the window, deciding on
the human's behalf what `00-overview.md` § "The operating model" says the human
decides. **The first thing that starts a process is your click.**

**What is persisted, and where.** `terminalStore` gains `tabs`, an ordered
`{ sessionId, projectId }` list, on localStorage under `factorai.terminals`.
`bySession` — the map every other surface reads to answer "is this running" — is
**not** persisted and does not change meaning. That split is the whole reason
this was cheap: nine call sites read `bySession`, every one of them means
running, and TypeScript would have caught almost none of them if the meaning had
shifted underneath, because the dangerous ones read `.status`, `Object.keys()`
or `id in bySession`. The two fields are kept in step by the same reducers that
already kept `order` in step with `bySession`:

| reducer | `bySession` | `tabs` |
| --- | --- | --- |
| `attach` (spawn) | add | append if absent |
| `removeByTerminal` (`terminal:exit`) | remove | **keep** |
| `detach` (close) | remove | remove |

Written continuously, as zustand's `persist` does by default and as
`sidebarStore` and `panelStore` already do — so a crash, a force-quit and the
`ErrorBoundary` reload all keep your tabs, which are the launches you most want
them back on. A quit-time snapshot would have caught only the clean case.

Per ADR-0013 this is **not** a preference and does not go near `prefsStore`:
nobody sets it in a settings page. It is the same kind of value as
`sidebarStore`'s `expanded`.

**Stale ids are dropped, quietly.** A tab whose `projectId` is no longer in
`list_projects` goes without an error — `sidebarStore`'s v1→v2 precedent, where
persisted project ids stopped matching anything and were dropped rather than
remapped. It matters more here than it did there: F6 refuses a spawn with no
`realPath` precisely because `portable_pty` would otherwise start `claude` in
`$HOME` and misfile the session under a different project than the tab names.

The filter needs `list_projects`, which is async, so **restored tabs paint only
once that query resolves**. Unlike a sidebar width there is no default state to
flash — an empty strip for the length of one local query is invisible. The
reason `sidebarStore` could not wait is that it had something on screen to
correct.

**Transcripts are not probed.** A tab whose `.jsonl` has been deleted stays, and
clicking it claims the id as a fresh session (ADR-0008: no transcript means
`--session-id`). The index row is gone by then too, so the tab shows its short id
rather than the title of a conversation that no longer exists. A per-session
probe at boot would cost a round trip each and read an index that lags the
watcher's 1s debounce — wrong in the direction that drops a tab you wanted.

**A `missing` project keeps its tab.** It is still in `list_projects` (F1 reports
the `cwd` recorded in the transcript and never stats it), so the tab survives and
the spawn fails loudly in the pane. That is F6's existing behaviour, not a new
one.

**No cap.** They are your tabs; the strip scrolls, and the `×` is right there.

**`terminal_list` is wired at boot**, which it never was. `terminalStore` and
`ErrorBoundary` both carried comments claiming a reload re-synced from it, and
the command had no renderer-side caller at all — so a reload kept every PTY alive
in Rust and lost every tab, stranding running sessions off the strip. Fixed as
its own commit ahead of this feature: the merge it needs — live PTYs unioned onto
the persisted list, live winning, position preserved — is the same merge restore
needs, and it is correct under the old invariant too.

**Where you land is unchanged**: `/`, with the tabs showing and none active.
Navigating into a session spawns it (F6), so restoring the active tab would
reintroduce respawn-on-launch by the back door. `04-frontend.md`'s `lastProjectId`
was deleted 2026-08-17 for being speculative, and stays deleted.

**No switch yet, and that is deliberate.** The ask was for a preference; F11 is
specified and unbuilt, so there is nowhere to put one that is not half of someone
else's feature. Restore ships on, unconditionally, and F11 gains a **Sessions**
section holding the switch — defaulting on, so it changes nothing when it
arrives. Recorded as a checkbox in roadmap item 4 rather than as a memory.

### Where "open" shows outside the strip

**Every session list marks what is open**, from one derived record:
`openSessions(tabs, bySession)` in `lib/sessionGroups.ts`, mapping session id to
`{ projectId, status }` with `stopped` for anything without a live PTY.
`projectStatus` and the session rows already took that structural shape, so they
change the argument they are handed rather than their signatures.

- **Sidebar session rows and the project page's session list** both show the dot
  when a session is open — one rule, since they list the same sessions and are
  read the same way.
- **Sidebar project rows** roll it up, so a project holding open tabs with
  nothing running shows grey. `STATUS_RANK` already ranks `stopped` last, so a
  project with one waiting session and four stopped ones still reads amber.
- **`orderSessions` floats open sessions** above recency, not just running ones,
  so what you have open clusters at the top of its project. The 10-row cap is
  unchanged: ten open sessions in one project fill the list, which is then a list
  of the ten you have open, and the project page shows everything uncapped.
- **`pendingSessions` stays live-only.** It exists to show a session claude has
  not written a transcript for yet; a stopped one has no process and no
  transcript, so a permanent `New session` row for it would be a ghost no reindex
  ever clears. A restored never-messaged session shows in the strip and nowhere
  else.
- **`UpdateBadge`'s count, the quit guard's count, and the session header's
  Close-versus-Restart** are all still about running processes and all still read
  `bySession`. The quit guard does not fire for stopped tabs, because there is
  nothing to kill — and since ADR-0020 it does not fire for `waiting_input` ones
  either, because there is nothing in flight to lose. What it kills is still
  every live PTY; `bySession` is read twice now, once for each count.

This reverses one line of `projectStatus`'s reasoning — "a grey dot on every
project you have ever opened is noise" — and the reversal is narrower than that
line makes it sound. The dot is not shown for every project you have ever opened;
it is shown for every project you have a tab open in, which is a set you control
with the `×`.

## F17 — Error boundaries

**Added 2026-08-17, one per surface since 2026-12-21**
([ADR-0093](adr/0093-one-error-boundary-per-surface.md)). A throw during render
used to unmount the tree and leave an empty window: no message, and in a desktop
app no address bar to reload from. Now it costs the surface it happened in, and
the surfaces beside it do not notice.

### One box per surface

`components/layout/SurfaceBoundary` wraps each surface. A crash under it draws a
**Crash Box** (`DESIGN.md`) where the surface was:

| Surface | The boundary sits | What stays usable | The box clears when |
|---|---|---|---|
| Sidebar | inside its column | the page, the panel, the terminals | you try again |
| Page (the route) | inside the outlet's pane | the sidebar, the panel, the shells | the page on screen changes |
| Session terminal, sub-agent transcript | under the session header | the header, so the session can be closed | the session changes or restarts |
| Shell pane | inside the split | the chip strip | another chip opens |
| Shell footer | round the strip | the session above it | the project changes |
| File panel | inside its column | the session, the top bar's toggle | the project changes |
| File panel footer | inside its strip | the tabs, the viewer | you try again |
| Usage | round the sidebar's footer | the project list | you try again |
| A tab of the file panel | under the tab strip | the other tabs | the tab or the checkout changes, and in Issues the session |
| Viewer, in its column, in the split and expanded | under the file tabs or the modal's header, and round the pane | the other open files | the file or its diff changes |
| Settings | round the form, and round each section under the nav | the other sections, their unsaved edits, Save | the section changes, or Settings opens again |

Two boundaries round one surface is on purpose. The inner one keeps the strip
that leads out of the crash, and the outer one is for a crash in that strip.

- **The box says what crashed, what survived, and the error**: message and
  component stack, for the reason the full screen shows them below.
- **Try again** draws the surface once more, from a fresh mount. For a terminal
  that is the same terminal: its xterm is pooled outside React and its PTY is
  Rust's, so the output is there and nothing was spawned or killed.
- **Copy details** and **Report an issue** do what they do on the full screen.
- **There is no Reload.** Reloading the webview empties the scrollback of every
  terminal that was fine, which is the damage the box exists to avoid.
- **A box is about one subject**, so it clears by itself when the surface moves to
  another (the last column). If the new subject throws too, the box stays up with
  the new error, and does not retry in a loop.
- **Try again cannot fetch a chunk that failed to load.** The viewer's bodies are
  lazy, and React keeps a rejected `lazy` for good. The chunks are in the bundle,
  so this is a broken install rather than a bad network, and a restart is the way
  out of it.
- **The collapsed rail** is 48px wide and has no room for a box. It shows one
  icon button, named `The sidebar crashed. Try again`. The file panel's footer is
  36px tall and does the same, as `The panel footer crashed. Try again`, and so does
  the sidebar's, as `Usage crashed. Try again`.

### The full screen, for what has no box

`components/layout/ErrorBoundary` is the floor. It is mounted in `App.tsx`
**outside** the query client and the router: a crash while constructing either is
exactly the kind it has to catch, and a boundary nested under them would go down
with them. In the shell it is left with the frame: the top bar, the layout that
sizes the columns, the command palette and the confirm dialogs.

**The router's own boundary is off** (`disableGlobalCatchBoundary`). TanStack
Router wraps every route in one, inside ours, and answers a crash with an
unstyled "Something went wrong!". Until 2026-12-21 it caught everything thrown
under a route, which is the whole app, and this screen was never reached.

### What no boundary catches

Errors in event handlers, in `setTimeout`, in unhandled promise rejections —
anything outside a render or an effect. That includes a terminal's own first
mount, which runs in a deferred frame. Those belong to the toast path under
"Error UX" below. Keep the two apart: a toast is useless where a surface is gone,
and a box is far too much for a command that returned an `AppError`.

### The window-level half (fixed 2026-08-17)

The sentence above is why a boundary was never going to be enough on its own,
and until 0.10.0 the other half was a **scaffold from M0 that destroyed the app
on any unhandled rejection**: `main.tsx` set `root.innerHTML` to a red `<pre>`,
which unmounts the React tree and every live xterm in it. It predated the
boundary, sat outside React, and won.

What made it visible was the Graph tab. `DiffView` disposes its diff editor
whenever the commit, file or side-by-side mode changes, `createDiffEditor`
computes the diff in a **worker**, and disposing cancels that in-flight request
— so Monaco rejects with a `CancellationError`. Clicking through commits blanked
the app. Monaco's own `onUnexpectedError` drops these deliberately ("ignore
errors from cancelled promises"), so the app was treating as fatal something the
library that produced it does not consider an error at all.

`lib/globalErrors` now classifies before reacting, and the three outcomes are
the design:

- **Cancellation → ignored.** Matched by shape (`Error`, `name` and `message`
  both `Canceled`) rather than by importing Monaco, which would drag the editor
  into the main bundle (ADR-0007 keeps it behind the lazy chunk). All three
  fields are required: an unrelated error merely *named* `Canceled` must still
  surface, or this stops being a filter and becomes a place bugs hide.
  `console.debug` keeps it findable in DevTools.
- **The same race one tick later → ignored too** (added 2026-09-09, found in
  the real window while QAing F26's editable diff). Monaco's diff provider
  awaits the worker and *then* checks whether its cancellation token was
  cancelled — the branch is commented "Text models might be disposed!". When
  the disposal reaches the worker's model registry first, that check does not
  fire: `$computeDiff` finds no model under one of the two URIs, answers
  `null`, and the provider throws a bare `Error('no diff result available')`.
  Same event, no `CancellationError`, so the filter above let it through and a
  benign teardown put a card on screen. Matched on the **exact** message, for
  the reason the three-field match above exists: a worker failure that is not
  this one must still surface.
- **A resize put off to the next frame → ignored** (added 2026-12-27, reported
  from an alpha). A `ResizeObserver` callback that changes the size of something
  observed makes the browser deliver the rest one frame later, and it says so with
  an `error` event: "ResizeObserver loop completed with undelivered
  notifications." Nothing was thrown and nothing is lost. The event carries that
  message and no `Error`, so the exact **string** is what is matched, and an error
  thrown out of an observer's callback still surfaces.
- **Anything else, app already rendered → non-destructive.** A toast
  (`reportUnexpected` in `lib/errorToast`), plus `console.error`: "Unexpected
  error", one line of it, and **Copy details** for the stack and the build. It
  stays until it is closed, and a repeat counts up on it (`×3`) rather than
  stacking.
- **The same with no toaster on the page → the raw card.** `lib/errorNotice`
  draws it outside `#root` with nothing but the DOM, so it works on the full
  crash screen, where the toaster went down with the app.
- Whether the app is up is asked of the **DOM** — `root.childElementCount > 0` —
  rather than tracked with a flag, because the flag is the thing that would go
  stale in exactly the situation this handles.
- **Anything else, nothing rendered → full-screen.** Only here is replacing the
  document right: there is nothing to preserve and no other way to say anything.

### The process-level half (added 2026-09-22, [ADR-0059](adr/0059-a-dead-web-process-is-reloaded-not-left-on-screen.md))

Under both halves above sits a failure neither can see: **the web process
itself dying.** WebKit runs the page in a process of its own, and when it goes,
no boundary catches it and no handler fires — there is nothing left to run
them. Ours is untouched, so the window stays on screen, on top, accepting
clicks, painting the last frame the dead process left. That is what a user
reported as "opening a video file is completely freezing the app"; it was a
`WEBKIT_WEB_PROCESS_CRASHED` from a missing GStreamer element (ADR-0058).

- **The view is reloaded**, by `services/webview_health.rs` on WebKitGTK's
  `web-process-terminated`. Not media-specific: an out-of-memory renderer ends
  the same way. **At most three reloads in sixty seconds** — a page that
  crashes *while loading* would otherwise flicker forever, and a dead window a
  human can close beats one they cannot.
- **What survives is every session.** The PTYs, the IDE bridges and the
  database are ours, and `terminal_list` re-adopts them on boot — the same
  promise the crash screen's Reload already makes. What is lost is the
  renderer's own state: the open file, the scroll position, the front tab.
- **The reader is told, and told on boot.** `webview_crash_notice` is *asked*
  rather than emitted: at the moment of the crash there is no renderer to emit
  to, and an emit after the reload races the listener being registered. The
  sentence leads with what survived. It is a toast that stays until it is closed
  (amended 2026-12-21): by the time it is asked for, the reload has worked.
- **Linux only.** `WKWebView` reports the same thing through a delegate method
  wry does not surface; the command exists on macOS and always answers nothing,
  which is one shape for the renderer rather than two.

**`lib/errorNotice` stays, as the fallback only** (ADR-0065; this section used to
say it should be deleted). Whether there is a toaster is asked of the DOM, like
whether the app is up. Without the card, a failure past that point is
`console.error` alone, and an invisible unhandled rejection is precisely how the
Monaco cancellation survived three releases.

### What the full screen says

**It shows the error rather than hiding it.** Name, message and
component stack in a scrollable block, because the person using this app is a
developer and a redacted "something went wrong" wastes the one moment the
information exists. Three actions:

- **Reload** — `window.location.reload()`. The webview reloads, not the
  process, so the PTYs survive: they live in Rust state and `terminalStore`
  re-syncs from `terminal_list()`. What does **not** survive is xterm's
  scrollback, since nothing snapshots or replays it. The screen says so
  underneath rather than letting it be discovered.
- **Report an issue** — opens the repository's **bug form**, prefilled, in the
  browser. It is a link, not a reporting service: nothing is sent, the user
  reads and edits the whole report first, and § "No telemetry" is untouched.
  Blank issues are off (ADR-0070), so the URL names the form
  (`template=bug.yml`) and fills its fields by id: the title, `version`, and
  `what-happened` with the report. A test reads the form so a renamed field
  fails the build rather than silently emptying the report. The report carries the
  message, the error's stack, the component stack, the app version (a Vite `define` from
  `package.json`, so the crash path does not depend on the Tauri bridge still
  working), the **update channel** (read from `updaterStore`, where the last
  check left it — `unknown` when none ran, as in every dev build; ADR-0064) and
  the user agent — enough to tell a WebKitGTK bug from a macOS one, and an alpha
  from a stable.
- **Copy details** — the same report to the clipboard.

**What a report says beyond the error** (2026-12-27). An uncaught
`ResizeObserver` notice came in as one line and a user agent, with nothing to
say which page or which surface it was. The crash screen, the box and the toast's
**Copy details** now all carry:

- **A stack, or why there is none.** The error's own frames, then each `cause`
  with its own. A browser that reports only a message, and a rejection that is not
  an `Error`, say so, with the position the event carries when it has one.
- **The page, the surfaces on it, the window, the app's zoom, the time, and how
  long the window had been up.** Read when the error arrives, not when it is
  copied: the toast stays until it is closed, and by then the user is elsewhere.
- **The last five commands that failed**, by name and kind. An `AppError` is a
  plain object and has no stack, so nothing else says which command it came from.
- **How often it came**, when it is more than once.

**Nothing added names anything of the user's**, because the report ends up in a
public issue. The page is its shape (`/projects/:id`), from an allowlist of words;
a command has no arguments and no message, which is where paths are. The error's
own message is as it was thrown, and the user reads it before sending.

**The issue URL is cut to 8,000 characters** by dropping the last frames of each
stack: GitHub refuses a longer one. Copy details is never cut.

**The URL must be percent-encoded, and that is load-bearing rather than
tidiness.** The shell open scope in `tauri.conf.json` is `https?://\w[^\s]*`,
so a URL carrying a raw space or newline — which every stack trace has — fails
the plugin's regex validation and the click silently does nothing. Both halves
are guarded: `lib/crashReport.test.ts` on the building side and
`src-tauri/tests/shell_open_scope.rs` on the scope itself.

---

## F18 — Git graph

**Specified 2026-08-17**, from the clarify-needs interview roadmap item 1 (#13) was
gated on. Not built yet.

**A viewer, not a git client, and that asymmetry is the whole reason it is
tractable.** GitKraken was open beside factorai for exactly one purpose:
*seeing* where the repository is — which branches exist, what is on them, how
they diverged. Everything a git GUI is usually for — committing, rebasing,
merging, resolving — the agent in the terminal below already does better. This
ships the half that justifies the weight and none of the half that doesn't.
[ADR-0009](adr/0009-git2-for-repository-state.md)'s read-only clause is
untouched: nothing here commits, stages, checks out, pushes or fetches, and
`git2` is compiled `default-features = false`, so network transport isn't merely
unimplemented — it isn't linked in.

### Placement

**A third tab: `Files | Changes | Graph`**, appended so the two existing tabs
keep their positions and their muscle memory. This **amends Q18**, which
originally decided the strip ships "exactly two tabs" — see that question for
what changed and what didn't. Q18's other half is why the strip is safe to grow
at all: selection persists app-wide in `panelStore` and **never switches
itself**.

**The panel is 200–600px, and that is the design input rather than a squeeze to
resolve later.** Q18 disqualified project-wide search from this strip
specifically for wanting more than 288px, and a commit graph is at least as
width-hungry. So phase 1 is a **rail** designed for 288px from the first line —
lanes and subjects in a column, GitLens's sidebar density rather than Git
Graph's tabular spread.

**Phase 2 is deferred, not dropped, and it is a hosting change.** The same
component, at 900–1200px in a near-fullscreen modal: pitch back to its full
12px, subjects untruncated, the detail pane moving from below the list to beside
it. Keeping it a *hosting* change rather than a second layout is what keeps it
cheap enough to actually happen. `FileViewerModal` is the shell precedent, and
F16's per-project tabs are the eventual home for both.

**Bound to the project folder and to that alone** — `Repository::discover()`
from the project root, exactly as F13 does, so a project inside a monorepo shows
that repository. Worktrees change what "the repository" means on screen and are
a later phase.

### The row

**26px, one line, `py-[3px] text-sm`** — the same density as the file tree and
the Changes list, because three tabs that scroll at three rhythms read as three
apps. Left to right: the lane rail, then ref chips, then the subject.

**Refs are badges, and they carry an icon. Changed 2026-08-17 on user
feedback**, from the bare coloured labels this shipped with. A ref is an object
sitting on the row, not an adjective describing the subject beside it, and at
288px the bare labels ran into the subject often enough to read as one string.
The tint is 12% behind a hairline border, so it stays a ground rather than a
filled block — `IconButton`'s no-background rule is about controls, and a badge
is not one.

The icon says **where the ref lives**: a laptop for a local branch, the forge's
own mark for a remote one, a tag for a tag. The forge comes from `origin`'s
configured URL, read in Rust — a config read, never a request to the forge, and
an unrecognised host gets a generic cloud rather than a guess. A GitHub Enterprise host counts as GitHub once `gh` is signed in to it
(F33): the forge reads a cache of `gh`'s hosts, and still never spawns `gh`. A self-managed GitLab
counts as GitLab the same way, from `glab`'s hosts (#142). GitHub and GitLab
marks come from `@iconify-json/simple-icons` through the same build-time
compilation the file-type icons use (ADR-0006); lucide has no brand set.

**A chip is capped at 55% of the text column and truncates.** Uncapped, one
`feature/some-very-long-description` pushed the subject off the row entirely. 55
rather than something tighter because the icons cost width: at 288px a 40% cap
cut `HEAD→main ≡origin` down to `HEAD→…`, which names nothing. The full name is
on the hover card, which is where everything the row cut is supposed to be.

**Refs come before the subject** because they are what you are scanning for, and
they **fold before they collapse**. Three rules, applied in order, mostly
dissolve the crowding rather than managing it:

1. `HEAD` merges into its branch chip rather than taking a slot of its own.
2. `origin/HEAD` is **hidden outright**. It is a symbolic ref duplicating
   `origin/main` and it is the single most common cause of overflow.
3. A local branch and its remote **on the same commit** collapse to one chip.
   This is the load-bearing one: local and remote crowd the same row *only when
   they are in sync* — once they diverge they are on different rows and there is
   nothing to crowd.

So the four-chip worst case — `main`, `origin/main`, `origin/HEAD`, `v0.3.0` —
becomes two chips. What still overflows collapses to a `+N` chip, ordered local
branch → remote branch → tag; the chip is itself hoverable and opens the same
card.

**The first two foldings used to spell themselves out in the label, and no
longer do. Changed 2026-08-18 on user feedback.** The chip read
`HEAD→main ≡origin`: 17 characters, of which 4 were the branch name. Measured at
the default 288px, refs get half the text column — about 17 characters — so the
chip that mattered most was the one guaranteed to truncate, and a tag on the same
commit was pushed into `+1`. The two decorations are **marks** now, beside the
laptop already saying where the ref lives:

- **A tick for HEAD**, which is how a checked-out branch reads in every other git
  UI, at a fifth of the width of `HEAD→`.
- **The forge's own logo for the synced remote**, standing in for ` ≡origin`.
  *Which* remote is a repository-level fact and almost always `origin`, so
  spending eight characters per row naming it never returned the width.

**Nothing is deleted, it moves to the chip's `title`** — `Local branch main ·
checked out (HEAD) · in sync with origin/main`. That is the condition on the
trade: a mark is faster to scan and worse to learn, so it is only an improvement
while the sentence it replaced is one hover away.

**The cap used to lift on the chip's own hover, and no longer does. Changed
2026-08-18 on user feedback** about chips overflowing. Releasing it in place did
not make a long name readable, because at 288px it does not fit uncapped either:
the chip grew past the panel's edge, pushed the subject off the row on its way,
and did both under the pointer while you were sweeping across. Un-truncating is
the hover card's job — one pointer-rest away, with room to wrap.

**The card bounds its chips too**, which is the other half of the same report: a
chip there is uncapped by a number but capped by the card (`max-w-full`), and its
label **wraps** rather than truncating. Unbounded, a flex item sized by a
56-character ref overflowed the card and printed the name across the graph beside
it.

`+N` is still the common case at 288px for a tagged release on the branch tip —
the chips got shorter, not free, and the icons cost width of their own, which
`fitRefs` charges for. That remains the width constraint Q22 deferred rather than
answered.

### The subject is quiet until you point at it

**Changed 2026-08-18 on user feedback.** The subject was `--foreground` on every
row — 96% lightness, the brightest thing in the panel, repeated down the whole
column. Everything shouting equally is how a list stops having a focus, so the
resting colour is `--secondary-foreground` (82%, the same hue two steps quieter)
and the row under the pointer takes full `--foreground`.

A **selected** row keeps full foreground without waiting for a hover: selection
is a state, not a hover — the same rule as the selected project keeping its `+`
on show (F1). (This used to cite the panel toggle's open state as the precedent. That
went away on 2026-08-20: the rule holds for a row in a list, where the resting
colour is all you have to tell rows apart, and not for a header icon whose state
is a whole panel being on screen. See F12.)

### The node is its author

**Added 2026-08-17 on user feedback.** The commit node is a disc in a colour
derived from the author's email, carrying their initials. Scanning a history for
"the ones I did" is a real thing people do to a graph, and it was previously
impossible without opening every row.

**Derived locally, and that is a decision rather than a shortcut.** Gravatar and
the GitHub avatar API both work, and both mean the same thing: every repository
you browse sends that repository's author identities to a third party, from an
app whose README promises it "reads local files and runs local processes" and
whose non-goals say no telemetry and no server. Turning that on is an **open
question with an ADR attached**, not an implementation detail — so the fallback
*is* the avatar today, and it is drawn well enough to stand on its own. The
resolver seam is there: a remote lookup would sit in front of `avatarFor`, and
everything under it stays the offline default.

Colour is one of 12 hues at a fixed lightness and chroma, so no author's dot
shouts louder than another's. The key is the **email**, normalised in Rust, so an
author who changes how their name is spelled keeps their colour.

**A dark tinted disc with near-white initials. Tuned twice on 2026-08-18, in one
conversation, and both moves are worth recording** because the second one is what
the first one taught. It shipped `oklch(62% 0.14 h)` — too saturated, a strip of
loud dots down a rail whose *lane* colours are the thing it exists to show. The
first fix halved chroma and lifted lightness to `oklch(80% 0.07 h)`, which traded
loud for bright: a near-white disc is the lightest thing in the panel, so it
still won the row. `oklch(45% 0.09 h)` is the third try — dark enough to sit
*under* the lane ring around it, tinted enough that twelve hues stay tellable
apart. **Darker still was rendered and rejected**: at `32%` the disc dissolves
into the background and only the ring and the initials read, which costs the one
thing the avatar is for.

The initials move with the fill, and that half is not cosmetic. They were painted
`--card` — a theme token: near-black in the dark theme, **white in the light
one**. That happened to work while the disc was mid-tone, and it would have meant
a pair that only renders correctly in the theme we can currently see, since item
32 has not shipped. `avatarInk` returns a tone of the disc's own hue from the same
function as the fill, so the contrast is a property of `lib/avatar.ts` rather than
of whichever theme is mounted. It **flipped from dark to light** when the fill
went `80%` → `45%`, which is precisely the coupling that gets missed when the two
values live apart; the unit test asserts the *absolute* 50-point lightness gap
for the same reason.

**The disc gives way to a plain dot below a 10px lane pitch.** It is 18px wide
however tight the lanes get, so on a wide history it would cover three lanes and
the rail would stop being traceable — which is the job the rail exists to do.
Those repositories read their authors off the hover card instead, the same trade
the subject makes when it truncates.

**The ring around the disc is the lane's colour. Changed 2026-08-18 on user
feedback**, from the row's background. That ring exists to cut whatever passes
behind the disc, and painting it in the background did that — but it also cut the
node's *own* lane line, so the node read as floating free of the line it sits on,
which is the one relationship the rail is drawn to show. In the lane's colour the
line runs into the node and still nothing behind it shows through.

**The disc keeps the author's hue**, so ring and disc answer the two different
questions a node is asked: which lane, and who. Making the disc itself the lane
colour was the other reading of that feedback and was rejected — it would cost
"scan for the ones I did", which is the entire reason the node became an avatar.

**The rows are indented 12px, and were not. Added 2026-08-18 on user feedback:**
`laneInset` reserves exactly enough rail for the outermost disc to be drawn
*whole*, which is not the same as drawn with air around it — lane 0's avatar came
out with its left edge on x=0, touching the panel border, while every row in
Files and Changes is indented. `ROW_PAD_LEFT` is 12px, the number the Changes tab
and the graph's own `Empty` / Load-more (`px-3`) already agreed on, and the
scroller gained the `py-1` those two share so switching tabs doesn't shift the
first row.

It is a constant in `lib/gitGraph.ts` applied as an inline style rather than a
`pl-3` class, for the same reason `FileTreeNode` keeps `INDENT` in code: `fitRefs`
subtracts it from the text budget, and a Tailwind class would leave the indent and
the budget free to drift. The working row takes the same inset — it sits directly
above HEAD's row, so a 12px disagreement between them reads as the rail bending.

**The rail reserves room for the disc, and did not always.** Fixed the same day:
lane 0's centre sat at half a pitch — 6px — against a disc of radius 9 plus a 1px
ring, so 4px of every avatar on the leftmost lane was clipped by the panel edge.
`laneInset` now claims `AVATAR_RADIUS + AVATAR_RING / 2` whenever an avatar is
actually drawn, and half a pitch below `AVATAR_MIN_PITCH` where the node is back
to a 3px dot and there is nothing to clear. `laneCentre` and `railWidth` derive
from it together — they were computed separately in two files, which is how this
went unnoticed.

### The rail

**The rail's width is capped; the lane pitch compresses.** Budget is ~35% of
panel width. Pitch starts at 12px and compresses toward a **6px floor** as lanes
grow, so four lanes look generous and fourteen still fit; past what 6px can hold
the rail alone scrolls horizontally. The two failure modes this is chosen
against are the ones that matter: **no commit is ever hidden**, and the subject
always keeps a floor.

The alternatives were a fixed 12px pitch (a 16-lane moment leaves ~90px for text
inside a 288px panel) and a hard six-lane cap with an overflow lane — rejected
because its edges are approximate, and a viewer whose entire job is being
trustworthy cannot draw a shape that isn't the repository's.

**Lanes are coloured by index**, from a small fixed palette cycled per lane.
Colour is what makes an edge traceable across a merge in a narrow column, and
tracing is the job. This feature **establishes the repo's categorical colour
tokens** — see
[ADR-0012](adr/0012-categorical-colour-tokens.md).

### Interaction

**Hover un-truncates. Click goes deeper.** That is the whole rule, and it is
what makes a 38-character row acceptable.

- **Hover** opens a card showing what the row had to cut: full subject, the
  complete ref list (including whatever `+N` hid), author, absolute *and*
  relative date, short SHA. A vendored shadcn **HoverCard**
  (`@radix-ui/react-hover-card`) — the correct primitive for "popover opened by
  hover": it carries open/close delays and does not steal focus. Radix Popover
  is click-triggered, and Tooltip is `role="tooltip"` with content you cannot
  select or click, so neither fits. **Opens immediately, closes after 150ms.
  Changed 2026-08-18 on user feedback**, from a 400ms open delay meant to stop a
  sweep down the list firing a cascade of cards. In use the cascade never arrived
  and the wait did: this card *is* what un-truncates a row, so pointing at a row
  you cannot read and waiting is the whole interaction, and 400ms of nothing
  reads as the app failing to respond. The close delay stays, because it is what
  lets the pointer travel from the row onto the card without it vanishing
  underneath, and it costs nothing on the way in. Measured after the change: 45ms
  from hover to visible card.

  **One card is open at a time, and the list owns which one. Added 2026-08-18 on
  user feedback**, which reported commits that persist while you move the pointer
  quickly. They did. This spec previously credited Radix with keeping the sweep
  tolerable; that was wrong, and removing the open delay is what exposed it. Every
  row is its own `HoverCard` root and roots know nothing of each other, so
  crossing five rows opened five cards, each then sitting out its own 150ms close
  delay stacked over the session pane — five entrance animations at five different
  offsets, which is what "glitchy" was. `GraphView` holds the carded sha for the
  whole list and passes each row `open`, so opening one closes the last. The close
  is **guarded on the sha**: the row you left reports closed a delay *after* the
  row you arrived at reported open, and an unguarded handler would shut the card
  you are pointing at. Rows are `memo`'d with sha-taking callbacks for this — a
  list-wide open state otherwise re-renders all 300 rows per row crossed.

  **It opens beside the row, to its left. Changed 2026-08-18 on user feedback**,
  and this placement has now been both — so the two complaints are worth keeping
  apart, because they are different complaints rather than one reversed.

  It began as `side="left"` at a fixed `w-80`, and on 2026-08-17 moved under the
  row: opening leftwards put the card outside the panel and over the terminal at
  an offset nothing bounded. Opening under the row fixed that and introduced the
  second complaint — **the card covers the commits below it**, which is the list
  you are reading it in order to navigate. A hover card that hides its own
  context is the worse of the two, so it is back on the left.

  **What actually broke the first time was the width, not the side.** A fixed
  `w-80` inside a panel whose floor is 256px meant collision handling shoved the
  card sideways to fit a width nothing had. It is now bounded at both ends:
  `--radix-hover-card-trigger-width` so it tracks the row, `min-w-72` so a narrow
  panel doesn't produce a cramped card, `max-w-96` so it always fits the space to
  the left. The worst case is a 600px panel in an 1100px window — the minimum
  this app allows — leaving ~500px for a card that can never exceed 384px, so
  Radix never flips it back to the right or slides it somewhere unpredictable.
  Collision padding is on **both axes** now; it was vertical-only while the card
  opened downwards, because the panel *is* the window's right edge and pushing
  left put the card back outside it. Opening leftwards inverts that — the padding
  is what holds it clear of the window's left edge.
- **Click** selects the row and fills a detail pane **docked at the bottom of
  the panel**, split from the list by a horizontal drag handle whose height
  persists in `panelStore`. The pane carries the message body, author, date, the
  short SHA with a copy control, the parent chips, and the commit's changed-file
  list — **reusing `ChangesView`'s row rendering verbatim**, since a `+12 −3`
  badge at 288px is a problem F13 already solved and a second file-row style
  would be a second thing to keep consistent.

  **The pane is a header plus two tabs. Changed 2026-08-18 on user feedback**,
  from one scrolling column with everything stacked. Stacked, the chrome —
  subject, body, author, parents, the Changes heading — could fill the default
  200px pane on its own, so clicking a commit showed everything about it except
  the files you clicked for. The body had already been capped at 80px to fight
  that, which treated the symptom and cost the body its readability.

  - **Above the tabs, always visible: identity.** Subject (clamped to two lines,
    full text on `title`), the short SHA with its copy control, author, relative
    *and* absolute date, and the parent chips. These say *which* commit you are
    looking at rather than being one of the things to look at — and putting them
    in a tab meant trading the file list away to answer "who wrote this". It also
    keeps the parent chips, which are how you walk history, reachable from either
    tab. The copy control puts the **full** 40-character SHA on the clipboard
    while showing the short one — nobody wants 40 characters pasted into a
    terminal, but a truncated SHA in a `git show` is a coin flip in a big repo.
    It goes through `copyText` (F7), and a platform that refuses is a toast
    rather than an unhandled rejection, which is what it was until 2026-09-10.
  - **`Changes N` and `Description`.** Changes is the default, because the hover
    card already carries subject, refs, author and date, so the files are the
    reason to click at all. The count sits on the tab, so "how much changed" is
    answerable without opening it. The body is uncapped in its own tab — there is
    nothing beneath it to crowd any more.
  - **The selection is component state, not `panelStore`.** It is a reading
    position rather than a preference: it follows you from commit to commit
    within a sitting, which is what you want while walking a history, and starts
    back on Changes next launch.

  **`DEFAULT_DETAIL_HEIGHT` is 280, up from 200**, which is about eight file rows
  once the header and tab strip are taken out. Deliberately not more — the graph
  above it is the reason the pane exists. A raised default reaches nobody on its
  own, since this value has persisted since F18 shipped, so `panelStore` went to
  version 2 with a migration that lifts **only** a height that is exactly the old
  default. Any other number is one somebody dragged to, and overwriting a
  deliberate choice would be the worse failure — and an unrecoverable one, since
  nothing records what they had.
- **Clicking a file** opens the existing Monaco diff:
  `?file=<path>&diff=<parentSha>..<sha>`. Git's own range notation, both ends
  explicit, so nothing in the renderer has to resolve `sha^`.
- **A merge diffs against its first parent**, labelled `vs 88f3b0e`, with every
  parent shown as a chip that selects that commit in the graph. First-parent
  diff on a merge is precisely "what did this merge bring in from the other
  branch", which is the question you have when you click one. A combined diff
  has no Monaco representation, and a parent *picker* is phase-2 polish.
- **Keyboard**: `↑`/`↓` move the selection, `Enter` opens the detail,
  `Home`/`End` jump. A **component-local roving tabindex**, deliberately not a
  global binding — these are list semantics while the list has focus, so they
  add nothing to the one-`useEffect`-per-shortcut problem the keybinding scheme
  exists to solve, and that scheme adopts them unchanged. F2's sidebar `↑`/`↓`
  was deferred to that pass; this breaks with it because 300 rows is where
  mouse-only genuinely hurts.

### Scope of the walk

**All refs**: every local branch, every remote-tracking branch, every tag, and
`HEAD`, walked `TOPOLOGICAL | TIME`. "Which branches exist, what is on them, how
they diverged" is unanswerable from a filtered walk, and "the current branch and
its neighbours" has no definition that survives a real repository — a
six-month-old branch is or isn't a neighbour depending on what you wanted. The
page limit does the work, not the ref count: a revwalk with forty pushed refs and
a 300-commit limit costs what one pushed ref costs.

**Remote-tracking refs are shown and labelled.** The staleness objection is real
in general and does not apply here: the agents in factorai's own embedded
terminal run fetch, pull and push constantly, so `.git`'s remote refs are as
fresh as this workflow makes them — fresher, in practice, than a git GUI polling
on its own schedule. And "am I ahead of `origin/main`" is the most common form
of the divergence question.

### Freshness

**A 30s poll, gated on `open && tab === 'graph'`**, plus `refetchOnWindowFocus`
and the refresh button already in the panel header. This mirrors both existing
precedents exactly: `useGitBranch`'s 30s cadence, because a commit landing is a
`git checkout`-class event and not a keystroke-class one, and `useGitStatus`'s
`enabled` gate, so switching to Files stops the revwalk dead and a closed panel
costs nothing. The 3s Changes cadence is wrong here — a revwalk plus full ref
enumeration is meaningfully more work than a status walk, and rows shifting
under a line you are reading is the annoyance Q18 legislated against for tabs.

**The poll does not re-walk unless a ref moved** (ADR-0035, 2026-09-04). Rust
caches each page under the refs digest and answers a poll, a tab switch or a
"Load more" from it while the digest holds; only `collect_refs` runs on every
call. And the walk no longer runs on the main thread — a first page that takes
seconds on a large history shows `Loading…` in this tab while the terminal beside
it keeps scrolling, where it used to freeze the whole window.

### Scale

**300-commit pages, plain DOM, an explicit "Load more".** No virtualisation:
there is none anywhere in this repo, `MAX_CHANGES: 500` is the established
answer to "too many rows", and 900 rows of 26px DOM is not something React
struggles with. `@tanstack/react-virtual` would be a new load-bearing dependency
and therefore an ADR — buy that when paging demonstrably hurts, not before. It
also interacts badly with lane assignment, which is computed across the walk
rather than per row.

### The working tree

**A working-changes row above HEAD, which opens the Changes tab. Reversed
2026-08-17 on user feedback**; this section previously specified a hollow dot on
HEAD's row and rejected the row outright.

A graph showing `main` on a commit while forty files are uncommitted reads as
"clean", and that is a lie worth fixing. The hollow dot fixed it in a way you had
to already know how to read: a filled and a hollow 5px circle differ by a few
pixels at 26px, and nothing on the row said which was which or what to do about
it. The row carries a label and a count, and — the actual point — it can be
clicked.

**The Q18 objection was over-read, and that is worth writing down.** This section
used to say "Q18 forbids it solving that by switching tabs for you". Q18's rule
is that the strip *never switches itself* — "a tab strip that moves under you
while you type into the terminal below it is worse than no tab strip". A row the
user clicks, whose tooltip says where it goes, is navigation and not that. The
rule is about autonomous movement; nothing here moves on its own.

It still does not duplicate F13: the row says *that* there is uncommitted work
and how much, and F13 remains the only place that says what, in the three groups
Q19 models. The count is **free** — the graph tab being open means the panel is
open, so `useGitStatus`'s query is already in cache under the same key.

**The row leads the list only when HEAD is the newest commit.** Detached, or with
newer commits on another branch, HEAD sits further down and a row pinned to the
top would draw an edge into a commit it is not on; those repositories keep the
hollow node on HEAD's own row. Its node is hollow **and dashed**, because nothing
in it is a commit and a marker that looked like its neighbours would be claiming
otherwise.

### Backend

`git_graph`, `git_commit`, `git_blob_at`, and a new `head` field on `GitStatus`
— see [`03-backend-rust.md`](./03-backend-rust.md) § `git`. `GitGraphCommit`
also carries `authorEmail`, lower-cased because it is an identity key rather
than a display string, and the page carries `remoteHost` — which forge `origin`
names, from its configured URL. Both are **config and object reads**; ADR-0009
is untouched and no transport is linked in. **Lane assignment
runs in Rust** and the payload carries lane indices and edge segments; the
renderer draws SVG and never reasons about the DAG. See Q23 for why.

### Edge cases

- **Not a git repository** → the tab stays present and renders `Not a git
  repository.`, the same string and shape as `ChangesView`. `git_status`
  already resolves `repoRoot: null` rather than rejecting; the graph does the
  same thing. The strip must not reflow as you move between projects. **The same
  pixel, too**: all three tabs share one `PanelEmpty`, and the graph — which
  renders outside the `py-1` scroll wrapper Files and Changes sit in, because it
  owns its own scrolling and docks a detail pane — repeats that padding
  explicitly. Its line sat 4px above theirs until 2026-08-18, on one click's
  distance.
- **Repository with no commits** (unborn `HEAD`) → `No commits yet.` There is
  nothing to walk and that is not an error.
- **Detached `HEAD`** → a bare `HEAD` chip on its commit, with no branch to fold
  into. The session header's badge shows the short SHA in this state, which is
  what `GitStatus.head` is for.
- **Shallow clone** → the walk ends where the clone does and "Load more"
  disappears, rather than offering history that isn't there.
- **Refs moved between pages** → invalidate and refetch from page 1 rather than
  splicing a page walked against different refs onto one that wasn't.
- **A commit with a dozen tags** → chips fill the ref budget, the rest is `+N`,
  and the hover card lists all of them. The row's height does not change.
- **Octopus merge** → all parents are chips; the file list is still the diff
  against parent 1.
- **Orphan branch** → its own lane from the top of the walk, joining nothing.
  This is a lane-assignment test case, not a special case in the UI.

### Non-goals, and they are load-bearing

No commit, stage, discard, rebase, merge, cherry-pick, checkout, push or fetch.
Adding any of them means revisiting ADR-0009, not adding a button. **No session
linking in the first cut** — relating a commit to the session that produced it
is the interesting question and is deferred rather than dropped; the payload
carries full 40-character SHAs and both author and committer timestamps, which
is what a later join needs, and the affordance would live in the hover card and
the detail pane rather than inline on a row that has no room for it.

---

## Cross-cutting concerns

### Keyboard shortcuts

**These are defaults, not fixed keys.** Every row is rebindable from
settings, and the table below is what the app ships with. F28 is the
feature: the map, the terminal rule, the menu split, and the settings
section that edits them.

| Shortcut             | Action                                    |
| -------------------- | ----------------------------------------- |
| `Mod + K`            | Search: the command palette — from anywhere |
| `Mod + Shift + A`    | Next session needing attention            |
| `Mod + F`            | Find, in a focused viewer                 |
| `Mod + N`            | New session in the active project         |
| `Mod + W`            | Close the focused tab                     |
| `Mod + PageDown`     | Next tab                                  |
| `Mod + PageUp`       | Previous tab                              |
| `Mod + 1` … `Mod + 9` | Session tab 1–8 by position; 9 is the last tab |
| `Mod + Shift + E`    | Toggle the file panel                     |
| `Mod + Shift + D`    | Dictate a message, in Chat (F35)          |
| `Mod + ,`            | Open settings                             |
| `Mod + Q`            | Quit — the menu's on macOS, a binding on Linux and Windows |
| unbound              | New session in…, Toggle the sidebar, Open a terminal, Add a project, Go to Routines, Switch theme, Switch chat width |

`Mod` is Meta on macOS and Control on Linux and Windows, including WSL windows.

**The unbound rows are actions the command palette runs** (F32, ADR-0087).
They ship with no chord, and their Settings › Keyboard rows read "Unbound"
until somebody records one. The same registry marks which actions the palette
lists (`palette`) and which its empty field offers (`paletteOnEmpty`).

Two rows that used to be here are gone, and both removals are decisions
rather than tidying. **Go to line** was `Cmd/Ctrl + G` at app level while
Monaco has shipped it natively inside the editor all along. **Kill the
active terminal** held `Cmd/Ctrl + W`, which two users asked for as tab
close; it loses the binding rather than moving to another one.

Implemented against one action→binding map: `useGlobalShortcuts()` at the
shell layer registers what is true everywhere, and the context-dependent
bindings register at whoever owns the focus (ADR-0046).

### Error UX

- Tauri commands return tagged `AppError`. The bridge wrapper rethrows
  with the tag; UI shows a toast for transient errors and an inline
  message for view-specific failures.
- **`Toaster` and `toast` live in `@factorai/ui`** (ADR-0065): sonner,
  unstyled and dressed in the palette's tokens, bottom-right and 44px up, clear
  of the 36px footers, one `Toaster` mounted by `AppShell`. `toast.error(title, { description })` is the call,
  from a component or from plain code.
- **App code goes through `lib/errorToast`**, which picks how long it stays:

  | Call | For | Stays |
  |---|---|---|
  | `toastFailure(title, err)` | something you asked for did not happen | 10 seconds |
  | `reportUnexpected(err, text)` | an error nobody caught (F17) | until closed |
  | `toastNotice(title, text)` | something that happened to the app (F17) | until closed |

  A failure's title is "Could not …", and under it the backend's reason without
  the `AppError` kind. The same title twice is one toast.
- **What is a toast**: starting, closing and pinning a session; removing a
  project, assigning its profile and choosing its issue tracker; the sidebar's order and its groups; every
  copy; opening or revealing something outside the app. **A copy that worked
  keeps its tick where it happened.**
- **What stays inline**: a failure with a place of its own beside what caused
  it. Adding a project, deleting a session, Settings, saving and decrypting a
  file, and a view that could not load.
- **What stays in the console**: a failure nobody is waiting on (ADR-0065), such
  as file watching or the IDE bridge's resync.
- **So a new command call has to choose.** There is no handler on every mutation:
  it would say the inline ones twice.
- **A toast can be used over an open dialog.** Pressing one is not pressing
  outside the dialog, so it does not close it. ADR-0065 let a modal hold a toast's
  close button back because every toast left by itself, and these do not.

### Telemetry

None for MVP. Don't add an analytics SDK; we don't need it yet. Sentry
revisited in a deferred milestone if/when an external user base appears
(see Q12).

### Quit guard

**The question is "is an agent working", not "is a process alive"** —
narrowed 2026-08-21, ADR-0020. Every live PTY still dies either way; what
changed is when factorai stops to ask you about it. A window full of
sessions that handed the turn back an hour ago has nothing in flight to
lose, and a dialog that fires there is a keystroke rather than insurance
— it trains you to dismiss without reading exactly the dialog you want
read on the day one of them *is* mid-run. This is F10's rule for closing
one session (`needsCloseConfirm`), applied to the two gestures F10 left
on the old signal.

When the user closes the window:

1. Rust intercepts `CloseRequested` and reads two counts —
   `live_count()` (what quitting kills) and `working_count()` (sessions
   whose status is `working`).
2. **`working_count() > 0`** — prevent the close and emit
   `app:quit-requested { liveCount, workingCount }`. The frontend opens a
   `Dialog` from `@factorai/ui`:
   > Quit factorai? An agent is working in 1 of 4 live sessions. Quitting
   > terminates all 4 — work in progress is lost. This cannot be undone.
   >   [Cancel]   [Quit & kill sessions]

   The `of N` clause is dropped when every live session is working. On
   confirm, the frontend calls `invoke('app_quit_confirmed')`; Rust runs
   `TerminalManager::kill_all()` then `app.exit(0)`. On cancel the dialog
   dismisses and nothing happens.
3. **`working_count() == 0` with live PTYs** — no dialog, but the close
   handler calls `kill_all()` itself before letting the close through.
   The dialog's confirm used to be the only caller on this path, and
   `Drop` on `TerminalManager` is a crash backstop rather than something
   Tauri's exit promises to run.
4. **Nothing live** — the close proceeds untouched.
5. **WSL session counts unavailable** — when the distribution does not
   answer the quit check, Rust sends `null` for both counts (ADR-0098).
   Ask for confirmation and say that quitting terminates any sessions
   still running in this workspace. Cancel leaves the window open.

**Kill-on-quit stays non-optional and not configurable** (ADR-0005). The
cost of a stray zombie process running an LLM agent is real money, and
narrowing the *question* does not narrow the killing. Unlike the
per-session close (F10, F11) there is no preference here either: this one
is about losing every live session at once.

**The wording lives in one place.** `lib/quitConfirm.ts` owns both the
predicate (`needsQuitConfirm`) and the sentence
(`quitConfirmSentence`), because the restart in F14 is the same decision
at a second door — and the two already drifted once, when the restart
shipped with no confirmation at all.

**Known gap, inherited from F10.** A session parked on a permission
prompt reads as `waiting_input` — Claude's title says idle while its own
dialog is open — so quitting will not ask about it. Closing that needs
the `needs_permission` state F10 recorded as considered and not built,
and it closes for every gesture at once when it lands.

---

## F19 — Clickable file links in terminal output

**Behavior.** `Ctrl`/`Cmd`-click a path in a terminal's output and it opens in
the viewer (F7) — at the line, if the path carried one. A directory reveals
itself in the file tree instead (F12). A path that isn't on disk was never a
link in the first place.

This is the fourth member of the navigation family: F12–F14 are "I know roughly
what I want, find it"; this is "the thing on screen right now, open it", which
is both cheaper and far more frequent.

**Which terminals carry file links: both of them.** The agent's (F3) and every
pane of the project's footer shell (F23, F24). It shipped over the agent's
output alone and that was never a rule, only the surface that existed — a plain
`cargo build` or `terraform apply` in a pane prints the file its error is in,
and that is the same click. One provider serves both, and what differs is only
the bases below.

### It is a link provider, not OSC 8 — settled 2026-08-19

Roadmap item 15 left this fork open, and it decides the size of the feature.
Answered from the CLI binary (2.1.235): the only OSC 8 emitter it carries is the
`link(url)` helper quoted in F5, and it is used for **URLs**. Nothing marks up a
*path*. Grepping the binary for `file://` finds ripgrep's `--hyperlink-format`
templates (`file://{host}{path}#{line}`, `vscode://…`) vendored inside it, which
is a convincing false positive and not us — rg is invoked without that flag.

So a path Claude Code prints is plain text, and the only thing that can turn it
into a link is us matching it. **OSC 8 stays wired for URLs (F5) and contributes
nothing here.** The two paths remain separate in xterm and remain separately
correct.

**The cost item 15 worried about does not exist.** It feared "a regex over every
frame of a busy TUI". `ILinkProvider.provideLinks(bufferLineNumber, callback)`
is called by xterm for the **hovered line only**, on mouse move — not per frame,
not for the buffer. A TUI redrawing at speed costs nothing at all until the
pointer is over it.

### The grammar

A candidate is path-shaped text with an optional `:line` or `:line:col` suffix.
In scope, all of it verified against disk before it becomes a link:

- **Absolute paths**, and `~/`-prefixed ones expanded against `HOME`. The agent
  prints `~/.claude/…` constantly and it is unambiguous.
- **Relative paths** with a separator — `src/lib/foo.ts`, `./scripts/qa/kill.sh`.
- **Bare filenames** with no separator at all — `README.md`, `Cargo.toml`. These
  are common in the agent's prose and cheap to allow *because* of verification:
  `package.json` mid-sentence links only if a `package.json` really sits at the
  base.
- **Wrapped lines are joined first.** xterm marks continuation rows `isWrapped`,
  and the provider is handed one row. Without walking the wrap, the long paths
  most worth clicking are exactly the ones that never link — which is the
  failure nobody would report as a bug, only as "it doesn't really work".

Out of scope, deliberately: **paths containing spaces.** Nothing in the output
quotes them, so there is no way to know where the path ends, and guessing turns
"open the file" into "open some prefix of the file".

**The grammar was read off the agent's prose and then checked against tools that
are not it** (2026-09-16), since a footer shell prints whatever you ran. `rustc`
and `tsc --pretty` print `path:line:col`, `cargo` prints `path:line`, and both
are the suffix above. `terraform` prints `on main.tf line 42, in resource …`,
where the **path links and the line does not**: `line 42` is prose, a third
grammar, and reading it would mean guessing at every tool's phrasing. A file
opened at its top is right; a file opened at a line inferred from a sentence is
a wrong answer that looks like a right one.

### Verification is what makes that grammar affordable

`path_kinds(paths) -> Vec<PathKind>` (`03-backend-rust.md` § `files`) answers
file / directory / missing for a batch, called once per hovered line with every
candidate on it and memoised in the renderer. Three things fall out of it:

- Version strings, prose and `foo.ts` inside a sentence stop being links,
  without a cleverer regex.
- Item 15's requirement that a stale path "should say so rather than opening an
  empty editor" is met by never linking it. There is still a race — verified on
  hover, deleted before the click — and that lands in `FileView`'s existing read
  error, which is the right place for it.
- Returning the **kind** rather than a boolean is what lets a directory do
  something sensible instead of opening an empty editor.

### The base a relative path resolves against

**The terminal's own directory first, then the project's `realPath`.** Whichever
resolves to something real wins; if neither does, it was not a link. Which
directory that first base is depends on the surface, and there is no third
answer:

- **The agent's terminal**: the session `cwd`. Worth knowing that for a *fresh*
  session this chain is a no-op — `Terminal.tsx` spawns the PTY with
  `cwd: projectCwd`, so the two are the same string. It earns its place for
  **resumed** sessions, where `SessionSummary.cwd` comes from the transcript and
  can be a subdirectory of the project, and for a session working in a worktree
  (F21).
- **A footer shell's pane**: that pane's own `cwd`, the directory it was spawned
  in and keeps (F23, per split in F24). There is no session cwd in this surface
  and a session's would be the wrong answer anyway — a pane opened from the
  project page belongs to no session at all.

A directory only links when it is inside one of the bases, which is the rule
under § "Where the click lands", and it is read off the same chain.

### A `cd` inside a pane is not tracked — settled 2026-09-16

A pane's recorded `cwd` is its **spawn** cwd. After `cd terraform/prod` the
shell's relative paths resolve against a directory the renderer does not know,
and a path printed there links only if the project root happens to answer for
it. That is accepted rather than fixed, and the alternatives are why:

- **Read the child's cwd on demand** — `/proc/<pid>/cwd` on Linux,
  `proc_pidinfo` on macOS. A runtime branch per platform in the backend, on the
  hover path, to answer a question the next keystroke can invalidate.
- **Have the shell report it with OSC 7**, which is the correct answer and the
  most invasive one: it means writing to the user's shell init, which this app
  does not otherwise do, in a repository whose whole promise is that it runs
  your tools rather than replacing them.

What makes accepting it reasonable is that the tools this is for print paths
relative to a *root* rather than to `$PWD` — `terraform` to the module root,
`cargo` and `tsc` to the manifest's directory — so the project base catches
most of what the case was raised for. If the failure turns out to be real and
frequent, OSC 7 is the option to take, and it is a decision that wants its own
ADR at that point.

### Modifier-click, the same gate as F5

`onLinkActivated`'s rule is reused verbatim, and the reason in its doc comment is
unchanged by the destination: Claude Code is a TUI, and a bare click lands on
interactive output — a menu row, an approval prompt — often enough that throwing
a viewer over the terminal on one would be an ambush. Three kinds of link in one
terminal disagreeing about what a click means would be worse than any of the
three rules alone.

### Where the click lands

The viewer via `?file=`, plus a new **`?line=`** (and `?col=`) driving Monaco's
`revealLineInCenter` + `setPosition`. One viewer, one entry point, URL-driven —
so browser-back closes it, and the F20 bridge's `openFile` calls exactly the
same `useFileViewer().open(path, { line })` rather than inventing a second way
in. It was a modal when this was written and is a pane beside the terminal since
ADR-0037; the entry point did not change.

**A directory opens the panel, expands to it and selects it.** This is the one
place a programmatic panel change is justified against `panelStore`'s rule that
the strip never moves under you: that rule is about a surface moving *while you
type*, and this is the direct answer to a click you just made.

**A directory the tree cannot show is not a link.** `~/.claude/projects/` is
real, and interesting, and the tree only shows this project — so clicking it
would do nothing at all. A link that underlines and then ignores you is worse
than plain text, so a directory only links when it is inside one of the bases.

**Focus returns to the terminal on close — the terminal the link was in.** The
viewer takes focus while it is open and leaves it on `<body>` when the file it
was showing closes (ADR-0047); the missing half is restoring it to the xterm
textarea. Skip it and the sequence is: click a path, read it, close it, type —
and the keystrokes go nowhere. **A pane gets this as well as the agent**, and it
has to be the terminal that was clicked: putting the caret in the agent after a
click in a shell would be the same bug with an extra step.

### Shape

Resolution — candidate matching, `~` expansion, base resolution, the
`path_kinds` cache, and the open — lives in `lib/fileLinks.ts`, separate from
the xterm wiring that calls it. **Live terminals are the only consumers**; a
rendered transcript is a completely different implementation of the same idea,
and the split exists so that one can be added without a rewrite rather than
because it is being added.

**One registration, one seam, two surfaces.** The provider is registered when a
pooled xterm is built, and everything it needs from React — the bases, the
viewer, the tree — it reads through a map keyed by the pool's own key: a session
id for the agent, a pane key for a shell. The first version kept that map inside
the agent's component and keyed it by session id, which is exactly why a pane's
paths were dead text: the provider was there, the entry never was. The map
therefore belongs to the provider, and a mounted component writes its entry and
clears it on unmount — so an off-screen terminal has no links, which is right,
since there is nothing to hover and nobody is looking.

**Roadmap.** Items 15 and 56.

---

## F20 — IDE bridge: the agent opens files in our viewer

**Status: built, and the CLI connects — observed 2026-08-19 against 2.1.235.**
Roadmap item 19 (#25) and
[ADR-0017](adr/0017-ide-bridge-writes-one-lockfile-into-claude-ide.md),
which hold the decisions and the reasoning behind each. This section is the
behaviour they add up to.

The conformance pass earned its place immediately. Everything was unit-tested
and green, and the first run against the real binary connected, completed the
handshake and **reset**, with nothing sent — because the CLI builds its socket
as `new WebSocket(url, { protocols: ["mcp"], … })` and we were not echoing
`Sec-WebSocket-Protocol`. No test caught it, because our own test client never
asked for a subprotocol. Fixed and pinned; the log now reads `ide bridge
initialised` and `claude connected to the ide bridge`.

**What is still unobserved is a tool call.** `initialize`, the notifications and
the lifecycle are exercised end to end; `openFile` reaching the viewer from the
agent's side has only been driven by unit tests. Record the CLI version with any
future pass — this one was 2.1.235.

**Behavior.** factorai presents itself to the `claude` CLI as an editor. The
agent asks us to show a file; it opens in the viewer (F7), at the line if the
request carried one. That is the whole of the first slice, and it is
deliberately the half that writes nothing.

**Why it matters more than its size suggests.** Everything the app does today is
*pull*: the human goes and looks at the Changes tab, the tree, the diff. This is
the **push** half — the agent asks and the human decides in place, which is two
of the four verbs in `00-overview.md` § "The operating model". F19 makes the
agent's *output* actionable by parsing it; this makes the agent's *intent*
actionable by protocol. They meet at the same viewer, and `openFile` calls the
same `useFileViewer().open(path, { line })` a terminal link does — with
`focus: false`, which is the one thing that differs (F7, ADR-0048): a file the
agent pushed lands in the pane without taking the caret out of the terminal the
human may be typing in.

### The protocol, as of CLI 2.1.235

Read out of the shipped binary rather than inferred, and the version matters:
nothing in CI can prove we still match a program that ships weekly.

- We write `~/.claude/ide/<port>.lock`, mode `0600`, holding
  `workspaceFolders`, `pid`, `ideName`, `useWebSocket`, `runningInWindows` and
  `authToken`. **The port is the filename**, which is why it cannot be anywhere
  else.
- The CLI TCP-probes the port, then connects by WebSocket with the token in an
  `X-Claude-Code-Ide-Authorization` header.
- `CLAUDE_CODE_SSE_PORT` in the child's environment selects *among the lockfiles
  it found*. It adds no search path and is not a substitute for the file.
- Autodetect polls ~30s and connects only when **exactly one** entry matches, so
  a developer with VS Code open is a coin toss unless the port is pinned. Ours
  is: one server per session, its port in that session's environment.

### Tools we answer, and one we deliberately do not

First slice: `ide_connected`, `getWorkspaceFolders`, `openFile`,
`getOpenEditors`. **F21 appended a fourth tool, `setWorktree`**, and widened
`getWorkspaceFolders`'s answer — see F21 for both, and note that the new tool is
advertised unconditionally because `tools/list` is fetched once at connect.
**Nothing else will be added here, because nothing else can be.** The CLI
registers this connection under the hardcoded key `ide` and hands the model only
`executeCode` and `getDiagnostics` from it, so every tool above works for one
reason: **the CLI calls them, not the model.** A tool meant for an agent goes on
factorai's own MCP server instead — F22 § "Routines over MCP" and
[ADR-0029](adr/0029-model-facing-tools-need-a-server-that-is-not-the-ide.md).
`ideName: "factorai"` in our lockfile names a row in the `/ide` picker and
nothing more.

**`setWorktree` writes, and to our own database rather than the working tree.**
ADR-0017 § 6 put `openDiff` out of scope because it would be the first time
factorai wrote to a *repository*; our own tables are a different boundary, and
what holds it is scope rather than the token — a path checked against the
session's repository, which the client cannot address.

**`getDiagnostics` is not registered, on purpose.** We have no diagnostics
source — that is item 14's LSP question — and advertising the tool while
returning `[]` tells the agent *there are no errors*, which it will act on.
Silence is honest; a confident empty answer is not.

**The same rule binds `getOpenEditors`, and it is easier to get wrong.** It is
offered, so it has to be *answered* — a hardcoded empty list while the human has
a file open is the identical lie in a place where returning nothing looks like a
reasonable stub. The viewer holds at most one path (`?file=`), so the renderer
reports it to the backend rather than the tool guessing. If that wiring is not
there, the tool comes out of the list until it is.

`openDiff`, `close_tab` and `closeAllDiffTabs` come with the write path, which
is a separate decision and a separate ADR (ADR-0017 § 6).

### `openFile`, mapped onto a viewer that is not VS Code

- `startLine` / `endLine` → `&line=` (F19). This is why that param exists before
  this feature does.
- **Text anchors (`startText` / `endText`) are ignored for now**, and logged when
  one arrives so we learn whether they are worth a second resolution strategy
  with its own not-found case.
- **`preview` is ignored**, and the name is a false friend: it is VS Code's
  *preview tab* — the italic-titled tab the next open replaces — not a render
  mode. What a reader wants from it is already true here for a different reason:
  `FileView` opens markdown and SVG rendered, with a source toggle, whoever
  asked for the file. One behaviour, three entry points.
- **`makeFrontmost: false` agrees with a rule we would have needed anyway.** An
  `openFile` for a session that is not the tab in front marks that tab and
  leaves the reader where they are; only the active session's request opens the
  viewer. An agent-centred ADE is not a human-absent one, and `panelStore`
  already encodes the sibling rule that a surface must not move under you while
  you type. The call succeeds either way — it asked us to surface a file, and we
  did, at the level the human can act on.

### Where an `openFile` lands

Rust decides, and the renderer obeys, so the rule lives in one place. The bridge
opens the viewer when the request's session is the one in front *and* the agent
did not ask to stay out of the way.

**Otherwise nothing happens, and the agent is told exactly that** — "not shown:
that file belongs to a session the human is not currently viewing". Not an
error: the call was well-formed and the answer is no.

There *was* a mark on the background session's tab, and it was removed rather
than recoloured. It used `--primary`, which is `--color-status-waiting`'s exact
value, so it was indistinguishable from "this session is waiting for you" — on a
tab that already carries a status badge. Where the request should land instead
is **open** and is #25's: a toast (§ "Error UX") is the likely home, since
a transient event probably deserves a transient surface. Until then the bridge
reports honestly rather than claiming a mark nobody can see, which is the same
rule that keeps `getDiagnostics` out of the tool list.

`ide_report_ui` is how Rust knows any of this: the renderer reports the active
session and the open file whenever either changes. Fire-and-forget — a report
that goes missing leaves a stale picture that errs towards marking a tab, which
is the harmless direction.

### The header shows nothing until something is wrong

**A working bridge is invisible.** It was briefly a blue "connected" dot and
that was the wrong instinct twice over: a badge for the healthy case is a label
that is always on, which is a label you stop reading, and it spends header width
on the state you never need to act on. Removed on user feedback the same day it
landed.

**A broken one gets a badge**, immediately before the close control — the
right-hand end is where this header already keeps the things you act on, while
the project and branch names on the left say where you are. It carries the
reason in its tooltip, because "something is wrong" that does not say what is a
worse header than no badge at all.

That is the one state worth a pixel: **an agent that cannot open a file looks
exactly like an agent that chose not to.** Everything else about the bridge
belongs in the log.

Reported today for the failure we can name without guessing — the bridge did not
bind or could not write its handle, so every `openFile` for that session will
silently do nothing. Two other shapes of "connection issue" are deliberately
*not* reported yet, because neither can be told from normal behaviour without a
timer and a threshold: **a client that never attaches** (indistinguishable from
one that is still starting — the CLI's own autodetect polls for 30 seconds) and
**one that detaches while the PTY lives on** (which is what `/ide` disconnect
looks like). A badge that cries wolf on either is worse than the silence it
replaced.

**A reloaded renderer asks every bridge to re-announce** (`ide_resync`), because
a reload throws the renderer's state away while every PTY and every bridge
carries on — the same hole `terminal_list` fills for tabs. The answers come back
as ordinary `ide:status` events rather than as a returned list, and that is what
makes it correct rather than merely convenient: a returned list has to be merged
with whatever arrives while the call is in flight, and nothing distinguishes a
stale entry from a fresh one. Replaying down the same channel puts every update
in one ordered queue with nothing to reconcile.

There is **no off switch yet**, and that is the same shape as F18's restore
preference: F11 is specified and unbuilt, so the switch lands there rather than
becoming half of someone else's feature. Recorded in roadmap item 4.

### Handing files to the agent

The other direction, and the thing that makes this a bridge rather than a remote
control: **right-click files in the tree → "Add to agent context"**, which
arrives in the agent's prompt box as `@path`, or `@path#L12-18` for a run of
lines.

The label says *agent*, not *Claude*, and that is the same rule the bridge's own
badge follows: Claude is the only agent factorai drives today, but ADR-0011
already generalised "an agent's store" past it and `00-overview.md` puts agents
at the centre rather than one vendor. A control named after today's
implementation is a rename waiting to happen.

**`at_mentioned`, not `selection_changed`, and the modal is why.** VS Code
streams your editor selection continuously and the CLI renders it in its footer
("4 lines selected · In foo.ts"). Our viewer is a modal you must dismiss before
you can type, so anything living only in the footer is one keystroke from being
forgotten — and the footer is *behind* the modal while you are selecting, so you
never see the feedback at the moment you act. Text in the prompt survives the
viewer closing and is visible in what you are about to send.

**The wire is 0-based; everything above it is 1-based** — and getting that
backwards shipped, briefly, before being caught by watching it. A selection the
viewer labelled "lines 10–13" arrived in the prompt as `@biome.json#L11-14`: the
CLI adds one before printing, so sending the numbers the human selected points
one line further down the file than the one they highlighted.

The earlier belief came from reading a renderer in the binary that prints
`#L${lineStart}` verbatim — which turns out to sit on the *far side* of the
conversion. **A schema read out of a binary tells you the shape, not the
convention**, and only running it tells you the second. The single conversion
lives in `protocol::at_mentioned`, pinned by a test that states the observation
rather than the inference; a selection starting on line 1 therefore goes out as
a literal `0`, which was checked against the real CLI and is not dropped.

**Selection lives in the tree, and a modified click never navigates.** Plain
click is unchanged — select and open. Ctrl/Cmd-click toggles a row into the
selection; shift-click takes the run between the anchor and the row. Neither
opens the viewer nor expands a directory: you are building a set to hand over,
and a modal thrown over the tree on every ctrl-click would make the gesture
unusable.

**Shift-click ranges stop at a directory boundary**, falling back to selecting
the one row. The tree is recursive and every node fetches its own listing, so
there is no flat list of what is visible — a range across directories would mean
lifting every lazily-loaded listing out of its node, which is its own piece of
work. A parent already holds its children in order, so siblings cost nothing.

Right-clicking inside a selection acts on all of it and outside one replaces it,
the way every file manager behaves. The menu row names the count — "Add 3 items
to agent context" — because a gesture that sends more than you meant is worse than
one
you have to repeat.

**It fails loudly**, unlike the rest of the bridge. No session in front and the
row is disabled rather than hidden, with "No session open" as its tooltip and the
label it always has, so the menu keeps its shape; no bridge, or Claude not
attached, and the call errors. This is a gesture the human just made and is
watching for, so "nothing happened" has to be visible.

**Lines come from the viewer**, through a control in its footer rather than its
header: the footer is the only place that knows the selection, and the label has
to name the range — "Add lines 12–18 to agent context" — because a control that
sends
more than you highlighted is worse than one you press twice. Absent rather than
disabled with no session in front; in a row of metadata a greyed control reads
as broken.

A selection ending at **column 1 does not include that line**. Dragging from 12
to the start of 19 highlights nothing on 19, so `#L12-19` would claim a line the
reader never touched — every editor trims this, and the CLI's own footer
arithmetic does the same subtraction on `selection_changed`.

### Not in this feature

`selection_changed` — the ambient half, where merely selecting in the viewer
tells the agent what you are looking at. Deferred rather than dropped: it is
what the CLI's footer is built for, and it needs the viewer to report a live
selection. Its own roadmap entry.

**Roadmap.** Item 19.

---

## F21 — Worktrees as a first-class session citizen

**Specified and built 2026-08-21**, from the clarify-needs interview roadmap
item 1's last bullet was gated on. Detection, the bridge tool, the widened scope,
the roll-up, the persistence and the panel that follows are all in.

**One thing is deliberately still open, and it is the premise**: a `setWorktree`
call from the real CLI has never been observed. The conformance pass is roadmap
item 37's last box. Two things work with zero uptake of the tool — the `openFile`
inference and the `sessions.cwd` default — so the floor is "correct but passive"
rather than "broken". The graph's per-checkout `HEAD` chips are the other
remainder, and they are cosmetic.
[ADR-0019](adr/0019-a-worktree-is-a-checkout-not-a-project.md) holds the
two decisions that constrain everything below — what a worktree *is*, and what
the bridge is allowed to reach.

**The problem, stated as it actually appears.** An agent asked to work on two
things at once reaches for `git worktree add`, and from that moment factorai is
describing the wrong directory. The tree, the Changes tab, the graph's working
row and the tree's decorations all key off one string — the project's
`realPath` — so the panel confidently shows a clean checkout while the agent
edits a tree the app cannot see. Worse, the session doing the work often is not
in the project at all: `claude` keys its store by cwd, so a session started in
`~/wt/feature-x` lands under a different `~/.claude/projects/` directory and,
under ADR-0011's exact-path attachment, becomes a project you never added rather
than a session of the one you did.

**Agent-driven first, and that is the design rather than an economy.** The agent
creates the worktree — it is one command, in a terminal, and `05-features.md`
F18 and ADR-0009 have already settled that factorai does not do git's writing
for it. What factorai owes it is to *follow*. So the mechanism is the agent
saying where it went and the app moving, not a picker the human is expected to
keep in sync with a process they are supervising rather than driving.

### A worktree is a checkout of the project's repository

Never a row in `projects`. The set of checkouts is read from git — the main one
and every linked one — and it is keyed by the repository, not by which checkout
you happened to add. A project that *is* a linked worktree therefore sees the
same set as one that is the main checkout: it is the same repository whichever
door you came in by.

**Sessions roll up by repository, and ADR-0011's rule is tried first.** A
session recorded in `~/wt/feature-x` attaches to the project owning that
repository — but only if no project claims its path exactly. So adding
`~/wt/feature-x` yourself keeps its sessions where they were, and nothing moves
under someone who has already built a workflow out of the workaround.

### The signals, and the shapes that keep defeating them

**This section was called "why there are only two", and the heading is the
record of what this feature has cost.** Seven shapes of "the agent moved and
factorai did not" have reached a user, each one defeating every signal that
existed when it arrived; the two the design started with are the first two
below. The pattern is worth stating plainly for whoever meets the eighth: every
signal so far has been *correct* and about the wrong place, so the question to
ask a new one is not "is this true" but "what is it evidence of".

The bridge (F20) is the **only** channel an agent has into factorai, so it is
where following has to happen. `at_mentioned` runs the other way — human to
agent — and is not a signal.

1. **`setWorktree { path }`**, a fourth tool on the bridge's `tools/list`.
   Intent, stated. Validated in Rust against the repository's registered
   worktrees; an unregistered or missing path is a **tool error**, not a
   JSON-RPC error, following the line `services/ide/protocol.rs` already draws
   between "your call was malformed" and "your call was fine and the answer is
   no".
2. **An `openFile` path inside a checkout the panel is not showing.** The agent
   is already sending absolute paths through this tool; a path in another
   checkout is it telling you where it works, at no cost and with no new
   protocol. It also covers the agent that never learns the tool, which on the
   evidence of F20 — *"what is still unobserved is a tool call"* — is the case
   to design for.

`getWorkspaceFolders` starts answering with the repository's checkouts and which
one is current. It is the read side of the same concept and the tool `claude`
already calls early, so it is where an agent discovers that any of this exists.
Its **old `folders` key keeps its old shape and meaning**, so an agent reading
only that sees no change; what is added is `cwd`, `worktrees`, `viewing` and a
one-line `hint` naming `setWorktree`.

**`viewing` is a second, labelled fact and is never merged into `folders`.** The
panel can be showing another checkout while the PTY's cwd has not moved, and an
agent told the *view* is its workspace would run `git` in one tree and edit
another. It is `null` when there is nothing to report.

**The human's own mention path shares the scope.** "Add to agent context" (F20)
resolved against the session's cwd alone, so once the tree can be rooted at a
worktree, the gesture would have failed for exactly the files the panel was
showing. It now resolves against the same set.

**A third signal was added 2026-08-21, after the first two failed on a real
session.** Asked to open a worktree, the agent created one, moved into it, said
so in prose — and called nothing. No `setWorktree`, no `openFile` in the
worktree, so the bridge saw nothing at all. The panel sat on the main checkout.

So the session's **last recorded `cwd`** is now read too, before its first. This
reverses the interview's decision, and the reason given there was simply wrong:
"an agent working in a worktree by absolute path never changes `claude`'s own
cwd" — the agent `cd`'d into it, and `claude` relocated its whole store directory
to match.

**It is only safe because this is containment, not equality.** A session's `cwd`
follows every `cd` a shell command makes; one real transcript churned between the
project root, `apps/desktop/src-tauri` and once
`node_modules/.pnpm/@xterm+xterm@5.5.0/…`. Every one of those is *inside* the
main checkout and so resolves to it. Only a path in a linked worktree resolves to
the worktree, which is why the noise is harmless and why the raw last value must
never be compared to the project root directly. `cwd` keeps its own meaning, so
F19's path resolution is untouched — see migration 0008.

**One signal stays rejected**, for a reason the above does not weaken: polling
`git worktree list` and treating a newly-appeared checkout as the live session's
becomes a coin toss the moment two sessions are live in one project.

**A fourth shape defeated all three signals** (seen 2026-08-24, in a user's
session). The agent ran `git worktree add -b … ../pearl-eng-3834`, then drove
that checkout entirely by `git -C ../pearl-eng-3834 …` and absolute paths. Its
own cwd never moved, so `last_cwd` still named the checkout it started in; it
called no `setWorktree`; and it reads and writes files through its own tools
rather than the bridge, so no `openFile` ever arrived. Every signal was right and
every one of them pointed at the wrong tree.

**So a fourth signal was added, and it is the one this document rejected.** The
last **absolute path the session's own `tool_use` blocks name** —
`sessions.last_touched`, migration 0009 — read through the same containment as
the two cwds. The rejection said it "means parsing another program's internal
tool schema", which is true and is the cost paid: nothing in that parse is
required to be present, an unrecognised shape yields no path rather than an
error, and if the schema changes this quietly stops contributing and the cwds
carry the feature exactly as they did before. What changed is the other side of
the trade — the alternative is a panel that confidently describes the wrong
directory, which is the failure the whole feature exists to prevent.

**It is believed ahead of the cwds, and only when it names a linked checkout.**
Both halves matter. Ahead, because the case it exists for is one where the cwds
are *correct and useless*: an agent that never moves its cwd keeps naming the
checkout it started in for ever, so reading that first would mean this step never
runs in the one situation it was added for. Linked-only, because a touched path
in the main checkout says nothing — an agent working in a worktree reads a shared
config, a sibling package or the spec it is working from all day, and letting
that count would flicker the panel between checkouts on every tool call. A path
in a *linked* checkout is the opposite: nothing else in the session points there.

**Relative paths are dropped rather than resolved.** A tool's path is relative to
wherever that call ran, which Claude's transcript does not state, and the entire
use of this value is deciding which of two checkouts a path is inside. A wrong
answer there is worse than no answer. Codex's transcript does state it, and its
relative paths are dropped too: the directory itself is already read.

**Every path is compared resolved, and stored raw.** `git_worktrees` has always
canonicalized, so the session's side has to as well or the comparison is between
two names for one directory: a tool's absolute path can carry `..`, and a shell's
own idea of where it is is the *logical* path, which keeps whatever symlink you
walked through. `list_sessions` resolves `cwd`, `last_cwd` and every entry of
`touched_paths` on
the way out, F34 does the same to the last two to find the branch of the worktree
a session works in (#217), and the table keeps the raw value — `resume_cwd` probes
`encode_path(cwd)` for a transcript, and `claude` encoded the path it was given.
Resolving on the way in would make that probe miss for exactly the moved
sessions it exists for.

**A fifth shape defeated the fourth signal the same afternoon** (2026-08-24,
the same user, hours later). The agent created `../pearl-eng-3333`, worked in it
for an hour, and did all of it through `Bash`: 44 shell calls, and not one
`Read`, `Write` or `Edit`. The fourth signal harvests `file_path` and
`notebook_path`, so it found nothing at all, and the two cwds — as in the fourth
shape — went on correctly naming the checkout the session started in.

**So a shell command's own paths are harvested too**, which is the fourth
signal's trade taken one step further rather than a new one. A command line is
not a path list: it holds redirects, `sed` expressions, globs, flags and
quoting, and reading it properly would mean implementing a shell. It is
therefore read *loosely* — every absolute-path-shaped token, bounded by
whitespace and shell punctuation, with two rules that exist only because real
transcripts contain them (a `/` after a word character is part of a relative
path or a `sed` script and starts nothing; a token beginning `//` is a URL's
authority).

**The looseness is why the signal became a list, and the two changes are one
decision.** Replayed over that transcript, "the last absolute path anywhere in
the session" belonged to no checkout in 31 of 42 candidates — `/dev/null`,
`/usr/bin/env`, a scratch script — and to the main checkout in 4 more. A single
stored value would have spent most of an hour naming something useless, and each
time it did, the panel would have snapped back to the project the agent was not
working in. `sessions.touched_paths` keeps the last eight instead (migration
0010), and the resolution takes **the most recent entry that lands in a linked
checkout**, which makes every other candidate free. Over the same transcript
that answers `pearl-eng-3333` — the right tree — from the first command that
named it onwards.

**The cap selects nothing and is not tuned.** It bounds a column. The scan of
one command can contribute several paths, so eight is a few commands of history,
and a session genuinely working in a checkout names it again long before eight
unrelated paths go by. A repeat moves its entry to the end rather than adding
one, or a session in one worktree would hold eight copies of the same path and
be back to a window one entry wide.

**A sixth shape was the fifth, spelled from home** (2026-12, #214). The agent
ran `git worktree add … ~/code/example-worktrees/example` and then
`cd ~/code/example-worktrees/example && …` for the whole session. The scan
looked for a leading `/`, so it recorded none of it. `~/path`, `$HOME/path` and
`${HOME}/path` are now read as paths in the home directory of the host that
indexes the transcript, which is the host the command ran on. Nothing is run to
find that out, and a command that sets its own `HOME` is not followed.

**A home path counts only where the shell would have expanded it**, so this one
needs the quoting that an absolute path does not:

| Written | Read |
|---|---|
| `~/wt` at the start of a word, or as the value in `WT=~/wt` | expanded |
| `$HOME/wt`, `"$HOME/wt"`, `"$HOME"/wt`, and the same with `${HOME}` | expanded |
| `"~/wt"`, `'~/wt'`, `'$HOME/wt'`, `\~/wt`, `\$HOME/wt`, `--flag=~/wt` | literal, skipped |
| anything in a comment or a here-document's body | skipped |
| `~user/wt`, `${HOME:-/x}/wt`, any other variable | skipped |

**This is what agents write, not all a shell accepts.** A redirect's `>` starts
no path, as for an absolute one, and `{~/a,~/b}`, `-C$HOME/wt` and
`${WT:-$HOME/wt}` are missed. Home paths share the eight slots of
`touched_paths` with absolute ones, so they push older entries out as any other
path does.

A here-document's body is skipped even when the shell would expand it: it is
nearly always a script or a pull request's text, not a place the agent works in.
Quoting decides whether a home path counts, and never whether an absolute one
does: those are still read from inside quotes, comments and here-documents, as
they were. For both it decides where the whole path ends, which is next. A command the
scan misreads costs a missed path or one more candidate, and every candidate
still has to land in a registered linked checkout.

**A space the shell keeps is part of the path** (#215). The scan ends a path at
the first space, so `cd "/home/me/My Projects/wt"` used to give `/home/me/My`,
which is in no checkout. Where a path starts, the word is now also read as the
shell would read it, with its quotes joined and its escapes removed:

| Written | Read |
|---|---|
| `"/a b/c"`, `'/a b/c'`, `/a\ b/c`, `"--git-dir=/a b/c"` | `/a`, then `/a b/c` |
| `"$HOME/a b/c"`, `~/a\ b/c` | the same two, in the home directory |
| `"/a b/$X/c"` | `/a`, then `/a b/`: nothing is looked up |
| `/a b/c` | `/a` |
| `"see /a b"`, `bash -c 'cd "/a b"'`, `bash -c "cd \"/a b\""`, a comment, a here-document | `/a`: no quote there says where the path ends |
| a quoted word longer than 4096 bytes | `/a`: no path is that long |

**The whole path is added after the cut one and does not replace it.** Most
quoted strings that start with a path and hold a space are a command or a
sentence: `sh -c "/wt/a/run --dir /wt/b"`, `echo "/wt/a is up"`. Those keep
giving what they gave, in the same order. The whole path comes second because
the latest entry in a linked checkout wins: beside a checkout `/wt/feature`,
`"/wt/feature x/a.ts"` is in `/wt/feature x`.

**A seventh shape was every one of these, in Codex** (2026-12, #213). The signals
above were read from Claude's `tool_use` blocks. The Codex reader skipped tool
calls, so a Codex session that created a worktree and worked there kept
`touched_paths` empty, and both its cwds correctly named the checkout it started
in. The panel stayed on `main` after the pull request was open.

**A Codex session's commands and patches are now read by the same rules.** What
differs is where they are found, which is F30's to say (§ "Transcripts"), and one
fact Claude does not give: the directory each command ran in. **That directory
counts after the paths in the command**, so it is the latest of them:

| A command that ran in | and names | The panel shows |
|---|---|---|
| the main checkout | worktree B | B, even if the command only looks at it |
| worktree A | nothing | A |
| worktree A | a file in worktree B | A |

Three things in a Codex transcript name paths and are not read: what a tool
answered, the text inside a patch, and a message to a sub-agent. A session reads
its own transcript only, so a parent does not follow a worktree that only its
sub-agent works in. That is the same for Claude.

**The human's picker is still the floor under all seven.** An agent can work in
two checkouts at once, and no inference can rank them — see "The escape is one
control".

### The scope the bridge resolves against

[ADR-0019](adr/0019-a-worktree-is-a-checkout-not-a-project.md) § 2 holds
the decision; three things about the implementation are worth stating here.

**The set is the session's cwd plus every checkout of its repository**, and the
cwd is in it unconditionally. That is not belt-and-braces: a project that is not
a repository has no checkouts at all, so without it the scope would be empty and
every `openFile` refused — F20, broken for exactly the projects this feature has
nothing to do with. `services::git::worktree_paths` is where the rest comes from,
and a checkout that is not on disk is dropped there rather than reported, because
a directory that does not exist cannot contain the path about to be compared
against it.

**`setWorktree` resolves against the checkouts alone, deliberately not the whole
scope.** The cwd is in scope so files can be opened there; a cwd that is not
itself a checkout is not somewhere the panel can be rooted. The two sets differ
by exactly that one path, and conflating them would let the agent root the panel
on a directory git knows nothing about.

**The human's own mention path shares the scope.** "Add to agent context" (F20)
resolved against the session's cwd alone, so once the tree can be rooted at a
worktree the gesture would have failed for exactly the files the panel was
showing. It resolves against the same set now.

### The panel moves, and the route still owns the project

**Either signal moves the panel**, immediately, with no confirmation. This is
the deliberate asymmetry of the feature: the human's supervision happens over
what the agent *did*, and a panel that needs a click before it will show you
that is a panel describing the past.

Three bounds keep it from being obnoxious:

- **The route decides the project; the signal decides the checkout.** A signal
  from another project is ignored. `FileTreePanel`'s contract — *"which project
  it shows follows the route"* — is untouched, because a panel and a header
  naming different repositories is not liveness, it is a bug that reads like
  one.
- **Only a live session's signal counts.** The bridge is per-session and dies
  with it (ADR-0017 § 2), so a closed session cannot move the panel with a late
  frame.
- **Two live sessions in one project will trade the panel** between their
  checkouts. Accepted, knowingly: it is the honest rendering of two agents
  working in two trees, and the alternative — pinning the panel to one of them —
  is the picker this feature deliberately does not ship yet.

**The escape is one control, and since 2026-08-24 it is a picker.** v0 shipped
an `IconButton` beside the header badge that returned the panel to the worktree
containing `sessions.cwd` — an undo of an automatic move, deliberately not a
select, because the point of v0 was to find out whether agent-driven following
works and a select would have let it look like it does. It does work. What it
cannot cover turned up in a real session and is stated under "The signals"
below: an agent that drives a worktree entirely by `git -C` and absolute paths
leaves nothing to follow. So the mark is now the trigger of a menu listing every
checkout, and the revert is an item inside it rather than a second control in the
header.

**A pick outranks an inference and is undone by the revert, not by the agent.**
It writes the same `session_worktrees` row a signal writes — one question, one
record — and the renderer marks it `pinned`, which is what makes the next
`openFile` in another checkout leave the panel where the human put it. The flag
is in the store and not in the table on purpose: a reload resolves to the picked
checkout from the row like any other, and drops only the immunity, because an
agent that moves after a reload is one the panel should follow again.

**It deletes the row, and it has to.** `clear_session_worktree` is the only write
to `session_worktrees` that does not come from the bridge. Clearing only the
in-memory signal would leave the persisted checkout to win the very next read, so
the button would appear to do nothing — or worse, work until you navigated away.
Idempotent, because the control is drawn from state a double-click can outrun. A full select —
and telling the agent when a human moves the panel — is deferred; see "Not in
this feature".

### Which checkout a session is showing

Three steps, first match wins:

1. `session_worktrees.path`, if it is still a registered worktree of the
   repository *and* still on disk. The human's pick arrives here too, which is
   why it needs nothing else to outrank the inferences below.
2. The **linked** checkout containing the most recent entry of
   `sessions.touched_paths` that lands in one, by longest containment. Asymmetric
   on purpose, and read as a list rather than as its last entry — "The signals"
   above has why, and why it sits ahead of the cwds rather than behind them.
3. The checkout containing `sessions.last_cwd`, then the one containing
   `sessions.cwd`, by longest containment — which is what makes a session started
   *or moved* into a worktree correct with no signal at all. The `cwd` step is
   also the revert target above.
4. `projects.real_path`.

A project route with no session in front always shows step 4. It has no session
whose checkout could be meant, and guessing from the most recent one would make
the tree change when you navigated away from it.

**A checkout that stops being valid falls back to the next step and says so
once** —
`git worktree remove`d, or its directory deleted while you are looking at it.
Not doing this is worse than it sounds: `Repository::discover()` walks up from a
missing path's nearest existing parent, so an unhandled removal quietly re-roots
the panel on whatever repository sits above the deleted directory, and nothing
on screen says the subject changed.

### The consequence that is not optional: resume cwd

`attachPty` spawns with `projectCwd`, and `session_flag()` decides `--resume`
versus `--session-id` by probing for a transcript at
`encode_path(cwd)/<id>.jsonl` — there is a test named
`session_flag_is_scoped_per_folder` asserting exactly that. So a rolled-up
worktree session, restarted with the project's path as cwd, finds no transcript,
claims `--session-id` for an id `claude` already knows, and the conversation is
either refused or silently replaced by an empty one.

**Fixed 2026-08-21, and in Rust rather than the renderer.**
`TerminalManager::resume_cwd` reads the session's recorded cwd through a
`session_cwd` callback — the same shape as F11's `user_binary`, for the same
stated reason: the manager needs an answer from a database it should not hold —
and it overrides `opts.cwd` when it has one. A bug fix on its own merits, and it
has to land before the roll-up rather than with it.

**The renderer cannot do this, which is why it does not.** `Terminal.tsx` learns
`sessionCwd` from a query that resolves *after* the component mounts and
`attachPty` has already spawned, so a renderer-side `sessionCwd ?? projectCwd`
would be correct only when the sessions list happened to be cached — right when
arriving from the session list, wrong when arriving by URL or after a restore.
An earlier draft of this section specified exactly that, which is how the race
was found.

**It prefers the recorded folder only when the transcript is really there**, not
merely when the index has a cwd. That is the narrower test on purpose: the
recorded folder is worth preferring *because* it is where the transcript is, so
if the folder moved or the store was cleaned it buys nothing and would only
start the session somewhere the caller did not ask for. Falling through to
`opts.cwd` is the behaviour that predates the fix.

**It is also the line between two things that must not be conflated.** The
transcript's own cwd is where `claude` runs and what makes resume work. The
persisted worktree is what the panel shows. Spawning from the persisted value
was considered and rejected: when the two disagree, that spawn silently loses
the conversation, which is the failure this whole paragraph exists to prevent.

### What persists, and where

`session_worktrees(session_id, path, updated_at)` — see
`02-data-model.md`. **No foreign key to `sessions`, and that is a correction
migration 0007 made after 0006 shipped with one.** A brand-new session has no
`sessions` row — that table is derived from transcripts, and a row appears only
once Claude has written one — so an agent creating a worktree early, the exact
case this feature exists for, signalled for an id the constraint had never heard
of and the insert failed. The panel moved anyway, because the event fires either
way, which is precisely the "shows what a reload disagrees with" split the
write-then-emit ordering exists to prevent.

The constraint was the design error, not the ordering: this table is a record of
what the agent said, keyed by an id factorai minted (ADR-0008), and making its
lifetime depend on the scan noticing a transcript is the mistake ADR-0011 was
written to correct, one level down. Cleanup moved to `reap_deleted`, which is
where sessions are actually deleted and which already exempts live ones — the
same guard a checkout record needs. **Found by using the app**, not by a test. Persisted, because a session resumed tomorrow should come
back in the tree it was working in, and it is Rust that validates and writes it,
so ADR-0013 puts it in SQLite rather than localStorage.

**Its own table, not a column on `sessions`.** `sessions` is derived state: the
scan upserts it from transcripts. Recording a decision in a table another owner
rewrites is precisely the mistake ADR-0011 was written to fix, and the fact that
the upsert already has to `COALESCE` one column it does not own is an argument
against adding a second, not for it.

### Keying, because two caches are wrong across checkouts

- **Tree expand state moves to the checkout**, not the project.
  `panelStore.expandedByProject` holds *absolute* paths, so switching checkout
  under one project id seeds a tree with paths from a different tree.
- **`gitStatus` keys on the checkout.** Different tree, different answer; this
  one should refetch.
- **`gitGraph` keys on the project folder, and needed no change at all.**
  Worktrees share one object database and one set of refs, so the commit list is
  the same list whichever checkout you are in, and `git_graph` discovers the
  repository from whatever path it is handed. The project folder does not move
  when the panel follows the agent, so it is already the per-repository key this
  rule was asking for. Keying it on the *checkout* — the obvious reading, and
  what an earlier draft of this line said — would refetch a full page of
  identical commits on every switch.

### On screen

**The branch badge names the *checkout's* branch, not the project's. Corrected
2026-08-21**, having shipped for one commit saying `main` beside a worktree that
was on `demo/worktree`. A badge that names a branch you are not looking at is
worse than no badge, and it made the two facts beside each other contradict
instead of complement. `useGitBranch` takes the resolved checkout, which also
means it shares the cache entry the panel is already polling for that path.

**Both marks call a checkout the same thing** — git's own name for the worktree,
which is its directory's, through one shared `checkoutLabel`. Not its branch:
that is the badge next to it, and printing it twice spends width restating a fact
rather than adding one. The directory is also what tells two checkouts apart when
they share a branch, or when one has a detached HEAD and no branch to print. The
two disagreed for one commit — `wt-demo` in the header, `demo/worktree` in the
panel — which reads as two different places.

**The session header's mark is drawn when the repository has more than one
checkout**, and it names the one you are in whichever that is. A single-checkout
project's header is byte-identical to what it was before F21, which is the point:
95% of projects pay nothing for this. The gate was "the checkout is not the
project's own" until 2026-08-24 and moved with the picker: once a repository has
two checkouts, which of them you are looking at is a fact worth a mark even when
it is the main one, and the mark is where the picker lives. Beside the branch and
never instead of it — two facts rather than one, because they usually agree and
the interesting cases are when they do not: a detached `HEAD` in a worktree, or
two checkouts on one branch.

**A checkout on no branch names its commit instead. Added 2026-08-24.** The
branch badge was simply absent for a detached `HEAD`, which is the right answer
for a folder that is not a repository and the wrong one here: beside a checkout
mark that is present, the gap reads as "the app has nothing to say about the
branch" rather than "there is no branch". It draws the short SHA behind a commit
icon — a position in history is not a name for one — with the full SHA on hover.
A folder outside a repository still draws nothing, since it has no branch *and*
no commit.

**The mark is the menu's trigger**, rather than a control beside it. The header
already carries a status dot, a project, a branch, a title and a close button,
and one thing that both says where you are and takes you elsewhere is fewer
things in that row than a mark plus a switcher. It keeps `IconButton`'s hover
rule — the text and icon take colour, no filled block — so it still reads as
quiet furniture until you reach for it.

**A menu row is a name, and a subtitle only when there is a second fact.**
Rewritten 2026-08-24 on user feedback, having shipped a row that put the checkout
name and its branch side by side in a 256px menu. That is one fact printed twice
in every repository that names a worktree after its branch — which is every
repository that uses them seriously — so both strings truncated to the prefix
they share, and one of them overflowed the menu rather than ellipsing inside it
(a flex child's `min-width: auto` refuses to shrink; `truncate` needs the
`min-w-0` chain to fire at all). What replaced it:

- **384px wide**, and scrolling at `60vh`. Five checkouts with 40-character names
  is the case this menu is *for*, not its edge.
- **The branch is a subtitle, and only when the name does not already carry it** —
  tested by the branch's last segment appearing in the name, which survives the
  usual `feature/eng-3759-x` → `repo-eng-3759-x` renaming. A checkout with no
  branch says `detached HEAD` rather than nothing, since that is the fact you
  most need before picking it.
- **No `main` chip.** Git's main checkout is the list's first row, so the position
  says it; beside a branch called `main` the word read as a stutter. The two
  chips left are `locked` and `missing`, which change whether a row can be chosen
  at all — a missing one is listed and disabled, per the rule below.
- **The full name, branch and path are one hover away**, in the row's `title`.
  The path is there and nowhere else: it is what tells two checkouts apart when
  everything else about them reads the same, and it is never short enough to
  spend a row on.

The revert stays the separated last item.

**The tree names the checkout beside its root folder**, `text-xs`, and **only
when it is not the project's own**. So the root row reads `factorai · ⧉
feature-x`: what the project is called, and which of its checkouts you are
looking at.

**Moved there from the panel's `h-9` header, 2026-08-21 on user feedback.** That
row already holds three tabs and two icons at 288px, and a fourth thing in it is
a fourth thing competing for the same width. The cost, accepted: the Changes and
Graph tabs have no root row, so they carry no mark — the session header names the
checkout too, and it is visible from all three tabs.

Two earlier reasons for the header placement were both wrong and are recorded so
they are not re-argued. "A project route has no session header to read" — a
project route always resolves to step 4, so the mark could never appear there
anyway. And "all three tabs describe the same tree" is true but does not follow:
the tab you are on decides whether there is anywhere to put it.

**The graph gets a chip per checkout's `HEAD`**, through F18's existing
badge machinery and its "the icon says where the ref lives" rule. In a
worktree-heavy repository this is the reason to open a graph at all: three
checkouts, visible at once, on the commits they are actually sitting on.

**The sidebar rows carry no checkout mark. Removed 2026-08-21 on user
feedback**, having shipped for one commit. The argument for it was that the
roll-up mixes checkouts into one list, so two rows of a project are otherwise
indistinguishable — true, and outweighed: the sidebar is the densest list in the
app, the mark repeated down every row of a worktree-heavy project, and it cost a
`gitWorktrees` query per expanded project to resolve honestly. Which checkout a
session is in is a fact you need once you are *in* it, and the session header
says so there.

### Every checkout git knows is listed, odd ones marked

`locked` and `prunable` show as `text-xs` metadata, in the same voice as the
project row's existing `missing`; a checkout whose directory is gone is listed
as `missing` and `setWorktree` on it is a tool error. A bare repository simply
contributes no main-checkout row and its linked ones list normally.

Filtering the unusable ones out was rejected: a session whose cwd is inside a
filtered-out checkout resolves to the project instead, and nothing on screen
says why — a checkout you cannot see is one you cannot reason about.

### Not in this feature

- ~~**A worktree picker in the header.**~~ Shipped 2026-08-24 — see "The escape
  is one control" above. The deferral was right and its condition was met:
  agent-driven following was verified first, and the picker landed for the shape
  no inference can reach.
- **Telling the agent when the human moves the panel.** `getWorkspaceFolders`
  reports the session's own cwd first and the current view second, clearly
  labelled, so an agent that asks is never misled into editing a tree it was not
  started in. Pushing a notification was rejected for now: `claude` ignores
  notifications it does not know, so it would be an unverifiable write to the
  wire.
- **Creating, removing or pruning a worktree from factorai.** ADR-0009 stands.
  The agent does this in one line, in the terminal below.
- **New sessions starting in the shown checkout.** A separate decision, and it
  interacts with `start_session`'s live-session reuse (ADR-0008) rather than
  with anything here.

### Latency: the checkout list has to be fresh, not just correct

**Measured end to end on a real agent, 2026-08-21.** Prompted to open a
worktree, the agent created one and moved into it; the index carried the new
`last_cwd` **11–13 seconds** later, which is the watcher's own cadence and fine.
The panel then sat on the main checkout anyway, because resolution needs the new
checkout to be *in* `git_worktrees` and that list was on a 30s poll. Correct
data, stale list, and on screen it looked exactly like a feature that does not
work — which is how it was first reported.

So **`sessions:changed` invalidates `git-worktrees`** as well as the session
lists. That event fires for precisely the change that matters: a session's
recorded directory moving is the moment a new checkout might exist. Re-measured
with the invalidation in place, the panel was fully switched **one second** after
the index saw the move — a window the 30s poll cannot fire in.

Sharper than shortening the poll, which would pay for freshness on every project
all day to catch something that happens a few times a day. It is invalidated by
key *prefix*, because the checkout list is keyed by path while the event carries
a project id, and joining the two is not this hook's business.

### The premise this rests on

Everything above assumes an agent either calls the tool or opens a file. F20
records that a tool call from the real CLI is **still unobserved**, so the
honest statement is that slice 3 is where the premise is tested. If uptake is
poor, the recovery is a better tool description and the deferred picker — not a
different architecture, since the `openFile` inference and the `sessions.cwd`
default both work without any uptake at all.

**Roadmap.** Item 37.

---

## F22 — Routines: a project's scheduled agent sessions

**Specified and built 2026-08-29**, from a clarify-needs interview. Slice 1 is
in: the schema, the runner, the commands, the tabbed project view with its
editor, the two context-menu items, the origin icon and the tabless spawn.
**Slice 3 — the MCP tool group — landed 2026-08-30**; see § "Routines over MCP"
below. The skills picker (slice 2) is still outstanding. The two decisions
everything below rests on are in
[ADR-0026](adr/0026-a-routine-runs-without-a-tab.md) — what a fire
starts, and who decides it is time — with
[ADR-0028](adr/0028-an-agent-schedules-work-but-does-not-unschedule-it.md)
holding what an agent may do to a schedule. Sequencing and the slices are roadmap
item 42.

**A Routine is a per-project object: a name, a schedule, a prompt, an enable
switch, and a catch-up window.** When it comes due, factorai starts an agent
session in that project with the prompt as its first message — **and, unless
the routine says otherwise, does not open a tab** (ADR-0076). What it produces is an ordinary session: indexed, resumable,
searchable, in the sidebar, and tabbed the moment a human opens it.

**It runs only while factorai is open.** No daemon, no launch agent, no systemd
unit. This is a real limit and it is stated as behaviour rather than buried as a
caveat: a routine due at 03:00 on a closed laptop runs when you next open the
app, if its catch-up window still covers it, and otherwise does not run at all.

**Why it is a first-class object rather than a setting.** `00-overview.md` §
"The operating model" makes the human four things, the fourth being the one who
sets the rules agents run under. A routine is that verb in its strongest form —
the rule is written once and then runs without you — which is also why it is the
first thing in this app that acts unasked, and why the visibility rules below
are not decoration.

### The fire

1. `RoutineRunner` (Rust) ticks on the wall clock, finds what is due, mints a
   session id, **claims** the occurrence in `routine_claims`, and emits
   `routine:fire`.
2. The renderer mounts a pooled `Terminal` for that id whose host is **never
   shown** and which puts **no entry in `tabs`** — unless the fire carries
   `openTab: true`, in which case the session gets an ordinary tab on its
   project's strip as the PTY attaches, **unselected**: nothing navigates and
   nothing takes focus
   ([ADR-0076](adr/0076-a-routine-may-open-its-session-in-a-tab.md)). The runner
   resolves `openTab` against the app-wide default before emitting, so the
   renderer never reads settings for it, and `Run now` takes the same path.
3. `claude` starts with the prompt as argv — `--session-id <id> "<prompt>"`, or
   `--resume <id> "<prompt>"` on the other branch of the existing transcript
   probe (`03-backend-rust.md` § "Session ids"). Not typed into the PTY: that is
   a race against the CLI's startup which lands in a trust dialog when it loses.
4. `terminal_spawn` — the one place a PTY is born — records the fire: `last_run_at`,
   `last_session_id`, `session_routines`, and the claim is dropped.

**Step 4 is not bookkeeping, it is the fix for the way this feature failed**
(2026-09-01, user report: *"seems routines are not started"*, and the row said
*last run 4h ago*). Steps 1 and 4 used to be one step, so a fire was recorded as
having run at the moment it was *decided* — and the event asking the renderer to
start it is not delivered to a listener that does not exist yet. The tick that
makes routines usable at all runs from Rust's `setup()`, long before the webview
has loaded any JavaScript, so **every catch-up fire on launch was emitted into an
empty room** and then written down as a run: no session, no transcript, no error,
and a row claiming success. Two of three fires of one daily routine were lost that
way before anyone could see it.

So the fire is claimed first and recorded last, which is what
[ADR-0030](adr/0030-a-routine-fire-is-claimed-before-it-is-recorded.md)
holds, and what ADR-0026 § 7 always said out loud. Between the two, the
occurrence is **unconsumed**: the claim is what stops the next tick deciding it
again, the tick re-emits any claim older than one tick, and the renderer asks for
every waiting claim as the first thing it does on mount. A claim nothing has
started after five minutes — or after its own catch-up window closes — is dropped
with the reason on the row, because a routine that did not run has to be able to
say so from the list.

From there it is a session like any other. Status comes from the same OSC title
parse (F10), the IDE bridge starts with it (F20), the indexer picks it up when
Claude writes the transcript.

**F16 is amended by this feature.** Its invariant was *a tab is an open session*,
with `tabs` a superset of the live map; it becomes **a tab is an open session,
and a session may run without one**. Everything else in F16 stands: a tab still
survives an exit and a quit, and still goes only when you close it.

### Being visible without being in your way

The rule this feature has to satisfy: **an agent is never running invisibly.**

- **The sidebar lists routine sessions like any other**, and they feed the
  project's aggregate status dot. The dot appearing while you are elsewhere is
  the ambient signal that something started.
- **That dot is blue while the session has no tab** (`status-background`, added
  2026-08-30). It is `working` in a different colour rather than a fourth state:
  where a session runs is orthogonal to what it is doing, and `waiting_input`
  keeps its amber wherever it runs. Opening the session gives it a tab, and the
  dot goes green with everything else.
- **A live session with no tab used to have no dot anywhere.** Every list drew
  from `useOpenSessions`, a projection of the tab strip, so a routine's session
  was invisible in exactly the surfaces that exist to say what is running — the
  failure `00-overview.md` § "The operating model" rules out. The lists read
  `useSessionMarks` now: open sessions *and* live ones, with `background`
  carrying the difference.
- **A routine's session is named for its routine *and the time it started***
  until Claude writes a transcript to take a title from. A daily routine produces
  a row a day with the same name, and in the sidebar several can be live at once.
- **A small icon marks a session a routine started** — in the sidebar row, in the
  project list, and beside the avatar in its tab once it has one — with a tooltip
  naming the routine. Not the `SubAgentBadge` pill: that does not fit a 240px
  tab, and this needs one treatment in all three places.
- **No notification when a routine fires.** A notification every weekday at 09:00
  is training to dismiss the ones that matter. What deserves one is a routine
  session blocked on a decision or exiting, and F31 sends it. Its trigger
  reads the map of live sessions and never the tab strip, since these sessions
  have no tab.
- **The sidebar does not list routines themselves.** It answers *what is
  happening*; the project view answers *what is configured*. Sidebar rows stay
  one kind of thing, which is what keeps the drag, the grouping and the keyboard
  path (ADR-0025) tractable. **It does carry a `Routines` row** (added
  2026-12-20, [ADR-0080](adr/0080-routines-have-a-global-page-beside-the-project-tab.md)):
  navigation to the global page, between the search box and the PROJECTS
  header and outside the tree, with the same `ClockFading` glyph on the
  collapsed rail under search. It is highlighted while that page is open.

### The project view: `Sessions | Routines`

The project route grows a two-tab strip, selected through a **route search
param** (`?tab=routines`) so the context menu — and later the MCP tool — can land
you on it. Same `TabButton` shape as the file panel's strip (Q18), or the
`tabs.tsx` primitive in `@factorai/ui`.

**`New routine` sits in the page header, where `New session` is** — one action
in one place, switching with the tab rather than moving to the list below it
(2026-08-29, user feedback). The empty state carries a second copy, because a
hero that names an action and does not offer it is a sign, not a state.

**The project's context menu gains two items at the top**, above the reorder
block and separated from it: **`New session`** and **`New routine`**. Those exact
labels — the project view's header button already says `New session`, and two
different verbs on two adjacent items reads as a difference that is not there.
`New routine` navigates to the Routines tab and opens the editor.

**The routines list** is one row per routine: name, the schedule in plain
language, the next fire, the enable switch, and the last run — including
`skipped, still running` and `interrupted` when that is what happened. **An
empty project gets the hero**, not a grey sentence: the mark, a title, the
sentence explaining what a routine is, and the button.

### The global page: `/routines`, `Routines | Runs`

Added 2026-12-20 ([ADR-0080](adr/0080-routines-have-a-global-page-beside-the-project-tab.md),
#113). A project's tab answers *what is scheduled here*; this page answers it
for every project at once, and adds the question no single project can: *what
ran*. The tab is a route search param (`?tab=runs`), as the project view's is.

**Routines.** One section per project that has routines, in sidebar order, the
project's name as its header and below it **the same list a project's tab
draws** (`RoutineList`) — one component, so the two cannot drift. A project
with none has no section; no routine anywhere gets the hero. A project whose
folder is gone keeps its section, marked, with `Run now` disabled.

**`New routine`** is in the page header and opens the one inline editor, above
the sections, with a **Project** select. It starts on `?project=` when the URL
names one, else the first project in sidebar order whose folder exists — a
project with no folder is not offered. The sidebar row and the rail glyph
carry the project you are in as `?project=`, so the default is **the active
project** when you came from one. **The select is locked when editing**: a
prompt is written against one project's files. From the Runs tab, the button
moves to Routines first, because that is where the form opens.

**Runs.** Every session a routine started, across projects: live runs first,
then newest start. A row is a status dot, the session's title (the routine and
its time until it has one), its project and when it ran, and on the right the
routine's name. **A run is a session**, so the row opens it exactly as a
sidebar row does; what it did is read there.

- **A run whose routine was deleted** keeps its row — `session_routines`
  nulls the link rather than cascading — with a muted *Deleted routine* in
  place of the name, and still opens.
- **A run whose session was deleted** (ADR-0027), or whose project was removed
  from factorai, is not listed: there is nothing left to open.
- **A live run the index has not seen yet** comes from the store
  (`routineBySession`), as the project view's pending rows do.
- **Skipped, capped and failed fires are not runs.** Nothing started; the
  routine's row says what happened. There is no fire history to list them from.
- **Filters**: project, and routine — the routine list narrowed to the chosen
  project, plus *Deleted routines*. In the URL (`?project=`, `?routine=`).
- **A hundred at a time**, newest first, with `Show more` for the next hundred
  (`list_routine_runs`, offset-paged).

**Both ways between the tabs.** A routine row's *Last run* opens that session —
on a project's tab too, since it is the same row. `View runs` on a row (this
page only) opens Runs filtered to it. A run's routine name goes back to the
Routines tab with that routine scrolled into view and marked (`?routine=`).

### The editor

Inline on the Routines tab, not a modal: it holds a name, a schedule, a
multi-line prompt, a skills list and two switches, and you want to see the other
routines while writing one.

- **Schedule is a preset picker** — hourly, daily at HH:MM, weekly on DAY at
  HH:MM, monthly — with **`Custom…`** revealing the raw cron field. **The cron
  string is what is stored**, whichever wrote it, so the presets, the custom
  field and the MCP tool all speak one representation.
- **The next few fire times, in plain local time, under the control**,
  recomputed as you type. This is the whole defence against a schedule that
  silently never fires; an expression that cannot be parsed says so here.
- **The time field is ours, not `<input type="time">`.** The native control
  renders on the *browser's* locale, which the app's own clock setting cannot
  reach — so the editor showed `09:00 AM` in the field and `Next: today 9:00` in
  the line directly under it, from one value. `TimeField` is hour, minute and an
  AM/PM select when the app is on a 12-hour clock; the value crossing its
  boundary is always 24-hour, so the meridiem is a rendering rather than a second
  piece of state.
- **Catch-up shows the app-wide default as its value**, not as a placeholder with
  "(app default)" beside it — the number in the box is the one that will be used,
  and editing it is what makes it this routine's own.
- **The skills list sits beside the prompt field.** Clicking a skill inserts
  `/name` at the cursor. The names and descriptions come from the CLI, as in
  Chat (ADR-0107), once this editor can tell that the project's folder is
  trusted. The descriptions are the point: the question a routine author has is
  *what can I call from here*, not how to save keystrokes. A `/`-triggered
  autocomplete inside the textarea is a later improvement, tracked, and
  deliberately not the first version.
- **Three switches**: enabled, catch-up with its window, and *Open in a tab*.
  Catch-up has an **app-wide default in settings** (a `SettingRow` in F11's
  modal, stored in the SQLite `settings` table because Rust reads it — ADR-0013)
  which each routine may override, because a nightly digest is worth running
  four hours late and a "check CI now" is not worth running at all once missed.
- **Open in a tab works the same way** (ADR-0076). The switch shows the app-wide
  value as its value; flipping it makes the answer this routine's own, and a
  *Use app default* button, shown only while it is overridden, puts it back. A
  morning triage you want waiting in the strip opens there; the default keeps
  every other routine out of it.

### The rules that keep it from misbehaving

- **Overlap: skip, and record the skip.** A routine due while its own previous
  run is still live does not start a second one. Same instinct as
  `start_session`'s double-click guard, and the only rule under which an
  overrunning routine cannot pile up.
- **A global concurrency cap, with a queue.** At most N routine sessions start at
  once — ten projects with an hourly routine all fire at `:00` — and the rest
  queue in due order. N is a settings row. **A queued fire is not a skipped
  fire**: it runs late, which is what a cron user expects under load.
- **Catch-up coalesces.** Five missed hourly runs inside the window are **one**
  run, not five.
- **A fire counts as run the moment the session starts** — the moment the PTY
  exists, not the moment the runner decided on it (ADR-0030). So a run that
  kill-on-quit (ADR-0005) takes is not eligible for catch-up: re-running an agent
  that already committed and pushed is worse than skipping it, and nothing can
  tell those two apart afterwards. The list still shows it as interrupted. And a
  fire that never reached a window is not a run at all — it is retried, and then
  it is an error on the row.
- **`Run now` declines while a fire is already in flight**, alongside the overlap
  skip: the session it is for is seconds from existing, and this is the button
  most likely to be pressed while waiting for something to appear.
- **Disabling stops future fires and nothing else.** It never kills a running
  session — that is not what a switch means.
- **Deleting asks first, and also leaves the running session alone.** Its origin
  icon degrades to a tooltip reading *started by a routine that no longer
  exists*. Killing an agent is never a side effect of editing a schedule.

### Run now

Every row has one, and it fires **through the runner's own path** — the overlap
skip and the concurrency cap included. A manual run that ignored those would be a
second set of rules for the same act, and it is the button most likely to be
clicked twice. It is disabled for a project whose folder is gone, the same rule
and the same tooltip the new-session button has.

**It always says what happened** (2026-08-29, user report: it "failed sometimes
without any error displayed"). `run_routine_now` returns an outcome —
`started` with the session id, or `skipped` / `capped` / `failed` with the reason
in the words the row shows: *its previous session is still running*, *N routine
sessions are already running, which is the limit in Settings → Routines*, or
whatever stopped the spawn. The rules that decline a run are the scheduler's, so
the two paths cannot drift; what a manual run owes on top is an answer, because
somebody is watching the button.

### Storage

`routines`, `session_routines` and `routine_claims` — see `02-data-model.md`. Two
things about the shape matter here: the origin lives in **its own table with no foreign key**,
because a brand-new session has no `sessions` row and the runner writes at spawn
(the trap migration 0007 found), and the schedule lives in SQLite rather than a
renderer store because Rust reads it (ADR-0013).

### Routines over MCP

**Slice 3, built 2026-08-30.** Four tools an agent can call to schedule
follow-up work in the project it is working in — `listRoutines`,
`createRoutine`, `updateRoutine`, `setRoutineEnabled`, reaching the agent as
`mcp__factorai__*`. What an agent may do to a schedule is
[ADR-0028](adr/0028-an-agent-schedules-work-but-does-not-unschedule-it.md);
where the tools live is
[ADR-0029](adr/0029-model-facing-tools-need-a-server-that-is-not-the-ide.md).

**They are not on the IDE bridge, and the first version of this slice was.** It
shipped, answered every call correctly over the bridge's socket, and was invisible
to every agent — because the CLI registers whatever it discovers in
`~/.claude/ide/` under the hardcoded key `ide` and then offers the model only two
of that server's tools. F20's tools work because the *CLI* calls them; none of
them was ever model-facing. So factorai runs a second MCP server under its own
name, handed to each session at spawn, and that is what these four live on, with
F34's `linkIssue` and F33's `linkPullRequest` beside them. Full reasoning and the evidence are in ADR-0029.

**It reverses two-thirds of what this section used to record.** Slice 3 was
written down as full CRUD with no provenance and no off switch, against the
recommendation at the time, with a note to revisit before it was built. The
revisit kept the third — there is still no off switch, and F11 / item 4 still own
the bridge-wide one — and changed the other two.

- **An agent may schedule work; only a human unschedules it.** There is no
  `deleteRoutine`. Disable is the reversible form of the same act and covers what
  the slice was for: an agent that scheduled something it should not have can
  stop it, and cannot destroy the row that says it did. The editor's delete asks
  first, and a tool call has nobody to ask — the same reasoning `Run now` uses to
  refuse a second set of rules for one act, run backwards.
- **Every write records the session that made it**, in two columns: who created
  the routine, and whose hand was last on it. An agent may amend a routine a
  *human* wrote, which is the case one column cannot record — the row would still
  read as untouched.
- **The list marks a routine an agent touched.** One small icon beside the name,
  the tooltip saying whether it was written or amended and naming the session.
  Not clickable, and not a notification: an agent writing a schedule is rare
  rather than frequent, but the mark is the ambient answer the same way the status
  dot is, and a toast is where a transient version would live if it turns
  out to be wanted.
- **The tools cannot leave the session's project.** None of them takes a
  `projectId` — it is resolved at spawn and bound into the bridge — and an id
  from another project is refused in the words that fit an id that does not
  exist. This is ADR-0017 § 3's path scope, in the database.
- **`updateRoutine` is a patch; the editor stays a full replacement.** An agent
  holds a subset of the fields; a form holds all of them. `catchupHours` is the
  field that decides it, because `null` there means *inherit the app-wide
  default* — so the wire carries three states, and an unsent window is never
  silently reset.
- **A new routine is enabled unless asked otherwise.** A schedule waiting to be
  armed is a draft the agent will nonetheless report as scheduled.
- **Both callers hit the same validation, which got stricter.** A cron has to
  parse *and* project a next run — `0 0 31 2 *` used to save cleanly and never
  fire — the name and prompt are bounded, and a project holds at most **20**
  routines. The concurrency cap bounds what runs; nothing bounded what
  accumulates, and an agent inside a routine's own session can write more.

**Every routine write emits `routines:changed`**, whichever caller made it. The
editor invalidates its own query already; this is what makes a schedule an agent
changed appear in a Routines tab that is open in front of you.

### Being found without being asked for

**A tool an agent cannot see is a tool nobody calls**, and for a day this one was
invisible in the way that matters. Asked *"create a routine that checks for the
day's reminders"*, a session reached for Claude Code's built-in **`schedule`**
skill — cloud agents, whose own description carries the words *routine*, *cron*
and *schedule* — interviewed the human for a turn, and failed with an HTTP 403
because the vault was a private repository Claude's cloud cannot read. It found
`createRoutine` only when the human typed *"on factorai"*.

Nothing had told that session it was **running inside factorai**. Three things do
now, and none of them is decoration:

- **The server introduces itself.** MCP's `initialize` carries an `instructions`
  field, which Claude Code injects into the conversation as `## factorai`. Ours
  says where the session is running — the project's folder, which it can check
  against its own `pwd` — and that scheduling recurring work here means
  `createRoutine` rather than a cloud routine, because a factorai routine needs
  nothing pushed to a remote and no repository access granted to anyone. It also
  states the limit in the same breath: **it runs only while factorai is open.**
  That sentence is a property of the tool, not a hedge — a session that scheduled
  something without knowing it would be promising work factorai cannot do.
- **`createRoutine` is always loaded**, so it exists at the moment somebody says
  "create a routine" rather than being something a model must first think to go
  looking for. Only that one: it is the tool that has to be there unprompted, and
  the other three are reachable once the server is known.
- **The rest carry search hints**, in the words people actually use — routine,
  schedule, cron, recurring, daily — for the path where a model does go looking.

`listRoutines` is also marked read-only, which is simply true of it and of
nothing else here. Nothing is marked destructive, because after ADR-0028 nothing
here destroys anything.

**The acceptance test runs a real `claude`.** `tests/agent_tools_conformance.rs`
hands the binary the same `--mcp-config` a session gets, asks it in English to
schedule something, and looks in the database. It is `#[ignore]` because it costs
a model turn, and it exists because its absence is precisely what let the first
version of this slice ship broken: every other test proves factorai's half, and
factorai's half was never the part that was wrong.

A second one asks in the user's own words **without naming factorai**, and fails
if the model reaches for a cloud routine instead. That is the only assertion that
could have caught the discoverability failure above — everything else in the
suite passed while it was live.

### Later slices

- **The skills picker** is slice 2. Additive, and it blocks nothing.

**Roadmap.** Item 42.

---

## F23 — A shell in the project's footer

**Behavior.** A permanent strip along the bottom of every view of a project
opens the user's own shell in a PTY, beside the agent rather than instead of it.
One `git log` or `cargo test` without leaving the app, in the directory the
agent is already working in.

This is **not** the deferred "launch in external terminal"
(`06-milestones.md` § Deferred, entry 5), which hands the argv to Terminal.app
or `xdg-open`. It is the opposite: a second PTY inside the app.

**A shell is project-scoped** (amended 2026-09-03, ADR-0032). The first version
made it session-scoped: a shell carried the session id of the footer it was
drawn in, and closing that session killed it. Two days of use said those are two
different lifetimes. A session is a unit of *conversation* and it closes often —
the header's `×`, the tab strip's, a delete — while a shell is a unit of
*workspace*: a `cargo test` loop, a dev server, a `git log` you keep coming back
to. Binding the second lifetime to the first killed the terminals you keep on a
gesture about the agent above them, and left them unreachable from the project
page.

So a shell carries a **project** id and no session id at all. It is not that
project either — that is what ADR-0031 said about the session id and what
ADR-0032 keeps: `TerminalKind` is what stops anything reading a shell as
something it is not, and `TerminalHandle.session_id` is `None` for a shell, so
every pass over the handle map is asked by the compiler which kind it means.

**UI.**

- **The strip is 36px and always present** on every view of a project, so the
  control can be found by someone who does not already know the feature exists.
  The split above it only exists once a shell does. Height declared, per
  `DESIGN.md` § "Chrome heights are explicit" — and 36px specifically because
  the file panel's footer is 36px and the two sit level across the bottom of the
  window.
- **The new-terminal control is labelled `+ Terminal`**, not a bare `+`
  (user feedback, 2026-09-01). A permanent strip only introduces the feature if
  what is on it says what it does. Being labelled, it is a `Button` and not an
  `IconButton` — `quiet`, so it does not outweigh the chips beside it. `Split`
  is its sibling and F24 owns it.
- **The split.** Whatever the route is showing above, shells below, a
  `PanelResizer` between them — the same component and clamped-height shape the
  graph's commit detail uses. One **global** height in `panelStore`, not one per
  project: a height you dragged is layout, not a preference (ADR-0013).
- **Clicking the active chip collapses the split** back to the bare strip with
  the shells still running, so a long build can be left alone without the agent
  losing the height to it.
- **Which chip is open follows you across the project.** The active chip is
  held per project, not per session, so switching session inside a project — or
  stepping out to the project page — leaves the same row on screen at the same
  height. It is the same processes in the same hosts, not a re-render of them:
  see "Where it lives" below.
- **Chips**, not tabs: `DESIGN.md`'s Tab Chips, with two extensions and one
  constraint.
  - A `×` inside the chip on hover or focus, its space reserved so nothing
    shifts. No chip in the app closed before this one; the affordance is
    borrowed from the Session Tabs signature.
  - A **dead** chip — one whose process was killed by the app quitting — keeps
    its border and drops to muted text, reading like a stopped session tab.
  - **Content-sized** (amended 2026-09-02, F24). Chips were chosen partly
    because they do not change width as you switch, and the first version fixed
    them at 120px because a chip labelled with a live `OSC 0` title would have
    resized every time the title changed. The label is now static, so the box
    hugs it and the property holds without the constant.
- **A chip is labelled with a terminal glyph and the shell's basename** —
  `zsh`, `bash`, `fish` — and never changes (amended 2026-09-02, F24; user
  feedback). The first version labelled a chip from the shell's own `OSC 0`
  title, which is whatever the prompt theme decided: oh-my-zsh writes the cwd,
  starship writes nothing, one stray `printf` overwrites it. A name a theme
  decides is not a name. The glyph is lucide's `SquareTerminal`, the look VS
  Code's terminal list has; the basename comes from `shell_name`, asked once.
- **The tooltip is what tells two chips apart, so it carries their
  directories** (2026-09-03). Every chip in a project reads the same static
  `zsh`, and a project-scoped footer is exactly where two of them sit side by
  side in different checkouts. F24's `zsh · 3 panes` therefore gains the panes'
  directories, written **relative to the project root** — `crates/core` for a
  subdirectory, and the path as given for a linked checkout outside it. No badge
  and no second glyph: the fixed-content width above is what keeps a chip from
  stepping sideways, and a checkout mark inside it would spend that width on the
  case F21 says is 5%.
  - **One line, deduplicated, and the project root is omitted.** A directory per
    line was the first shape and it is not available: WebKitGTK renders a
    `title` as a GTK tooltip and shows **only its first line**, so the
    directories were invisible in the real window while looking right in a
    browser (measured 2026-09-03, the manual pass on this item). And a `.` on
    every chip of a single-checkout project distinguishes nothing — what the
    tooltip exists for is the chip that is somewhere else, so
    `zsh · 3 panes · crates/core, ../repo-wt-demo` is the full shape and plain
    `zsh` is the common one.

**Where it appears.** Every view that has a project: the project page (both
tabs), a session view, and a **sub-agent transcript**. Not `/` and not
`/search`, where there is no project and therefore no directory a shell could
start in — those routes keep the bottom band they have today, the sidebar
footer alone.

The sub-agent transcript is a reversal, and worth saying why. The first version
excluded it on the reasoning that F3 gives that view no terminal and no process,
so a footer there would be a live process on a surface whose premise is that
there is not one. That reasoning belonged to session scoping: the shell was
*that session's*, and a read-only transcript had no business owning one. A
project's shell is not the transcript's, so the objection goes with the scope —
and what is left is a strip that would appear and vanish as you walk the
sidebar, which is worse than either answer consistently applied.

**Where it lives.** In the **app shell**, not in the route: one footer inside
`AppShell`'s content column, drawn when the route has a project, with the shell
pane and its resizer directly above it. Rendering it per route would tear the
pane's hosts out of the document on every navigation, which costs a remeasure
and, on macOS, one click before the wheel works (see below) — on a pane that
never went anywhere. It stops at the file panel rather than spanning under it,
so the panel keeps its full height; the footer is the width of the thing it
belongs to.

The cwd comes from `useActiveCheckout`, which already answers this app-wide —
it is what roots the file panel in `AppShell` today. On a session route it
resolves that session's checkout (F21); on the project page it falls through to
the project's own folder.

**Lifecycle.**

- **A new shell starts in the directory the route is showing** — the session's
  checkout when it has one (F21), the project root otherwise. A shell beside an
  agent working in a worktree is useless pointed at a different tree. The cwd is
  decided once, at spawn, and **held on the pane**: switching session does not
  move a running shell, and a chip opened in a worktree stays in it.
- **A shell dies with the app quitting** (ADR-0005, untouched), with
  `Remove project`, with `exit`, with a `×`, and when its own cwd goes missing.
  **Nothing about a session kills one**: not the header's `×`, not the tab
  strip's, not deleting the session, not navigating away. That is the whole of
  the rescope.
- **`exit` removes the pane**, and its chip with it when it was the last one.
  Ending a shell yourself is a deliberate act and leaves nothing behind.
- **A shell killed by the app quitting comes back dead**, holding its cwd;
  clicking the chip respawns every pane in it. **`TerminalExitEvent.killed` is
  what tells the two apart**, and it is decided in Rust rather than inferred
  here: the exit code cannot separate a `SIGTERM`'d bash from `exit 143`, and on
  the quit path the renderer may not outlive the event at all. `kill()` records
  the flag before it signals, so the waiter cannot report an exit ahead of it.
- **The restored footer is collapsed.** Chips persist without their
  `terminalId` — an id from a previous run names nothing, the rule
  `terminalStore.bySession` already follows — so every restored chip is dead,
  and the active chip is deliberately *not* persisted: a footer that came back
  expanded onto a dead chip would spawn a shell at launch that nobody asked for.
- **A renderer reload re-binds the panes it left running**, which is a leak
  closed rather than a feature added. A reload keeps every PTY alive and throws
  the renderer's state away, and `terminalStore.adoptLive` deliberately skips
  shells — so a live shell came back as a dead chip and its PTY ran on
  unreachable until the app quit. Each pane's key now round-trips through Rust
  as an opaque `clientKey`, so `terminal_list` is enough to find the pane a live
  shell belongs to. The split still comes back collapsed: adoption restores the
  processes, not the layout.
- **A shell whose own cwd has gone is killed; one whose project root has gone is
  not.** `missing` on a project is a single `is_dir()` refreshed once per
  indexer scan, and it flips back when the folder returns — so it is far too
  cheap a signal to hang an irreversible kill on. An unmounted volume or a
  sleeping external drive would take a running build with it. The reap therefore
  asks the question of each pane's *own* cwd: a pane whose directory is gone has
  nowhere left to work and is killed, and a pane in a linked checkout that is
  still on disk keeps running even though the project root beside it vanished.

**Nothing about a shell ever raises a dialog, and that is a deliberate trade.**
It is outside `working_count()` and ADR-0020's quit confirm, and outside
`needsCloseConfirm` on the session header's `×`. Quitting the app therefore
`SIGKILL`s a running build without asking. Re-decided under project scoping and
kept (ADR-0032): the rescope makes that window *longer*, since a shell now
survives every session gesture, and it also removes the case that made the trade
bite — closing a session no longer kills anything. The alternative was available
and was declined twice: `MasterPty::process_group_leader()` (portable-pty 0.8,
`tcgetpgrp` on the master fd) answers "is a command running in this shell"
exactly, and a second reason for that dialog to appear is a step back towards
the dialog nobody reads. **Kill-on-quit is untouched** (ADR-0005): every shell
dies with the app either way.

**No keyboard chord in v1.** Every plain key belongs to whichever terminal has
focus — F12 refused `Ctrl+B` on the same reasoning — so switching panes and
chips is by click, and roadmap item 5 is where a set of bindings gets decided at
once. The strip's controls stay reachable by `Tab`.

**Backend.** `shell_spawn(opts)`, `shell_kill_for_project(projectId)` and
`shell_name()`, which answers the basename of the shell `shell_spawn` would run
so a chip can be labelled before its process exists. Writing, resizing, killing
and `terminal:data` are the existing commands and the existing event, which are
keyed by terminal id and need no shell-specific twin. There is no title event:
the first version had `terminal:title`, and F24 removed it with the `OSC 0`
label.

- **`ShellSpawnOpts` carries no session id** (ADR-0032): `clientKey`,
  `projectId`, `cwd`, `cols`, `rows`. `TerminalHandle.session_id` is
  `Option<String>` and `None` for a shell, which is what makes the three session
  passes ADR-0031 names — `next_session_id`, `live_session_ids`,
  `working_count` — skip a shell by construction rather than by a filter
  somebody has to remember to write. `TerminalStatusDto.sessionId` is nullable
  for the same reason.
- **`clientKey` is the renderer's pane key, and Rust never reads it.** It is
  stored on the handle and handed back by `terminal_list` so a reloaded renderer
  can re-find its own pane; a `shell:<uuid>` is opaque to the backend, which
  neither parses nor validates it. `null` for every agent.
- **`resync_ide_status` asks for the session id and now gets an `Option`**,
  which fixes a real defect rather than accommodating one: it iterates *every*
  handle, so a footer shell was emitting `IdeStatusEvent { connected: false }`
  under the session id it had borrowed — clearing that session's genuine bridge
  error, or not, depending on iteration order. A shell has no session to report
  a bridge for, and now cannot claim one.
- **argv is bare `$SHELL`** — a PTY with no arguments is already an interactive
  shell, so `~/.zshrc` is sourced the way it is in any terminal emulator.
  `/bin/zsh` when `$SHELL` is unset, reusing `shell_path`'s single-guess rule
  rather than inventing a second one. `-l` was rejected: it re-sources the
  profile and would hand this shell a different environment from the agent
  directly above it.
- **The environment is `child_env`'s**, exactly as an agent's is — the
  login-shell `PATH`, the AppImage strip, `TERM=xterm-256color`.
- **No IDE bridge and no agent tool server.** Both exist to let an *agent* reach
  back into factorai and there is no model in a shell to hand a tool to. It also
  keeps `CLAUDE_CODE_SSE_PORT` out of the shell's environment, so a `claude` the
  user starts by hand in that shell is not silently bound to the project it was
  typed in.
- **No transcript probe.** `resume_cwd` answers "where did Claude write this
  session's transcript", which is a question a shell has no id to ask.

**Store.** `factorai.shells` goes to **version 3**, keyed by project id:
`byProject`, `activeByProject`. The v2→v3 migration **re-keys rather than
drops** — every chip already carried a `projectId`, so a session's chips move to
their project with their panes, their cwds and their order intact. F24 made a
chip a group of up to five panes and said the group is what the user built;
throwing that away to save a crowded strip is the wrong side of that trade. The
cost is real and accepted: a project whose sessions each had a chip restores
them all in one strip, dead, and the `×` is right there.

**A path a pane prints is a link, on the same rules as the agent's** (F19 as
amended 2026-09-16). The provider is registered on every pooled terminal, so
this is one map entry rather than a second implementation: the pane's own cwd is
the first base a relative path resolves against, the project's `realPath` the
second, and `Esc` out of the viewer puts the caret back in the pane that was
clicked. F19 owns the grammar, the verification and the deliberate limit on a
`cd` inside the shell; nothing about it is restated here.

**One stream, and a shell's `OSC 0` is not read at all.** For an agent the
title is Claude's state (F10, ADR-0015); for a shell it is noise — most prompts
write one on every command. A shell that titles itself with the CLI's own idle
marker — one stray `printf` does it — must leave the session's status alone,
and `a_shells_title_never_moves_a_status` is the test that says so.

**A shell's host leaves the document on a collapse, and no longer on a
navigation.** The agent's pane is shared across a tab switch, so its pooled
hosts stay connected and keep their place in WebKit's wheel-event region (F5,
2026-08-28). A shell pane's host used to have the same problem for a worse
reason — the footer was inside the session route, so *moving between sessions*
detached it — and hoisting the footer into the app shell removes that half.
What remains is the collapse and the chip switch: a pane's host only exists
while its chip is active, so on macOS the wheel over a restored pane may need
one click before it scrolls. Judged acceptable rather than fixed: you click into
a shell to type in it anyway. The fix, if it stops being acceptable, is the
offscreen pane a routine's terminal already uses.

**A dispose races an in-flight spawn**, and a dead chip's respawn is where it
shows. A spawn is async and `disposeTerminal` is not, so a terminal can be
thrown away while its `shell_spawn` is still in flight; the resolved promise
then writes into a disposed xterm and it throws from inside xterm's own viewport
(`undefined is not an object (evaluating 'this._renderer.value.dimensions')`).
A pooled terminal therefore carries a `disposed` flag, checked after every await
in `attachStream` — including before its listeners are handed to a cleanup list
nothing will run. The same race exists on a **restart**, which disposes exactly
the same way, so the guard is on the shared path rather than on this one.

**Edge cases.**
- `$SHELL` points at something unrunnable → the spawn fails and the error is
  printed in the pane, the same as a missing `claude`.
- The cwd has been deleted → the spawn is refused rather than starting in
  `$HOME`, which is the rule `spawn_refuses_a_cwd_that_does_not_exist` already
  enforces for agents. A dead chip whose directory is gone therefore prints that
  refusal in its pane on the click that tried to respawn it, and keeps its `×`.
- The project's folder is missing → the strip is still drawn and its live panes
  are still typeable, but `+ Terminal` is disabled: a shell with nowhere to run
  is refused by the backend anyway, and not offering the control is the honest
  version of that.

**Roadmap.** Item 47, the splits and the static label F24 owns as item 49, the
project rescope as item 50, and the file links as item 56.

## F24 — Splits in the footer shell

**Behavior.** A chip in the project's shell footer (F23) can hold up to **five**
shells side by side. The chip keeps every meaning F23 gave it — one click
switches to it, a click on the active chip collapses the split, a dead chip
respawns — and a *split* happens inside the active chip. This is the model
iTerm2 and VS Code share: a tab is a layout, a pane is a process.

Asked for on 2026-09-02, the day after F23 shipped, as "up to five terminals
stacked horizontally on the panel". The UX was decided the same day in an
interview over three drawn models — the roadmap entry links the mockup — and
the two that lost are recorded under "Alternatives considered" so they are not
re-proposed.

**Vocabulary.** A **chip** is what the footer strip shows, and is now a *group*.
A **pane** is one shell: one PTY, one pooled xterm, one cwd. A chip holds one to
five panes in a **row**. Everything F23 says about "a shell" — spawned in the
directory the route is showing, killed with the project rather than with a
session (ADR-0032), outside the quit guard, `exit` removes it — is true of a
pane.

**UI.**

- **A second labelled control in the strip: `Split`**, a `quiet` `Button` to the
  right of `+ Terminal`, same shape, lucide `Columns2` glyph. It adds a pane to
  the *active* chip. It is **disabled, with the reason in its tooltip**, when
  there is no active chip ("Select a shell to split it"), when the chip already
  holds five ("Five panes is the most a chip holds"), or when the row has no
  room for another pane at the minimum width ("No room for another pane"). The
  gesture lives in the strip and not on the pane because F23's reason for the
  strip applies: a control revealed on hover cannot be found by somebody who
  does not already know the feature exists. `+ Terminal` is unchanged and still
  opens a new one-pane chip.
- **A new pane is appended at the right, and every pane goes back to an equal
  width.** The gesture is a strip button that belongs to no pane, so "split the
  focused pane in half" would put the new pane somewhere the click did not
  point at. A width you dragged is lost on a split; that is the cost.
- **Dividers.** A 4px `PanelResizer` between panes — the existing component on
  its `left`/`right` edge, so ←/→ move it by keyboard for free — with a
  **double-click that equalises** the row. Widths are **fractions of the row,
  held in memory per chip and not persisted**: a row that comes back after a
  relaunch comes back with fresh processes and comes back equal. If they are
  ever persisted they are layout, not a preference (ADR-0013).
- **Minimum pane width is 160px**, about twenty columns; below that a terminal
  wraps every line it prints. The cap is therefore **five, or what fits,
  whichever is lower**: the strip disables `Split` early rather than making a
  pane nobody can read, and a drag cannot take a pane under the minimum.
  Nothing scrolls sideways.
- **No pane header.** Panes keep their full height; the 22px a header would
  cost is the shell's, and at one pane it would repeat the chip. At **two or
  more panes, hovering a pane shows a single `×` in its top-right corner** — an
  `IconButton` on a `bg-card` square so it reads over any terminal content,
  `invisible` until hover or `focus-within`. At one pane the chip's `×` is the
  close and the corner control is not drawn.
- **Focus is a 1px amber line on the focused pane's top edge**, drawn only
  while a shell has DOM focus (`:focus-within` on the pane's wrapper). When the
  agent has focus, no pane is marked. Amber is right here and not a spend: the
  focus ring is one of the four uses `DESIGN.md` § "The One Amber Rule" grants
  it. Clicking anywhere in a pane focuses it; there is no other way in v1.
- **The chip reads the terminal glyph, the shell's name and, at two or more
  panes, a columns glyph with the count.** The name is static (F23, amended),
  so the chip's width never steps. The tooltip says `zsh · 3 panes`.
- **Direction is horizontal only.** No vertical stacking and no nesting: a
  vertical split would take height from the agent, which is the pane that
  matters on this screen, and a tree of splits is a tmux, not a footer.
- **No keyboard chord and no reordering in v1.** F23's rule that every plain
  key belongs to the focused terminal stands; focus moves by click; the `×`s,
  dividers and chips stay reachable by `Tab`. Bindings land with roadmap item 5.
  Order is creation order; a dnd-kit reorder with a keyboard path (ADR-0016) is
  a follow-up if it is missed.

**Lifecycle.**

- **A new pane starts where a new chip does**: the session's checkout when the
  route has one (F21), the project root otherwise — and it keeps that cwd for
  its life, so a pane split in a worktree stays there when you switch session
  (F23 as amended by ADR-0032). A shell's live cwd is not tracked,
  so "split with the focused pane's directory" is not offered; `OSC 7` would
  make it possible later without changing the UI. **That per-pane cwd is also
  the first base a file link in that pane resolves against**, and the same
  untracked live cwd is the limit F19 § "A `cd` inside a pane" accepts — one
  missing signal, two features waiting on it.
- **Closing a pane kills its process.** The corner `×`, and `exit`, remove the
  pane; the remaining panes re-equalise; focus moves to the pane that was to
  its left, or the first. Closing the last pane closes the chip. **Closing a
  chip kills every pane in it.** F23 left the chip's `×` dropping the chip from
  the store and nothing else, which leaked the PTY until the session closed;
  F24 makes both `×`s call `terminal_kill` on what they close, with the
  no-dialog trade ADR-0031 records: a chip's `×` on a three-pane chip kills
  three shells without asking.
- **A dead chip is a dead group.** The app quitting kills every pane; the chip
  comes back collapsed, holding one cwd per pane, and **one click respawns every
  pane at once**, in the same order and at equal widths. The group is what the
  user built; half of it is not it. Pane keys persist and terminal ids do not,
  the rule F23 already follows.
- **Switching chips detaches the previous chip's hosts**, which F23 already
  accepts for the collapse: a pane's xterm is a pooled terminal keyed by the
  pane's key, each in its own host, and a chip's panes leave the document when
  the chip is not active.

**Backend.** Nothing new for the split itself: a pane is a `shell_spawn`, a
kill is `terminal_kill`, and one command kills every pane in a footer at once
because every pane carries the same id its footer is keyed by — the session's
when F24 shipped, the project's since ADR-0032. The one new
command is `shell_name() -> String`, the basename of the shell `shell_spawn`
runs, so a chip is labelled before its process exists and after it is gone.
**Removed with the static label**: the `terminal:title` event, the
`TerminalTitleEvent` type, `TitleScanner::push_title`, and the `title` field
on `TerminalStatusDto`. A shell's `OSC 0` is now read by nobody; the test that
a shell's title never moves a status keeps that half.

**Store.** `ShellTab` becomes a group — `key` (`chip:<uuid>`), `projectId`,
`panes`, `focus` — and a pane is `key` (`shell:<uuid>`), `cwd`, `terminalId`,
`dead`. It carried a `sessionId` too when F24 shipped; ADR-0032 removed it.
The xterm pool is keyed by pane keys; chip keys have their own prefix so the two
can never be confused. `factorai.shells` went to **version 2** here, with a
migration turning a v1 tab into a one-pane chip that keeps the v1 key, and to
**version 3** with the project rescope — see F23 § "Store". Widths live in a
non-persisted map keyed by chip.

**Edge cases.**
- The window narrows under a five-pane row → panes shrink to the minimum and
  the row clips at the right rather than scrolling; widen the window or close a
  pane. `Split` is disabled meanwhile.
- A pane's spawn fails → the error prints in that pane, as F23 does; the other
  panes are unaffected.
- A pane's spawn races its chip's close → each pane's pooled terminal carries
  the `disposed` flag F23 added, checked after every await. Nothing new.

**Alternatives considered** (2026-09-02, drawn and rejected).
- **Chips are panes, and every chip is on screen.** The literal reading:
  `+ Terminal` adds a pane to the row, five shells per session total, chip
  click means focus, collapse becomes its own control. Rejected because it has
  no background shell — a long build either takes a column or the whole row is
  collapsed — and because every new shell narrows the ones you were reading.
- **Pin chips into the row.** Chips as F23 has them, with a pin that adds one
  to a visible set. Rejected because it makes two kinds of chip told apart by a
  hidden glyph, and because what clicking an unpinned chip does depends on how
  many are pinned.
- **A pane header** carrying title and `×`. Rejected once the label became
  static: a header saying `zsh` on every pane repeats the chip and costs 22px.
- **`OSC 0` for a pane's name.** F23's first rule. Rejected as a name a prompt
  theme decides. The foreground command via `tcgetpgrp`, which ADR-0031 names,
  is the honest upgrade if names are wanted later, and it changes no UI.

**Roadmap.** Item 49, and the file links as item 56.

---

## F25 — Several Claude profiles, isolated by config directory

**A profile is a name plus a config directory**, and switching profile is
`CLAUDE_CONFIG_DIR` on one spawned child. That variable is the CLI's own
isolation boundary — credentials, `settings.json`, `projects/`, `ide/`, hooks
and MCP config all resolve under it — so a profile is a complete separate
identity that factorai never holds a token for.
[ADR-0036](adr/0036-a-profile-is-a-config-directory-passed-per-spawn.md)
is the contract this section implements, including why holding credentials was
rejected rather than deferred.

**A profile belongs to an agent.** There is no Claude profile on a Codex agent,
so `agent` is a column on `profiles`, and it is what "one default" is scoped by.
Only `'claude'` was written until F30; since then the new-profile form carries
an agent picker (absent while one agent is installed) and `'codex'` is the
second value. "One per project" is no longer scoped by agent — a project runs
one profile, and that profile names its agent
([ADR-0061](adr/0061-a-project-runs-one-profile-and-that-profile-names-its-agent.md)).

### The three resolution rules

- **A new session, and the shell in the project's footer**, run under the
  project's assigned profile; with no assignment, under its agent's default.
- **A resumed session** runs under the profile of *its own*
  `discovered_projects` row — never the project's current assignment.
  `--resume` against the wrong config directory finds no transcript and starts a
  fresh conversation under an old name, which is silent.
- **A running session cannot change profile.** The variable is read at spawn, so
  every control that assigns one says "applies to new sessions" permanently
  rather than in a toast that appears only sometimes.

### What a spawn resolves, and why it is not only the variable

`TerminalManager::config_dir_for` answers once per spawn and four things read
it: the environment variable the CLI itself consults, the transcript probe that
chooses `--resume` over `--session-id`, the IDE lockfile we advertise at, and the
id `next_session_id` hands out. A session spawned under one directory and probed
under another is this feature's silent failure mode — the probe misses, we claim
`--session-id` for an id Claude already knows, and the conversation is replaced
by an empty one.

**The footer shell gets the variable, unlike `CLAUDE_CODE_SSE_PORT`.** That one
is withheld from a shell so a `claude` you start by hand is not bound to a
bridge (F23). This one is given, because a `claude` you start by hand in a
project's own shell writing its transcript into another identity's store is the
accident the feature exists to prevent. The two rules sit one line apart in
`spawn_inner` for that reason. **One shell is the exception**: the one that
**Sign in** opens runs under the profile it signs in to, because you asked for
that one (F36).

### The default profile is *no variable at all*

**Setting `CLAUDE_CONFIG_DIR` to the directory the CLI would have used anyway is
not the same as leaving it unset**, and the difference is a login. With the
variable absent the CLI reads its configuration from `$HOME/.claude.json` — a
file *beside* `~/.claude`, not inside it. Set the variable, even to `~/.claude`
itself, and it reads `<dir>/.claude.json`, finds nothing, and asks the user to
log in again.

Found on a real machine the first time this shipped: every session under the
default profile demanded a fresh login while the account sat in
`$HOME/.claude.json` untouched. So a spawn compares the resolved directory
against the ambient one and, when they match, **removes** the variable —
`env_remove` rather than "skip the call", because what we inherited is not
necessarily empty and a value leaking in from whatever launched factorai would
hand the session a foreign identity in silence.

The ambient directory is `claude_dir()`, which reads `CLAUDE_CONFIG_DIR` first
and `CLAUDE_HOME` after it. The CLI's own variable comes first because if it is
exported in the environment factorai was launched from, that *is* this machine's
config directory — reading `~/.claude` instead would index one store while every
session used another.

### Storage

`profiles`: `id` (uuid v4), `agent`, `name`, `config_dir` **UNIQUE**,
`is_default`, `created_at`. Plus a partial unique index,
`ON profiles(agent) WHERE is_default = 1`.

`config_dir UNIQUE` is load-bearing rather than tidy: two profiles over one
directory would discover the same transcripts twice while `sessions.id` — a
primary key — can only belong to one `discovered_projects` row, so they would
fight over every session on every scan. `missing` is **computed per query**, not
stored: the list is short, it is read only while Settings is open, and a stored
flag would need a scan to clear itself after a remount.

**No row is seeded by the migration.** The default profile's directory is
`CLAUDE_HOME` or `$HOME/.claude`, which static SQL cannot read, so
`services::profiles::ensure_default` writes it at boot before the first scan.
That is also what makes the environment variable a *seed* rather than a second
mechanism outranking the table for the life of the install
([Q3](07-open-questions.md)). A boot that finds a default leaves it alone; one
that finds a profile already holding the seed directory promotes it rather than
duplicating it.

### Settings — the Profiles section

A list of name, agent and directory, with the default marked. Create, rename,
make default, delete.

**This is the one section in the modal that writes as you click**, and it says
so under the list. Everything else there is a draft the footer's Save commits;
a profile is a row other things react to immediately — the indexer re-reads it,
the next spawn resolves through it — and a draft would have to hold "created but
not yet real" for a directory already made on disk. So it holds nothing in
`SettingsValues`, can never be dirty, and never shows a nav dot.

**Creating one** takes a name and a directory pre-filled as
`~/.factorai/profiles/<slug>`, with a native picker beside it. The suggestion
stops following the name once the field is edited by hand. The directory is
created and **left empty**: the CLI populates it on first run and asks the user
to log in, which is the only place authentication happens. Refused: a path
another profile holds, a path nested inside or containing one (the same mistake
spelled differently — two identities sharing `ide/` and `projects/`), a relative
path, and a path that exists as a file. Names are unique per agent, because the
only place a profile is named is a list read by eye.

**Renaming one** edits the name in its row, opened from the row's menu. Enter
or leaving the field saves; Escape restores the name and leaves Settings open.
Every surface that names the profile — the project menu, the session header —
follows. The directory does not move.

**Deleting one** removes the row and nothing on disk. The directory, its
credentials and its transcripts stay; re-adding a profile on the same path
brings its sessions back on the next scan. It is refused while the profile is
its agent's default — promote another first — which is also what makes "zero
defaults" unreachable from the UI.

**The agent is shown now**, with one value in it, rather than appearing later as
a column that reorganises the table.

### A missing config directory

Skipped by the scan, **never reaped**. `reap_deleted` deletes the session rows
of any transcript it cannot find, so an unmounted volume would otherwise cost
that profile its entire index and its FTS rows; skipping makes a remount free.
The row stays, the section says the directory is not there and what will happen,
and the next spawn recreates it empty — where the CLI asking for a login is the
correct and visible outcome. Not an error state, and deliberately not a stored
flag.

**Edge cases.**
- The default profile is deleted or demoted → refused. Promotion is one
  transaction that clears the old default first, because the partial unique
  index rejects the second one.
- `CLAUDE_HOME` changes after first boot → nothing moves. The row is
  authoritative, which is the point.
- A profile's directory is a file → refused at the form.
- Two profiles named `Work` → refused, and the message says which of the two
  constraints objected. SQLite names the *columns* in a UNIQUE violation, never
  the index, so the mapping matches on `profiles.config_dir` and `profiles.name`.

### The scan and the watcher are per profile

`discovered_projects.profile_id` (migration 0018) is what lets the same
repository be recorded under two config directories: Claude derives its store
directory name from the folder, so both stores name it identically, and the old
`UNIQUE (agent, key)` rejected the second one — silently, which meant a second
profile's transcripts never appeared at all.

`Indexer` holds no config directory. It reads `profiles` on every pass, so a
profile created a second ago is scanned without a restart, and `LinkedDir`
carries the directory its row was found in rather than the indexer holding one of
N. `scan_dir_path` **takes the profile as a parameter**: it derives the store key
from the directory's name, and two profiles can hand it the same name.

The watcher keeps each root associated with its profile and reconciles its roots
against the table when a profile is added or deleted. After arming the watches
for an added profile, it kicks a scan because an existing store can already
contain transcripts.

**A store that is merely unreachable is not an empty store.** `index_dir` returns
without reaping when it cannot read the directory, and the watcher skips a root
that is not there. Anything else would make an unmounted volume delete that
profile's whole index.

**A skipped root is retried every 5s, not only on the next re-arm.** A profile's
`projects/` directory does not exist until its first session writes a transcript
into it, and nothing announces that moment — the re-arm already happened, when
the row was written. Left at that, the first sessions under a new profile are
watched by nothing and indexed only at the next boot, which reads as data loss:
with no `sessions` row, a session is in the sidebar only while its PTY is live
and vanishes when the tab closes. A root taken on this late also kicks one scan,
because the appends that filled those transcripts happened while nothing was
watching and a finished session never appends again.

### The assignment, from either side

`project_profiles` — `project_id`, `profile_id`, and `agent` denormalized so
the resolution query reads it without a join. **No row means the default
agent's default profile**, so an install that has never assigned anything
writes nothing. A trigger keeps the denormalized `agent` honest, because a copy
nothing enforces is a copy that drifts.

*Amended 2026-09-22 by
[ADR-0061](adr/0061-a-project-runs-one-profile-and-that-profile-names-its-agent.md):*
the index was `UNIQUE (project_id, agent)`, so that a project could later be on
a Claude profile and a Codex profile at once. It is now **`UNIQUE
(project_id)`** — a project runs **one** profile, and that profile's agent is
the project's agent. The two-rows shape answered a question nobody asks and
left "which agent does `+` start" to a third fact; see F30 § "Which agent a
project runs" for the resolution order and § "Storage" for the migration.

Two surfaces write it, deliberately:

- **The project's right-click menu** carries a `Profile ▸` submenu showing where
  the project is and offering the alternatives. It is where the project's other
  settings are reached, and it is absent entirely while only one profile exists —
  a submenu whose only entry is the identity already in force is a dead end.
- **The Settings row** folds open into the projects on that profile, for the
  visit that is about an identity rather than about one project. Ticking a
  project already on another profile **moves** it, and the row reads
  `on: Personal` before you click — the label states the move, so a confirmation
  per tick would only slow down assigning six projects.

Both carry the same permanent note: **applies to new sessions.** Not a toast —
the rule is `CLAUDE_CONFIG_DIR` is read at spawn, which is worth learning once
rather than discovering the one time a session happened to be live.

**Deleting a profile a project points at is refused**, not cascaded. The foreign
key would happily drop the assignment and leave those projects spawning under the
default, which is a silent move of somebody's work to another identity; the
message names how many projects have to be pointed elsewhere first.

### Which identity a session is, and stays

`services::profiles::for_spawn` resolves session, then project, then default —
and the first of those is why the session id reaches the resolver at all. A
session's transcript physically lives under the config directory it was written
in, so a resume has to run under *that* profile even when the project has since
been reassigned; anything else finds no transcript and starts a fresh
conversation under an old name. A session the scan has not seen yet resolves to
the project, which is where a brand-new session belongs.

The session header names the profile beside where the branch and the checkout are
said, **and only when it is not the default** — a badge every session carries in
a single-profile install is a label that never varies, and this one has to mean
"not the identity you would assume". There is nothing to click: a session's
profile cannot change.

Nothing is shown on the sidebar's session rows. The project's menu is where a
profile is read and changed, which is the answer to "which identity is this
project on"; a per-row badge would answer a question the list is not asking.

**Roadmap.** Item 45.

---

## F26 — Editing and saving a file

**Behavior.** Any text file the viewer can open is editable in place, and an
explicit Save writes it to disk. This is the general capability F9 described for
one path; F9 is now the CLAUDE.md-shaped remainder of it.

**Why it is not optional.** `00-overview.md` § "The operating model" makes the
human four things — supervisor, decider, reviewer, and the one who sets the
rules agents run under. Three have surfaces. Setting the rules means writing
`CLAUDE.md`, `.claude/settings.json`, `.mcp.json`, hooks, a `.env` an agent needs
to run the thing it just built. Every one of those is a file, and until this
lands the answer is "leave the app". A supervisor who has to leave to change the
rules is not supervising from here.

### The editor is the viewer

**No edit mode, no Edit button.** A text file opens editable. The mode switch was
considered and rejected: it protects against typing into a file by accident, and
the thing it costs is the reason to open the file at all. Nothing is written
without Save, so an accidental keystroke is an undo, not a change.

Concretely, in `FileView`: Monaco's `readOnly` / `domReadOnly` come off, and
`Save` joins the footer's right-hand side beside F20's hand-to-the-agent
control, under the same `@container` degradation order. The
component is host-agnostic (F7), so editing arrives in the pane, in the panel
split and in the expand modal at once, with nothing host-shaped in it.

**Two things the tab strip owes an edited file** (F7 § UI — the pane carries one
strip of open files per checkout, persisted and restored on launch):

- **A dirty tab is marked**, with a dot in place of its `×` until hover, the
  idiom every editor uses. Several tabs can be dirty at once, which is the case
  a single footer cannot show.
- **Typing pins a preview tab.** A single click in the tree opens an italic
  preview tab that the *next* single click replaces. A preview tab you have
  edited must stop being replaceable — otherwise one click in the tree throws
  away a buffer you are still typing in. The first keystroke pins the tab, which
  is what a double-click would have done, and the italic goes away as the signal
  that it did.

**Four cases stay read-only, and each says why in the footer** rather than
presenting an editor that cannot save:

| Case | Footer reads | Why |
| --- | --- | --- |
| `isBinary` | `binary` | Already the binary card, not an editor. |
| `truncated` | `truncated — read-only` | The buffer is a prefix. Saving it deletes everything past the cap. F7's existing **Show anyway** re-read is the way in, and an uncapped read is editable. |
| `lossy` | `not valid UTF-8 — read-only` | See below. |
| A diff's git side (F8/F13) | `index — read-only`, `commit — read-only` | A revision is not a file, and nothing here writes one. The **worktree** side of a diff *is* a file and is editable — see § "Editing a diff". |

**`lossy` is a new field on `FileContents`, and it closes a real hole.**
`services::files::contents_from_bytes` decodes with `String::from_utf8_lossy`
— deliberately, so a latin-1 source file is still readable (F7). Every invalid
byte becomes U+FFFD, and a Save of that buffer would write the replacement
characters back and destroy the original bytes for good. The read already knows
this happened; it just never said so. Now it does, and a lossy read is read-only.

### Editing a diff

**Added 2026-09-09, user ask** ([ADR-0041](adr/0041-the-worktree-side-of-a-diff-is-the-editable-one.md)).
The table above used to refuse the whole diff surface. It was right about three
of the four modes and wrong about the two that matter most.

**The side of a diff that is a file on disk is editable. Every side that is a
git object is not.**

| Mode | Left | Right | Editable |
| --- | --- | --- | --- |
| `unstaged` | index | working tree | the right side |
| `head` (conflicted rows) | HEAD | working tree | the right side |
| `staged` | HEAD | index | neither — `index — read-only` |
| `<parent>..<sha>` (F18) | commit blob | commit blob | neither — `commit — read-only` |

- **Why the worktree side.** Reviewing your own uncommitted work is where you
  notice the thing you want to change. Leaving the diff to change it, and then
  finding the line again, is the same "leave the app" this whole feature exists
  to end — one surface further in.
- **Why not the index.** Writing it means a Rust command that mutates the git
  index and a second write boundary beside `write_file`, which ADR-0039 drew
  narrowly on purpose. VS Code does it; factorai does not, yet, and the pane
  says so rather than looking broken.
- **The left side is never editable**, in any mode. Monaco's `originalEditable`
  stays off.
- **A worktree side that is not there** — the diff of a deleted file — is
  `deleted — read-only`. Recreating a deleted file is the file view's job (§
  "What Save writes"), because that is the surface with a buffer to recreate it
  *from*; a diff opened on a deletion has none. A file deleted *while* its diff
  is being edited keeps the editor and gets the banner, and Save writes it back.
- **The file-level reasons still apply on top.** A truncated or lossy worktree
  read is no more writable through a diff than through the editor.

**Everything in § "Save", § "What Save writes", § "The agent writes the file you
are editing" and § "Drafts" applies unchanged**, because it is the same code:
the buffer, the draft, the conflict detection and the write live in
`hooks/useEditBuffer.ts` and both surfaces call it. Two consequences worth
stating:

- **The draft is one draft.** It is keyed by absolute path, so a buffer typed
  into the diff is the buffer the file view shows. Switching between them is
  switching windows onto one edit, not choosing between two copies of it.
- **The conflict banner has no "Show diff" here.** This *is* a diff, and its
  left side is the index or a commit rather than the disk the banner is about.
  Reload and dismiss are unchanged.

**Saving until the two sides match empties the diff**, and it says `No changes.`
rather than keeping an editor over two identical files. That only happens on a
save: while the buffer is dirty both sides are held at what they were read as,
so typing can never pull the editor out from under the reader.

### Save

**Explicit, with the button as the dirty indicator.** Save is disabled until the
buffer differs from what was read — the same rule F11's settings modal uses, and
for the same reason: a separate dirty dot beside a Save button is two things
saying one thing.

- `Cmd/Ctrl+S` is bound through `editor.addCommand` **inside the Monaco host**,
  so it fires only when the editor has focus. Not a global shortcut: item 5's
  scheme has to decide when the embedded terminal swallows a key, and `Ctrl+S`
  over a PTY is XOFF — a global binding that reaches a focused terminal on Linux
  freezes it.
- **Undo is the way back, and there is no Revert control** (decided 2026-09-09,
  reversing the interview's answer). `Ctrl/Cmd+Z` until the buffer matches disk
  reports the file clean, because dirty is Monaco's own alternative version id
  rather than a comparison of two strings — undoing to the start is *clean*, not
  an edit that happens to match. An editor that opened on a draft from an earlier
  visit does compare: its start is the draft, and typing the text on disk again is
  the way to clean. **Going clean deletes the draft**, which is what
  a Revert would have done and is now the only thing that does it short of
  saving.

  What this costs is worth stating: the undo stack belongs to the editor, and
  the editor is recreated when the tab is switched away and back. So undo walks
  back through this visit's typing, not through a draft restored from an earlier
  one — a buffer that came back from the drafts store can be saved or edited
  further, but cannot be undone to disk. Reload on the conflict banner is the
  only other route to "give me what is on disk", and it only appears when
  something else has written the file.
- A failed write **leaves the buffer dirty** and puts the error in the footer.
  Nothing about a failed Save may discard what the user typed — that is the one
  copy of it.

**Permission is discovered at Save, not at open.** An unwritable file opens like
any other and the write fails with `permission denied: <path>`. The open-time
check was considered and dropped: it is a courtesy that can be wrong by the time
it matters, and it costs a field on every read for the rare file.

### What Save writes

**Exactly the bytes the editor holds, and nothing else.** No trailing-whitespace
trim, no enforced final newline, no line-ending normalisation. A one-character
fix in a file someone else wrote must produce a one-line diff, because an agent
reviews that diff.

- **Line endings survive.** The read detects CRLF and the Monaco model is
  created with the matching `EOL`, so a Windows-line-ending file stays one.
- **The write is atomic.** `write_file` canonicalises the path first — so
  editing a symlinked `.env` writes the target rather than replacing the link
  with a regular file — then writes a temp file in the same directory, copies
  the original's permission bits onto it, fsyncs, and renames over. A crash or a
  full disk leaves the previous file intact; a `0600` secrets file does not come
  back `0644`.
- **A deleted file is recreated.** If the file went while you were editing it,
  the banner says so and Save writes it back at the same path. Refusing would
  strand the only surviving copy of the text in a buffer.

### The agent writes the file you are editing

This is the collision the whole product exists inside, so it gets a stated rule
rather than a race.

`file:changed` already fires for the open file, and `useWatchedOpenFile`
re-reads on it (F7 § freshness). That behaviour is **kept for a clean buffer** —
watching a file an agent is editing is exactly what the viewer is good for.

With a **dirty** buffer the re-read is suppressed and a banner appears above the
editor:

> **Changed on disk.** Something else wrote this file while you were editing it.
> `Reload` · `Show diff` · dismiss

- `Reload` discards the buffer and takes disk.
- `Show diff` opens the buffer against disk in the diff view.
- Dismissing keeps typing, and **Save becomes `Overwrite`** with a confirm that
  names what it is replacing. The label changes because the action changed:
  saving over an unread change is a different act from saving.
- A file **deleted** on disk gets the same banner with different words, and Save
  recreates (above).

Neither side is ever discarded without a click. That is the whole invariant, and
**it holds for a tab you left**: a draft keeps the text it was typed against, so
coming back to a file that something else wrote in the meantime shows the banner,
and Save asks. A banner dismissed before leaving shows again.

### Drafts

**An unsaved buffer survives closing the tab, and survives quitting.** The strip
of open files is already persisted and restored on launch (F7), so a buffer that
died with the process would be the one thing in the pane that does not come
back: the file reopens on the next launch, in the same tab, with your edit gone.

- **An edit is a draft as soon as it is typed**, so every view of the file has it:
  the editor, the diff, the pane expanded to the window.
- **Storage** is the SQLite `file_drafts` table (`02-data-model.md`, migration
  `0020`), not localStorage. ADR-0013 sends renderer-only state to localStorage,
  and this bends that rule on purpose: a draft is content, not a preference, it
  is sized like a file rather than like a width, and the ~5MB origin quota is
  shared with `factorai.panel`, `factorai.sidebar`, `factorai.zoom` and
  `factorai.prefs`. An over-quota write throws, and losing the write silently is
  losing exactly the work this feature exists to keep. ADR-0040.
- **Visible in four places**: its tab, the footer of the pane showing it, a
  dirty dot on the file's row in the tree (F12 — the row already draws a status
  dot for F13, so the slot and the precomputed-lookup shape both exist), and the
  quit confirm, which ADR-0020 says asks about work rather than about processes.
  An unsaved `.env` is work. The tree dot is the one that answers "what have I
  left unsaved" for a file whose tab I closed.
- **Restore compares hashes.** A draft stores the hash of the contents it was
  based on. On open: disk matches that hash → the draft is restored and the file
  is dirty. Disk has moved → **the draft is dropped, silently**, and the file
  opens clean. This is the one case in the feature where work is lost without
  being asked about, and it is chosen deliberately: the alternative is a stale
  buffer that can overwrite everything an agent did while the app was closed. The
  window is narrow — a draft is only ever dropped for a file that changed while
  factorai was not running, since a change while it *is* running goes through the
  conflict banner above.
- **A draft equal to disk is not a draft.** Typing a character and deleting it
  leaves no row.
- **Caps.** 1MB per draft and 32MB total; the oldest rows go first. A file too
  large to draft still edits and saves — it just is not kept across a quit, and
  the footer says so.

### Secrets

The driving case for editing in-app is a config file, and the config files that
most need editing are the ones holding credentials. They are edited like any
other file — no masking, no banner, no separate confirm. What the flag changes is
two things, both about where the contents go next:

- **F20's hand-this-to-the-agent control is absent** on a secrets file. A
  selection from a `.env` is one click from an agent's context otherwise, and
  that click cannot be taken back.
- **The draft is memory-only.** A secrets file's buffer is never written to
  `file_drafts`; it lives in the store for the session, still shows its tree dot,
  still appears in the quit confirm, and dies with the process. The point of
  persisting drafts is surviving a crash, and it is not worth a plaintext copy of
  every half-edited API key sitting in the database indefinitely.

**The rule is a filename list and nothing else**, in `lib/secrets.ts`, matched on
basename, with tests:

```
.env, .env.*          *.pem   *.key   *.p12   *.pfx
id_rsa, id_ed25519    .netrc  .pgpass .npmrc
*credentials*         secrets.*
```

Not "git-ignored", which would make `dist/bundle.js` a secret and stop the flag
meaning anything. Not a content sniff for high-entropy values, which
false-positives on any file with a base64 blob and cannot be stated in a
sentence — and a rule the user cannot predict is one they will be surprised by
while holding a credential.

### Markdown and SVG

A `.md` opens rendered and an `.svg` opens drawn (F7). **View source** is the way
into editing, and toggling back to **Preview** renders *the buffer*, not disk. So
editing `CLAUDE.md` is a live loop: type, toggle, see it. `MarkdownView` already
takes its source as a prop, so this is what to pass, not a feature to build.

### What this does not do

Changing which files there are is the **file tree's** (F12, ADR-0126). It creates
them, and a new file opens here empty. It renames them, and an unsaved buffer goes
with its file. It deletes them, and the buffer is
dropped, after a dialog that names it. F9's "Create CLAUDE.md"
stub button stays where it is — one button writing one known path is not file
management.

`write_file` is **not exposed to agents** over the MCP tool server (ADR-0029).
Claude has `Write` and `Edit`; a second write path through us would route around
its own permission prompts and hooks, and would let an agent overwrite a file the
human has a draft on.

**Backend.** `write_file(path, contents) -> FileContents` in `commands/files.rs`,
plus `FileContents.lossy`. It answers with the file it wrote so the renderer can
put it straight into its cache: the cached read is stale the moment the write
lands, and leaving it that way is a race with a visible failure — the viewer
would see disk disagreeing with the new baseline, decide the file had changed
under the editor, and put the pre-save text back. `write_claude_md` is dropped from `03-backend-rust.md`
before it is built — one write path means one place for the atomic write, the
permission preservation and the symlink resolution to live. ADR-0039 states the
boundary the command sits on: factorai writes **project** files, and never an
agent's own store. ADR-0126 keeps it for the file tree's own commands.

**Edge cases.**
- Save with no changes → the button is disabled; there is nothing to write.
- File becomes a directory at its path → the write fails with `is a directory`,
  buffer stays dirty.
- Parent directory gone → the write fails rather than recreating a tree.
- The same file open in two checkouts (F21) → two absolute paths, two tabs, two
  drafts. Nothing to reconcile.
- A tab closed with a draft → the draft stays; the tree keeps its dot and
  reopening the path restores the buffer.
- A draft for a file that no longer exists → restored dirty, with the
  deleted-on-disk banner; Save recreates it.

**Roadmap.** Item 2, in three slices.

## F27 — A SOPS-encrypted file, opened in the viewer

**Behavior.** A SOPS-encrypted file is recognised as one when the viewer opens
it, says so, and is never writable while it is ciphertext. The footer offers
**Decrypt**; pressing it swaps the pane to the plaintext, editable; Save
encrypts and writes the encrypted file back. **The encrypted file is what is on
disk at every instant** — the plaintext exists only in the renderer's buffer.

**Why it belongs in the viewer.** `.env`-shaped secrets are the one file kind a
project keeps that the tree can already show and nobody can usefully read. The
workaround is a terminal running `sops` in `$EDITOR`, which is a second editor
inside an app whose premise is that the session, not the file, is the unit of
work (`00-overview.md` § "The operating model" — the human sets the rules agents
run under, and a `.env` an agent needs is one of them, F26).

### Plaintext never reaches disk, an index, or a database

The hard constraint, and the one to hold every later slice against. Three
subsystems would each persist it given the chance:

- **Drafts.** F26 § "Drafts" persists unsaved buffers so they survive a quit
  (ADR-0040). A decrypted buffer is excluded — it is memory-only, and dies with
  the tab.
- **The FTS5 index** (`services/indexer.rs`) and project-wide search. Only the
  ciphertext is ever on disk, so this holds as long as nothing writes the
  plaintext out.
- **The diff and git surfaces.** `DiffView` diffs what is on disk and keeps
  doing exactly that; it is never handed the decrypted buffer.

Decrypt reads to memory and encrypt feeds plaintext to `sops` on **stdin**, so
no temp file holds a secret at any point. The atomic-rename dance in
`services::files::write_file` is for the *ciphertext*, which is the only thing
factorai writes.

**Key material is the user's, and factorai holds none of it.**
`SOPS_AGE_KEY_FILE`, the GPG agent, AWS / GCP / Azure credentials — all of it is
whatever the child process inherits. No key is read, none is cached, and no
passphrase is ever prompted for by us. The one thing the viewer adds is the
**name** of an AWS profile, for a file keyed by AWS KMS (§ "Choosing the AWS
profile"), and that is a name, not a credential.

### Detection

A SOPS file is an ordinary YAML / JSON / dotenv / INI file carrying the metadata
block SOPS writes beside the ciphertext, or the `binary` output format, which is
JSON with the file under `data`. The test is that block: a `sops` section with
**`mac`**, **`version`** and **at least one key source** (`age`, `pgp`, `kms`,
`gcp_kms`, `azure_kv`, `hc_vault`). All three keys, so that a plain YAML file
with a top-level `sops:` key of its own is not called encrypted and made
read-only for no reason.

**Decided in Rust, from the file's own bytes** —
`FileContents.sopsEncrypted`, alongside `lossy`, hand-mirrored into
`packages/types` (`01-architecture.md`: no code generation). One answer per
file, whether it was read from disk or out of the object database, and it costs
a scan of text the read already holds: no `sops` process, no key.

**Never a filename rule.** `.enc.yaml`, `secrets.yaml` and `.env.production`
are conventions and none of them is load-bearing; a rule built on them would
both miss an encrypted `config.yaml` and claim a plaintext `secrets.yaml`. This
is the opposite choice from F26 § "Secrets", and deliberately: that flag governs
where a buffer may *go*, which has to be predictable from the name, while this
one states what the bytes *are*.

A read cut at the cap loses the block — SOPS writes it at the end of every
format — so a truncated read is reported as not encrypted. That is the safe
answer: such a file is already read-only for its own reason, so nothing offers
to write a prefix of ciphertext back.

### Read-only while encrypted

Editing ciphertext invalidates the MAC, so an encrypted file is a **fifth
read-only reason** in the footer beside binary / truncated / lossy / plan, and
it reads `encrypted (SOPS) — read-only`. It is reported **before** the other
four: it is the only one of them with a way out, and a file labelled
`truncated` would hide the Decrypt control's reason for being there.

### Finding and running `sops`

`sops` is resolved through **`services::shell_path`** — the child `PATH`, not
the process environment. A GUI app has launchd's or the session manager's
`PATH`, and a `sops` installed by Homebrew, mise or `go install` is on none of
it; this is the exact failure that module exists for. The AppImage strip
(`services::child_env`) applies too, since our `LD_LIBRARY_PATH` points into a
squashfs mount holding our own libraries.

`sops_status()` answers whether it is usable **before** anything is attempted:
found, what version it reports, and whether that is older than the **3.9** floor
where `sops encrypt` and `sops decrypt` became subcommands. `sops --version` is
run with `--disable-version-check`, because without it the probe reaches GitHub
for a release check — opening a file must not become a network call
(`PRODUCT.md`: nothing phones home).

The probe is cached for the run: it spawns a process and reads a `PATH` that
cost a login shell, and installing `sops` while the app is open is a restart
either way.

**Under `pnpm dev`, the key environment has to be passed through turbo.** A
release build inherits the session's environment and finds `SOPS_AGE_KEY_FILE`,
the GPG agent and the cloud credentials where they are; Turborepo 2.x strips
everything not in `globalPassThroughEnv`, so without the `SOPS_*` / `AWS_*` /
`AZURE_*` / `GOOGLE_*` / `VAULT_*` / `GNUPGHOME` / `GPG_TTY` / `SSH_AUTH_SOCK`
entries in `turbo.json` a developer's Decrypt fails for a reason that has
nothing to do with the app. Found in the first real-window pass of this feature
(`.claude/rules/rust.md` — "env leaks both ways" — is the general form).

### Decrypt, and the plaintext's life

**Decrypt is in the footer's Preview slot**, and for the same reason the
markdown toggle is there: both answer "show me this file the other way". A file
that is both encrypted and markdown gets Decrypt — rendering ciphertext as
markdown is not a step anyone wants first.

- **Disabled with the reason on it** when `sops` is missing, too old, or did not
  answer, rather than absent or failing when pressed. The `title` is one line —
  WebKitGTK renders only the first line of a tooltip.
- **Pressing it swaps the pane to the plaintext.** The footer's metadata
  switches with it: the language, `decrypted`, and the **plaintext's** line
  count. The byte size is dropped, because the only size on disk is the
  ciphertext's.
- **Re-lock throws the plaintext away.** The control becomes `Re-lock` while
  decrypted, and there is nothing cached behind it: decrypting again asks the
  user's keys again.

**Where the plaintext lives: React state in the open file's component, and
nowhere else.** Not a query cache, not a ref another surface can reach, and
never `file_drafts` — `02-data-model.md` § `file_drafts` already excludes a
secrets file for a weaker version of this reason, and this is the strong one.
The component is keyed by path and unmounts on every way out of the file, so
the buffer dies when the tab closes, when the checkout, project or session
changes, and on Re-lock.

**No idle timeout in v1**, stated here as a decision rather than left as an
omission. A timer that wipes a buffer mid-edit is a way to lose work, the
window it closes is small (the plaintext is already gone at every exit above),
and the control to drop it immediately is right there in the footer.

**F20's hand-to-the-agent control is absent on a SOPS file**, encrypted or
decrypted. F26 § "Secrets" takes it away from a `.env` for the reason that
applies here in full: one click puts a selection into an agent's context and
cannot be taken back. A file somebody encrypted is the clearest statement there
is that its contents are not for onward travel.

### Choosing the AWS profile

A file encrypted with **AWS KMS** is decrypted with whatever AWS credentials
`sops` finds, and a GUI app usually finds none. Under a desktop launcher
`AWS_PROFILE` is unset, IAM Identity Center setups have no `[default]` profile,
and the SDK's credential chain ends at the EC2 instance metadata service, which
fails on a laptop. The profile cannot go in the file either: `aws_profile` in
`.sops.yaml` is recorded into the metadata, and a container decrypting with its
task role has no such profile.

So the viewer asks. **The picker exists only for a file whose metadata has AWS
KMS recipients** (a non-empty `sops.kms` list). A file keyed only by age, PGP,
GCP KMS, Azure Key Vault or HashiCorp Vault shows nothing, because no AWS
profile reaches those keys. A file that mixes AWS KMS with another backend shows
it. It sits beside Decrypt in the footer, showing the profile name, and its
`title` names the key's account.

- **The list** is every profile in `~/.aws/config` (`[default]`,
  `[profile …]`) and `~/.aws/credentials` (`[…]`), with `AWS_CONFIG_FILE` and
  `AWS_SHARED_CREDENTIALS_FILE` honoured, because those are what the SDK inside
  `sops` reads. Only names and account ids are kept; the credentials file is
  read past, never held. No profiles at all → the picker is shown disabled,
  with where the list comes from as its reason.
- **It starts on**, in order: the file's own non-empty `aws_profile`, which
  `sops` uses whatever we say, so the picker shows it locked; the profile chosen
  for this file last time; the profile whose `sso_account_id`, `aws_account_id`
  or `role_arn` names the account in the key's ARN (the app's `AWS_PROFILE` if
  it is one of those, else the first by name); the app's `AWS_PROFILE`;
  `default`; the first listed. A remembered or suggested name counts only while
  it is still a profile on this machine.
- **The choice is passed as `AWS_PROFILE`** to that one `sops` child, for
  Decrypt and for Encrypt & save alike, since wrapping the new data key reaches
  KMS too. It is never written into the file. A profile the file names itself
  is not re-sent.
- **It is remembered per file path**, in the renderer (ADR-0013), so the next
  Decrypt does not ask again. Per file rather than per repository, because
  staging and production secrets usually sit in one repository and belong to
  different accounts.

Two AWS failures are said in terms of their fix rather than forwarded. An
**expired or missing IAM Identity Center session** names
`aws sso login --profile <profile>`. **No credentials at all**, the chain
ending at the instance metadata service, asks for the profile the file's key
belongs to, or says the chosen one has no credentials. Every other AWS refusal
is forwarded whole, as below.

### Errors, forwarded and readable

`sops` fails with prose that is nearly right already. The job is to classify the
few cases that have a human meaning and to show the rest verbatim rather than
swallowing it. **The exit code classifies, the text informs** — `sops` has
documented codes for exactly these cases, and they survive the rewordings its
messages do not:

- **Not authorised** (code 128) — none of your keys can decrypt this file, and
  the recipients the metadata lists are **named**, because "ask whoever holds
  one of these" is the actual next step.
- **No key material configured** (the same code, separated by the text) — no age
  identity, no GPG agent, no cloud credentials. A different message because it
  is a different fix.
- **A cloud KMS refusal** — an expired session, the wrong profile, no network.
  Forwarded in the provider's own words; we cannot improve on them and
  paraphrasing loses the request id.
- **MAC mismatch** (code 51) — the file was hand-edited or badly merged.
  Refused, and nothing is offered to save over it.
- **`sops` missing or too old** — one message, at the control, before anything
  is attempted.

Rendered in the **banner** above the pane, the row the changed-on-disk banner
uses, with `Try again` and `Dismiss`; a failed save uses the footer's
`viewer-save-error` span. **No toast**: each has a place beside what caused it
(§ "Error UX").

### Encrypting on save

While the plaintext is on screen it is **editable**, and `Save` — labelled
**Encrypt & save**, because a bare `Save` would understate what pressing it does
— encrypts the buffer and writes the encrypted file. The pane then **returns to
the ciphertext**, which is what is on disk, and the plaintext is gone with the
buffer that held it. Everything else about saving is F26's: the button is the
dirty indicator, `Cmd/Ctrl+S` inside the editor saves, and a failed write leaves
the buffer alone because it is the only copy of what was typed.

**The recipients are the file's own, never `.sops.yaml`'s** — ADR-0045, which
records the three ways of re-encrypting an existing file and what each costs. In
short: the configuration says who *new* files are for, the file says who *it* is
for, and the two differ the moment somebody is added to one file directly. The
result is compared against the original's key set before anything is written, so
a save that would change who can open the file is refused rather than performed;
a file using key groups is refused for the same reason.

**Saving cannot rotate keys.** Adding or removing a recipient is `sops
updatekeys`' job and stays there. A save preserves; it does not reconcile.

**The encrypted file changed on disk while you were editing the plaintext** →
the changed-on-disk banner, in its own words, with **no Show diff**: one side is
this buffer's plaintext and the other is somebody else's ciphertext, and there
is nothing legible between them. The choices are `Discard and re-lock`, which
loses the buffer, and saving anyway, which asks first — the same overwrite
confirm F26 uses, saying what this one actually replaces.

**Backend.** `FileContents.sopsEncrypted` from `services/sops.rs::is_encrypted`,
`sops_status() -> SopsStatus`, `sops_decrypt(path, awsProfile?) -> String`,
`sops_encrypt(path, plaintext, awsProfile?) -> FileContents` and
`sops_aws_context(path) -> SopsAwsContext | null` in `commands/sops.rs`. See
`03-backend-rust.md` § `sops`.

**Edge cases.**
- The file stopped being a SOPS file between decrypt and save → refused, with
  that sentence; nothing is written.
- `sops` produces output whose key set differs from the original's → refused,
  and the counts are named.
- A file that decrypts to bytes that are not text (the `binary` format over a
  real binary) → refused at decrypt, since a lossy read would re-encrypt to a
  different file.
- The same encrypted file open in two checkouts → two paths, two tabs, two
  independent plaintexts. Nothing to reconcile, as F26 says for drafts.

**Roadmap.** Item 53, in three slices.

## F28 — Keyboard shortcuts, as a rebindable map

The cross-cutting § "Keyboard shortcuts" table is what the app ships with. This
is the feature that makes it real, makes it the user's to change, and answers the
one question that makes this app different from an editor: **what happens when the
terminal has focus.**

Decided in ADR-0046, which also carries the reasoning for the two collisions
resolved below.

### One map, three layers

An `Action` names what can be bound. A module constant holds each action's
default. `prefsStore` holds **only the overrides** — renderer-only state, so
`localStorage` and read synchronously, by that store's own rule.

The effective keymap is `defaults → overrides → one conflict scan`, computed in a
pure module. Three properties come out of that shape and each is load-bearing:

- **A `null` override is "deliberately unbound"**, which is a different state from
  "not overridden". It is what the `×` on a settings row writes.
- **A default we change later moves with the app**, because what was saved is the
  difference, not the whole table.
- **A user's override outranks a default that arrives later.** When a future
  feature ships a default this user has already taken, the override stays and the
  arriving action starts unbound, showing as a blank row. Removing a key somebody
  chose, silently, to make room for one they have never seen is the alternative.

### The terminal keeps everything it binds, unless the action says otherwise

xterm's focus target is a real hidden `<textarea>`, so the library's default
`ignoreInputs` already suppresses hotkeys while the terminal — or Monaco, or a
text field — has focus. That is the default, and it is the one that
cannot break typing to Claude.

Each action declares whether it fires anyway. `Mod+,`, `Mod+K`, `Mod+N` and
`Mod+Shift+E` do: they are how you reach the rest of the app from a terminal you
are typing in. Those get `ignoreInputs: false` **and** an entry in xterm's
`attachCustomKeyEventHandler`, because otherwise xterm consumes the chord first.
Both lists are derived from the one map; written twice, they drift.

`Mod+Shift+E` for the file panel is Q15's deferred binding, answered. `Ctrl+B` was
the obvious one and is unavailable — readline's back-a-char and tmux's prefix.
`Mod+J` is worse than it looks: on Linux `Mod` is Control and `Ctrl+J` is a
literal line feed. No readline binding uses `Ctrl+Shift`+letter, so this chord
passes through cleanly.

### `Mod+W` closes the focused tab

Focus decides which strip: the viewer's `FileTabs` while the viewer has focus,
otherwise `SessionTabs`. A session tab closes through F10's close — `needsCloseConfirm`
included, so this is not a silent kill. A file tab with an unsaved draft answers
to F26's draft store, exactly as the `×` does.

**`Escape` closes the viewer's file while the pane has focus** (ADR-0047). It is
not a row in this table and is not rebindable: `Escape` is the one key an
application may not hand out, because every surface that opens something owns
its own dismissal — the find widget here takes it before the pane does. It
reaches the viewer's files only: never the terminal, and never the session
strip, where a close can raise a confirmation that `Escape` would then
dismiss.

On macOS this key only exists because the menu gives it up; see below.

**It fires over a focused terminal, on both platforms — and that is a correction
made the day it shipped.** It went out suppressed there, because `Ctrl+W` is
readline's delete-previous-word and taking it breaks a key people use inside
Claude's prompt. The reasoning was sound and the result was still wrong: the
terminal holds focus nearly all the time, so the binding was unreachable exactly
when it was wanted, and a shortcut that works only where you are not looking
reads as broken rather than as careful.

So xterm is told to let this chord through, which means the PTY never sees it and
readline's delete-previous-word is gone at the default binding. That cost is
affordable **because it is a default**: the Keyboard section is where somebody
who wants that key back moves this row. A key nobody can press is not affordable,
which is the asymmetry that decided it.

### Next session needing attention (ADR-0084)

`Mod+Shift+A` runs the rebindable `nextAttention` action, including from
a focused terminal. The chord is free in the app map and macOS menu. The
bundled xterm maps Control with an unshifted letter to a control byte and
does not assign this shifted letter. The normal override and recording rules
apply. Finish or dismiss an open dialog before jumping.

Build one ordered list across workspace projects, including live sessions
before indexing and routines without a tab. Each session appears once, at
its strongest signal. Footer shells have no session. Use this order.

1. Permission requests, including during background work.
2. Explicit questions.
3. Sign-in, generic input and the `Action Required` title of a Codex that sends
   no report (F30). Never infer a specific decision from that title.
4. An explicit root error from Claude or Codex or an agent process that exited on its own
   with a known nonzero code. Ignore deliberate kills and unknown exit codes.
5. An unread reply for a stopped session or a session at a prompt.
6. Readiness alone for agents reporting only a ready title (including the
   Claude legacy title and Codex `Ready`). An explicit idle or done report with
   no unread reply needs no visit.

Never promote work in progress, an unknown state or a pure background wait
for having unread text. Within a tier take the newest evidence first
(live status activity, failed exit time or reply timestamp), then session id
ascending. From outside the list visit the first target. From a member take
its successor, wrapping once. Skip the current session. If none remains,
keep focus and say “No other sessions need attention”. Recompute on each
press. Never answer a prompt, write input or change the close and quit rules.

A live visit can only attach to the chosen terminal. If it disappears, do
not spawn a replacement. A stopped target opens a read-only dialog with
the exit code if it failed and the exact unread reply if available (F10).
Closing the dialog dismisses that exit for this run. Restarting, closing
the session or removing the project also drops the exit. Never persist an
exit across window reloads. Reading and F31 notification delivery stay
independent.

### Stepping through the strip

`Mod+PageDown` and `Mod+PageUp` move one tab along, and **which strip is the
same question `Mod+W` answers**: the viewer's files while the viewer has focus,
the session strip otherwise. One rule for all three tab actions rather than three
to remember.

**In strip order, not by recency.** The tabs are draggable (F16), so their order
is one the user arranged; stepping through it goes where the eye expects, where a
most-recently-used cycle makes the same keystroke mean something different each
time. **It wraps**, because a strip of two is the ordinary case here and a
next-tab that stops at the end turns a repeated keystroke into "check where you
are first". Stepping onto a stopped session tab restarts it, exactly as clicking
it does (F16) — landing on a dead pane is not a switch.

The page keys rather than the two conventions that were closer to hand:
`Mod+Shift+[` / `]` is what editors use and needs AltGr on a French layout, which
makes it a two-hand gesture; `Ctrl+Tab` is what browsers use, and Tab is how you
accept a completion in Claude's prompt. The page keys are in the same place on
every layout, and xterm binds only `Shift+PageUp` / `Shift+PageDown`, so
scrolling the terminal is untouched.

### Jumping to a tab by number

`Mod+1` through `Mod+8` select the session tab at that position, in strip order;
**`Mod+9` selects the last tab**, whatever the count — the browser convention, and
the only way to reach the end of a strip longer than nine. A position with no tab
does nothing. Arriving on a stopped tab restarts it, as stepping does.

**Session tabs only, whatever has focus.** Unlike the page keys, this does not
follow focus into the viewer's files: the digits are how you move between agents,
and a key that sometimes picks a file instead would have to be checked before
each press. It fires over a focused terminal, taking the chord from xterm; no
readline binding uses `Ctrl`+digit.

**One row, nine chords** (ADR-0074). Settings shows a single *Switch to tab 1–9*
row whose binding is a modifier applied to every digit, stored as its `1` chord
(`Mod+1` means `Mod+1`…`Mod+9`). Recording it takes any modifier-plus-digit —
`Alt+3` means "use Alt" — and refuses a chord without a digit, or with Shift as
its only modifier, since that is typing. **On macOS it also refuses Option
alone** (ADR-0075): Option+digit types `{`, `[`, `]`, `}` or `|` on many Mac
layouts, and the row would take those characters from the terminal. Option
with Command or Control is fine, and so is Alt alone on Linux, where AltGr —
not Alt — types characters.

**Alt chords reach the app from the terminal.** xterm's pass-through considers a
keystroke with Alt, not only Ctrl or Meta, so any row rebound to an Alt chord
fires there and the PTY stops receiving that chord — the same trade every
over-terminal Ctrl row already makes. No default binding uses Alt, so an
unchanged keymap leaves every Alt key with the shell.

**Matched by physical key.** The digits fire on `KeyboardEvent.code`
(`Digit1`…`Digit9`, and the keypad), so AZERTY's `Ctrl+&`, `Ctrl+é` and `Ctrl+ç`
are `Mod+1`, `Mod+2` and `Mod+9` without Shift. The recorder reads the
character, so the settings section rewrites a digit key to its digit before
storing any row — otherwise conflict checks would compare `Mod+é` with `Mod+2`.

### `Mod+K` is search, `Mod+F` is find

`Mod+K` opens the command palette (F32) regardless of focus, the terminal
included, so there is one key for search whose meaning never depends on where
you were looking. `Mod+F` is find, in the viewer only: Monaco's widget through
the `findHandle` the viewer already provides. Anywhere else it does nothing.
Both were decided in ADR-0046 and changed in ADR-0081, which took the sidebar's
search field away; `Mod+F` used to focus it outside the viewer.

**A focused terminal keeps `Mod+F` and gets no find bar**, which is the honest
state rather than the tidy one: `SearchAddon` is loaded and has no UI, so there
is nothing for the chord to open. A terminal find bar is its own feature; when
it exists, this action gains a second place and no binding changes.

**The two actions were renamed** with ADR-0081 — *Focus the sidebar search*
became *Search*, *Find here, or focus the sidebar search* became *Find in the
viewer* — and an override saved under the old id still applies: the merge
moves it to the new one.

### Quit, and the menu that gives up `Mod+W`

Two implementations of one action, for a reason that is not ours to fix: AppKit
consumes menu accelerators before the webview sees them.

- **macOS.** The app owns its menu rather than taking Tauri's default. Quit keeps
  `Cmd+Q` and runs the *same* path as the window close, so ADR-0020's quit guard
  and `kill_all()` both run. **Close Window moves to `Cmd+Shift+W`**, which is
  what frees `Cmd+W` for tab close.
- **Linux.** No menu, so `Ctrl+Q` is a real binding. Its handler calls
  `getCurrentWindow().close()` and lands in the same `CloseRequested` handler.
  It must never call `app_quit_confirmed` — that is the dialog's confirm, and
  binding it kills live sessions with no ask.

### The settings section

A **Keyboard** section in F11's modal, after Appearance. One row per action: the
action's name, its chord through `formatForDisplay`, and the controls that change
it.

- **Recording.** Click the chord to record; the next chord replaces it. Escape
  cancels the recording rather than being captured, which is also why Escape can
  never be bound.
- **Stealing.** Assigning a chord another action holds takes it, and the action
  that lost it renders as a **blank row**. Refusing would make swapping two
  bindings impossible without unbinding one first; a row that visibly empties says
  what happened better than an error naming a row you were not looking at.
- **Except the tab digits, which block** (ADR-0074). A recording that would take
  one of their nine chords, or move them onto a modifier where another action
  holds a digit, is refused, and the row being recorded says which row is in
  the way. Stealing one chord would leave the run with a hole in it.
- **Unbinding.** A `×` clears the row. The action then has no key, which is a
  state a user is allowed to want.
- **Resetting.** A per-row reset appears only while that row differs from its
  default. One **Reset all** at the foot of the section deletes the overrides
  object.

All four are draft edits: Q24's explicit Save commits them, Cancel discards, and
the nav's dirty dot covers the section like any other.

### Where a binding shows outside settings

The controls that have one append their chord to the tooltip they already have —
the new-session button, the settings gear, the panel toggle, a tab's close. They
read the same map, so a rebind shows up everywhere at once. It is also how anyone
finds out the key exists: nobody opens settings to learn a shortcut is there.

### Not in the map

Arrow-key navigation inside a focused list — F2's sidebar, F13's Changes tab
stepping from one changed file to the next with the diff staying open — is list
behaviour, not an app shortcut. It stays a local `onKeyDown` with a roving
tabindex, the way F18's graph already does it. Those keys are not rebindable and
do not appear in the settings section; a row offering to reassign `↓` would be
offering something that cannot work.

### Verification

Nothing here is provable by Playwright: CDP keystrokes never reach Monaco, and
`Mod` chords are worse. The pure module — merge, override precedence, the steal
scan, the display string, the over-terminal set — is vitest. The rest is the
`manual-qa` lane on **both** engines: Linux dev is WebKitGTK, and macOS is the
only place the menu change can be checked at all.

**Backend.** A menu module in `src-tauri`, macOS only, on the existing
`CloseRequested` path. No new command, no new event.

**Edge cases.**
- A chord the OS takes first (`Cmd+Tab`, `Cmd+Space`) never reaches the recorder
  → nothing is recorded and the row keeps its chord.
- An override naming an action that no longer exists → dropped on merge.
- Two sessions of the app are not a case: single window (Q9).

**Roadmap.** Item 5, in five slices.

---

## F29 — About, and the build it tells you about

**Decided 2026-09-16** in a clarify-needs interview over an interactive mockup,
which is where the layout and every string below were settled.

A ninth settings section, **last in the nav**, at `?settings=about`. It sets
nothing: like Profiles it holds no draft, so it never dirties Save and never
carries a dot.

**Why it is in settings rather than a panel of its own.** macOS already has an
About door — the app menu's predefined item, which opens the Cocoa panel from
the bundle's own metadata — and that one stays. Linux has no menu bar here at
all, so a second standalone window would be a surface with one way in on one
platform. The settings modal is the app's existing "things about the app"
surface, it is deep-linkable, and it is reachable identically on both.

**The native panel is not competition, it is the other half.** It shows the
bundle's name, version and copyright, and `tauri.conf.json` had no `copyright`
field, so it showed no author at all. That field is now set — `© 2026 Titouan
BENOIT and contributors` — so the two panels cannot disagree about the only
thing they both say.

### The pane

A centred header, then rows.

> `factorai` — the 64px full-colour mark over `BrandWordmark` at `text-lg`
> **IDE is dead. Long live the ADE.**
> Agentic Development Environment (ADE) for the AI era

- **The mark is the full-colour one** — the dark housing and amber F that the
  dock shows — not the one-colour cut the header uses. `09-branding.md` B8 says
  the full-colour variant was written, deleted for want of a caller, and comes
  back when a second surface actually wants one. This is that surface: an About
  panel showing a mark the OS never displays would be showing the wrong mark.
- **`text-lg` is Empty Hero's step**, which `DESIGN.md` already documents as the
  centred-block exception to the two-size rule. No third size is invented here.
- **Both strings, in B10's order.** The README hook carries the line, because
  this surface is read by a human; the tagline sits under it in 12px, because
  someone opening About for the first time should also get the plain sentence.
  B10 says not to unify them, and this is the one place both appear.
- **The name is never spelled out.** `BrandWordmark`, per B8 — `factor` plus an
  amber `ai`. A typed "Factorai" would be a second spelling of the product's
  name inside the product.

Then, as ordinary `SettingRow`-shaped rows:

| Row | Value |
|---|---|
| Version | `0.3.0`, and the whole line is the copy control |
| Channel | `Stable` or `Alpha`, as stored (F14, ADR-0064) |
| Build | the short SHA and the build date |
| Licence | `MIT licence` linking to `LICENSE`, `© 2026 Titouan BENOIT` |
| Contributors | `N contributors`, expanding in place to the logins |
| Documentation | `Open the guide`, at `factorai.build/docs/first-run` |
| Changelog | `See what changed`, at `factorai.build/docs/changelog` |
| Repository | `Open on GitHub` |
| Updates | the same control the file panel's footer has (F14) |

**The Channel row reads the setting, not the last check**, because About is where
somebody looks straight after switching. An alpha build set to stable says so in
the row's description — *moves to stable with the next stable release; nothing
downgrades* — so the switch does not read as one that did nothing.

**Clicking the version line copies the build line** — `factorai 0.3.0 (a6ac769),
built 2026-09-16` — and the row says `Copied` for a moment. No separate button:
the line *is* the control, which is the same bargain the graph's SHA chip makes.
**No platform API.** Adding `@tauri-apps/plugin-os` for an OS name and arch was
considered and dropped: the copy exists to make a bug report reproducible about
*this build*, and an issue template can ask which machine it ran on.

**The contributors row expands in place.** Logins, commits descending, each
opening that person's GitHub profile. It does not link out to the contributors
graph instead — the list is baked into the build (below), so it is already here.

### Where the facts come from

**`build-info.json`, written by CI and fetched at runtime** — see
[ADR-0049](adr/0049-build-metadata-is-a-file-ci-writes.md) for why it is
a file rather than three more Vite defines.

```json
{
  "version": "0.3.0",
  "builtAt": "2026-09-16T11:02:37Z",
  "commit": "a6ac769",
  "contributors": [{ "login": "octocat", "url": "https://github.com/octocat" }]
}
```

- `scripts/write-build-info.mjs` writes it into `apps/desktop/public/`, and
  `release.yml` runs it after "Set version from tag" and before the frontend
  build. Vite copies `public/` into `dist/`; Tauri serves `dist/` out of the
  bundle. Gitignored, like `public/pdfjs/`.
- **Contributors are fetched once, in CI**, from
  `/repos/Nightbr/factorai/contributors` with the workflow's own token, sorted
  by commits descending, with `type: Bot` and the repository author removed —
  the licence line already names him, and a list repeating him is a duplicate.
  This section asks github.com for nothing while the app runs.
- **A missing or unparseable file is the dev state**, not an error. The version
  falls back to `__APP_VERSION__` — which already says `0.49.0-dev` (the next
  stable, plus `-dev`) when no release workflow built it — Build reads *Built locally — no release
  metadata*, and **the contributors row does not render at all**. Every local
  build takes this path, so it is the branch that gets exercised daily.

**The date is rendered in the local timezone**, day-month-year, and it is a date
rather than a timestamp: what the reader is placing is the release, not the
minute it finished. It therefore does *not* read `clock24` — there is no clock
in it.

### Updates, and the second door

The Updates row carries the same control as the file panel's footer, and the two are
one updater — [ADR-0050](adr/0050-the-updaters-state-is-a-store-not-a-hook.md)
lifts `useUpdater`'s state into `updaterStore` so that a phase seen in one place
is the phase seen in the other. F14 still owns the behaviour; this section adds
no cadence, no new check and no second install. The row is about factorai: a newer
agent is in the footer's list and on its card (F30), and a check from here asks for
both.

**Restarting from here confirms in a dialog nested over the settings modal.**
Radix stacks it, Esc unwinds the confirm first and the modal second, and
cancelling puts the reader back in About where they were. The sentence is
`quitConfirmSentence`, unchanged and shared with both other doors (ADR-0020) —
restarting is a quit, and the third door must not be the one that forgets it.

**A dev build says so rather than offering a button.** The updater never runs
against an unpackaged binary (F14), so the row reads *Off in a dev build* — a
"Check for updates" control that is structurally incapable of finding one is
worse than no control.

### Edge cases

- **`build-info.json` missing, malformed, or half-written** → the dev fallback,
  in full. The parser validates every field and rejects the file whole rather
  than rendering a pane with three blanks in it.
- **A release build whose file has an empty `contributors` array** → the row
  does not render, exactly as in a dev build. A row reading "0 contributors"
  about a repository with a git history is a bug report waiting to happen.
- **The clipboard refuses the copy** → a toast with the reason, over the open
  modal, which is what the image and SHA copies do too.
- **Offline** → nothing here needs the network. Every value is in the bundle,
  and the links are opened by the OS, which can say so itself.
- **`?settings=about` on a dev build** → opens normally. This section is never
  empty; it always has at least a name, a mark and a licence.

**Backend.** None. No command, no event, no new plugin — the section is a fetch
of a static file plus the existing `openExternally` and `copyText` helpers.

**Roadmap.** Item 57.

## F30 — Agents: Codex CLI behind one seam

**Roadmap item 38 (#31), specified 2026-09-22.** factorai runs one CLI. This feature
makes it run two — Claude Code and Codex CLI — and settles the seam the third
and fourth will land on. Three ADRs carry the decisions:
[ADR-0060](adr/0060-an-agent-is-four-capabilities-each-of-which-may-be-absent.md)
(what an agent *is* to factorai),
[ADR-0061](adr/0061-a-project-runs-one-profile-and-that-profile-names-its-agent.md)
(which agent a project runs) and
[ADR-0062](adr/0062-a-session-id-the-agent-mints-is-adopted-from-its-title.md)
(how a session Codex named becomes ours). The word is **agent** throughout —
`agent` is already the column, the constant and the module — and "harness" is
retired from the roadmap's vocabulary in the same commit.

The initial source reading used `rust-v0.155.1` and the installed CLI on
2026-09-22. [The original fixture](../tests/fixtures/codex/) established
paginated history and truncated thread IDs. [The 0.179.0 captures](../tests/fixtures/codex/0.179.0/)
on macOS, 2026-12-21, add the turn and approval traces, resume, rename,
archive and missing-file checks. References to newer source below use
the matching release tag.

### What the human sees

- **Settings → Agents** replaces the Claude section. One card per agent
  factorai knows — Claude Code, Codex — each with the detected binary and
  version, the override field, and the same validate-on-blur / Save-re-checks
  rules the Claude section had (§ F11). **Binaries only**: which agent a
  project runs is a property of its profile, and lives with the profiles.
  *(Amended 2026-09-22 on user feedback: the first cut put a "Default agent"
  radio here; it moved.)*
- **A profile belongs to an agent, chosen when it is created and never
  changed.** The Profiles section's form gains an agent picker, absent while
  only one agent is installed. Once two agents have profiles the list is
  **grouped per agent**, each group headed by the agent's mark and name, so a
  row's badge can say plainly `Default`; with one agent the list is what it
  always was.
- **One profile is *the* default, starred.** Each agent keeps its own default
  (the launch override needs one), and exactly one of those is the **app
  default**: the profile a project with no assignment runs under, whichever
  agent's. The star and its row action *Use for new projects* appear only once
  two agents have profiles; with one agent every default is the app default
  and the star would say nothing. Starring writes `agent.default` and the
  agent's `is_default` in one transaction (`set_app_default_profile`).
- **A project runs one profile, and that profile's agent is the project's
  agent** (ADR-0061). `Profile ▸` in the project menu lists every installed
  agent's profiles and moving the tick is how a project changes agent.
- **`+` starts the project's agent.** The control grows a menu — long-press,
  right-click, or the chevron beside it — listing the *other* installed agents;
  picking one starts that agent under its default profile, once, without
  changing the project. The menu is absent while only one agent is installed,
  the same rule `Profile ▸` follows.
- **The session header carries a small monochrome agent mark** beside where the
  profile badge and the checkout are said, with the agent's name as its title.
  Only there: the sidebar rows are a list of sessions and stay one, and the
  project menu already answers "which agent is this project on".
- **A Codex session's status dot** is green while Codex is working or
  thinking, amber when it is ready for input or asking for an approval, and a
  **hollow grey `status-unknown`** when Codex has said nothing — a live PTY
  whose state factorai does not know. Never green by default.
- **Routines can run Codex.** A routine inherits its project's agent; the
  form offers the other installed agents in a select, default *Project's
  agent*.
- **Search and the sidebar show Codex sessions** like any other, once indexed.
  A Codex session's title is its thread name when the user set one in Codex,
  else its first user message, else its id — the same three kinds as today.

### Which agent a project runs

Resolution for a new session, in order (ADR-0061 § Decision):

1. The launch override, when the menu was used: that agent, its default profile.
2. The project's assigned profile: its agent, that profile.
3. The `agent.default` setting — written by the star in Profiles — that
   agent, its default profile.
4. No setting: `claude`. A fresh install runs Claude.

A **resumed** session runs under the profile of its own `discovered_projects`
row, and therefore under that profile's agent, whatever the project is on now —
F25's second rule, unchanged. A resume of a session whose agent is not
installed is refused with the agent's name; the transcript stays readable.

`project_profiles` moves from `UNIQUE (project_id, agent)` to
`UNIQUE (project_id)` (migration 0022). Only `'claude'` rows exist today, so
there is nothing to merge; the migration's test asserts that rather than
handling a case that cannot occur.

### The seam, in this codebase

ADR-0060's four capabilities, and what Codex offers for each (a fifth, usage, is
F36 and ADR-0112):

| capability | Claude Code | Codex CLI 0.155.1 |
|---|---|---|
| **Spawn** | `claude --session-id\|--resume <id> [prompt]` | `codex [resume <id>] -c … [prompt]`, id adopted (ADR-0062) |
| **Discovery** | `projects/<encoded-cwd>/` directories | every rollout's `session_meta.cwd`, grouped |
| **Transcripts** | one event per line | `{timestamp, ordinal?, type, payload}` lines, `response_item` messages |
| **Status** | title glyph (ADR-0015) | title `run-state` word |

`agents/codex.rs` is the second implementor. `agents/mod.rs` gains the
registry and the traits, and its "no `trait AgentStore`" paragraph is replaced
by a pointer to ADR-0060.

### Spawn

**Binary.** `find_agent_binary(descriptor, override)` is `find_claude_binary`
with the name and the candidate list as parameters. Codex's candidates are the
Claude list with `codex` substituted plus `~/.nvm/versions/node/*/bin/codex`,
`~/.npm-global/bin/codex`, `~/.local/share/pnpm/codex`, `/opt/homebrew/bin/codex`.
The version probe runs `codex --version` and reads `codex-cli 0.155.1`
**[source, and observed on this machine]**.

**Environment.** `CODEX_HOME=<profile.config_dir>` when the profile's
directory is not the ambient one, `env_remove("CODEX_HOME")` when it is — the
same rule and the same reason as `CLAUDE_CONFIG_DIR` (F25 § "Why the variable is
removed"). **Codex fails at startup when `CODEX_HOME` names a directory that
does not exist** [source: `utils/home-dir/src/lib.rs` canonicalizes it and
errors], where Claude creates its directory on demand. So `for_spawn` creates
the profile's directory before spawning a Codex session — an empty directory is
what Codex expects to find on first run, and the login prompt it then shows is
the correct outcome. The ambient directory is `$CODEX_HOME` if set, else
`~/.codex`.

**Argv for a new session:**

```
codex \
  -c 'tui.terminal_title=["run-state","thread-id","spinner"]' \
  -c 'mcp_servers.factorai.url="http://127.0.0.1:<port>/mcp"' \
  -c 'mcp_servers.factorai.bearer_token_env_var="FACTORAI_MCP_TOKEN"' \
  ["<prompt>"]
```

with `FACTORAI_MCP_TOKEN=<token>` in the environment. **For a resume:**
`codex resume <id> -c … ["<prompt>"]`, spawned in the session's recorded cwd
(the existing `resume_cwd` rule) and with `-c 'tui.resume_cwd="session"'` so
Codex never raises its own "different directory" prompt [source:
`tui/src/app/resume_config.rs`].

- **`-c` is a dotted TOML override** that parses arrays and inline tables
  [source: `utils/cli/src/config_override.rs`], so no file is written into
  `CODEX_HOME` by factorai (ADR-0004, ADR-0039). **[checked, 0.179.0]**
  With no server in `config.toml`, these overrides alone connected to a
  loopback HTTP MCP server. It verified the bearer header during
  `initialize`, `notifications/initialized` and `tools/list`. A further
  capture forced a per-tool prompt and verified `tools/call` after Allow.
- **`--strict-mcp-config` has no Codex equivalent and none is wanted**: `-c`
  merges over the user's `config.toml`, so their own servers survive.
- **factorai owns the title of a Codex session it runs.** On both new
  sessions and resumes keep `run-state` first and `thread-id` second,
  then include `spinner` so Codex can signal an approval
  ([ADR-0092](adr/0092-codex-approval-titles.md)). The override applies
  only to the launched CLI. The Agents card says so in one line.
- **No policy flags.** `--sandbox`, `--ask-for-approval`, `--full-auto` are
  never passed. Codex's own `config.toml` — the user's, in the profile's
  directory — owns what the agent may do, exactly as Claude's settings own
  Claude's. factorai is not a place a sandbox gets loosened.
- **No `--cd`, no `--worktree`.** The PTY's cwd is the project or the checkout
  (F21), as for Claude. Codex's managed worktrees are a different feature from
  ours and are not used.
- **Prompt as one positional argument**, so a routine's first message arrives
  atomically [source: `codex [OPTIONS] [PROMPT]`, `codex resume [SESSION_ID]
  [PROMPT]`] — the same reason F22 gives for Claude.

**Kill.** ADR-0005 requires cleanup on quit. **[checked, 0.179.0 on macOS]**
SIGHUP ended the interactive CLI and no shared daemon appeared in this
isolated profile. A separate stdio MCP probe ran in its own process group.
It saw EOF and was still alive 500 ms after SIGHUP, then exited on its own
after its programmed two-second delay. Signalling the CLI's process group
alone therefore cannot guarantee cleanup of every descendant. Normal
[stdio teardown](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/rmcp-client/src/stdio_server_launcher.rs)
and a Linux shell's
[parent-death signal](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core/src/spawn.rs#L118-L154)
are separate mechanisms. The probe covered CLI exit only.

### A new Codex session, and the id it gets

ADR-0062 as amended. `+` mints a provisional uuid and routes to it.
The PTY starts `codex` with the title items above. The first title can
be just `Ready`. In the [0.179.0 tool trace](../tests/fixtures/codex/0.179.0/tool.jsonl),
`Ready | <prefix>...` arrived 26 ms later, still before input. The
`thread-id` item contains 29 characters followed by three dots. The
first turn creates the rollout with the complete id in its filename.

Remember the prefix once a title supplies it. On each title change while
unadopted, at most twice a second, look for a rollout whose id starts with
the prefix and whose `session_meta.cwd` matches the session's folder.
Use the first match.
`session:adopted` then rebinds route, tab, pool and store once — **including
the pooled terminal's keystroke target**, which is a lookup by session id read
on every key; left on the provisional id it answers nothing and every key after
the first turn is dropped (found 2026-09-22 on an approval prompt). A Codex
session that exits before its first turn wrote nothing and is not remembered.

The prefix is what answers ADR-0008's "two sessions in one folder" objection:
each PTY carries its own, so two provisional sessions never claim one file.

### Status

The agent descriptor selects the Status capability (ADR-0060, ADR-0082).
Claude uses F10 with an optional structured reply. Codex reports without being
asked, and its title fills the gaps (ADR-0099). An absent capability never
negotiates, and nothing is ever written back to Codex.

#### Reports

**[checked, 0.179.0]** Codex writes OSC 7501 records with `app=codex`
([captures](../tests/fixtures/codex/0.179.0/status.json),
[source](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/tui/src/terminal_program_status.rs)).
One record has no ID and describes the session. A startup dialog has its own,
such as `startup/trust` or `startup/hooks`, and opens before the first title.
Read them with F10's parser and its limits. The first row that applies wins:

| Codex says | `SessionStatus` | request | signal |
|---|---|---|---|
| a dialog record is `blocked` | `waiting_input` | its kind | none |
| the root is `blocked` | `waiting_input` | its kind | none |
| the root is `working`, the title is `Action Required` | `working` | question | none |
| the root is `working` | `working` | none | none |
| the root is `idle`, `done` or `error` | `waiting_input` | none | the same |
| no root yet | the title rule below | | |

The third row is a question Codex asked while it works on. It reports only what
stops it, so the title is the one sign of that question. When the question
becomes what Codex waits for, the request does not change. A dialog record is
cleared by its own ID only, never by the root. The session header shows *Still
working* beside the question (DESIGN.md § Status Dot).

Codex clears its root when it hands the terminal to an editor, and writes it
again after. Keep the last root through a clear: the title left on screen may be
older than it.

What Codex reports depends on its version **[source]**. From 0.174.0 it reports
trust and hook review. From 0.164.0 a blocked root has a kind, and 0.163.0 sends
one without, read as generic input. Before that there is only the title. In
0.179.0 the sign-in screen and the model migration notice have no record and no
title, so the session stays `unknown`.

#### Title

The title always supplies the thread prefix. It decides the state only while no
root is known: for a Codex that sends no report, and before its first one.

Read the first field before ` | `. A trailing spinner and the thread ID
do not affect classification. **[checked, 0.179.0]** With the original
two items, `run-state` and `thread-id`, a new thread wrote `Ready`, `Ready | <prefix>...`,
`Starting | <prefix>...` and `Ready | <prefix>...` before any input.
The rollout appeared on the first turn. The title stayed `Working`
through the visible MCP approval prompt and tool execution, then returned
to `Ready`. That prompt was invisible to the title classifier.

The [0.179.0 title renderer](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/tui/src/chatwidget/status_surfaces.rs#L369-L437)
requires the `spinner` item for `Action Required`. Repeating the same tool
request with the current three items produced alternating `[ . ] Action Required`
and `[ ! ] Action Required` fields, each followed by the thread prefix.
After approval the title returned to `Working` with a spinner. The older
0.155.1 capture also showed a spinner during work. The table maps the
signals received on the PTY.

| title contains | `SessionStatus` |
|---|---|
| `Starting`, `Working`, `Thinking`, `Waiting` | `working` |
| `Ready` | `waiting_input` |
| `Action Required` | `waiting_input` |
| none of these, or no title yet | `unknown` |

Both phases of the blinking `Action Required` title supply the same
`action_required` signal for F28 and F31. `Ready` alone supplies no request.
Neither phase identifies which decision the user faces.

`Waiting` is Codex waiting on the model or a tool, not on the human — the
word is theirs and it means the opposite of ours, which is why the mapping is a
table and not a substring match on `wait`.

Draw `unknown` as the hollow `status-unknown` dot (DESIGN.md § Status
Dot) with the title *live, status unknown*. Codex can show it while
waiting for its first recognizable title. Startup timing varies.
Claude can also show it after a negotiated query or clear (F10). The
blue `background` treatment applies to `working` only, as before.

### Discovery

Codex keeps no per-folder directory. Every rollout lives at
`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local ts>-<uuid>.jsonl` [source:
`rollout/src/recorder.rs` `precompute_new_rollout_path`], and the folder it ran
in is `payload.cwd` of its first line, the `session_meta` [source:
`protocol/src/protocol.rs` `SessionMeta`]. So:

- **`Discovered.key` is the canonical cwd string**, and `real_path` is the same
  value. Claude's key is an encoding of the cwd; Codex's is the cwd. Both are
  opaque foreign keys into the store (ADR-0011) and neither is a project id.
- **The scan walks `sessions/` recursively**, reads the first line of each new
  or grown file, and groups by cwd. A first line that is not a `session_meta`
  is skipped and logged, never guessed at.
- **The watcher watches `sessions/`**, recursively, because `YYYY/MM/DD/`
  directories appear on their own. The 5 s retry for a root that does not
  exist yet (F25) applies: a fresh `CODEX_HOME` has no `sessions/` until the
  first turn of its first session. A nonrecursive watch on `CODEX_HOME`
  also picks up changes and replacements of `session_index.jsonl`, so a title
  can refresh even when its rollout did not change.
- **A running session is also polled.** Codex keeps its rollout open for as long
  as the session runs, and macOS reports a write to an open file only when it is
  closed [measured: 2026-12-24, FSEvents, Codex 0.179.0]. With the watch alone,
  the panel, search and turn counts of a live session stood still until it
  ended. So once a second the watcher compares the rollout of each session with
  a live terminal against the size the index recorded, and reads the new part
  when they differ. It needs the session's row, which the event for a *new* file
  brings: that one arrives while the file is open. It can arrive before the first
  line does, because Codex creates the file and then asks git about the folder
  [source: `rollout/src/recorder.rs`]. Such a file is tried again on the same
  tick until the line is there. A sub-agent has no terminal, so its own rollout
  waits for an event.
- **`archived_sessions/` is not walked.** Codex moves a rollout there by
  rename when the user archives it in Codex [source:
  `thread-store/src/local/archive_thread.rs`]; a session the user hid there is
  hidden here, and `reap_deleted` drops its row on the next pass as it does for
  any transcript that is gone.
- **`state_5.sqlite` is not opened.** It holds `threads(id, rollout_path, cwd,
  title, name, archived, …)` and would make discovery a query [source:
  `state/migrations/`], but it is a WAL database another process writes under a
  schema that has changed 56 times; reading it is a second writer's problem in a
  store that is read-only to us. The rollout files are the source, as Claude's
  are.
- **Compressed rollouts** use `.jsonl.zst`
  [[source](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/rollout/src/compression.rs#L92-L96)].
  The [compression flag](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/features/src/lib.rs#L1674-L1679)
  defaults off. The scanner accepts only `.jsonl`. It currently skips
  compressed files silently. The proposed count on the Agents card is
  still outstanding.

### Transcripts

A rollout line is `{"timestamp": "…", "ordinal": n?, "type": "<kind>",
"payload": {…}}`, with optional metadata. The
[wire enum](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/history/src/rollout_payload.rs#L49-L94)
and [response items](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/protocol/src/models.rs#L1145-L1434)
use snake_case. The reader maps the following fields.

| `type` / payload | Reader behaviour |
|---|---|
| `session_meta` | `id` and `cwd`. See the parent rules below for discovery. |
| `response_item` / `message` with `role: user` or `role: assistant` | A transcript message with `input_text` or `output_text` blocks. |
| `turn_context` | `cwd` updates `last_cwd`. |
| `event_msg` / `task_started` | One turn. `task_complete` does not increment it again. |
| `event_msg` / `item_completed` with a `CommandExecution` or `FileChange` item | Paths for F21, not an event. See below. |
| `response_item` / `function_call`, `local_shell_call`, or `custom_tool_call` named `apply_patch` | The same. |
| Other records and items | Skipped as whole lines. |

In particular `turn_started` and `turn_complete` are
[deserialization aliases](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/protocol/src/protocol.rs#L1589-L1603).
A tool can appear as `function_call`, `local_shell_call` or
`custom_tool_call`. The 0.179.0 fixture recorded `custom_tool_call` and
`custom_tool_call_output` around the HTTP call. Neither is a transcript message.
Inside `event_msg` / `item_completed`, a separate
[turn item enum](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/protocol/src/items.rs#L56-L91)
preserves `UserMessage`, `McpToolCall` and `AgentMessage`. Counting those
as transcript messages would duplicate the captured turns.

- **Tool calls give F21 its paths, and are not events.** The number of events
  before a reply is part of what `session_activity` remembers as read (ADR-0083),
  so counting more of them on a reparse would show every Codex session as unread.
  They change no turn count, search result or transcript page.
- **The record of a finished command is what a code-mode session gives.**
  **[checked, 0.179.0]** With a model in code mode the call is a
  `custom_tool_call` named `exec`, whose input is a JavaScript program. It often
  takes its command and directory from a helper that an earlier program stored, so
  neither is in its text. The `CommandExecution` item that follows holds the final
  `command` and its `cwd`, a `file:` URI. A `FileChange` item holds the absolute
  path of each file a patch changed, and where it moved to. The [two recordings](../tests/fixtures/codex/0.179.0/worktrees/)
  have both kinds of call.
- **The plain calls are read too**, because a `legacy` history keeps no such items
  [[source](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/rollout/src/policy.rs#L247-L298)]:
  the `cmd` or `command` and the `workdir` of a `function_call`, the `action` of a
  `local_shell_call`, and the file header lines of a patch. A call that names no
  directory ran in the thread's folder, the latest `cwd` the rollout gave. An
  `exec` program is not read, so a session in code mode with a legacy history
  gives no paths.
- **When a command counts depends on which of the two it is.** Codex writes a
  plain call before it runs, so its paths count at once, and also when the human
  then declines it, as for Claude. A command from an `exec` program counts once it
  finishes.
- **Messages are read from `response_item` only.** In legacy history mode Codex
  also persists `event_msg` `user_message` / `agent_message` lines [source:
  `rollout/src/policy.rs`]; indexing both would double every message in FTS.
  **[checked]** A new thread in 0.155.1 is `history_mode: "paginated"` (the
  source reading said legacy), where those events are not written and the
  `event_msg` kinds are `task_started`, `item_completed`, `token_count`,
  `turn_aborted`, `task_complete`, `thread_settings_applied`; `response_item`
  is written in both modes, which is why it is the one read. Wire spellings are
  snake_case; a user message's blocks are `input_text`, an assistant's
  `output_text`. **Two user-role lines are Codex's context, not the person's**,
  and are dropped from titles and search: the `# AGENTS.md instructions for …`
  injection and the `<environment_context>` block that opens every thread.
  Developer-role messages are dropped too.
- **`sessions.id` is the uuid in the filename**, which is also
  `session_meta.id`. The filename's timestamp is Codex's local clock at
  creation and is not stored; `created_at` comes from `session_meta.timestamp`
  as it comes from the first event for Claude.
- **`sessions.transcript_path` is new** (migration 0022, nullable). Claude's
  path is derivable and the column stays NULL for it; Codex's is not, and the
  indexer writes it. `Transcripts::locate` reads the column first and derives
  second. This is the one storage change ADR-0060 says the seam needs.
- **Resume appends to the same file** [source: `recorder.rs`
  `open_rollout_for_append`], so the incremental index by `indexed_bytes`
  (PERF-03) works unchanged. A **fork** writes a new file with
  `forked_from_id`; it is a new session that happens to share history, and it
  is indexed as one.
- **Title.** `ai` when `$CODEX_HOME/session_index.jsonl` — append-only
  `{"id","thread_name","updated_at"}`, newest line wins [source:
  `rollout/src/session_index.rs`] — names the thread: **[checked]** the fixture
  has Codex's auto-title there (`Reply with pong`). An index entry is not
  guaranteed: factorai-launched Codex 0.155.1 sessions observed later on
  2026-09-22 had none after multiple turns, and their `state_5.sqlite`
  `threads.title` matched `first_user_message`, so it offered no better
  generated title. `derived` from
  the first user message that is not injected context otherwise; the id as the
  last resort. `custom` is not produced today: a name the user sets in Codex
  lands in the same file and is indistinguishable from the auto-title. The
  index file is small and read whole on each scan of that profile. Codex's
  `<image name=[Image #…] path="…">` attachment wrappers, their `</image>`
  closing tags, and the adjacent `[Image #…]` labels are removed from both
  that thread name and the first-message fallback before choosing a display
  title. The user's words after an image supply the name; an image-only name
  falls through to the first message with words, then the id. A label used in
  ordinary prose is kept.
- **Sub-agents.** Read `parent_thread_id` from the rollout header or
  `source.subagent.thread_spawn.parent_thread_id`. An explicit sub-agent
  source (`source.subagent`, `source: "subagent"` or `thread_source: "subagent"`)
  without a parent uses the root `session_id` when distinct. Otherwise
  show a read-only orphan. A shared title, history or `forked_from_id`
  alone never marks a child. See the [Codex metadata types](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs).
  Apply F2 and F3 to cached rows too, clearing stale unread activity. Skip
  children during title adoption and refuse to resume them even if a stale
  tab requests it before reindexing.

### Storage

- `profiles.agent` is written from the form (ADR-0061 § 5); still `'claude'`
  or `'codex'` and nothing else. When the binary probe first finds Codex,
  it seeds the default profile at the ambient Codex directory and asks the
  watcher to take on the store and scan it, so existing and new sessions
  are indexed in the same app run.
- `project_profiles`: `UNIQUE (project_id)` replaces `UNIQUE (project_id,
  agent)`. Column set unchanged; the triggers stay.
- `sessions.transcript_path TEXT NULL`.
- `routines.agent TEXT NULL` — NULL inherits the project's agent at fire time.
- `settings`: `agent.default` (`claude` | `codex`; no row means `claude`,
  and starring a Claude profile deletes the row rather than writing it) and
  `codex.binary` beside `claude.binary`. `Profile.is_app_default` is computed
  from it on every `list_profiles`, never stored on the row. `SettingKey` grows two variants,
  `AgentDefault` and `CodexBinaryPath`, one per key, because the column name is
  what an operator sees in `sqlite3` and a parameterised key would make the
  closed enum a string.

All in migration 0022, `0022_agents.sql`.

### Settings — the Agents section

Replaces § F11's Claude section; `?settings=claude` keeps working as an alias
for `?settings=agents` so existing links do not fall back to the first section.

- **One card per agent in the registry**, in registry order, **collapsed by
  default**: the header carries the agent's mark and name, the version and an
  `ACTIVE` / `NOT DETECTED` badge, which is the answer you opened the section
  for. Expanded (click, or Enter on the focused header; open by default when an
  override is set or a newer release is known) it shows *Detected: `<path>` — `<version>`*, or *Not found*,
  or *Found, but it reported no version*; the override field with the detected
  path as placeholder (never prefilled — F11's trap, unchanged); the F11
  blur/Save rules verbatim, parameterised on the agent. `check_agent_cli(agent)`
  and `validate_agent_binary(agent, path)` replace the two Claude-named
  commands; the Claude names stay as thin aliases for one release.
- **An agent that is not found** keeps its card, greyed, with the override
  field live — pointing factorai at a binary the probe missed is the reason the
  field exists. Its profiles stay listed in Profiles with *agent not found*
  beside them.
- **Its header also has Install**, beside the toggle and not in the body, so that
  it shows with the card collapsed. Not while an override is saved: the card then
  says that nowhere else is searched, and to clear it and save to install from
  here.
- **Running sessions are unaffected**, said on every card as F11 said it once.

### Installing an agent

[ADR-0127](adr/0127-an-agent-is-installed-by-its-vendors-own-installer.md). Two
doors, the agent's card and the first-run hero (F1), and one dialog from the
question to the answer.

| | Claude Code | Codex |
|---|---|---|
| Linux, macOS | `curl -fsSL https://claude.ai/install.sh \| bash` | `curl -fsSL https://chatgpt.com/codex/install.sh \| CODEX_NON_INTERACTIVE=1 sh` |
| Windows | `irm https://claude.ai/install.ps1 \| iex` | `$env:CODEX_NON_INTERACTIVE=1; irm https://chatgpt.com/codex/install.ps1 \| iex` |

1. **Confirm.** The exact command, the site it downloads from, and that it can
   change the shell's startup files, or the user's `PATH` on Windows. Nothing
   runs before **Install**. In a WSL window it says that it runs in that
   distribution, by name.
2. **Running.** What the installer prints, in a read-only terminal that Tab goes
   past. Escape, a
   click outside and a close button do nothing here: the only way out is
   **Cancel**, which stops the installer and everything it started. So does
   quitting. A window that reloads finds the run again.
3. **The answer**, with the output still there:
   - *Installed*: the finder sees the agent. The card, the hero and the `+` menu
     have it at once, with no restart. When the installer ended with an error or
     was cancelled after the agent was in place, the text says so.
   - *Not found*: the installer finished, and the finder still sees nothing.
     **Set its path** opens Settings → Agents.
   - *Not installed*: it ended with an error, a failed download included, or
     could not start. **Try again** runs it again.
   - *Cancelled*: part of it can be on the computer already.

The command stays on screen throughout, with Copy. The agent is looked for after
every end, since an install that was cancelled late can have worked.

Signing in is the agent's own, in its first session.

**In a WSL window all of this is about the distribution** (#307, ADR-0098), and so are
the two sections below. The distribution's backend finds, installs, checks and updates
its own agents, with the commands and the feeds of Linux. The installers need `curl`
there, and a distribution without it gets the shell's error. Closing the window ends a
run, as quitting does. A run also ends when WSL disconnects, and the dialog then says
that it failed, so that **Reconnect** can be reached. Windows and each distribution have
their own agents: one is not offered, checked or updated from another's window.

### An agent with a newer release

**Issue #306, 2027-01-02.** The decisions are in
[ADR-0128](adr/0128-an-agents-latest-version-is-asked-of-what-installed-it.md).

factorai checks each installed agent on launch, every six hours and on *Check again*
(F14), and again when its override is saved. A check reads the installed version anew,
finds what owns the install, and asks that owner's feed for its latest version.

| Owner | How it is told | Upgrade command |
|---|---|---|
| The vendor's installer | the folder it keeps versions in | `claude update`, `codex update`, or the installer's for a Codex before 0.126.0 |
| npm, pnpm, Bun | the package's folder under `node_modules` | the manager's global install of the tag that is followed |
| Homebrew | the `Caskroom` folder, which names the cask | `brew upgrade --cask <cask>` |
| WinGet, apt, dnf, apk | its package folder, or its record of the package | its upgrade of that package |
| mise | its `installs` folder | `mise upgrade <tool>`, or none for a shim that does not say which tool |
| asdf | its folder | none |
| Unknown | anything else, and a path that names one version | none |

- **The card** has the newer version beside the installed one in its header,
  `2.1.0 → 2.3.0`. Expanded, it says what the agent was installed with and shows the
  upgrade command with **Copy**.
- **An owner that is not asked** is named with its command, and the card says that
  factorai cannot ask it. **An unknown owner** says so and has no command.
- **Updates turned off** in Claude Code's settings (`DISABLE_UPDATES`): nothing is
  asked, and the card says they are off.
- **A version the organization does not allow** (`requiredMaximumVersion`) is not
  announced. Claude Code would not update to it, and would not start above it. The card
  says so and has no command.
- **Offline, or a feed that answers something else**: nothing is said, the card still
  has the command, and an update found before stays. It goes when the installed version
  or its owner changes.
- **A binary that is missing or mute for one check** is most likely being upgraded at
  that moment. What was known of it stays, for the card and for the launch menu.
- **Claude Code updates itself** in the background. Opening the list reads the
  installed versions again, without the network, and checks an agent whose version
  moved.
- **An older version is never offered**, which a move from the latest channel to
  stable would otherwise do. The card then says that the install is ahead of its
  channel and has no command, because the command would go back.
- **The list stays open when its last row goes**, and says *Nothing to update.*
- **A WSL window checks the agents of its distribution**, while it is open.

**Backend.** `check_agent_update(agent)` returns an `AgentUpdateCheck`: the probe's
status, the owner, the command, one of `available`, `current`, `ahead`, `held`,
`unanswered`, `off` or `unchecked`, and the newer version. Also whether factorai can
run the update (`ready`, `tooOld`, `notWritable`, or null), and whether that restarts a
background server.

### Updating an agent

[ADR-0129](adr/0129-an-agent-is-updated-by-its-own-updater.md). A card with a newer
version has **Update** beside its command when the vendor's installer put the agent
there. It runs that command, in the dialog of an install.

- **It starts at once.** The command is beside the button, so there is nothing to confirm.
  It asks nothing while it runs, since its output takes no typing. Codex's can add its
  folder to a shell's startup file, as its install does.
- **Running sessions are unaffected**, and the card says so. When Codex has a background
  server, the card says instead that Update restarts it if it is running, and that the
  sessions attached to it can be interrupted. Update then asks first if a Codex session
  is working or waits on its own background process. It also asks when the server was set
  up after the last check, which the card does not know yet.
- **The output and the command stay** until the dialog is closed. **Cancel** stops the
  update and everything it started, and so does quitting. A window that reloads finds
  the run again.
- **The answer is the version**, read again when the run ends:
  - *Updated*: the version moved. The card and the badge are clear at once. When the
    run ended with an error or was cancelled after that, the text says so.
  - *Not updated*: it ended with an error, could not start, or finished at the same
    version. **Try again** runs it again.
  - *Cancelled*: the version that was there still is.
  - *Ended*: the window reloaded during the run and the feed does not answer, so nothing
    says whether the version moved. The dialog gives the version installed.
- **No Update, and the reason**, on the card of an install that factorai cannot
  update: a folder of it cannot be written, or the agent is a Codex before 0.126.0,
  which has no update command.
- **The command names Codex's home** when its install is not in `~/.codex`:
  `CODEX_HOME='<home>' codex update`, or PowerShell's form on Windows. Without it Codex
  does not find its own install.
- **No Update for a package manager's install.** Its command is to copy.

**Backend.** `update_agent(opts, mayRestartServer)` takes the agent, as `install_agent`
does, and decides again from the disk what runs. It answers `null` and starts nothing when
the update would restart a background server and `mayRestartServer` is false.

### An agent that is not installed

- Absent from the `+` menu and from the routine form's select.
- A project whose assigned profile's agent is not found: `+` is disabled with
  *Codex is not installed — set its path in Settings → Agents*; the override
  menu still offers what is installed.
- Its sessions stay in the sidebar and in search. Opening one shows the
  transcript viewer as for any session that is not live; **Resume** is disabled
  with the same sentence.
- A routine pinned to it fails its fire with `last_error` naming the agent,
  the same path as a missing binary today.

### Deleting a Codex session

ADR-0027 still applies. Move the rollout to the OS trash and let the next
reap remove the session row. **[checked, 0.179.0]** After a manual move
out of `sessions/`, the scratch profile retained the thread in both
`session_index.jsonl` and `state_5.sqlite`. The active `codex resume`
picker omitted the missing rollout, also excluded the archived one and
successfully opened the surviving renamed thread. No index or database
repair was needed.

### The IDE bridge, and what Codex gets instead

The bridge is Claude-only, deliberately (ADR-0060 § "What is deliberately not
a capability"): `codex` has no lockfile protocol, no `ide` server role and no
`at_mentioned`, so nothing is written into `CODEX_HOME` and no
`CLAUDE_CODE_SSE_PORT` reaches it. Checked in the 0.155.1 binary on
2026-09-22. Of the bridge's two directions, one has a Codex substitute and
one does not:

**Add to agent context — yes, through `codex queue`.** Codex takes a user
message into a running thread from outside: `codex queue --thread <id>
--message <text>`. **[checked]** Delivered into a live TUI; when the thread is
idle it starts a turn at once, and the text lands verbatim as a user turn.
So `ide_mention` on a Codex session runs that command, under the session's own
`CODEX_HOME` and in its folder, with one message: an intro line and one
`@path#Lstart-end` per mention, the path relative to the session's folder when
it is inside it. Two things differ from Claude and the spec says so: the
thread's own id is required, so a session Codex has not named yet (before its
first turn, ADR-0062) refuses with *Codex has not named this session yet —
send it a first message, then add context*; and a mention is a **turn**, not a
composer insert — Codex answers it, which is why the message says no action is
needed unless asked. Paths are scope-checked against the session's checkouts
exactly as the bridge's are.

**`openFile` — no.** Claude's CLI calls it when Claude reads a file; nothing in
Codex fires on a read. Two substitutes are recorded in roadmap item 38 (#31) and not
built: an `openFile` tool on factorai's own MCP server (a model decision, not a
follow), and tailing the session's rollout for `custom_tool_call` paths (a
follow, about a second late). The `/ide` status badge stays Claude-only.

### Edge cases

- **Two agents, one folder.** A folder with Claude transcripts and Codex
  rollouts is one project (ADR-0011) with two `discovered_projects` rows, one
  per (profile, agent); its sessions interleave by time in the project view.
- **A Codex session opened in a terminal outside factorai while its tab is
  live.** Codex's writer lock makes the outsider read-only [source:
  `rollout/src/writer_lock.rs`]; nothing for factorai to do. The reverse —
  factorai resuming a session open elsewhere — is Codex printing *This thread
  is open elsewhere*; factorai's own live-session guard already focuses the
  tab instead of spawning when the session is live *in factorai*.
- **`--session-id` shape check on the wrong agent.** `session_flag` is
  Claude's `Spawn` and unreachable for Codex; a test asserts the Codex argv
  never contains `--session-id` or `--resume`.
- **Provisional session, app quits.** The PTY is killed like any other; no
  row was ever written, so nothing dangles.
- **Adopted id collides with an indexed session** (a resume the user typed
  into a fresh `codex` by hand). The adoption finds a row; the provisional
  session becomes a live view of that session, which is what it is.
- **A profile directory is created by `for_spawn` and Codex then refuses to
  start** (not logged in). The PTY shows Codex's login flow; the directory
  stays, empty but for what Codex wrote. Not an error state.
- **The user's `config.toml` sets `tui.terminal_title = null`.** Overridden by
  `-c` for sessions factorai runs; their own terminal keeps their setting.

### Backend

New: `agents::registry()`, `agents::codex`, `find_agent_binary`,
`check_agent_cli(agent)`, `validate_agent_binary(agent, path)`, `session:adopted`
event, `SettingKey::{AgentDefault, CodexBinaryPath}`, `routines.agent`,
`sessions.transcript_path`, migration 0022; later `agent_installer(agent)` and
`install_agent(opts)` (§ "Installing an agent"), and `update_agent(opts)`
(§ "Updating an agent"). Changed: `SpawnOpts` gains `agent:
Option<AgentId>` (the launch override; `None` resolves per § "Which agent a
project runs"); `start_session` returns `{ id, provisional: bool }`;
`for_spawn` returns the profile *and* the agent. `03-backend-rust.md` §
"Session ids" and § `find_claude_binary()` are amended in the same commit.

**Roadmap.** Item 38, rewritten as slices.

---

## F31 — Desktop notifications

**Issue #30, specified and shipped 2026-12-20.** The decisions are in
[ADR-0079](adr/0079-desktop-notifications-go-through-one-queue-in-the-renderer.md)
and [ADR-0097](adr/0097-a-blocked-session-and-a-finished-turn-are-two-notifications.md),
which split a blocked session from a finished turn on 2026-12-22.

**What it solves.** F10's dot says which session wants you, inside the window.
When you are in another window, nothing says it. This feature tells the OS, so
that an agent that stopped while you were elsewhere reaches you there.

### What sends one

Four kinds today, all from sessions:

| Kind | Fires when | Default |
| --- | --- | --- |
| `session-blocked` | a new explicit request: a question, permission, sign-in or input that Claude (ADR-0082) or Codex (ADR-0099) reports, or the `Action Required` title of a Codex that reports nothing | on |
| `session-needs-input` | a session reaches `waiting_input` from `working` or `awaiting_process` with no request: its turn is over | off |
| `session-exited` | a session's process ends by itself | on |
| `session-awaiting-process` | a session reaches `awaiting_process` from `working` | off |

- An explicit request bypasses boot suppression, even for folder trust.
  Announce it once per change of reason, as `session-blocked`. Check that the
  same PTY still has that request when the batch fires. A session renamed
  while its request is held (ADR-0062) is announced under its new id. Shell
  changes during the request and its dismissal alone send nothing. A subsequent
  turn ending or background command completing follows the normal rule. Never
  send text supplied by an OSC.
- **"By itself" is Rust's `killed` flag on `terminal:exit`.** A close, a restart,
  a delete and the quit are all `killed: true` and are never announced: each is
  something you just did.
- **`session-needs-input` is off by default** (ADR-0097). The unread ring says
  it inside the window until you get there, and a finished turn is not a reason
  to leave what you are doing. The id is older than the split and is a stored
  key, so whoever had switched it off keeps it off. A question the agent asks in
  plain prose is a finished turn: nothing reports it as a request.
- **A finished turn with a message queued behind it sends nothing** (F3,
  ADR-0116), of either kind above that says a turn is over. The one that empties
  the queue does, and so does the one that pauses it, or that leaves a prompt the
  queue cannot use. A queue that stops because a message could not be sent, or
  ends on one that started no turn, is announced as `session-needs-input`.
- **`session-awaiting-process` is off by default** because that state is the
  calm one on purpose (ADR-0077): nothing is asked of you and the agent wakes
  itself.
- **A session with no tab notifies like any other.** The trigger reads
  `terminalStore.bySession`, the record of every live session, and never the tab
  strip (F22, ADR-0026). A routine's session is the case this is most useful
  for.
- **A routine firing sends nothing** (F22). Its session reaching one of the
  states above does.
- **A footer shell sends nothing.** It has no session.
- **A Codex session is announced like any other**, folder trust and hook review
  included. Its status comes from its reports (F30, ADR-0099). A question it
  asks while it works on is announced once, when it is asked. An approval that
  follows is another request, the question coming back after it is not, and a turn that ends with the question unanswered is a
  finished turn. It is `unknown` only between spawn and its first report or
  title, and `unknown` is never an edge, so its boot is silent without the
  duration rule below.
- **A Codex that sends no report has only its title** (ADR-0097). `Action
  Required` is then a request with no reason, `Ready` after it is a finished
  turn, and its startup prompts are not announced.

### What does not count as an edge

- **The first status a window sees for a terminal.** There is no edge without a
  before. This covers a spawn, and a reloaded window adopting terminals that
  were already running: it announces their next change, not their current
  state. An adopted terminal's next change is announced however soon it comes:
  the boot rule below is for a spawn's seed, and what a reload adopts is a
  status Rust reported.
- **A boot.** A PTY is `working` from spawn until its first title (F10), and
  Claude's first title is the idle one, about two seconds in on a warm machine
  (`scripts/qa/osc-probe.sh`). The edge out of a terminal's **first** `working`
  spell is ignored when that spell lasted under 10 seconds. A session whose
  first title is already the spinner has a first spell as long as its first
  turn, and is announced when that turn outlasts the 10 seconds. Generous on
  purpose: a false "waiting for input" from every routine on a slow morning is
  the banner that teaches people to ignore the rest.
- **`waiting_input` to `awaiting_process`.** That is the idle watch
  reclassifying an idle session.

### The rules every notification goes through

- **Its switch.** A master switch and one per kind, in Settings › Notifications
  (F11).
- **Coalescing.** The first notification opens a fixed 1.5 second window, and
  everything arriving inside it leaves as one banner. A later one about the
  same session replaces the earlier one. The window is fixed, not restarted by
  each arrival, so a steady trickle cannot postpone the banner.
- **Still relevant when the window closes.** Dropped then: a session that has
  moved on from the state it was announced for (it reported `waiting_input` and
  is `working` again), and **the session on screen**: the window has focus and
  its route shows that session. A focused window showing a different session
  still gets the banner, and so does an unfocused or minimised one.

### The banner

- **One session:** the title is the session's title, the body is what happened
  and the project: `Waiting for input · acme-api`. A session too new to have a
  title is named for its routine and start time when a routine started it
  (F22), and `Session <first 8 of its id>` otherwise.
- **Several:** the title is `3 sessions want you`, and the body is one line
  each, `project · session: what happened`, for the first four, then
  `and N more`. Explicit requests come first.
- A request says `Permission needed`, `Question to answer`, `Sign-in needed` or
  `Input needed`, or `Decision needed` when only a Codex title asks. The usual
  texts are `Waiting for input`, `Session ended` and
  `Waiting on a background process`, the last being the status tooltip's own
  wording.

### The click

- **A banner about one session** brings the window forward, un-minimising it
  first, and opens that session's route. For a session with no tab that is the
  same act as opening it from a list, tab included. The navigation keeps the
  URL's search, so a Settings modal that was open stays open with its draft
  (F11).
- **A summary** brings the window forward and opens nothing. Choosing one of
  several is the human's call, and the sidebar's dots show which.
- Bringing the window forward is the `focus_window` command, not the window
  API. On GNOME the API's un-minimise is ignored for a minimised window and its
  focus call is skipped while the window is minimised, so the two wait on each
  other; the command also asks GTK to `present` the window, which is the
  request a window manager honours.
- A compositor may still refuse to give focus to a window that did not ask
  through a gesture it recognises. Each step is its own best effort, so a
  refusal of the last still leaves the window raised.

### Permission

The app never asks. macOS asks by itself the first time a notification is
delivered, so never at launch. After a refusal macOS drops every later
notification silently, and the plugin reports the permission as granted on
every desktop, so **the app cannot know and shows no "blocked" state**.
Settings › Notifications has a **Send test** button and one line saying where
the OS keeps its switch; that is the whole answer to a declined prompt.

**"Sent" means the request was accepted, not that a banner appeared.** The
plugin delivers on a thread of its own and reports nothing back from it, so a
desktop with no notification server answers the same as one that showed the
banner. The button's error line is for a request that was itself refused, by
the capability or by the bridge.

### Adding a notification

Notifications are a queue any part of the app can send through, with sessions
as its first source:

1. add a row to `NOTIFICATION_KINDS` in `lib/notifications.ts`: an id, a
   source, a default, and the label and description of its switch;
2. call `notify()` from `hooks/useNotificationCenter.ts` with a notice of that
   kind: a subject, a title, a body, a summary line, what a click opens, and a
   `stillRelevant()`.

The switch appears in Settings by itself, stored as an override of the table's
default, so the new kind starts at its default for everybody. A click target
that is not a session is a new member of `NotificationTarget` and a branch in
the centre's click handler. A source whose kinds do not share a summary title
with sessions adds its wording to `SOURCE_SUMMARY`; a summary of mixed sources
is titled `N notifications`.

### Backend

`tauri-plugin-notification`, registered in `lib.rs`, and one command of ours,
`focus_window`. No event. The renderer sends with `plugin:notification|notify`,
hears clicks through the plugin's `actionPerformed` listener, and answers one
with `focus_window`. See [`03-backend-rust.md`](./03-backend-rust.md)
§ "Permissions" for the grants.

### Edge cases

- **A session needs you and then exits inside one window** → one banner, about
  the exit.
- **You open the session while its notification is held** → no banner.
- **Notifications switched off while one is held** → no banner; the switches
  are read when the window closes.
- **The window reloads while a notification is held** (ADR-0059) → it is lost.
  The dot is not.
- **The projects or sessions list is not in the cache yet** → the project is
  named `factorai` and the session by its short id. A banner is not worth a
  round trip.
- **A banner's request was refused** → logged, nothing shown. The dot was
  already the signal. A banner the desktop dropped after accepting the request
  is not something the app hears about: see Permission.
- **A dev build on macOS** → the banner is attributed to Terminal, because the
  plugin sets that identifier under `tauri dev`.

### Not in this feature

Sound, muting per project, a dock or taskbar badge, an in-app history of what
was sent, and `needs_permission` as its own state (F10 § "Considered and not
built").

---

## F32 — The command palette

**Decided in ADR-0081**, which supersedes ADR-0046's `Mod+K` / `Mod+F` part,
and **ADR-0087** for its actions.

`Mod+K` (`Cmd+K` on macOS, `Ctrl+K` on Linux and Windows) opens a centred dialog
with one field. Typing matches sessions, projects, routines and actions; arrows move,
Enter runs, Escape closes and gives focus back to what had it, the terminal
included. The chord fires over a focused terminal, which gives it up (F28).

**Three ways in, one dialog.** The chord; the **Search** button at the top of
the sidebar, where the search field used to be, showing the chord in force;
and the collapsed rail's search icon. None of them expands the rail.

### What it lists

- **Sessions**: title (or the short id while untitled, as the sidebar row
  shows), the project's icon and name, and the status dot when the session is
  open or running. Sub-agent transcripts are not listed: they open under their
  parent. **A session is found by its title or by what was said in it**: there
  is one kind of result, a session, never a separate "transcript" one.
- **Projects**: icon and name.
- **Routines**: name and project, with "off" when the routine is switched off.
- **Actions**: the keymap's actions that mean the same thing wherever focus is,
  each with its glyph and, when bound, its chord as Settings › Keyboard shows
  it. One registry (`SHORTCUT_SPECS`, F28) declares them: New session in the
  active project, New session in…, Next session needing attention, Toggle the
  file panel, Toggle the sidebar, Next / Previous tab, Open a terminal, Add a
  project, Go to Routines, Switch theme, Switch chat width, Open settings, Quit
  factorai. Search,
  Find in the viewer, Close the focused tab and Switch to tab 1–9 act on what
  has focus, and stay chord-only. **An action is listed only while it can
  run**: New session and Open a terminal need a project in front (the second,
  its shell footer), Next / Previous tab another session tab to step to.
  Quit is listed on macOS too, without a chord: the menu owns `Cmd+Q`.

**An empty field** leads with F28’s ordered sessions needing attention,
including the current one. Show the reason beside each. Follow with up to
eight other recent sessions and eight projects by recent activity.
Routine definitions appear only for a query. Last, a short Actions group: New
session in the active project, New session in…, Open a terminal, Add a project,
each when it can run.

**Typing** matches every session in the workspace, not only the recent ones,
and every project and routine. The match is fuzzy: every character in order,
ignoring case, contiguous runs and word starts ranked higher, recency and then the
shorter label breaking ties ("new session in" means *New session in…*). Every word of the query must match; a word may match the row's project
name instead, at half weight, so "site fix" finds *Fix the header* in
`website`. Each group is capped (50 sessions, 10 projects, 10 routines,
10 actions): a query that matches more needs another word.

**The group holding the best match is drawn first**, scored the same way for
every group, ties in the fixed order: sessions, projects, routines, actions.
So "sett" leads with Open settings and a session's own title leads with its
session. A session found only by what was said has no title score and does
not pull its group up. The selection starts on the first row drawn.

**What was said** comes from the full-text index (F4, `search_sessions`), asked
once typing pauses for 200ms. The sessions it finds that the title match did
not join the Sessions group under the title matches, in the index's order, at
most 20 of them, each once. Such a row carries a second line, the excerpt that
matched, which is why it is there. A hit whose session the palette cannot
place (a sub-agent's, or one in a project no longer in the workspace) is left
out.

**No match** says so, once the full-text answer is in, so a query that matches
only by what was said does not flash "no match" first.

**A footer names the keys**: `↑↓` Navigate, `↵` Open, `Esc` Close. It is part
of the primitive, so every type-to-jump surface carries the same strip.

### What Enter does

- **An attention row** in the empty field follows F28, including the
  read-only path for a stopped target. Recheck the target before acting.
- **Other sessions**, including typed results, keep the ordinary open
  behaviour. A session with a stopped tab is restarted
  first, as next / previous tab do (F16); a session with no tab opens as a
  sidebar click opens it.
- **A project** opens its page.
- **A routine** opens its project's Routines tab with the routine in the editor
  (`?tab=routines&routine=<id>`, cleared once the editor is open, as `new` is).
- **An action** does what its chord does (ADR-0087): the palette closes, focus
  goes back to what had it, then the handler the chord calls runs.
- **New session in…** keeps the palette open and swaps its list for the
  projects to start in, most recent first, filtered as you type. Enter starts
  a session there, as the project's New session does; Backspace on the empty
  field goes back to the search; Escape closes. Its footer reads `↑↓` Navigate,
  `↵` Start, `⌫` Back, `Esc` Close. Bound to a chord, the action opens the
  palette at this step.

Focus goes where a session, project or routine row took you; Escape and an
action hand it back first.

### Built from

- `@factorai/ui`'s `Command` primitives, on `cmdk` with its filter off. The
  next type-to-jump surfaces (#20 files, #21 content, #22 symbols) are separate
  dialogs on the same primitive, not modes of this one.
- `lib/paletteRank.ts`: the ranking, pure and tested.
- `list_palette_items` (`03-backend-rust.md`): every session and routine in the
  workspace in one read, fetched each time the palette opens. Projects come
  from `list_projects`, already cached; status from the terminal store.
- `store/actionRunnerStore.ts`: the handler each action's owner claimed through
  `useShortcuts`, bound or not, and only while that owner is mounted
  (ADR-0087). The palette lists from it and runs it.

## F33 — Pull requests

**Decided in [ADR-0082](adr/0082-forges-are-read-through-their-own-cli.md)**:
forges are read through their own CLI, and factorai stores no credential.
Issue #92; the agreed scope is on the issue.

A session's work usually ends in a pull request, and the agent often opens it
itself with `gh pr create`. This feature shows, beside the session, the PRs
for the branch its checkout is on and the ones linked to it: their state, their
checks and their review. It only reads.

**Out of scope** (owner decision, 2026-12-21, closing #32): creating or merging
a PR from factorai. Opening a PR is the agent's job, through `gh pr create` or
`glab mr create`; merging stays on the forge, one click away through **Open in
browser**. Reading a PR's review threads in the app is #173, undecided until the
need is proven.

GitHub through `gh`; GitLab through `glab` (#142), on the same model. A GitLab
pull request is a merge request, and the tab says so: see § GitLab.

### Which PRs belong to a checkout

**A PR belongs to a checkout when its head is the checkout's branch.** The
checkout is the one the panel shows (F21): the session's own worktree when a
session is in front, otherwise the project's main checkout. It is never the
repository's `HEAD` in general, which may belong to a checkout nobody is
looking at.

- **The branch name GitHub knows**, which is the name `git push` gives it: the
  local name. A branch made with `git worktree add -b feat/x origin/main` tracks
  `origin/main` and is still looked up as `feat/x`. Only `push.default =
  upstream` (or `tracking`) pushes under the upstream's name, and then that name
  is asked for. Corrected in review on 2026-12-21: this first read the
  upstream's name, which asked for `main` on every new worktree branch.
- **Every PR on that branch is listed**, from `gh pr list --head <branch>
  --state all`: open ones first, then by last update, newest first, up to 50.
- **Which repository is asked is `gh`'s call.** `gh` runs inside the checkout,
  so its default-repo rule applies to a fork with an upstream, and
  `gh repo set-default` is how the human changes it. When `gh` will not pick,
  the answer says so.
- **A PR is this branch's when its head lives where the branch is pushed.**
  `--head` matches by branch name only, so a checkout on `main` would otherwise
  list every fork's PR from its own `main` (found in the real window on
  2026-12-21, on this repository). The push remote is `branch.<name>.pushRemote`,
  then `remote.pushDefault`, then the upstream's remote, then `origin`; its URL
  names `owner/repo`, and a PR is kept when `gh`'s `headRepositoryOwner` and
  `headRepository` match it. A fork contributor pushing to their fork therefore
  sees their own cross-repository PRs and not the parent's namesakes. When either
  side is unknown, only PRs whose head is in the base repository are kept.

The answer also names the checkout's own **repositories**, its remotes', by host and
path and in every state, so that a PR of any other can be shown with its name.

### Which PRs are linked to a session

**Decided in [ADR-0101](adr/0101-a-pull-request-is-linked-by-what-made-it-not-by-a-mention.md)**
(#143). A session can open a PR from another branch, in another repository, or in
a worktree that is gone. Those are **linked** to it, whatever its checkout is now:

| How | What the card says |
|---|---|
| Its transcript: `gh pr create`, `gh pr new`, `glab mr create` or `glab mr new` printed the URL alone on a line, or Claude Code wrote a `pr-link` event | Linked from the transcript |
| The human pasted the URL in the tab | Linked by hand |
| The agent called `linkPullRequest`, when asked to or for a PR it works on and did not create | Linked by the agent |

- **A PR that is only mentioned is not linked**: one the agent listed, read or
  quoted, or whose URL is in a prompt. One command that both creates a PR and lists
  others by their URL alone links them all.
- **A PR of `owner/repo` is not linked from a transcript.** It is the example in a
  CLI's help: Claude Code writes a `pr-link` for the URL that `gh stack link --help`
  prints.
- **A sub-agent's PR** is linked to the session that started it.
- **Unlink holds.** Only the human brings the PR back, with Undo or by its URL, not the
  transcript, however often it is read, and not the agent, by any URL of it that
  the session was linked by. The agent has no tool to unlink (ADR-0028).
- **A link belongs to the session.** It survives a restart, follows the session
  when its id changes (ADR-0062), and goes when the session is deleted.
- **Only the link is stored.** What the PR says is read from its forge each time,
  the latest 20 links of a session at most.
- **Only a host `gh` or `glab` already knows is asked.** One it is not signed in
  to is said on the card, with the command that signs in. A link by hand or by the
  agent asks the CLI again whether it knows the host, and a card does when that is
  half a minute old, so signing in shows at the next try, poll or refresh.
- The URL's shape says which forge: `/pull/42` is GitHub's, `/merge_requests/42`
  GitLab's. A URL of one of its tabs, such as `/pull/42/files`, names the PR.
  By hand and from the agent, the forge must confirm the PR before it is linked,
  and the link takes the URL the forge gives.

### Which PRs make a stack

**Decided in [ADR-0118](adr/0118-a-stack-is-the-forges-own-or-read-from-branch-names.md).**
PRs that sit on each other are one **stack**, and the tab draws them as one.

- **GitHub's own stack**, when it has one, with every PR of it, 100 at most. Some may
  not be the session's: not linked to it, and not on the checkout's branch.
- **Otherwise by branch name**, on GitHub and GitLab, among the PRs the tab already
  has. One sits on another when its base is the other's head, both are open, and both
  are in the same repository. `main`, `master`, `trunk` and `develop` never join two:
  a PR from `main` to `production` is not what every other PR sits on.
- **A PR of no stack** is a card of its own, as is one that its forge did not describe.
- **The session's own PRs** are the ones linked to it and the ones on the checkout's
  branch. A stack is in the tab because it has at least one.
- **A host that does not know GitHub's stacks** is asked without them, and its PRs
  still show.

### What counts as GitHub

A remote counts as GitHub when its host is `github.com` (or a subdomain of it),
or a host that `gh auth status` lists. That is how GitHub Enterprise works,
with no setting of ours, once `gh` is signed in there. The remote is the branch's
upstream remote, otherwise `origin`, otherwise the first remote.

The known hosts are kept from the last time `gh auth status` ran. `git_status`
and `git_graph` read that cache for the forge icon on every poll, and never
spawn `gh` themselves.

### States, not errors

`forge_pull_requests` never fails for something the human fixes outside the
app. It answers with one of these states:

| State | When |
| --- | --- |
| `ready` | The query ran. The list may still be empty. |
| `noRepository` | The checkout is not in a git repository. |
| `detached` | `HEAD` is detached or unborn, so there is no branch to ask about. |
| `noForge` | The remote is on another host. The panel offers no PR tab, unless a PR is linked to the session or was just unlinked from it. |
| `cliMissing` | The remote is GitHub and no `gh` was found, or GitLab and no `glab`. |
| `signedOut` | `gh` exits 4, or says to run `gh auth login`. `glab` answers 401, or cannot see the project while signed out of its host. |
| `unreachable` | No answer in 20 seconds, or a network error. |
| `noDefaultRepo` | Several remotes, and `gh` asks for `gh repo set-default`. Never on GitLab. |
| `failed` | Anything else, with the CLI's message. |

Every answer also names its **`forge`**, `gitHub` or `gitLab`, once the remote
is known to be on one; none for `noForge`, `noRepository` and `detached`.

`check_gh_cli` and `check_glab_cli` report the CLI itself: `notInstalled`, `signedOut`, `connected`
(at least one host has a valid login) or `unreachable` (a host's check timed
out). It lists every host with its login, whether it is the active account, and
whether its login is valid.

### A PR, as the payload carries it

Number, title, URL, state (`open`, `closed`, `merged`), draft flag, head and
base branch, lines added and removed, last update, review decision
(`approved`, `changesRequested`, `reviewRequired`, or none), GitLab's merge
status (below; none on GitHub), and every check on its head.

A check is a GitHub Actions check run or a commit status. Each has a name, a
status (`pending`, `success`, `failure`, `neutral` for skipped, cancelled or
neutral), a link, and start and end times. A check run that has not completed
is `pending`, whatever its conclusion says. GitHub sends the zero time for
"not yet", and it is passed on as none.

**A stack** is its base branch and its PRs, the top one first, each with all of the
above. The branch's answer carries the stacks its PRs are in, and a linked PR carries
its own.

**The roll-up** gives all the checks one word: any failure wins, then anything
still pending, then success. A PR with no checks rolls up to `none`.

### Finding `gh`

The same three tiers as an agent's binary (annex A § A.1): the `github.binary`
override, then `PATH`, then a login shell, then the known install locations.
Native Windows skips the login shell and looks for `gh.exe` or `glab.exe`.
WSL uses the Linux tools installed in the selected distribution.
As for the agents, an override that does not resolve is not replaced by the
probe. `gh` runs with prompts, colour and update notices turned off, and with
the AppImage's own library paths removed from its environment
([`03-backend-rust.md`](./03-backend-rust.md) § `TerminalManager`).

**Settings › Integrations** (F11) shows what `check_gh_cli` found and offers
the sign-in.

### GitLab

Added 2026-12-21 for #142. The same rules, one CLI over; what differs:

- **What counts as GitLab**: `gitlab.com` or a subdomain of it, or a host
  `glab auth status` lists, so a self-managed instance works once `glab` is
  signed in there. The hosts are cached as `gh`'s are.
- **Which project is asked.** `glab` has no default-repo rule, so factorai
  picks: the project behind a remote named `upstream` on the same host (a fork's
  usual parent), otherwise `origin`'s when the branch is pushed to another
  project on that host, otherwise the push remote's. An MR is kept when its
  source project is the push remote's, which is the fork rule above in GitLab's
  terms.
- **Which host the API is asked on**: `gitlab.com` for any of its subdomains
  (`altssh.gitlab.com` is SSH over port 443), and a self-managed host with the
  port `glab` was signed in with. A host's list survives an unreachable host:
  the list is `glab`'s config, so a VPN that is down does not turn a
  self-managed instance into no forge.
- **One call**: `glab api graphql`, the project's merge requests whose source
  branch is the branch, all states, 50 at most. An MR that is `opened` or
  `locked` is open.
- **Checks are the jobs of the MR's latest pipeline**, retried runs left out.
  Passed is `success`; failed is `failure`, or `neutral` when the job is allowed
  to fail; cancelled, skipped and manual jobs are `neutral`; everything else
  (created, pending, running, waiting) is `pending`. A job links to its page.
- **The merge status stands in for a review decision.** GitLab's
  `detailedMergeStatus` is folded into: ready to merge, needs approval, changes
  requested, has conflicts, needs a rebase, pipeline running, pipeline must
  pass, unresolved threads, draft, checking, or blocked for any other rule. It
  is given only while the MR is open, and a draft's is not drawn because the
  state already says so.
- **Finding `glab`**: the same tiers, with the `gitlab.binary` override. An
  older `glab` without `auth status --output json` is read from its text.

### The PR tab

The last tab in the panel (F12, Q18), drawn with the forge's mark
and named **PR** when names are drawn (its `aria-label` says "Pull
requests", and its tooltip adds what the dot says); on GitLab, **MR** and "Merge requests", and a card's number reads
`!42` rather than `#42`. **It exists on a GitHub or GitLab checkout**: the
answer is one of `ready`, `cliMissing`, `signedOut`, `unreachable`,
`noDefaultRepo` or `failed`. **It also exists wherever the session in front has a
linked PR**, drawn then as the forge of the first one. Otherwise, on `noForge`,
`noRepository` or `detached`, the strip keeps three tabs, and a stored `pr` draws
Files until the next checkout or session that has the tab. The switch in Settings ›
Integrations removes it everywhere and stops every call.

Beside the mark, **one dot for the first PR of the list** (owner decision,
2026-12-22): its checks while it is open, and how it ended after that. **When a stack
is first, the dot is the worst of the session's own PRs in it** (owner decision,
2026-12-27): a failure, then running, then passed, among the ones that are open. With
none open it is purple when one merged, and grey otherwise. A check that fails on
somebody else's PR in the stack is on its row, not on the tab.

| First PR | Dot |
|---|---|
| Open or draft, checks passed | green |
| Open or draft, a check failed | red |
| Open or draft, checks running | hollow grey ring |
| Open or draft, no checks | green, and the tooltip says "Open, no checks" |
| Merged | purple (`done`, DESIGN.md) |
| Closed without merging | grey |

So a tab with no dot has no PR to describe. **Merged is the one to notice**:
where one session is one PR, it says the session has nothing left to do. Never
amber: a running check resolves by itself, and amber is the human's turn
(DESIGN.md). The tab's tooltip and its description for a screen reader say the
same in words.

The tab lists **every PR whose head is the branch, and every PR linked to the
session in front**, each once, as cards in one list: open first, then by last
update, newest first, then the linked ones their forge did not describe. On a
project page there is no session, so only the branch's. The first is expanded; the
rest are collapsed. A card's row: state icon, number, title. A PR of a repository
that is not one of the checkout's own reads `octo/billing#42`, or `team/billing!42`
on GitLab. **A collapsed card of an open PR adds the dot of its
checks**, since its list of checks is hidden; an expanded card, or a merged or
closed PR, draws none. Expanded: the state, `base ← head`,
lines added and removed, the last update; the review decision (GitHub) or the
merge status (GitLab) when there is one; **the checks, failures first, then running, then passed, then skipped**,
each opening its page in the browser when it has an `http(s)` link; its sessions;
for a linked one, how it was linked and **Unlink**; and **Open in browser**.

**A stack is one card, a tree** (owner decision, 2026-12-27). Its place in the list is
that of the first of the session's own PRs in it.

- **The header** says *Stack of 3* and, at its end, the branch the stack merges into,
  or the branch it sits on when the PR of that branch is not known. Folded, the end of
  the header has **one dot per PR** in place of the branch, top of the stack first:
  the PR's checks while it is open, and how it ended after that.
- **The rows** under it are the PRs, the top of the stack first, so each sits on the
  one below. A row is a card's row, and it expands to a card's body. The body names
  only the PR's own branch, because the base is the row below.
- **A second PR on the same one**, which only branch names can give, is indented, with
  a line down to the PR it sits on. Its body names both: `#248 ← feat/x`.
- **A merged or closed PR** keeps its place and its count, with its title dimmed.
- **Which one is open**: when the stack is first in the list it is unfolded, and the
  PR on the checkout's branch is expanded, or else the top one of the session's own.
  Any other stack is folded.

**The stack says which PRs are linked** when only some are (owner decision,
2026-12-27): the header adds *1 linked*, and each linked row ends in a link mark. When
all are linked, or none, neither is drawn. A row that is not linked says *Not linked to
this session* where a linked one says how it was linked, with **Link** in place of
**Unlink**: one click, and the forge confirms it as it does a pasted URL. It is a link
by hand. A PR that is in no stack has no such button.

**A card's sessions are the ones the PR is linked to**, in any project, under
*Linked sessions*: each a link to it, latest first, with the project's name when it
is another one. A PR linked to none lists the **sessions of this project in the same
checkout** instead (headed so: a session records its checkout, not its branch), the
first five in the sidebar's order with a count of the rest. One that is in the tab only
because of its stack lists none: this checkout is not where it comes from.

**A linked PR that could not be read** keeps its card: its reference, and expanded,
the reason, its sessions, **Unlink** and **Open in browser**. The reason is that its
forge has no such PR or hides it, that the CLI is missing or not signed in, or that
the forge did not answer.

**After an Unlink the tab says so at its top** (*Unlinked #42*), with **Undo**, which
gives the link back as it was without asking the forge. The line is there until the
human leaves the session, and so is the tab, even with nothing else to show. A second
one adds a second line (owner decision, 2026-12-24: any PR hides the field below, so
without this a slip had no way back).

**While the tab has no PR to show, a field at its top links one** to the session in
front: paste a URL, then Enter. The forge is asked, and the field says so. A URL that
cannot be linked stays in it, with the reason under it. Any PR in the tab hides the
field, the branch's or a linked one (owner decision, 2026-12-24): a second one is
linked by asking the agent, or with **Link** on its row when it is in the same stack
(owner decision, 2026-12-27). There is no field on a project page.

| Answer | The tab says |
|---|---|
| `ready`, no PR | No pull request has `<branch>` as its head |
| `cliMissing` | gh (or glab) is not installed, and **Open Settings › Integrations** |
| `signedOut` | gh (or glab) is not signed in, and the same button |
| `unreachable` | GitHub (or GitLab) did not answer; it asks again in a minute |
| `noDefaultRepo` | run `gh repo set-default` in a terminal |
| `failed` | the CLI's own words |

**When it asks.** Once when the panel opens, since the first answer is what
decides whether the tab exists (`noForge` never lists anything; at most it
reads `gh`'s and `glab`'s host lists, once each per ten minutes, and probes for
a CLI that is not installed no more often than that). Then every
60s **while the window has focus**, again on a change of branch (the query is
keyed by it), and on the refresh button. Nothing asks while the panel is closed.
**With another tab in front, it asks only while the dot can still change**: the
first PR is open, the branch has no PR yet, or the forge did not answer. A
merged or closed first PR is settled, so the asking stops until the PR tab is in
front again (owner decision, 2026-12-22).

**The linked ones are asked about apart**: when the panel opens or another session
comes to the front, when a link is added or removed, and on the refresh button. A
session with none asks nobody. Then every 60s while one of them is open or its forge
did not answer, and with the tab in front, while one could not be read or another PR
of its stack is open. So a session
whose linked PRs are all merged or closed costs nothing more.

**While an answer is on its way** — the first one, or a new checkout's,
branch's or session's — a stored `pr` keeps the PR tab, drawn with a generic pull-request
mark since the forge is not known yet, and shows *Looking for pull requests…*;
only a settled answer from no forge, with nothing linked, moves the panel to Files, and the tab drawn
selected is always the one whose body is shown. The minute's poll runs only
while the last answer came from a forge.

**Dropped** (owner decision, 2026-12-21, closing #92): the PR chip on sidebar
rows and session tabs, to keep them light. It comes back as its own issue if
it is missed. The pull requests of all of a project's sessions on its page, and
linking one by a search or a number, are not planned (#143).

---

## F34 — Issues

Issues #93, #177 and #187. [ADR-0094](adr/0094-linear-is-read-over-its-api-with-a-key-in-the-keychain.md):
Linear is read over its own API, with a key kept in the system keychain.
[ADR-0096](adr/0096-a-forges-issues-are-read-through-its-cli.md): a forge's
issues are read through `gh` or `glab`, and what a bare number counts for.

A session's work usually starts from an issue. The Issues tab shows the ones
linked to the session in front, and lets you find and link more. The tracker is
Linear, GitHub or GitLab, one per project. factorai only reads:
nothing here writes to a tracker.

### Which tracker

**A project uses the app's default, or its own choice** from its right-click menu,
**Issue tracker**: Default, Linear, GitHub, GitLab or None. The default is in
Settings › Integrations (F11), which also offers **By remote (GitHub or GitLab)**:
whichever hosts the project. Until you pick one there it is Linear once Linear is
connected, and None before; one you picked is never overwritten by a connection.

**On a forge, the issues are those of the project's repository**, read from its
remotes without asking anybody: the one `gh repo set-default` chose, else
`upstream`, else `origin`, else another. By remote takes the first of them that is
on either forge. A GitHub Enterprise host counts once `gh` knows it, and a
self-managed GitLab once `glab` does. One whose SSH host has another name than its
web host is not recognised by an SSH remote, only by an HTTPS one. A GitHub repository that was renamed goes by
its present name, once GitHub has said it: a remote often keeps the old one. GitLab
does not follow an old path, so there the tab says that `glab` can see no such
project until the remote is changed.

| | The tab |
|---|---|
| None | is not there, and a stored `issues` draws Files |
| Linear | is there, connected or not |
| GitHub, GitLab or By remote, and the project has a remote there | is there |
| one of them **by default**, and it has none | is not there |
| GitHub or GitLab **chosen for this project**, and it has none | is there, and says so |

**A link belongs to its tracker.** Changing a project's tracker hides the links of
the one before, and changing back shows them again.

### Linear's connection

**One Linear workspace per host.** Connecting another replaces the first
and deletes its key on that host. Windows and each WSL distribution connect
independently (ADR-0098).
The tables carry the workspace, so a second one later is not a migration.

**Who you are is known without the key.** `tracker_connections`
([`02-data-model.md`](./02-data-model.md)) holds the workspace, the user and
where the key went, so nothing opens the keychain to draw a name.

**When Linear is asked.** For the connection: when Settings › Integrations opens,
on Connect and on **Check again**. For issues: as any tracker, below. Never at
launch.

**What each failure means**

| State | Linear or the keychain said |
|---|---|
| `keyRejected` | `401`, or a GraphQL error coded `AUTHENTICATION_ERROR` or `FORBIDDEN`: revoked, or not allowed to read |
| `unreachable` | no answer within 15 seconds, a `RATELIMITED` error, or a body factorai cannot read, a proxy's own `403` page included |
| `keyUnavailable` | the keychain is locked, dismissed or gone, or the private file is |

Linear answers `200` with an `errors` array as readily as it answers `401`, so
the body is read whatever the status is.

The card is Settings › Integrations' (F11).

### Links

**A link belongs to the session**, not to its checkout or its project. An issue
can be linked to several sessions, and a session to several issues.

- **A link records who made it**: you by hand, the branch name, your prompt or
  the agent. The card says so.
- **An unlink by hand holds.** Nothing but your hand links that issue to that
  session again.
- **It stores the tracker's own id beside the key**, so a Linear issue that moves to
  another team, and any issue of a repository that is renamed, keeps its links and
  shows its new key. An issue transferred to another repository is a new
  issue there. The old one reads as gone on GitHub, and closed on GitLab.
- **The last known fields are kept**, so the tab draws offline.

**Two things link an issue without a click:**

- **The branch the session works on names it.** For Linear, a key anywhere in it:
  `feat/bil-142-retries`, `ada-bil-142`. For a forge, a number that opens a part of
  it: `93-retries`, `feat/93-retries`, `fix/93`, `issue-93`, `gh-93`. Not after
  `release/`, and not as a piece of a date (`2026-12-22-notes`, `2026/12/22`). The
  branch is every one Claude Code recorded in the transcript,
  the one a Codex thread started on, and, with the session in front, that of the
  linked worktree it works in (F21). The same Windows checkout can have
  different case or slashes in Git and in an agent's transcript, and any checkout
  can be reached through a symlink. Match it as the worktree panel does, by its
  resolved path, keeping Linux paths case-sensitive in WSL.
- **Its URL is in one of your prompts**: a Linear issue's, or one of the project's
  own repository. The prompt is one you typed while the agent was
  working included. Yours only: not a command's or a tool's output, a skill's text,
  AGENTS.md, a summary, a notification, nor what a sub-agent was told.

A bare key or number in a prompt links nothing, and neither does anything the agent writes:
people and agents mention issues they are not working on.

**The tracker decides what is an issue.** `utf-8` in a branch looks like a key. A
key links only when the workspace has a team by that name and an issue by that
number; a URL, only when it is of the connected workspace. A branch that carries
the key an issue had before it moved to another team does not link. A number links
only when the repository has an issue by it: a pull request's does not.

**The agent can link one too**, with the `linkIssue` tool of factorai's own MCP
server ([ADR-0029](adr/0029-model-facing-tools-need-a-server-that-is-not-the-ide.md)),
for the issue its work is about: one you named by its key, which links nothing by
itself, or one it found or created. It takes a key or a URL, and on a forge a
number, `owner/name#93` or a URL, of any repository on the project's host.

- **The session is not an argument.** It is bound when the session starts, as the
  project of the routine tools is, so an agent links to its own session only.
- **It answers with what happened.** The tracker is asked first: an issue it does
  not know, another workspace's or host's URL, or no answer links nothing, and the
  agent is told which. It is not told the title, which is somebody else's text.
- **What counts is what is there when the tracker answers**: the session's id by
  then, and for Linear the same connection. A session that has ended links nothing.
- **There is no tool to unlink**, and an issue you unlinked stays unlinked: the
  agent is told that only you can link it again
  ([ADR-0028](adr/0028-an-agent-schedules-work-but-does-not-unschedule-it.md)
  draws the same line for routines).
- **It is offered only where the project has a tracker** when the session
  starts, and its description is that tracker's. Which hosts are GitHub's or GitLab's is
  not asked then, so that a session never waits for `gh` or `glab`. The server's introduction then says when to use it. Where that has
  changed since, a call links nothing.

**Finding a key or a number is offline.** The indexer notes it in
`session_issue_keys` ([`02-data-model.md`](./02-data-model.md)), whatever the
project's tracker is. The tracker is asked about it with the rest,
while the tab is in front, and once: the refresh button asks again about the ones
that were not issues.

### The tab

In the panel, just before PR (F12, Q18), and **Issues** beside its icon when
names are drawn. The icon is Linear's mark for Linear. For a forge it is an issue's, a circle
with a dot, because the PR tab beside it wears the forge's mark. It has no count
and no dot: a link is not something to act on.

**With a session in front:** a field, then the linked issues as cards, open ones
first and otherwise the latest link first. The first card is expanded.

- **A card** reads state mark, key, title. An issue of the project's own repository
  reads `#93`, and another's `owner/name#93`. Expanded: the state in the team's own
  words, or on GitHub Open, Closed, Not planned or Duplicate, and on GitLab Open or Closed; the priority, or the
  labels; the assignee ("You" when it is you), up to four lines of
  the description, how it was linked and **Unlink**, then **Add to prompt** and
  **Open**, which opens it in the browser. State marks use the colours of
  DESIGN.md, and never amber: green for work under way, and purple (`done`) for
  a completed issue, as for a merged PR.
- **The field links an issue.** In it and empty, it offers open issues: on Linear
  yours, on a forge the repository's with yours first, because most have no
  assignee. Typing searches the whole workspace, or the repository; a key, a number
  or a pasted URL finds that issue, and on a forge the URL can be of another
  repository on the same host. A bare number that is no issue is searched for. The results take the place of the cards while the field has the focus.
  The arrows move, Enter or a click links, and the field keeps the focus so that
  several can be linked in a row. Escape closes it.
- **Add to prompt** types `BIL-142 <title> <url> `, or `#93 …` as the card reads,
  into the session, as a paste,
  and never sends it. A title is text somebody else wrote: line breaks, control
  characters and invisible formatting marks are taken out first. It is disabled
  with no running session, and **while the agent is waiting for an answer**,
  because its question takes single keys and the digits would answer it.

**On a project page** the tab lists every issue linked to a session of the
project, each with links to those sessions. There is no field: a link needs a
session.

**What it says when the tracker cannot answer**

| Linear | The tab says |
|---|---|
| `notConnected` | "Connect Linear to see and link the issues this session works on." and **Open Settings › Integrations** |
| `unreachable` | what went wrong and how old the issues shown are |
| `keyRejected`, `keyUnavailable` | the same, and the button |

| GitHub, GitLab | The tab says |
|---|---|
| `cliMissing`, `signedOut` | that `gh` or `glab` is not installed, or not signed in to that host, and the button |
| `signedOut`, with a remote on a host no CLI knows | that `gh` or `glab` does not know that host, how to sign in to it, and the button |
| `noRepository` | that the project has no remote on that forge |
| `unreachable` | what went wrong and how old the issues shown are |
| `failed` | what the CLI said: a repository it cannot see, issues turned off, a part of the answer withheld |

With one of the first two rows of a forge's and nothing linked, there is no field
either: nothing can be found. **An issue the tracker no longer has** says so on its
card, over its last known fields. That is concluded only from a full answer: when a
part was withheld, or the repository cannot be seen, an issue that is absent is left as it was.

**When it asks.** Every 60 seconds **only while the tab is in front and the window
has focus**, and on the refresh button: one query for all the linked issues and one more for keys nobody has asked about
yet, or on GitLab, which limits a query, one for every ten issues. With neither it asks nothing. A key found while the tab is in front and the
window has focus is asked about at once. A search asks after a 250 ms pause in typing.

**Out of scope:** OAuth (#176), several workspaces, two trackers in
one project, searching across repositories, writing to a tracker, starting a session from an issue, and linking keys that are merely
mentioned in a transcript.

## F35 — Dictation

Speak a message in Chat (F3) instead of typing it. Speech becomes text on this
computer (ADR-0105). **It writes the draft and never sends it**: what an agent is
told stays the human's decision.

**Starting.** The microphone button beside Attach, `Mod+Shift+D`, or **Dictate a
message** in the command palette. The action exists only while a Chat composer is
on screen. Tapping the shortcut starts a dictation and tapping it again ends it.
Holding it for 300 ms or more is push-to-talk: letting go of any key of the chord
ends it. macOS never reports a letter released while Command is down, so waiting
for the letter would never end.

**While it runs** the composer's row of actions becomes the dictation's: what it
is doing, how loud the microphone is, how long it has been open, **Cancel** and
**Done**. "Listening" appears once the microphone is live, not when it was asked
for. The draft stays editable. `Enter` is Done, and the next `Enter` sends.

| It ends by | The words |
|---|---|
| Done, `Enter`, the shortcut, letting go | go into the draft |
| leaving the composer: another session, Terminal, another page | go into the draft where it started, at the end |
| five minutes, or the microphone being unplugged | go into the draft |
| Cancel, also while transcribing | are forgotten |
| closing or reloading the window | are forgotten |

**The microphone is never open without the row that closes it on screen**, which
is why leaving the composer ends a dictation. There is one at a time.

**Placing.** At the caret, or over the selection, with a space on a side that needs
one and none before punctuation or after an opening bracket. The caret goes after
the words, so a second dictation goes on from the first. Focus is not taken back
from wherever it went meanwhile. A draft whose session took its agent's id
(ADR-0062) keeps the words coming to it.

**The speech models.** Two, each downloaded once. Settings chooses (F11), and
nothing chooses for the human, not even when only the other one is downloaded.

| | Parakeet v3, the default | Whisper large v3 turbo |
|---|---|---|
| Download | 463 MB | 845 MB |
| Languages | 25 European ones | about 100 |
| Words wrong in 20 noisy sentences | French 1.8%, English 0% | French 2.7%, English 1.0% |
| A 5 second message, on Apple silicon | 0.1 s | 0.4 s |
| The same on four processor cores | 0.2 s | 4.4 s |

Dictating without the chosen one opens a line above the composer that says so
and offers **Download**. The same line shows the progress with **Cancel**, and
then offers **Dictate**: the microphone does not open by itself when a download
ends. A download that fails, is cancelled or is not the expected file leaves
nothing on disk, and starts again from the beginning.

**The microphone** is the one chosen in Settings, or the system's default when
none is or when that one is not connected.

**Languages.** Both models tell the language by themselves. Whisper can be told
which it is, for when it guesses wrong. Parakeet knows Bulgarian,
Croatian, Czech, Danish, Dutch, English, Estonian, Finnish, French, German, Greek,
Hungarian, Italian, Latvian, Lithuanian, Maltese, Polish, Portuguese, Romanian,
Russian, Slovak, Slovenian, Spanish, Swedish and Ukrainian. Changing language
within one dictation can cost words. Recordings over 30 seconds are recognised in
pieces, cut at the quietest moment near the end of each.

**Silence.** Whisper answers silence, a click or a hiss with words nobody said, a
"Thank you." most often. A piece in which nothing stands 4 dB above its own
background for a tenth of a second is not given to it. Noise that comes and goes
can still get a word out of it, which is then in the draft to be seen: the check
is set to let that through rather than to drop speech. Parakeet answers noise
with nothing by itself. Neither can write punctuation alone into the draft.

**When it cannot.** The line above the composer says why, until it is dismissed:
no speech was heard, no microphone, another application holds it, permission was
refused and where to give it, or the engine stopped. The button is disabled, with
the reason as its title, on a processor without AVX2.

**Out of scope:** dictating into Terminal, text that appears while you speak, a
custom vocabulary and rewriting what was said.

## F36 — Usage

How much of each agent's plan is used, at the foot of the sidebar, so that an
agent running into a limit is not a surprise. The agent's own CLI says it
(ADR-0112). factorai holds no credential and asks nobody else.

**The footer** is a 36px strip under the project list. It has one entry for each
installed agent: its mark, and the percentage used of the limit **closest to its
cap**, which is the one that stops you first. The tooltip names the profile, the
limit and when it starts over.

**Whose usage.** The open project's profile, for the agent that project runs. The
agent's default profile for the other agent, and when no project is open.

| The CLI says | The entry |
|---|---|
| limits | mark and percentage, grey, and red from 90% |
| nobody is signed in | mark dimmed, warning glyph, "Signed out" in the tooltip |
| nothing, an error, or something we cannot read, even in part | the same, with the reason in the tooltip. Never 0% |
| an account without plan limits, such as an API key | none |

While the first answer is on its way, the mark is there alone. With no entry to
show, the sidebar has no footer.

**As circles**, a ring around the mark takes the figure's place: it fills with the
same percentage and turns red at the same 90%. The figure stays in the tooltip, in
the button's label and in the popover. A profile that is signed out or could not be
read looks the same in both. Before the first answer the ring's room is there,
empty.

**A click opens a popover** with every profile, by agent: each of its limits with
the percentage, a bar and the time it starts over. A profile without plan limits
says so. The header has **Refresh usage**.

- **Sign in**, on a signed-out profile, opens a shell in the project's footer
  (F23) that runs **under that profile** and not the project's, with
  `claude auth login` or `codex login` typed and not run. The shell has the
  caret, so Enter runs it. The shell belongs to a
  project, so with none open the button is disabled and a line says why. Once
  that process has ended, the chip starts an ordinary shell again.
- **Manage profiles** opens that section of Settings (F25).

**A click on a limit opens its chart** under it, and closes the one that was open
(ADR-0115). Enter and Space do the same.

- The current period is a line from its start to its reset, and up to four past
  ones are faint behind it, on the same scale.
- One sentence says where the pace since the period started leads: "At this pace,
  full on Tue 14:00", or "At this pace, 71% at the reset". It is left out in the
  first tenth of a period, with nothing used and with nothing left.
- Pointing at the chart reads each line at the nearest answer, and says when that
  was in the sentence's place.
- Its label for a screen reader has the current percentage and the last one seen in
  each past period.
- With no past period yet, it says that they show later. Past periods are the last
  that started, however long ago: Codex starts one at its first use.
- A limit without a length or a reset time has no period, so it has no chart. Nor
  do two limits that the CLI gives no way to tell apart.

**What a chart is made of** is each answer factorai got from a CLI for another
reason. It starts none for the history, so a period has no points for the time the
app was closed, its window hidden or **Show usage** off, and few for a profile
that only the popover shows. The line joins the points there are.

**The collapsed rail** has one button in place of the strip, for the same popover.
Its tooltip has each agent's figure, and it is red when one of them is.

**When a CLI is asked:**

- at launch, for the profiles in the footer;
- when an answer is five minutes old and the window is visible;
- after a turn of a session under that profile, at most once a minute;
- when the popover opens, for what is over a minute old;
- on **Refresh usage**.

**Settings, Agents, Show usage** is on by default. Off, the footer is gone and no
CLI is started to ask. What was saved for the charts stays. **Show usage as**,
under it, is **Percentage** by default or **Circle**, and disabled while the usage
is off. Both are renderer preferences (ADR-0013).

**Out of scope:** tokens and cost, a split by project, session, model or skill,
past percentages from Codex's transcripts, and a notification when a limit is
close or its pace too high.
