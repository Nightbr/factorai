# Frontend (React 19 + TanStack)

## Layout

```
apps/desktop/src/
├── main.tsx
├── App.tsx                  # router boot
├── routes/
│   ├── __root.tsx           # shell layout
│   ├── index.tsx            # home: "Select a project", or the first-run hero at zero projects
│   ├── projects.tsx         # all-projects view
│   ├── project.$id.tsx      # sessions list for one project
│   ├── session.$id.tsx      # main split view: terminal | side panel
│   ├── search.tsx           # global search
│   └── settings.tsx
├── components/
│   ├── layout/
│   │   ├── AppShell.tsx     # top bar + sidebar | content | panel
│   │   ├── TopBar.tsx       # brand, session tabs, settings gear, panel toggle
│   │   ├── Sidebar.tsx      # projects, search input, status dots, new-session +
│   │   ├── PanelResizer.tsx # drag handle for the right panel
│   │   ├── PanelEmpty.tsx   # the one line a panel tab shows instead of a list
│   │   └── StatusBar.tsx
│   ├── sessions/
│   │   ├── SessionList.tsx
│   │   ├── SessionRow.tsx
│   │   └── EventLog.tsx     # JSONL turn viewer
│   ├── terminal/
│   │   ├── Terminal.tsx     # xterm host
│   │   └── TerminalToolbar.tsx
│   ├── files/
│   │   ├── FileTreePanel.tsx        # right panel: header + root node
│   │   ├── FileTreeNode.tsx         # one row, recursive, lazy list_dir
│   │   └── FileIcon.tsx             # icon-key → SVG (ADR-0006)
│   ├── settings/
│   │   ├── SettingsModal.tsx        # the shell, the nav and Save (F11)
│   │   └── ClaudeSection.tsx        # detected binary + the override field
│   ├── viewer/
│   │   ├── monaco.ts                # sole Monaco import site + theme
│   │   ├── FileView.tsx             # one file, editable, host-agnostic
│   │   ├── ViewerPane.tsx           # the column / split host (ADR-0037)
│   │   ├── FileTabs.tsx             # the strip of open files
│   │   ├── FileViewerModal.tsx      # the expand, reached from the pane
│   │   └── DiffView.tsx             # Monaco diff editor (F8, not built)
│   └── plans/
│       ├── ClaudeMdEditor.tsx
│       └── PlanList.tsx
├── store/
│   ├── projectsStore.ts
│   ├── sessionStore.ts      # active session + side-panel state
│   ├── terminalStore.ts     # open tabs (persisted) + live PTYs per session
│   └── prefsStore.ts        # user preferences, localStorage (ADR-0013)
├── hooks/
│   ├── useActiveProject.ts  # project the current route is about
│   ├── useFileViewer.ts     # ?file= &line= — what the viewer shows, and where
│   ├── useSettingsModal.ts  # ?settings= — which settings section is open (F11)
│   ├── useNotificationCenter.ts  # notify() — the one queue for banners (F31)
│   └── useSessionNotifications.ts # sessions as a source of notices (F31)
├── lib/
│   ├── tauri.ts             # typed invoke + listen wrappers
│   ├── queryKeys.ts
│   ├── fileIcon.ts          # filename → icon key (pure)
│   ├── fileLinks.ts         # terminal text → an openable path (F19, pure + cache)
│   ├── settingsDraft.ts     # which sections hold an edit (F11, pure)
│   ├── notifications.ts     # kinds, switches, coalescing, the banner (F31, pure)
│   ├── sessionNotifications.ts # which status edge is news (F31, pure)
│   └── format.ts
└── styles/
    └── globals.css          # imports @factorai/ui/styles
```

## Routes

| Path                       | Component             | Notes                                       |
| -------------------------- | --------------------- | ------------------------------------------- |
| `/`                        | home                  | "Select a project", or the first-run hero   |
| `/projects`                | ProjectsView          | grid of project cards                       |
| `/projects/$id`            | ProjectView           | `Sessions \| Routines` tabs; `?tab=routines` selects (F22)  |
| `/projects/$id/sessions/$sessionId` | SessionView  | Terminal or Chat (F3, F11)                          |
| `/search?q=...`            | SearchView            | global FTS; a hit opens its session         |
| `/routines`                | RoutinesPage          | every project's routines; `?tab=runs` the sessions they started; `?project=`, `?routine=`, `?new` (F22, ADR-0080) |
| `/settings`                | SettingsView          | theme, font, paths                          |

Hash history (same as factorai-v0) — no server-side routes needed.

## Layout pattern

`AppShell` is a column: a full-window top bar, then a row of sidebar,
route content, and the right-hand panel.

```
┌──────────────────────────────────────────────────────────────────────┐
│ ◱ factorai [DEV]  (reserved: search, window controls)          [▣]   │  TopBar, 42px
├───────────────┬──────────────────────────────────┬───────────────────┤
│ [search]      │  Route content                   │ Files       ⇕ ⟳ ✕ │
│               │                                  │ ▾ factorai        │
│ Projects      │  session list, or terminal,      │   ▸ apps          │
│ ├ factorai  • │  or search results               │   ▸ specs         │
│ ├ heypearl    │                                  │     Cargo.toml    │
│ └ ...         │                                  │     README.md     │
│               │                                  ├───────────────────┤
│               │                                  │ Indexing… − 100% +│
└───────────────┴──────────────────────────────────┴───────────────────┘
   w-64                                              200–600px, draggable
```

## Host identity on Windows

The Windows webview uses one host for all workspace commands (ADR-0098).
The host menu in `TopBar` lists WSL distributions only when opened. A WSL
window gets `window.__FACTORAI_DISTRO__` and an optional Linux project path
in `window.__FACTORAI_PROJECT__` before script evaluation. This lets
Zustand scope persisted keys by distribution before hydration. Local keys
stay unchanged. The project to open is consumed once per window so a reload
cannot silently restore a removed project.

Use the path's syntax for filesystem operations in the renderer. A WSL
window gets POSIX paths even though its webview runs on Windows. The
folder picker and external application launcher run on Windows in both
kinds of window. At that boundary translate between the distribution's
UNC share and POSIX paths. A disconnected window checks `host_error` at
startup and listens for `host:disconnected` while open. A confirmed
disconnect stops the old window's terminal list, resume and receipt retries.
The visible output remains until the user chooses to reconnect and reload.
The fresh renderer uses its own delivery epoch (ADR-0086).

## Starting a session

`useStartSession()` is the single entry point behind both new-session buttons
(the sidebar row's hover `+` and the project header's button): it calls
`start_session(projectId)` and navigates to the returned id. Nothing else is
needed to get a terminal — the session route mounts `Terminal`, which spawns
the PTY for whatever id is in the URL, so "new" and "resume" are one path. The
id is minted in Rust rather than by `crypto.randomUUID()` here, because the
reuse rule needs the filesystem; see ADR-0008 and F6.

Two presentation consequences, both because a new session has no `sessions`
row until Claude writes its transcript:

- `ProjectView` unions `list_sessions` with the live terminals for that
  project that have no row yet, rendering them first as `New session`. It
  waits for `sessionsQ.data` before deciding — treating "not loaded" as "not
  indexed" would flash every live session as new.
- `SessionView`'s header names the session by its indexed title, falling back
  to `New session` when there is no row and to the short id when a row has no
  derived title. The full uuid moved to the element's `title`.

The sidebar's per-project session count stays index-derived — it counts what's
on disk, not what's running.

The shell draws its own border on the sides and the bottom — the titlebar
caps the top — and **rounds the bottom corners on macOS only**, via `isMacOS()`
in `lib/platform.ts`. There the OS clips the window to its own radius, so the
curve lands on pixels it has already discarded. Linux clips nothing, an opaque
window keeps painting behind the curve, and the corner comes out as a wedge;
transparency fixes the geometry and exposes the compositor's shadow instead.
Q21 has the measurements and the rejected alternative.

The top bar spans the **full window width** deliberately: that's the shape
the custom titlebar needs when we drop the OS decorations (M5), so that
step adds buttons instead of restructuring the shell. The app's brand row
lives there rather than at the top of the sidebar.

Next to the wordmark, a **`DEV` badge** on development builds only —
`DevBadge` renders `null` unless `import.meta.env.DEV`, which a
`pnpm tauri build` bundle never is (it goes through `vite:build`). The
window title gains the same marker, in `setup()` under
`#[cfg(debug_assertions)]`: `factorai DEV`. Both exist because a release
factorai runs beside the dev one all day with live Claude sessions in it,
and the pair must be told apart from the window switcher as readily as from
the screen. The badge is violet — a hue reserved for exactly this, so it
can't be read as session status or as the amber brand. It is shaped like
F18's ref chips (`CHIP_SHAPE` plus a `--dev` tint), not as a solid block:
the hue is what distinguishes the window, so the shape can be the app's
ordinary one. `scripts/qa/`
matches on both markers to make sure an agent's screenshots and kills land
on the dev build; see `scripts/qa/README.md`.

The right panel holds the **project file tree** (F12) and lives in the
shell, not a route, so it survives navigating from a project into one of
its sessions. Which project it shows follows the route params.
`PanelResizer` is a plain pointer-capture drag on the panel's left edge —
no `react-resizable-panels` dependency. Resizing on the session route
shrinks xterm, and the terminal's `ResizeObserver` → `fit()` → `onResize`
chain pushes the new geometry to the PTY.

The file *preview / diff* panel (F7, F8) is a separate surface, opened from
"open file" links, and is not built yet.

## State stores (Zustand)

### Projects and sessions: no store

Both are **server state**, so they live in TanStack Query under
`queryKeys.projects()` / `queryKeys.sessions(projectId)` rather than in a
`projectsStore` this spec used to describe. Which project the route is about is
a route param, read through `useActiveProject`.

Freshness is event-driven. `useSessionsSync`, mounted once in `__root.tsx`,
listens for `sessions:changed` and invalidates that project's session list plus
`projects` — whose `sessionCount` and `lastSessionAt` are aggregates over the
same rows, and the sidebar's default sort. It is mounted at the root and not per
route on purpose: the lists that most need the refetch are the ones *not*
currently mounted and polling.

The session surfaces share a workspace query for unread replies keyed by
session id (F10, ADR-0083). Refresh on project or session changes and after
an acknowledgement. Fetch the text only for the selected terminal or a
read-only view. Keep the viewed version with the display that produced it.

The `refetchInterval`s the sidebar sets (2s projects, 5s sessions) are the net
under a missed event, not the mechanism. They are also only half a net — they
cover an expanded project row and nothing else, which is why the tab strip's
titles went stale for a whole session before the listener existed.

### Chat (F3)

Only the open Chat reads conversation pages. Refresh the latest page on
`sessions:changed`. `timeline.ts` joins what was read to the rows on screen, by
row key, and keeps their identity so a row that did not change does not render
again. It lets go of rows more than 2,000 above the latest page when that page
refreshes, which only happens to a reader at the end. Keep the terminal mounted,
inert and out of view while reading Chat. Focus the composer on entry and
restore xterm focus on return.
Keep drafts out of localStorage and PTY output out of React.
`chatQueueStore` copies the queues that Rust owns, from `chat:queue`.
`chatDelivery.ts` sends from them for the whole window, mounted once at the root
by `useChatQueues`. The composer and the queue write through `chatPrompt.ts`, so
one check of the prompt covers both (ADR-0116).
`tools.ts` turns a call into words, a file, a diff or a plan, with no React in
it. `ToolActivity.tsx` draws the rows and the folded runs. A closed row renders
no body, so `OutputImage.tsx` asks for a tool's image only once its row is
open, and keeps no copy after it closes. `ImageFrame.tsx` shows one the human
sent or a reply names, through the same query, as soon as its message is on the
page. `placeImages.ts` puts a reply's images under the blocks that name them, as
a rehype plugin over what `read_chat` found (ADR-0125). The renderer asks for one
by row and index and never sends a path.
`ChatHistory` holds which rows are
open, by row key, because a call that joins a run changes parent.
`lib/skills.ts` holds the rules of the skill lookup: what opens it, what
matches and what gets inserted. It shares `SuggestionMenu` with the `@` lookup.
Seed the view from `defaultSessionView` on first visit and discard the
tab's view on close. A saved preference change leaves open views alone.
Dictation (F35) is `useDictation` in the composer over `dictationStore`, which
holds the one dictation there can be. It names each with an id and checks it
after every wait, because a cancel can arrive during any of them. The speech
models' state is a query that `dictation:model` keeps current, shared with
Settings. Which model, language and microphone to use are in `prefsStore` and go
to Rust with each `dictation_start`: a WSL window's settings table is on the
other side (ADR-0098), and dictation is not.
For interactive questions, match structured options to the currently
displayed xterm buffer. Inspect it only for a blocking question or the
image markers on the prompt during an explicit image send (ADR-0104).
`UnrecordedQuestion` reads the question itself from that buffer when Claude
Code has not recorded the call after 750 ms (ADR-0106).
`LiveQuestion` holds unsent choices per question. The CLI's screen decides
which question is up (ADR-0108).
Keep the CLI output in xterm. Retain the last parsed delivery position
for the lifetime of each route and check it on every input step (ADR-0103).
Read image previews locally via `read_image` with an 8 MiB cap. Check
that the webview can decode each image. Keep the preview out of the
stored draft. Only the path goes to the CLI.

### `sessionStore`

```ts
type SessionState = {
  activeId: string | null;
  page: SessionPage | null;         // current JSONL window
  sidePanel:
    | { kind: 'closed' }
    | { kind: 'file'; path: string }
    | { kind: 'diff'; path: string; original: string; modified: string }
    | { kind: 'plan'; path: string };
  open: (id: string) => Promise<void>;
  openFile: (path: string) => void;
  openDiff: (path: string, a: string, b: string) => void;
  closeSidePanel: () => void;
};
```

### `terminalStore`

Two fields with different jobs, and keeping them apart is load-bearing (F16).

```ts
type TerminalState = {
  tabs: Array<{ sessionId: string; projectId: string }>;  // persisted, tab order
  bySession: Record<string, LiveTerminal>;                // NOT persisted
  attach / detach / reorder / setStatus / removeByTerminal: …
};
```

`tabs` is **what you have open**; `bySession` is **what is running**. A tab
outlives its process — it survives an exit and a quit, and only closing removes
it. Nine surfaces read `bySession` to mean "running" and go on meaning exactly
that; F16 § "Where 'open' shows outside the strip" lists which of them moved to
the derived open record and which did not.

**`tabs` used to be a superset of `bySession`'s keys, and F22 ends that.** A
routine's session runs with a hidden pooled xterm and **no tab** until a human
opens one (ADR-0026), so the containment now runs only one way — every tab is a
session, but not every running session is a tab. Anything that read `bySession`
as "has a tab" is wrong as of that feature, and nothing in the types will say
so.

Each live entry holds execution (`status`) and a nullable request
(`attention`) together. Both come from `terminal_list` on adoption and
`terminal:status` thereafter, keyed by PTY ID. `promptReady` travels with
them and is what the Chat composer and the queue read to decide that a message
may be sent (ADR-0110, ADR-0116). A spawn's seed has none. Requests never transfer
to a restarted session. Close, restart and quit consult execution alone.
An `awaiting_process` with a permission request still protects its shell.

Persisted as `factorai.terminals` v1, `partialize`d down to `tabs` alone. A
`terminalId` from a previous run names nothing, and a persisted status would be a
claim about a process that is gone; restored entries come back with neither, which
is what makes them `stopped` by construction rather than by a rule someone has to
remember.

When the user navigates to a session that already has a live PTY, the Terminal
component reuses the pooled xterm and its delivery route. On unmount we do **not** kill the PTY — only an explicit close does.

### `panelStore`

The right-hand panel (F12 file tree). Built — see
`store/panelStore.ts`.

```ts
type PanelState = {
  open: boolean;                                    // persisted
  width: number;                                    // persisted, 200–600
  expandedByProject: Record<string, Set<string>>;   // NOT persisted
  selectedPath: string | null;
  toggle / setOpen / setWidth: …
  toggleExpanded / seedRoot / collapseAll: (projectId, …) => void;
};
```

`open`, `width` and the tab round-trip through zustand's `persist` middleware
into localStorage, so browser-only dev and the Playwright suite exercise the same
code path.

**They do not move to `prefsStore`** — corrected 2026-08-17. This used to say they
migrate "when that lands", and F11 drew the line differently: a width you *dragged*
is layout, not something you set in a settings page (ADR-0013). What leaves is
`diffInline`, which is a genuine preference that was parked here.

Expanded paths are per project and deliberately not persisted: a path that
existed last session may be gone, and rehydrating a tree of stale paths is
worse than starting collapsed. `seedRoot` expands the root the *first* time
a project's tree renders, distinguishing "never seeded" (`undefined`) from
"collapsed everything" (empty set) so collapse-all isn't undone.

**F21 re-keys `expandedByProject` to the checkout**, not the project. The map
holds *absolute* paths, so a project with more than one worktree currently seeds
one tree with paths belonging to another — every one of which is missing. The
project id stops being enough as an identity the moment the panel's root can move
without the route changing, and the checkout path is the thing the paths inside
are actually relative to. Same "never seeded" vs "collapsed everything"
distinction, one key deeper.

### Which checkout the panel is rooted at (F21)

Not a store of its own. The resolution is a hook over three sources, first match
wins — `session_worktrees` for this session (re-validated against
`git_worktrees`), the checkout containing `sessions.cwd`, then
`projects.real_path`. See `05-features.md` F21 for why in that order and what
happens when the first two go stale.

The **live** part lands in `terminalStore` beside `ideIssues`, from the
`session:worktree` event: `worktreeBySession: Record<string, LiveWorktree>` —
path and branch — **not persisted**, exactly as `bySession` isn't. The branch
rides along rather than being looked up, so the header badge renders from one
event instead of the badge and the panel resolving it separately and briefly
disagreeing. Rust already wrote the row before
emitting, so the durable copy is in SQLite — arriving on `SessionSummary.worktree`
— and this is only the in-flight value that saves a refetch.

**The resolution itself is a hook, not a store**: `useActiveCheckout`, three steps
with first-match-wins, and every consumer reads `root` from it rather than from
`useActiveProject`. One place decides which tree the app is showing. A signal for a session in another project is dropped on
arrival — the route owns which project the panel shows, and `FileTreePanel`'s
"which project it shows follows the route" is not up for negotiation by an event.


### `prefsStore`

**User preferences only**, persisted to localStorage as `factorai.prefs` — the
things a human chose in the settings modal, as opposed to layout they dragged
(ADR-0013, F11).

Rewritten 2026-08-17. The earlier key list was written before any of it existed and
has not survived contact: `theme` was deferred to its own roadmap item (it landed
with item 32, #28, below), `fontFamily`/`fontSize` were never specced anywhere else,
`lastProjectId` is not a preference and no feature asked for it, and the two widths
stay in their layout stores.

Keys, as shipped with F11:

- `diffInline: boolean` — default `false`. The diff viewer's default, arriving
  from `panelStore` with a one-time read-across.
- `confirmCloseSession: boolean` — default `true`. Ask before closing a working
  session with the `×`.
- `confirmCloseMiddleClick: boolean` — default `true`. The same question for a
  middle-click, which is its own switch because a wheel-click has no aim to it.
- `frontmatterOpen: boolean` — default `true`. Whether a markdown document's
  frontmatter panel starts expanded (F7). Same reasoning as `restoreTabs`: the
  fields were already on screen before the panel existed, so the switch arriving
  after the behaviour must not take information away. It decides the state a
  document *opens* in — the panel's own chevron is a peek and is deliberately not
  written back, unlike `diffInline`.
- `defaultSessionView: 'terminal' | 'chat'` — default `terminal` (F3).
- `restoreTabs: boolean` — default `true`, and that default is settled by history
  rather than taste: F16's restore shipped unconditionally, so the switch must not
  change what people already have.
- `clock24: boolean` — default `true` (2026-08-29). Every surface that prints a
  clock reads it: a routine's schedule and next run, the graph's absolute
  timestamps, and the routine editor's own time field. **A display rule, not a
  locale** — the browser's locale decides how `toLocaleString` and a native
  `<input type="time">` render, and those disagreed with the app's own 24-hour
  text on the same screen, which is why that field is a hand-built control
  (F22).
- `theme: 'system' | 'light' | 'dark'` — default `system` (roadmap item 32,
  #28). Applied by `lib/theme.ts`; see § Theming.
- `chatWidth: 'boxed' | 'expanded'` — default `boxed` (F3, F11, #241). A missing
  key takes the default, and a value this build does not know reads as `boxed`.

The store exposes `applyPrefs(next)` — one write for a whole Save, so a
half-applied save cannot exist — plus `setDiffInline`, because the diff footer's
own toggle sets the same value. **Save writes the rows its draft changed, over
what is stored at that moment** (`prefsToSave` in `lib/settingsDraft.ts`), not
the whole draft: **Switch theme** and **Switch chat width** run from the palette
or a shortcut with the modal open, and a Save about another row must not put
them back.

**The `diffInline` read-across is its own module** (`store/diffInlineHandover.ts`),
imported by *both* stores. Both hydrate at import time and `panelStore`'s v3
migration rewrites `factorai.panel` without the key, so which one touches storage
first is decided by module order — a snapshot taken lazily inside `prefsStore`
would read the value or read nothing depending on which file Vite loaded first.
Thirty lines to protect one boolean, because silently resetting a choice somebody
made is not the kind of small that is fine.

Settings Rust must read are **not** here; they go through `get_setting` /
`set_setting` into the SQLite `settings` table.

## TanStack Query usage

Pure read-only queries are cached via Query; writes invalidate keys.

```ts
const projectsKey = ['projects'] as const;
const sessionsKey = (projectId: string) => ['sessions', projectId] as const;
const sessionPageKey = (sessionId: string, offset: number, limit: number) =>
  ['session', sessionId, offset, limit] as const;
const searchKey = (q: string, projectId: string | null) => ['search', q, projectId] as const;
```

Terminal output is **not** TanStack Query data — it streams via events
straight to xterm, bypassing React reconciliation.

`path_kinds` (F19) is the one file-system read that is **not** a Query either.
It is called from inside xterm's `provideLinks` callback, on mouse move, outside
React entirely — so it gets a plain `Map` cache in `lib/fileLinks.ts` rather than
a query key. Nothing renders from it: the answer decides whether a range becomes
a link, and xterm owns that painting.

## Search params on the root route

`?file=` is the open path (F7). `&diff=` turns it into a diff (F13). **`&line=`
and `&col=` place the cursor** (F19) — validated on the root route with the
other two, so a hand-edited URL cannot reach Monaco with a negative line, and
dropped whenever `file` is absent, since a position in no file is not a state.

Both position params are 1-based, matching what `foo.ts:42:7` means to everyone
who writes it and what Monaco's `setPosition` expects.

**`file` and `diff` are carried across a navigation that never mentioned them**,
by a middleware in the root route's `search.middlewares`
([ADR-0042](adr/0042-the-open-file-rides-across-a-navigation.md)).
Without it every `<Link>` to a session drops them and the viewer goes blank when
you switch session or start a new one. A middleware rather than a `search` prop
on each of the fifteen call sites that navigate: one of them is
`useStartSession`, so the next link someone adds would have to remember too.

A navigation and a close are indistinguishable from inside the middleware — both
arrive with no `file` — so the discriminator is `activeByCheckout` in
`viewerStore`: `ViewerPane` drops the tab before it clears the param, so a real
close has left no record of the file and a navigation still has one. This is
also why `retainSearchParams` cannot be used: it fills a key that is *missing*,
and `validateSearch` spells every key out, so no key ever is. `line` and `col`
are deliberately not carried — a position is a one-shot instruction to reveal
something, not a property of the file being open.

**`?settings=claude|editor|confirmations|sessions`** opens the settings modal at
one section (F11), validated the same way — a section nobody has built is not a
section, so `?settings=appearance` opens nothing. It is a modal *and* a URL
deliberately: the URL is where deep links, reload survival and browser-back-closes
come from, and none of them needed a route. `hooks/useSettingsModal.ts` reads and
writes it, exactly as `useFileViewer` does for `?file=`.

Both modals are mounted on the **root** route, beside `QuitConfirm`, because both
are app-level rather than route-level — which is also what lets a hook update the
param without knowing which route is showing.

## Terminal component

One pair of bridge listeners serves the renderer (ADR-0085). Install
both before invoking either spawn command. Bind the pooled xterm to a
fresh terminal UUID before launch, or the live ID from the store on
reattach. Write decoded bytes directly to that xterm. Route input and
resizes to the same PTY. Moving a host or adopting a Codex session ID
leaves this binding intact.

On exit, enqueue the marker behind the bytes once. If spawn has yet to
return, hold the exit for lifecycle observers until the store records the
PTY. Keep no pre-attach byte queue. Allow up to 64 concurrent launches,
each for 30 seconds. On overflow or timeout show the launch error and
allow a fresh attempt. Release failed or disposed routes, and stop a
newly spawned PTY that answers after its owner has gone. Ignore output
for unknown IDs, including during a renderer reload. Reattach to live
PTYs without replaying acknowledged history. Set the modes of the live
snapshot on the fresh xterm before its first byte, so that clicks and pastes
still reach the program (ADR-0120).

**Backpressure (ADR-0086).** Batch the latest cumulative offset per PTY
after xterm's write callback. Send after 8 ms and retry unconfirmed batches
on rejection or timeout. Drop stale callbacks on disposal. On reload,
install both listeners and register the live IDs before requesting the
unconfirmed suffix under a fresh epoch. Retry a failed resume with the
same epoch. Wait for the first live snapshot before agent and shell panes
decide whether to launch. A slow response must not start a second PTY.
If an old launch produces output after the reload snapshot,
check the live list again. Adopt only unbound IDs confirmed by Rust,
without buffering stray events or rebasing a new launch.
For a live hidden session or shell,
create its pooled host on first output without opening a tab or taking
focus. Report xterm focus to Rust, including when a focused pane finishes
launching.

Resize: a `ResizeObserver` calls `fitToHost`, and xterm's `onResize` sends the
new `cols`/`rows` to `terminal_resize`. **Except during a panel drag**: while a `PanelResizer`
is held the observer does nothing, and the terminal fits once when the pointer
is released (`lib/panelDrag.ts`, PERF-30) — a resize per drag frame made the
agent redraw its whole screen for each one.

## File viewer & diff

**Monaco**, not CodeMirror 6 — see ADR-0007 for why the spec's original
choice was superseded (the diff editor F8 needs, mainly).

`components/viewer/` holds all of it, and nothing outside that directory
imports Monaco:

- `monaco.ts` — the only Monaco import site. Pulls `editor.api` plus
  `basic-languages/monaco.contribution`, which is every Monarch grammar with
  **no** web-worker requirement (the workers back language services, i.e.
  IntelliSense, which the viewer doesn't want — editing is a text buffer and a
  Save, not a language service). Also owns the `factorai-dark` and
  `factorai-light` themes — both defined on first use, and switched with
  Monaco's global `setTheme` when the app theme moves — and language resolution
  via Monaco's own registry.
- `HighlightedCode.tsx` — code outside an editor: Chat's code blocks and tool
  input (F3). It imports `monaco.ts` dynamically, on the first block with a
  label. `colorSpans` there takes only the token classes from Monaco's
  `colorize` and cuts the original text with them, because that HTML turns
  spaces into `&nbsp;` and tabs into spaces. Token classes are numbered per
  theme, so a theme switch asks again. `diffSpans.ts` colours a diff, which
  Monaco has no grammar for.
- `FileView.tsx` — one file, modal-agnostic. Runs the `read_file` query, renders
  the editor / binary card / empty state, and the footer. Owns the edit buffer,
  Save, Revert and the changed-on-disk banner (F26); the draft store outlives it.
- `ViewerPane.tsx` / `FileTabs.tsx` — the host (a column, or a split under the
  tree) and its strip of open files, chosen by measurement (ADR-0037).
- `FileViewerModal.tsx` — the expand, reached from the pane's header.
  `React.lazy`-loads `FileView`, so Monaco lands in a chunk fetched on first
  open and the initial bundle is unchanged.

`vite.config.ts` lists both Monaco entry points in `optimizeDeps.include`;
without that, Vite discovers them the first time a file is opened and reloads
the page mid-interaction.

**The viewer is an editor** (F26). It shipped read-only with no edit affordance
at all, and that paragraph used to say editing would arrive with F9's CLAUDE.md
editor for one path; instead every text file is editable with an explicit Save,
and F9 is the remainder. Four cases stay read-only and say why in the footer:
binary, truncated, invalid UTF-8, and a plan. A diff is read-only too —
"accept / reject" of diffs ships in v2 alongside the MCP/IDE emulator.

## Session content rendering

There is **no** chronological JSONL viewer. M1's `EventLog` / `EventCard`
were removed in `c6374d6` (mounting 100+ React cards in one paint froze the
Linux webview). Chat reads one bounded page of conversation at a time and mounts
it above the rows already there (F3).

The **search results** view (`/search`, F4) lists `search_sessions` hits, each a small row: the
project's icon and name, the session title, the matched role, and a `snippet()`
excerpt (highlighted match). Rows are bounded (≤ `limit`, default 200) so no
virtualization is needed. Click a row to open the session in its current
or default view. No "fork" action — fork was cut from the MVP.

## @factorai/ui components used

Re-exported from `packages/ui` (Radix-based, shadcn shape):

`Button`, `Input`, `Textarea`, `Label`, `Dialog`, `DropdownMenu`, `Tabs`,
`ScrollArea`, `Separator`, `Tooltip`, `Card`, `Badge`, `Select`, `Avatar`.

Same exact list as factorai-v0. No new primitives needed for MVP.

## Theming

Tailwind v4 with CSS variables for colors (light + dark). The dark palette is
on `:root` and the light one on `[data-theme="light"]`, both in `@factorai/ui`'s
stylesheet. `lib/theme.ts` sets `data-theme` to `light` or `dark` on `<html>`,
resolving `prefsStore.theme` (default `system`) against
`prefers-color-scheme`, and keeps it current as either moves.

**It runs in `main.tsx` before the first render.** `prefsStore` hydrates from
localStorage synchronously, so the first frame is already in the right palette.

Three surfaces cannot read CSS variables and subscribe to `onThemeChange`
instead:

- **xterm**, through the Q8 mapper in `components/terminal/themes.ts`: the
  ground, text and cursor come from `--terminal`, `--terminal-foreground` and
  `--primary`; the light theme adds an ANSI palette that reads on white, and the
  dark theme keeps xterm's defaults. Every pooled terminal is repainted, hidden
  ones included.
- **Monaco**, through `factorai-light` beside `factorai-dark` in
  `viewer/monaco.ts`.
- **Mermaid** watches `data-theme` itself and re-reads the tokens
  (`viewer/mermaid.ts`).

The markdown preview takes its `prose` colours from the tokens (the
`prose-tokens` utility) rather than `prose-invert`, which is a fixed dark scale.
PDF pages stay white paper in both themes (F7).
