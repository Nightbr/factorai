# factorai — Overview

## What we're building

**An ADE — an Agentic Development Environment.** One place to build software
with agents, rather than an editor with an agent bolted into a pane.

An IDE is arranged around a cursor: it opens files one at a time, and the
process running your agent is a rectangle at the bottom of the screen. That
arrangement assumes the human is the one typing. When the agent writes most of
the code, the assumption is wrong and everything built on top of it is subtly
in the way.

So the unit of work here is a **session**, not a file. Agents are long-lived
processes you launch, watch, resume and kill. Reading code is something you do
to *check on* the work, which is why it sits beside the terminal instead of in
place of it.

## The operating model

**Agents are at the centre. The human supervises, decides, reviews, and sets
the rules agents run under.** That sentence is the product, and it is meant to
be load-bearing rather than a slogan — each of those four verbs is a surface,
and how well each is served is a fair way to judge any proposed feature.

| The human… | Served today by |
| ---------- | --------------- |
| **Supervises** | Per-session status — running / idle / waiting-for-input / stopped — surfaced in the sidebar, tabs and project rows (F16, F5). Nothing important happens off-screen. |
| **Decides** | The app refuses to make irreversible calls on your behalf: closing a tab kills a session and asks first, quitting with live sessions asks (ADR-0005), restarting to update asks (F14). |
| **Reviews** | The `Changes` panel, diff viewer and tree decorations (F13, F12). Read-only **on purpose** — ADR-0009 — because the agent writes and the human checks. |
| **Sets the rules** | `CLAUDE.md` and `.claude/plans/` per project (F9). |

The fourth row is the thin one, and saying so is the point of the table: **F9
is the only place the human edits the rules an agent runs under, and it is the
one thing in this list that isn't built yet** (roadmap item 2 (#14)). Under the old
"session browser" framing it read as a nice-to-have file editor. Under this
one it is the human's only lever on agent behaviour, which is a different
priority argument entirely.

**A tension worth naming rather than resolving here.** "A unified platform to
build software with agents" and "specifically the official `claude` CLI's
session files" (see Non-goals) are not obviously the same product. Everything
built so far reads `~/.claude/`, and nothing about the ADE framing on its own
justifies widening that — but the two will have to be reconciled eventually,
and pretending they already agree would hide the decision.

## Identity

| Field          | Value                          |
| -------------- | ------------------------------ |
| Product name   | `factorai`                     |
| App identifier | `dev.factorai` (`dev.factorai-dev` in a dev build — ADR-0024) |
| Window title   | `factorai` (`factorai DEV` in a debug build) |
| pnpm scope     | `@factorai/*`                  |
| Rust crate     | `factorai` (lib `factorai_lib`)|

**The version fields in the repo hold the next stable** (ADR-0064, 2026-09-23;
until then they sat at a `0.1.0` placeholder). `apps/desktop/package.json`,
`tauri.conf.json`, `src-tauri/Cargo.toml` and `Cargo.lock` say e.g. `0.49.0`; an
alpha build is stamped `0.49.0-alpha.N` by `release.yml` without committing it,
a dev build calls itself `0.49.0-dev`, and promoting `0.49.0` to stable commits
the bump to `0.50.0`. Nobody bumps by hand and nobody tags by hand: alphas
build themselves from green `main`, stable goes through `promote.yml`, and a
hand-pushed `v*` tag is refused. The released versions are on the tags.

**A stable release opens with its What's new page** (ADR-0123).
`apps/docs/docs/releases/vX-Y.mdx` is on `main` and live before the promote,
which puts the page's `description` and its link above the generated notes, on
the GitHub release and in `CHANGELOG.md`, and deploys the site when it is done.

## MVP scope (in)

| Capability              | What it means                                                   |
| ----------------------- | --------------------------------------------------------------- |
| Project list            | Folders found under `~/.claude/projects/`, decoded to real paths |
| Session browser         | List sessions per project; metadata (title, last activity, turn count) |
| Full-text search        | Search across all sessions by message content                   |
| Embedded terminal       | xterm.js in webview, PTY in Rust, one tab per session           |
| Launch / resume         | `claude --session-id <id>` for a new session, `--resume <id>` for an existing one (ADR-0008) |
| File preview side panel | Open a file in Monaco with syntax highlighting (ADR-0007)        |
| Diff viewer             | Inline + side-by-side diff for a file change (read-only initially) |
| Plans / CLAUDE.md       | Browse and edit `CLAUDE.md` and `.claude/plans/*.md` per project|
| SQLite cache            | Session index, search index (FTS5), settings                    |
| Status indicators       | running / idle / waiting-for-input / stopped per session terminal |
| Auto-naming             | Pick up session names produced by Claude's `/rename` command    |

## Explicitly dropped from MVP

These are the trickiest pieces, cut to keep the MVP finishable. Each gets a
stub in `07-open-questions.md` for a possible follow-up.

| Dropped                          | Why                                                          |
| -------------------------------- | ------------------------------------------------------------ |
| MCP / IDE emulator               | Implementing a WebSocket-based MCP server that impersonates an editor for Claude CLI is a project on its own. Dropped from the MVP, but **no longer deferred** — it graduated into roadmap item 19 (#25) on 2026-08-15, because the operating model above makes it the *push* half of review. |
| Scheduler (`schedule-runner`)    | Cron-style session runs add a lot of surface; not core to the browse/manage loop. **No longer deferred** — it graduated into roadmap item 42 (#15) on 2026-08-28 as **Routines**, a per-project scheduled object, because the operating model above makes "sets the rules agents run under" a first-class verb. |
| Grid overview (live multi-PTY)   | Single-session focus is enough for v1. Multi-PTY rendering is expensive in the webview. |
| Activity heatmap                 | Nice-to-have. Easy to add later from the cached session index. |
| ~~Auto-updates~~ **shipped**     | Was deferred; landed 2026-08-14 on `tauri-plugin-updater` (F14, ADR-0010). |
| Claude OAuth helper              | Use the user's existing `claude` login. We don't reimplement `claude-auth.js`. |
| Launch-in-external-terminal      | Embedded xterm is the only path for MVP. External terminal action is a deferred feature. |
| ~~Windows support~~ **shipped**  | The initial WSLg bootstrapper (ADR-0044) is superseded by a native Windows x64 installer with optional WSL 2 workspaces (ADR-0098). |

## Non-goals

- We are **not** trying to be a drop-in replacement for any existing session
  manager. Where prior art made a UX choice we'd undo, we undo it.
- We are **not** building a Claude alternative or a multi-provider session
  manager. This is specifically for the official `claude` CLI session files.
  (See the tension named under "The operating model" — this holds until it is
  deliberately revisited, not by drift.)
- We are **not** shipping cloud sync or accounts. Everything is local.
- We are **not** taking decisions away from the human to look autonomous. An
  ADE where the agent is central is not one where the human is absent: every
  irreversible action keeps its confirmation, and "the agent already did it"
  is never a reason to skip asking.
