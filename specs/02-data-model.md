# Data model

## Source of truth: `~/.claude/projects/`

Claude Code persists session state on disk in a fixed layout. We **read** this
directory as the ground truth for session *content* and cache derived data in
our own SQLite.

It is not the source of truth for what your **workspace** contains — that is a
record of folders you added, kept in `projects` and written by nothing else
(ADR-0011). This directory is where we go to find out what Claude has done, not
what you are working on.

```
~/.claude/
├── projects/
│   └── <encoded-project-path>/
│       ├── <session-id>.jsonl       # one event per line
│       ├── <session-id>/            # created lazily, per session that spawned agents
│       │   └── subagents/
│       │       ├── agent-<id>.jsonl # one sub-agent's transcript, same event shape
│       │       └── agent-<id>.meta.json
│       └── ...
├── settings.json                    # global settings
└── ...
```

Sub-agent transcripts carry `isSidechain: true` and an `agentId` on their
events. They are **sessions of a kind** — same JSONL event format, indexed
into `sessions` with `subagent_of` set — but they are never resumable:
`claude --resume` looks for a top-level `<id>.jsonl` under the project, and
an agent id has none. They surface nested under their parent in the session
list (F2), open read-only (F3), and don't count toward `session_count`.

### Project-path encoding

**This is one agent's naming scheme, not an identity.** It lives in
`agents::claude` and nothing outside that module encodes or decodes a path. A
project is a folder you added, keyed by a uuid (ADR-0011); the encoding is how
we find *Claude's* directory for a folder, and how a second agent's adapter
would differ.

The encoding is lossy. Use recorded paths for the reverse mapping.

Encoding rule observed from existing claude folders:

- Replace path separators (`/`, `\`) **and dots (`.`)** with `-`.
- Drop trailing separators before encoding. On Windows strip the verbatim
  drive prefix (`\\?\`) and fold the drive colon and non-alphanumeric
  characters too. `C:\Users\Alice Smith\repo\.claude\worktrees\wt` becomes
  `C--Users-Alice-Smith-repo--claude-worktrees-wt`.
- Result: `/Users/alice/code/foo` → `-Users-alice-code-foo`, and
  `/Users/alice/repo/.claude/worktrees/wt` → `-Users-alice-repo--claude-worktrees-wt`
  (the `/.` before `claude` folds to `--`).

The dot is not optional: every git-worktree checkout factorai creates lives
under `.claude/worktrees/` (F21), so an encoder that folds only the separator
produces a directory name that exists for no such path, and every transcript
probe for a worktree session misses — `--resume` silently degrades to
`--session-id` and the conversation is replaced by an empty one.

Decoding is ambiguous (a real `-` or `.` in the path collides with the separator).
Strategy: prefer the `cwd` Claude itself recorded in the transcript (Q4), and
fall back to walking decoded candidates and probing with `Path::exists()`. A
candidate we cannot confirm is discarded rather than guessed at — filing
sessions under a folder nobody worked in is worse than admitting we don't know.
The answer is cached in `discovered_projects.real_path`, which is also the
column the workspace links against.

### Session JSONL format

Each `.jsonl` file is a sequence of newline-delimited JSON objects. Each
object is a single "turn" — user message, assistant message, tool call,
tool result, or meta event (rename, summary).

> **Important caveat.** Anthropic does **not** publish a stable schema for
> these files. Everything below is reverse-engineered from a corpus of
> real sessions. Treat fields as
> additive: tolerate new ones, never refuse a record because it has
> extra keys, and render unknown event types as collapsed JSON.

#### Top-level event envelope

Every event we've seen has at least the following fields. Field presence
varies by event type; only `type`, `uuid`, and `timestamp` are reliable.

| Field          | Type           | Required | Notes                                                       |
| -------------- | -------------- | -------- | ----------------------------------------------------------- |
| `type`         | string         | yes      | discriminator (see table below)                             |
| `uuid`         | string (uuid)  | yes      | unique per event within the session                         |
| `parentUuid`   | string (uuid)  | no       | nullable on the first event of a session                    |
| `timestamp`    | string (ISO 8601) | yes   | UTC                                                         |
| `sessionId`    | string         | sometimes| equals the filename minus `.jsonl` on most events           |
| `cwd`          | string         | sometimes| Claude's working directory when the event was recorded     |
| `version`      | string         | sometimes| Claude CLI version that wrote the event                     |
| `gitBranch`    | string         | sometimes| recorded on some user/assistant events                      |
| `message`      | object         | sometimes| present on `user` and `assistant` events                    |
| `toolUseResult`| object/string  | sometimes| only on `tool_result`-style events                          |

#### Known `type` values

| `type`         | Meaning                                              | Renderer behaviour                |
| -------------- | ---------------------------------------------------- | --------------------------------- |
| `user`         | A user message (typed prompt or tool result wrapper) | Markdown body via `marked`        |
| `assistant`    | An assistant response chunk                          | Markdown body                     |
| `summary`      | Session-level summary written by Claude              | Rendered as a chip / pinned card  |
| `system`       | Internal CLI message (rare)                          | Collapsed by default              |
| _anything else_| Unknown — defensive fallback                         | Collapsed JSON viewer             |

We **do not** assume `tool_use` / `tool_result` are top-level event
types. In current Claude Code, tool use is encoded as content blocks
**inside** a `user` or `assistant` `message.content` array (see below).
A `rename` event type is documented in older third-party notes; we have not
observed it in current corpora, but we still check `message.content[0].text`
and the top-level `title` field for a `/rename` payload as a fallback.

#### `message.content` shape

For `user` and `assistant` events:

```ts
type Message = {
  role: 'user' | 'assistant';
  // Either a plain string (legacy / simple messages) ...
  content: string | ContentBlock[];
  // ... or an array of typed blocks. Common block types observed:
};

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string | ContentBlock[]; is_error?: boolean }
  | { type: 'thinking'; thinking: string }                                     // extended thinking
  | { type: string; [k: string]: unknown };                                   // unknown — show as JSON
```

Tool use we care about for file panel wiring:

| Tool name | What we do                                                       |
| --------- | ---------------------------------------------------------------- |
| `Read`    | Show "Open file" link → opens path in side panel                 |
| `Write`   | Show "Open file" link; if a follow-up event has the old content, offer diff |
| `Edit`    | Show diff (old → new) in side panel                              |
| `MultiEdit` | Show diff for each hunk                                        |
| `TodoWrite` | Render the todo list inline                                    |
| _other_   | Collapsed JSON                                                   |

#### Rust representation

Parse defensively: outer `serde_json::Value` first, then narrow.

```rust
#[derive(Debug, Clone, Deserialize)]
pub struct SessionEvent {
    pub r#type: String,
    pub uuid: String,
    #[serde(rename = "parentUuid")]
    pub parent_uuid: Option<String>,
    pub timestamp: String,
    #[serde(rename = "sessionId")]
    pub session_id: Option<String>,
    pub cwd: Option<String>,
    pub version: Option<String>,
    pub message: Option<Message>,
    // Anything we don't recognise — preserved for rendering, never panics.
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Message {
    pub role: String,
    pub content: MessageContent,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum MessageContent {
    Text(String),
    Blocks(Vec<serde_json::Value>),
}
```

We deliberately keep `content` blocks as `serde_json::Value` — the
renderer is the only place that cares about block shape, and TS handles
"unknown variant → fallback" more naturally than Rust enums do.

#### Persistence implications

- **`updated_at`** comes from the last event's `timestamp`.
- **`title`** is derived in priority order:
  1. last event whose `message.content` is `[{type:'text', text:"#rename: ..."}]`
     (legacy fallback)
  2. last event with a top-level `title` field
  3. the first user message that carries intent, trimmed to 60 chars. Claude
     Code wraps what the user did in marker tags, handled two ways:
     - **Commands** are unwrapped to how they were typed, sigil kept: a
       `<bash-input>git pull</bash-input>` → `!git pull`, and a
       `<command-name>/foo</command-name>` with an optional `<command-args>` →
       `/foo args`.
     - **Injected context** — the `<local-command-caveat>`, a
       `<system-reminder>`, the IDE's `<ide_opened_file>` note — is not the
       user's words and is stripped. Any prose left in the same message titles
       the session; a message that was only context is skipped so the next user
       message is used instead.
     - **Codex image attachment wrappers** such as
       `<image name=[Image #1] path="/tmp/codex-clipboard-…png">`, their
       `</image>` closing tags, and the adjacent `[Image #1]` label are removed
       from display titles. Words after the image can title the session; an
       image-only message lets the next user message supply the title.
     The raw text still feeds FTS unchanged.
  4. session UUID's first 8 chars (last-resort)
- **`cwd`** is the first non-null `cwd` we see. Used to resolve the
  encoded project path to a real path authoritatively (see Q4 below).

We parse incrementally (newline scan), never load the whole file into
memory, and stream summary metadata to the UI.

## SQLite schema

`~/.local/share/dev.factorai/factorai.db` (per platform via `app_data_dir`).
Tables created on first launch and migrated forward by ordered SQL files in
`apps/desktop/src-tauri/src/db/migrations/`.

**A dev build opens a different file** —
`~/.local/share/dev.factorai-dev/factorai.db`, from its own `identifier`
(ADR-0024). Migrations are forward-only, so sharing one file meant a dev run
could migrate the installed release out of its own schema; it does not any
more. A dev database starts empty and rebuilds `sessions` from
`~/.claude/projects` on the first scan — `projects` and `settings` are the rows
worth copying across, and copying means SQLite's backup API rather than `cp`,
since the other file's WAL is not checkpointed.

Two tables carry the project model, and **which one owns which fact is the
design** (ADR-0011). `projects` records decisions you made; `discovered_projects`
records what an agent's store contains. The scan never writes the first; user
actions never write the second.

### `projects` — the workspace

| col              | type      | notes                                                   |
| ---------------- | --------- | ------------------------------------------------------- |
| id               | TEXT PK   | uuid v4. Not derived from the path                      |
| real_path        | TEXT      | canonical absolute path, **NOT NULL UNIQUE**            |
| display_name     | TEXT      | last path component                                     |
| missing          | INTEGER   | 0/1 — the folder is gone from disk                      |
| opened_at        | INTEGER   | unix ms                                                 |

`session_count` and `last_session_at` are **not columns**. They are aggregated
per query from the sessions of every discovered directory linked to the folder:
they change whenever the indexer runs, and a stale count is worse than a join.

**The host owns the database** (ADR-0098). One database per distribution,
one on Windows. The window selects the host, so identical project paths or
agent session IDs in two distributions cannot alias. A project on the Windows
drive belongs in the Windows window. The old WSLg drive badge is retired.

**A project has no position of its own.** It has a sidebar row, and the row has
one — see `sidebar_rows` below. There was a `pinned INTEGER` column here until
migration 0011, and a `sort_order INTEGER` until 0012; ADR-0023 and ADR-0025
record why each went.

### `sidebar_rows` — the sidebar's tree

| col        | type      | notes                                                        |
| ---------- | --------- | ------------------------------------------------------------ |
| id         | TEXT PK   | uuid v4. Durable — survives a rename, and `expanded` keys on it |
| kind       | TEXT      | `'group'` or `'project'`                                     |
| parent_id  | TEXT      | the group holding this row; NULL is the top level            |
| sort_order | INTEGER   | position **among siblings**                                  |
| project_id | TEXT      | set on a project row, `ON DELETE CASCADE`                    |
| name        | TEXT     | set on a group row. **A group is a row** — there is no `project_groups` table |

Two CHECK constraints carry the rules: `kind = 'project' OR parent_id IS NULL`
**forbids sub-groups** in the schema rather than only in the commands, and the
second enforces exactly one payload per kind. Group rows and loose project rows
share the top-level sequence, which is what lets them interleave.

`sort_order` is **not a permutation of `0..n-1`**. `add_project` and
`create_group` write `MIN(sort_order) - 1` so a new row lands on top without an
UPDATE over every sibling, and `remove_project` leaves a hole; `list_sidebar`
tie-breaks on the project's `display_name` so the order stays deterministic
anyway, and only `reorder_sidebar` renumbers densely from zero.

`ON DELETE SET NULL` on `parent_id` is a **safety net, not the mechanism**:
`remove_group` splices its children into the group's own position, keeping their
internal order. The cascade alone would drop them at the top level still carrying
intra-group ordinals that collide with whatever is there.

### `profiles` — the Claude identities on this machine

| col        | type      | notes                                                            |
| ---------- | --------- | ---------------------------------------------------------------- |
| id         | TEXT PK   | uuid v4. Not derived from the directory, so a profile can be renamed and re-pointed without orphaning what is assigned to it |
| agent      | TEXT      | `'claude'` or `'codex'` (F30, chosen in the form). What "one default" is scoped by — there is no Claude profile on a Codex agent. Since ADR-0061 it is also what names a project's agent, through the one profile the project runs |
| name       | TEXT      | unique per agent; the only place a profile is named is a list read by eye |
| config_dir | TEXT      | absolute, **UNIQUE**                                              |
| is_default | INTEGER   | exactly one per agent. **Not stored:** `is_app_default` on the returned `Profile`, which is `is_default AND agent = agent.default` (F30) — the starred profile an unassigned project runs under |
| created_at | INTEGER   | unix ms                                                           |

F25 and [ADR-0036](adr/0036-a-profile-is-a-config-directory-passed-per-spawn.md).
A profile is a directory plus a name; `CLAUDE_CONFIG_DIR` per spawned session is
what isolates it, so nothing here is a secret.

`config_dir UNIQUE` is load-bearing rather than tidy: two profiles over one
directory would discover the same transcripts twice while `sessions.id` — a
primary key — can only belong to one `discovered_projects` row, so the two would
fight over every session on every scan.

**One default per agent** is a partial unique index,
`ON profiles(agent) WHERE is_default = 1`, because a project with no assignment
resolves through the default: two defaults is a spawn with no deterministic
identity, not an inconsistency to tidy up later. Zero defaults is not expressible
as a constraint and is prevented from the other side — `services::profiles`
refuses to delete or demote the last one.

**Migration 0017 seeds the row with `config_dir = ''`** and
`services::profiles::ensure_default` fills it in at boot from `CLAUDE_HOME` or
`$HOME/.claude`. The split has a cause: migration 0018 attributes every existing
discovery to the default profile and `profile_id` is NOT NULL, so the row has to
exist before any Rust runs — and static SQL cannot read an environment variable.
Once the directory is set it is never re-read, which is what keeps `CLAUDE_HOME`
a seed rather than a second mechanism (Q3).

`missing` is **not** a column: it is computed per query. The list is short, read
only while Settings is open, and a stored flag would need a scan to clear itself
after a remount.

### `discovered_projects` — what the agents' stores hold

| col        | type      | notes                                                            |
| ---------- | --------- | ---------------------------------------------------------------- |
| id         | INTEGER PK|                                                                   |
| profile_id | TEXT FK   | `profiles(id) ON DELETE CASCADE` — which identity's store this was found in (F25, migration 0018) |
| key        | TEXT      | the agent's own directory name — a foreign key into *their* store |
| real_path  | TEXT      | the folder it describes; NULL when unresolvable                   |
| project_id | TEXT FK   | `projects(id) ON DELETE SET NULL`; NULL = not in the workspace    |

`UNIQUE (profile_id, key)`. The `ON DELETE SET NULL` on `project_id` is what
makes removing a project cheap: the discovery survives, only the membership goes.
The `ON DELETE CASCADE` on `profile_id` is the whole lifetime of these rows —
deleting a profile takes its discoveries, and through `sessions.discovered_id`
that profile's sessions, out of the index. Nothing on disk is touched, so
re-adding a profile on the same directory rebuilds both on the next scan.

**`agent` used to be a column here and is now read through the profile** that
owns the row. It was a copy of a fact the profile already carried, and two
columns that must agree forever have nothing but discipline making them.

**`profile_id` is never NULL.** The scan iterates profiles, so it always knows
which one it is walking; NULL-means-default belongs to the per-project assignment
and only there. SQLite treats NULLs as distinct, so a nullable column would make
the scan's `ON CONFLICT(profile_id, key)` never fire and insert a duplicate row
for every project on every pass.

Migration 0018 is a **table rebuild**, which is why it runs outside the shared
migration transaction with foreign keys off — see `STANDALONE` in `db/mod.rs`,
and `tests/discovered_profile_migration.rs`, which exists because getting it
wrong deletes every session row and every pin while the transcripts sit
untouched on disk.

### `project_profiles` — which identity a project's sessions run as

| col         | type    | notes                                                        |
| ----------- | ------- | ------------------------------------------------------------ |
| project_id  | TEXT FK | `projects(id) ON DELETE CASCADE`                              |
| profile_id  | TEXT FK | `profiles(id) ON DELETE CASCADE`                              |
| agent       | TEXT    | denormalized from `profiles`, so the unique index below is an index |
| assigned_at | INTEGER | unix ms                                                       |

`PRIMARY KEY (project_id, profile_id)` plus **`UNIQUE (project_id)`** (migration
0022, [ADR-0061](adr/0061-a-project-runs-one-profile-and-that-profile-names-its-agent.md);
it was `UNIQUE (project_id, agent)` from F25 slice 3 until F30). **No row means
the default agent's default profile**, so an install that has never assigned
anything writes nothing here — the same shape `routines.catchup_hours` uses for
"inherit the app-wide setting".

A project runs **one** profile, and that profile's `agent` is the project's
agent. The denormalized `agent` used to exist for a per-agent unique index; it
stays because the resolution query reads it without a join and because the two
`BEFORE` triggers still abort a write whose `agent` disagrees with the
profile's, rather than silently correcting it: a mismatch means the caller
believed something false about what it was assigning.

`ON DELETE CASCADE` on `profile_id` is the constraint the service layer
deliberately does **not** rely on. `services::profiles::delete` refuses while any
project points at the profile, because letting the cascade run would leave those
projects spawning under the default — a silent move of someone's work to another
identity.

### `sessions`

| col            | type       | notes                                                            |
| -------------- | ---------- | ---------------------------------------------------------------- |
| id             | TEXT PK    | session UUID. Claude: the filename minus `.jsonl`. Codex: the uuid at the end of `rollout-<ts>-<uuid>.jsonl`, which is also `session_meta.id` (F30) |
| transcript_path | TEXT      | where the transcript is, for an agent whose path is not derivable from the id and the folder (F30, migration 0022). NULL for Claude, whose path is `<store>/projects/<encoded cwd>/<id>.jsonl`; written by the indexer for Codex. `Transcripts::locate` reads it first and derives second |
| discovered_id  | INTEGER FK | `discovered_projects(id) ON DELETE CASCADE`                      |
| title          | TEXT       | from `/rename` event, else first user message excerpt            |
| created_at     | INTEGER    | from first event timestamp                                       |
| updated_at     | INTEGER    | from last event timestamp                                        |
| turn_count     | INTEGER    |                                                                  |
| file_mtime     | INTEGER    | filesystem mtime when last indexed (for change detection)        |
| file_size      | INTEGER    | bytes at last index (cheap "did this change?" probe)             |
| last_cwd       | TEXT       | **last** observed `cwd` (F21, migration 0008). How the panel notices an agent that moved into a worktree without saying so. Only ever read through containment against the repository's checkouts — the raw value follows every `cd` a shell command makes. |
| touched_paths  | TEXT       | the last eight paths this session's own tool calls named, as a JSON list, most recent last (F21, migration 0010, which replaced 0009's single `last_touched` and left that column in place, unread). Always absolute: a `~/` or `$HOME/` in a shell command is expanded when the transcript is indexed. The signal for an agent that drives another checkout by path and so never moves its cwd at all. A guess at another program's tool schema, so it is allowed to be null for any reason; believed only when it lands in a *linked* checkout. |
| parse_version  | INTEGER    | which version of `index_session` wrote this row (migration 0009). A row below the current constant is reparsed once on the next scan, which is the only way a column derived from a transcript can be backfilled. Replaces 0008's ad-hoc `cwd IS NOT NULL AND last_cwd IS NULL` test, which could not generalise: the same shape for a column that is legitimately null never converges. |
| indexed_bytes  | INTEGER    | the offset the indexer finished at, and where the next pass resumes (migration 0021, PERF-03). Everything whose event was taken, plus every whole line permanently skipped — **not** `file_size`, because a read can land inside a line Claude is still writing, and resuming past it would lose that event for good. 0 means "parse the whole file", which is what every pre-0021 row says. |
| title_kind     | TEXT       | which source `title` came from: `custom` (a `/rename`), `ai` (Claude's own) or `derived` (the first user message, or the id). A full parse settles precedence by reading the whole file; a tail parse sees only what was appended, so it has to know what it is up against — an `ai-title` in the tail must not undo an earlier `/rename`. A `derived` title that is still the id fallback — the row was indexed while the transcript held only its header lines — is replaced by the first user message a tail brings. NULL is a pre-0021 row and forces one full parse. |

**The three path columns are stored raw and returned resolved.** `list_sessions`
runs `cwd`, `last_cwd` and `touched_paths` through `fs::canonicalize` on the way
out, because every path in `git_worktrees` has already been through it and the
renderer decides which checkout a session is in by comparing the two — a path
that reaches the same directory by another name (a `..` hop, a symlink a shell
walked through and kept in its logical cwd) matches no checkout at all, and the
panel then sits silently on the project. F34 resolves the last two the same way
before it looks for the worktree whose branch names an issue. It cannot be done on
the way *in*:
`resume_cwd` probes for a transcript at `encode_path(cwd)` and `claude` encoded
the path it was given, so a resolved twin would make that probe miss for exactly
the moved sessions it exists for.
| cwd            | TEXT       | **first** observed `cwd` from events — where the session started. Said "last observed" until 2026-08-21; `indexer.rs` has always written the first (`if cwd.is_none()`), and both F19's relative-path resolution and F21's checkout default read it as the starting directory. |
| subagent_of    | TEXT       | parent session id for a sub-agent transcript; NULL for a real one. No FK: read_dir order can index an agent before its parent, and an enforced reference would turn that into an error. |

A session hangs off the **discovery**, not the workspace: it belongs to a
directory in an agent's store, and whether that directory is in your workspace
is a separate, changeable fact. Putting the link one level up means adding or
removing a project updates a handful of rows instead of every session in it.

A **sub-agent** transcript hangs off the same discovery as the session that
spawned it. Claude Code writes it to `<session-id>/subagents/agent-*.jsonl`
inside the store directory, and that nested folder is part of a session rather
than a directory of the store — reading it as one is what used to manufacture a
project called `subagents`.

Codex child rollouts keep their own recorded paths and discovery. Their
header supplies the parent thread id (F30). A child with no identifiable
parent uses a non-UUID `codex:orphan:<id>` reference, so it remains
read-only and cannot match a real thread. Check the relationship even
on a file-stat cache hit.

Live status is in-memory only and has no column here.

### `messages` and `messages_fts` (FTS5 external content)

```sql
CREATE TABLE messages (
  id         INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  role       TEXT NOT NULL,  -- 'user' | 'assistant'
  body       TEXT NOT NULL   -- flattened text content
);
CREATE INDEX idx_messages_session ON messages(session_id);

CREATE VIRTUAL TABLE messages_fts USING fts5(
  role, body,
  content = 'messages', content_rowid = 'id',
  tokenize = 'porter unicode61'
);
```

Populated by the indexer; not the source of truth (rebuildable). **Every write
goes to `messages`**; three triggers (`messages_ai`, `messages_ad`,
`messages_au`) keep the index in step, and nothing writes to `messages_fts`
directly.

**`session_id` is a column of the table, not of the index** (ADR-0053,
migration 0020). It used to be an `UNINDEXED` FTS5 column, which meant
`DELETE … WHERE session_id = ?` read every row of every session — 8 ms at 232
sessions, 121 ms at 11 600, on the thread that paints, on every re-index of a
changed transcript. With a b-tree over it the delete is a lookup and flat in
the size of the index.

Two consequences for anything querying it: **`body` is column 1** for
`snippet()`, where the old shape had it at 2, and a hit recovers its session
through `JOIN messages ON messages.id = messages_fts.rowid`.

No `project_id`: a workspace id is not stable across a remove and a re-add, so
storing one would leave rows pointing at projects that no longer exist. The
project is resolved through `sessions` → `discovered_projects` at query time.

### `_meta`

Migration bookkeeping: one row per applied migration, keyed `migration:<name>`
with the applied-at timestamp as the value. Written by `db::open`, read by
nothing else — it exists so a migration runs once.

| Column | Type    | Notes                    |
| ------ | ------- | ------------------------ |
| key    | TEXT PK | e.g. `migration:0004_workspace_projects` |
| value  | TEXT    | RFC3339 applied-at       |

### `settings`

| col   | type    | notes                                        |
| ----- | ------- | -------------------------------------------- |
| key   | TEXT PK | dotted namespace: `claude.binary`, `codex.binary`, `agent.default`, `routines.catchup_hours`, `routines.max_concurrent`, `routines.open_tab` (`true`, or no row for off), `updates.channel`, `github.binary`, `gitlab.binary`, `issues.default_tracker` (`linear`, `none`). One `SettingKey` variant per key, never a parameterised one (F30 § "Storage") |
| value | TEXT    | the value itself; **no row means unset**     |

For things that need ACID and queries — and, since F11, **specifically for the
settings Rust reads**. Written through `get_setting` / `set_setting` keyed by a
mirrored `SettingKey` union, not a free string (`03-backend-rust.md` § `settings`).

**The value is a plain `String`, not JSON.** Migration `0001`'s comment says
"JSON-encoded scalar" and predates any caller; F11 built it as a string, because
every key so far is a scalar and the one thing a JSON column would buy — a
structured preference — is exactly what belongs in `prefsStore` instead. The
comment in the migration was corrected in place when the first caller landed
(a comment, so no re-run: migrations are keyed by name).

**`SettingKey`'s serde name and the row key are deliberately different** —
`claudeBinaryPath` on the wire, `claude.binary` in the column. The dotted
namespace is the convention this table was created with and what somebody
reading it with `sqlite3` sees; the mapping lives in `SettingKey::column()`
alone, so the two vocabularies cannot drift.

**Corrected 2026-08-17.** This used to end "UI prefs go in `tauri-plugin-store`
instead (file-backed JSON, simpler)". That plugin is **removed** — it was a
dependency in both manifests and a registered plugin with no callers on either
side, and its async API would have hydrated a tick after first paint, flashing
default widths and zoom on every launch. UI preferences live in `prefsStore` on
localStorage, which is synchronous. See
[ADR-0013](adr/0013-preferences-storage-split.md) for the full reasoning
and for what "who reads this?" now decides.

### `session_worktrees` — which checkout a session is working in

| col        | type    | notes                                                     |
| ---------- | ------- | --------------------------------------------------------- |
| session_id | TEXT PK | **no FK** — see below; dropped by migration 0007           |
| path       | TEXT    | absolute path of the checkout, as git reports it          |
| updated_at | INTEGER | epoch ms of the last signal                               |

**Migrations `0006` and `0007`. Added by F21**; see
[ADR-0019](adr/0019-a-worktree-is-a-checkout-not-a-project.md) § 3.

**0006 shipped with `session_id REFERENCES sessions(id) ON DELETE CASCADE`, and
0007 removed it.** A brand-new session has no `sessions` row — that table is
derived from transcripts, and a row appears only once Claude has written one — so
an agent creating a worktree early in a session signalled a checkout for an id
the constraint had never heard of, and the insert failed with `FOREIGN KEY
constraint failed`. Found by using the app; no test had that shape.

The constraint was the design error rather than the ordering around it. This
table records **what the agent said**, keyed by an id factorai minted (ADR-0008);
`sessions` is derived state the scan owns. Making the record's lifetime depend on
the scan noticing a transcript is the mistake ADR-0011 corrects, one level down —
and it is the same argument the "its own table" paragraph below already makes,
which is what makes the FK an inconsistency rather than a trade-off.

Cleanup moved to `reap_deleted`, which is where sessions are actually deleted and
which **already exempts live sessions** — the guard a checkout record needs
anyway.

Written **by the IDE bridge's signal path** — the agent calling `setWorktree`, or
an `openFile` landing in another checkout — after the path has been validated
against `git_worktrees`. The scan never writes here.

**One other writer, and it only deletes**: `clear_session_worktree`, the header
badge's revert. It has to remove the row rather than merely stop reading it, or
the next read resolves straight back to the checkout the human just left.

**Its own table rather than a column on `sessions`, and the reason is the one
ADR-0011 turns on.** `sessions` is derived state: the indexer upserts it from
transcripts, so a decision recorded there has to be defended from its own owner
on every write. That the upsert already carries `cwd = COALESCE(excluded.cwd,
sessions.cwd)` for one column it does not own is an argument against adding a
second, not for it. Two tables, two owners — the same shape as `projects` /
`discovered_projects`.

**A row is a record, not a guarantee.** The checkout it names can be
`git worktree remove`d while the row survives, so every read re-validates against
git and falls back to the checkout containing `sessions.cwd`. F21 § "Which
checkout a session is showing" holds the three-step order.

**It is not where the PTY's cwd comes from.** That is the transcript's own `cwd`,
and conflating the two is how a resume becomes a new conversation — see F21 §
"The consequence that is not optional: resume cwd".

### `routines` — a project's scheduled prompts

| col            | type    | notes                                                        |
| -------------- | ------- | ------------------------------------------------------------ |
| id             | TEXT PK | uuid, minted by factorai                                     |
| project_id     | TEXT    | FK → `projects(id)` ON DELETE CASCADE                        |
| name           | TEXT    | what the list and the origin tooltip say                     |
| cron           | TEXT    | 5-field expression; **the stored format**, whatever wrote it |
| prompt         | TEXT    | the session's first message, passed as argv                  |
| enabled        | INTEGER | 0/1 — stops future fires; never touches a running session    |
| catchup_hours  | INTEGER | NULL means "use the app-wide default" from `settings`        |
| open_tab       | INTEGER | 0/1, or NULL to inherit `routines.open_tab` from `settings`: whether a fire puts its session on the strip, unselected (migration 0023, [ADR-0076](adr/0076-a-routine-may-open-its-session-in-a-tab.md)) |
| agent          | TEXT    | `'claude'` / `'codex'`, or NULL to inherit the project's agent at fire time (F30, migration 0022). The form's select, default *Project's agent* |
| last_fire_at   | INTEGER | the last occurrence **consumed** — run or skipped            |
| last_run_at    | INTEGER | epoch ms, written **when the session starts**                |
| last_session_id| TEXT    | the session the last fire produced; no FK, see below         |
| last_skipped_at| INTEGER | when a fire was last dropped for an overlap                  |
| last_error     | TEXT    | why the last fire failed, NULL when it did not               |
| created_at     | INTEGER | epoch ms                                                     |
| created_by_session_id | TEXT | the session that created it over the IDE bridge; **NULL means a human** |
| last_modified_by_session_id | TEXT | the session whose hand was on it last, same terms |

**Added by [F22](./05-features.md); see
[ADR-0026](adr/0026-a-routine-runs-without-a-tab.md).** Written by the
routines commands and by `RoutineRunner`; the scan never touches it.

**In SQLite rather than a renderer store because Rust reads it** — ADR-0013's
rule, and the runner is the reader. The same goes for the app-wide catch-up
default and the concurrency cap, which are `settings` rows for the same reason.

**`cron` is the only representation.** The preset picker, the `Custom…` field and
the MCP tool all write this column, so nothing has to translate between two
dialects and a routine created by an agent is editable by a human.

**The two provenance columns are migration `0014`
([ADR-0028](adr/0028-an-agent-schedules-work-but-does-not-unschedule-it.md)),
and `NULL` in them means a human** — not "unknown". Every row that predates the
column came from the editor, so the absence is meaningful and the list reads it
directly. **No foreign key**, for `session_routines`'s reason below: the bridge
writes the moment an agent calls, which is earlier than the indexer's `sessions`
row, and the trace should outlive the session being deleted (ADR-0027).

**Two columns rather than one** because an agent may amend a routine a human
wrote. With only the author recorded, an agent rescheduling your nightly digest
leaves the row looking exactly as you left it. A human's edit clears
`last_modified_by_session_id`, which is the truthful answer to *who changed this
last*; `created_by_session_id` is the standing fact and never moves.

**Three "last" columns, because they answer three questions.** `last_fire_at` is
the occurrence the scheduler consumed and is what due-ness is measured against —
it moves on a skip too, which is what stops a skipped fire coming back every
tick for the rest of the day. `last_run_at` is when a session actually started.
`last_skipped_at` is when one was dropped for an overlap, and is what lets the
list say *skipped 10:00, still running*. Folding them together loses an answer.

**Deciding a fire writes none of them** ([ADR-0030](adr/0030-a-routine-fire-is-claimed-before-it-is-recorded.md)).
An occurrence is consumed when its session **starts**, is skipped, or is given up
on — never when the runner merely decides on it, because the thing that starts it
is in the other process and the emit asking it to could reach nobody. Until one
of those three happens the occurrence is held open by a `routine_claims` row, and
that row is what keeps the next tick from deciding it a second time. This is what
made a lost fire look like a successful one: `last_run_at` said 10:17 with no
error and no session anywhere.

**A routine that has never fired is measured from `created_at`.** Saving one at
10:00 whose schedule says 10:00 does not immediately fire the occurrence it was
written a moment too late for.

**`last_run_at` is a fire, not a completion.** Written at spawn, so a run that
kill-on-quit takes still counts as having happened — see F22 § "The rules that
keep it from misbehaving" for why re-running it would be worse.

### `session_routines` — which routine started a session

| col        | type    | notes                                                |
| ---------- | ------- | ---------------------------------------------------- |
| session_id | TEXT PK | **no FK**, deliberately — see below                  |
| routine_id | TEXT    | FK → `routines(id)` ON DELETE SET NULL               |
| created_at | INTEGER | epoch ms, written at spawn                           |

**The no-FK on `session_id` is not an oversight, it is migration `0007`'s lesson
applied up front.** A brand-new session has no `sessions` row — that table is
derived from transcripts, and a row appears only once Claude has written one —
and the runner writes here at spawn, which is strictly earlier. A foreign key
would fail on every insert this table exists for. `session_worktrees` shipped
that constraint and removed it a day later; this table skips the day.

**`ON DELETE SET NULL` on the routine, not CASCADE.** Deleting a routine leaves
its sessions alone (F22), so the row survives with a null routine and the origin
icon degrades to *started by a routine that no longer exists*. Cascading here
would quietly rewrite history to say those sessions were started by hand.

Cleanup of the session side joins `reap_deleted`, which is where sessions are
actually deleted and which already exempts live ones.

### `routine_claims` — a fire decided but not yet started

| col        | type    | notes                                                  |
| ---------- | ------- | ------------------------------------------------------ |
| session_id | TEXT PK | the id the runner minted for this fire; **no FK**      |
| routine_id | TEXT    | FK → `routines(id)` ON DELETE CASCADE                  |
| occurrence | INTEGER | the occurrence being claimed, epoch ms                 |
| claimed_at | INTEGER | epoch ms — what the grace period is measured against   |

**Added by migration `0016`; see
[ADR-0030](adr/0030-a-routine-fire-is-claimed-before-it-is-recorded.md).**
The runner decides when a routine is due and the *renderer* spawns the PTY
(ADR-0026 § 2), with a `routine:fire` event the only thing joining the two.
Tauri does not buffer an emit, and the tick that catches up what was missed while
the app was closed runs from `setup()` — before the webview has loaded the bundle
— so the fire that matters most reached nobody, and the row claimed it had run.
A claim is the state between the two halves.

**Normally empty.** A row lives for the seconds between the decision and the
spawn: it is deleted when the session starts — `session_routines`, the history, is
written in the same breath — or when the runner gives up on it. So a row that
survives a restart is exactly the fire worth retrying, and this table never grows.

**`ON DELETE CASCADE`, unlike `session_routines`'s `SET NULL`.** That table
records something that happened and has to outlive the schedule. A claim for a
deleted routine cannot be started at all: there is no prompt left to start it
with.

**No foreign key on `session_id`**, for the reason above it: the `sessions` row is
derived from a transcript that does not exist yet — here the process does not
exist yet either.

### `session_activity` — unread replies (migration 0024, ADR-0083)

`_meta.unread_since` stores the installation or upgrade instant in Unix
milliseconds once. Only top-level assistant text with a transcript timestamp
strictly after it participates, including on the first scan of an imported
project. No row means read. The first qualifying reply is unread even for a
never-opened session.

- `session_id` is the primary key and references `sessions(id)` with cascading
  deletion. The Codex rollout supplies the durable id.
- `activity_at` (Unix ms) and `activity_turn` (one-based normalized event
  ordinal) identify the latest reply in lexicographic order. `message_id`
  locates its text in `messages` and is refreshed during a full parse.
- `viewed_at` and `viewed_turn` record the exact reply shown, never wall time.
  A missing or earlier pair means unread. Indexing and the message write
  share a transaction. An acknowledgement for a superseded pair changes nothing.

### `session_pins` — the sessions you pinned to the top of a list

| col        | type    | notes                                          |
| ---------- | ------- | ---------------------------------------------- |
| session_id | TEXT PK | FK → `sessions(id)` ON DELETE CASCADE          |
| pinned_at  | INTEGER | epoch ms, when the pin was made                |

**The one session-adjacent table that carries a foreign key**, and the contrast
with the two above it is the point. `session_worktrees` and `session_routines`
are written at spawn, strictly before the `sessions` row exists, so a constraint
would fail on every insert they exist for. A pin can only be made from a row that
is already in a list — so the constraint holds, and `ON DELETE CASCADE` is then
the whole of a pin's lifetime: `delete_session` and `reap_deleted` both remove
the `sessions` row and neither has to know this table is here.

**`pinned_at` is not what the list sorts on.** Pinned rows order among themselves
by recency like every other row (F2) — the pin decides which side of the boundary
a row sits on, not the order inside it. The column is kept because "pinned since
when" is the question asked of a mark left weeks ago.

**One bit, where a project's position is an ordinal.** Migration 0011 replaced
exactly such a bit on `projects` with `sort_order`; migration 0015's comment says
why a session list is the opposite shape and does not want one. See F2.

### `tracker_connections` — the issue tracker factorai is connected to (migration 0025, ADR-0094)

| col            | type    | notes                                             |
| -------------- | ------- | ------------------------------------------------- |
| tracker        | TEXT    | `linear`. PK with `workspace_id`                  |
| workspace_id   | TEXT    | the tracker's own id                              |
| workspace_name | TEXT    |                                                   |
| workspace_key  | TEXT    | its part of its URLs: `linear.app/<workspace_key>` |
| user_name      | TEXT    | whose key it is                                   |
| secret_home    | TEXT    | `keychain` or `file`: where the key went          |
| connected_at   | INTEGER | epoch ms                                          |

**The key is not here**, and `secret_home` is why it need not be: the row answers
"connected as whom" without opening the keychain. The keychain item, or the file
under `credentials/` in the data directory, uses account `linear-<workspace_id>`.
Windows Credential Manager compares target names case-insensitively, so the
target is the bundle identifier, a slash and the account's hex-encoded bytes.

**One row per tracker today**, enforced by `services/linear.rs`. The primary key
carries the workspace so that a second one is not a table rebuild.

### `issues` — what the tracker last said of each linked issue (migration 0026, F34)

| col            | type    | notes                                                      |
| -------------- | ------- | ---------------------------------------------------------- |
| tracker        | TEXT    | `linear`, `github` or `gitlab`. PK with `workspace_id` and `issue_id` |
| workspace_id   | TEXT    | Linear's id for it; a forge's host, lower case             |
| issue_id       | TEXT    | the tracker's own id; the key changes when an issue moves  |
| key            | TEXT    | `BIL-142`, or `octo/billing#93`                            |
| title, url     | TEXT    |                                                            |
| state_name     | TEXT    | the team's own word, or on GitHub Open, Closed, Not planned, Duplicate |
| state_kind     | TEXT    | Linear's `type`, which GitHub's states map onto: `triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled`, `duplicate` |
| priority       | TEXT?   | null when it has none, and always on GitHub                |
| labels         | TEXT    | JSON array of a forge's label names (migration 0028). `[]` for Linear |
| assignee       | TEXT?   |                                                            |
| assigned_to_me | INTEGER |                                                            |
| excerpt        | TEXT    | the start of the description, one line of plain text       |
| fetched_at     | INTEGER | epoch ms                                                   |
| missing        | INTEGER | the tracker answered without it; the rest is the last it said |

**One row per issue**, however many sessions it is linked to. It goes when the
last session that names it is deleted.

### `session_issues` — which issues a session is about (migration 0026, F34)

| col                               | type     | notes                                  |
| --------------------------------- | -------- | -------------------------------------- |
| session_id                        | TEXT     | PK with the three below. No foreign key: a link can precede the index |
| tracker, workspace_id, issue_id   | TEXT     | references `issues`                    |
| source                            | TEXT     | `hand`, `branch`, `prompt` or `agent`  |
| linked_at                         | INTEGER  | epoch ms                               |
| dismissed_at                      | INTEGER? | unlinked by hand; the row stays so that only a hand links it again |

A link follows its session when an agent changes the session's id, and goes when
the session is deleted or its transcript is. **Removing a project keeps its
links**: its transcripts are still on disk, and adding it again brings both back.
A link made in a session that was closed before its first message stays too: one
row that nothing reads.

### `session_issue_keys` — the keys a session names (migration 0027, F34)

| col           | type    | notes                                                |
| ------------- | ------- | ---------------------------------------------------- |
| session_id    | TEXT    | PK with the three below. No foreign key, as above    |
| key           | TEXT    | shaped like one, and no more than that. Linear: upper case, and `UTF-8` is one. A forge: `#93` from a branch, `octo/billing#93` in lower case from a URL |
| source        | TEXT    | `branch` or `prompt`                                 |
| workspace_key | TEXT    | the workspace, or the forge's host, that a URL names, lower case; `''` for a branch |
| seen_at       | INTEGER | epoch ms, when it was first named. The link's `linked_at` |
| asked_in      | TEXT?   | who has answered for it: a workspace, or `host/owner/name`. NULL: nobody was asked |

Written by the indexer, which asks nobody, and turned into `session_issues` rows
by the tab's refresh. **A row stays once answered**, so that a transcript read
again does not ask again. It follows its session and goes with it, as a link does.

### `session_pull_requests` — the pull requests linked to a session (migration 0029, F33)

| col          | type     | notes                                                     |
| ------------ | -------- | --------------------------------------------------------- |
| session_id   | TEXT     | PK with `url`. No foreign key, as for `session_issues`    |
| url          | TEXT     | the pull request's own page, spelled one way, `NOCASE`. Its host, repository and number are read from it |
| source       | TEXT     | `hand`, `transcript` or `agent`                           |
| linked_at    | INTEGER  | epoch ms. From a transcript, when the line was written    |
| dismissed_at | INTEGER? | unlinked by hand; the row stays so that only a hand links it again |

**Only the link** (ADR-0101): what the pull request says is read from its forge
each time. A row follows its session and goes with it, as an issue's link does.

### `usage_samples` — how much of a plan was used (migration 0030, F36)

| col            | type       | notes                                                  |
| -------------- | ---------- | ------------------------------------------------------ |
| id             | INTEGER PK |                                                        |
| profile_id     | TEXT       | cascades from `profiles`                               |
| window_minutes | INTEGER    | the limit's length: 300 is five hours, 10080 a week    |
| scope          | TEXT?      | the one model or feature it is for, null for all       |
| percent        | INTEGER    |                                                        |
| resets_at      | INTEGER    | epoch ms, as the last answer had it                    |
| first_at       | INTEGER    | epoch ms, the first answer with this percentage        |
| last_at        | INTEGER    | epoch ms, the last one in a row                        |

**A row is a percentage and the time it stood for** (ADR-0115), so an unchanged
answer makes the last row longer. Two rows are in one period when their
`resets_at` are less than half a window apart: a CLI moves it by seconds. Each
write keeps the rows of the limit's last five periods, which is what a chart draws,
and drops a limit that no answer has had for 90 days.

### `chat_queue_cards` — messages waiting for a session's next prompt (migration 0031, F3)

| col        | type    | notes                                                        |
| ---------- | ------- | ------------------------------------------------------------ |
| id         | TEXT PK | a uuid                                                       |
| session_id | TEXT    | no foreign key, as for `session_issues`: a message can wait before the transcript is indexed |
| position   | INTEGER | the order they go in                                         |
| text       | TEXT    | the message                                                  |
| mentions   | TEXT    | JSON of its files, line ranges and images                    |
| state      | TEXT    | `waiting`, `sending` (claimed, so its bytes may be in the terminal) or `failed` |
| error      | TEXT?   | why it failed                                                |

### `chat_queues` — whose prompt they wait for (migration 0031, F3)

| col         | type    | notes                                                       |
| ----------- | ------- | ----------------------------------------------------------- |
| session_id  | TEXT PK | one row for each session that has cards                     |
| terminal_id | TEXT    | the PTY they go to. No later one has this id, so a restart holds the queue |
| paused      | TEXT?   | `interrupted` or `failed`: the last turn did not finish     |

Both follow a session to its adopted id and go with it. A card still `sending`
when a renderer loads becomes `failed` (ADR-0116).

### `project_trackers` — a project's own issue tracker (migration 0026, F34)

| col        | type    | notes                                       |
| ---------- | ------- | ------------------------------------------- |
| project_id | TEXT PK | cascades from `projects`                    |
| tracker    | TEXT    | `linear`, `github`, `gitlab` or `none`      |

No row means the app's default: the `issues.default_tracker` setting, and while
that is unset, Linear once it is connected.

### `file_drafts` — text you typed and have not saved

| col        | type    | notes                                                        |
| ---------- | ------- | ------------------------------------------------------------ |
| path       | TEXT PK | absolute, canonical. A draft belongs to a file, not a project |
| contents   | TEXT    | the unsaved buffer                                            |
| base_hash  | TEXT    | hash of the file contents the draft was typed against         |
| updated_at | INTEGER | epoch ms, last keystroke                                      |

Migration `0020`, added by [F26](../specs/05-features.md#f26--editing-and-saving-a-file).

**Why this is in SQLite and not localStorage.** ADR-0013 splits configuration
three ways and sends renderer-only state to localStorage — which by its own rule
is where a draft would go, since Rust never reads one. ADR-0040 makes the
exception and states the reasoning: a draft is *content*, sized like a file
rather than like a panel width, and the ~5MB origin quota is already shared with
`factorai.panel`, `factorai.sidebar`, `factorai.zoom` and `factorai.prefs`. An
over-quota write throws, and the thing lost would be the unsaved work the table
exists to keep.

**`base_hash` is the whole restore rule.** On open, the file is read and hashed:
equal to `base_hash` → the draft is restored and the file is dirty; different →
the file changed while factorai was not running, and **the draft is dropped**
without asking. That is the one place in F26 where work is lost silently, and it
is the deliberate side of the trade — a stale buffer restored over a file an
agent rewrote overnight can overwrite a day of its work with one Save.

**No foreign key, and no project id.** The viewer opens paths the tree reached,
which is not the same set as "files inside a workspace project" — a draft has
nothing to cascade from. Rows are cleaned up on Save, on undoing the buffer back
to what is on disk, and by the caps.

**Caps: 1MB per draft, 32MB total, oldest evicted first.** A file too large to
draft still edits and saves; it just is not kept across a quit, and the footer
says so. Without a bound this table is an unbounded copy of whatever the user
opened.

**Secrets files never get a row.** F26 § "Secrets" — a `.env` buffer lives in
memory for the session and dies with the process, because persisting drafts buys
crash-resistance and is not worth a plaintext copy of every half-edited
credential sitting here indefinitely.

**A decrypted SOPS buffer never reaches this table either**, and by a stronger
route than an exclusion: [F27](05-features.md#f27--a-sops-encrypted-file-opened-in-the-viewer)
keeps the plaintext in the open file's own component state, so there is nothing
here to exclude and no way for a later change to this table to start persisting
it by accident. The ciphertext is the only version of that file anything writes
down.

### Indexes

```sql
CREATE INDEX idx_sessions_discovered ON sessions(discovered_id, updated_at DESC);
CREATE INDEX idx_sessions_updated    ON sessions(updated_at DESC);
CREATE INDEX idx_discovered_project  ON discovered_projects(project_id);
CREATE INDEX idx_discovered_real_path ON discovered_projects(real_path);
```

## Indexer lifecycle

**Discovery is global; parsing is gated on the workspace** (ADR-0011). Finding
out what a store holds is cheap and worth doing unconditionally — it is what
fills the import dialog. Reading transcripts is not, and search is scoped the
same way, so parsing a folder you never added would be work no query can read.

```
[app start]
  └── discover()          -- cheap, every agent, every directory
        read_dir ~/.claude/projects/
        + one partial file read per directory to recover `cwd`
        → upsert discovered_projects(agent, key, real_path)
        → reconcile(): link to projects by canonical path, exact match
  └── refresh_missing()   -- stat each workspace folder, once per scan
  └── for each LINKED directory:
        for each .jsonl:
          if (mtime, size) unchanged from sessions.{file_mtime,file_size}: skip
          else: parse incrementally → upsert sessions row
                re-tokenize → DELETE messages WHERE session_id = ?
                              INSERT new rows   (triggers reindex)
        reap: rows for this directory whose .jsonl is no longer in the
              listing → DELETE sessions + messages, one transaction

[add a project]
  └── scan_project(id) — the same, for one folder. Nothing was parsed before.

[runtime]
  notify watcher on ~/.claude/projects/**/*.jsonl   (recursive)
      → debounce 1s → scan_dir_path(dir)
      → not linked to a workspace folder? drop it, silently
      → otherwise re-index changed files and emit `sessions:changed`
```

`sessions:changed` carries the **workspace** project id, since that is what the
renderer keys its caches by.

**The reap is a set difference, not a probe per row.** The scan already holds
the directory listing, so the rows to drop are the ones that aren't in it —
sub-agent transcripts included, since their rows carry the parent directory's
`discovered_id` and a listing of top-level ids alone would read every one of
them as deleted. Three things it must not do, each of which is a test:

- **Reap from a listing it never read.** A directory whose `read_dir` failed,
  or a store that has vanished entirely (Claude uninstalled, `CLAUDE_HOME`
  moved), leaves the index alone. Unreadable and empty are different answers.
- **Reap outside the directory it scanned.** The delete is scoped to that
  `discovered_id`.
- **Reap a live session.** A session with a PTY behind it keeps its row even if
  the transcript goes, so a tab you are watching does not lose its title. The
  ADR-0008 window — spawned but never messaged — needs no exemption: rows only
  ever come from transcripts, so there is nothing there to reap.

Without it the index was upsert-only and a deleted transcript stayed forever.
The visible symptom was worse than a stale count: the row still had a title, so
a search hit opened it, found no transcript, and spawned `claude --session-id`
rather than `--resume` — exactly as ADR-0008 specifies, but landing you in an
empty session wearing a long conversation's name.

**A row follows its transcript.** Claude Code moves a live session's file into
another store directory when the agent enters one of its own worktrees
(`.claude/worktrees/<name>`), with its mtime and size unchanged. The upsert
writes `discovered_id`, and a file whose row names another directory is
re-indexed even when the stat matches. Without that the row kept the directory
the file had left, and since a live session is exempt from the reap, nothing
corrected it until the session closed.

We do not block UI on the initial scan. The indexer streams progress events
(`indexer:progress { processed, total }`) and the UI shows a small spinner
until the first pass completes. Search works against whatever is indexed so
far.

## Live session state (in-memory, not persisted)

Process state for sessions launched from inside factorai lives only in Rust
memory, in a `DashMap<SessionId, TerminalHandle>`:

```rust
struct TerminalHandle {
  pid: u32,
  pty_pair: PtyPair,         // portable-pty
  writer: Box<dyn Write + Send>,
  status: TerminalStatus,    // Running | Idle | Stopped | WaitingInput
  child: Box<dyn Child + Send + Sync>,
  last_activity: Instant,
}
```

Status transitions are heuristic:

- **Running** → bytes flowing in last 200ms.
- **WaitingInput** → output settled and last frame contains a known prompt
  marker (`? `, "Continue?", etc.).
- **Idle** → no output for >2s, no prompt detected.
- **Stopped** → child exited.

Persisting this would be wrong: a session "running" only exists while the
process is alive. On app restart everything resets to whatever JSONL says.
