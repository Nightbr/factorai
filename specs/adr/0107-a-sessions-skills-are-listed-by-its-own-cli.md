# ADR-0107 — A session's skills are listed by its own CLI

**Accepted 2026-12-26.** Extends
[ADR-0102](0102-chat-shares-the-session-terminal.md). Replaces the disk scan
that [F22](../05-features.md#f22--routines) planned as the way to read skills.
Issue [#225](https://github.com/Nightbr/factorai/issues/225), for
[F3](../05-features.md#f3--session-view-terminal-first).

## Context

The Chat composer completes skill names, so it needs the skills a session can
run. The plan was to scan `.claude/skills/` in the project and in
`~/.claude`. That misses a profile's own directory (ADR-0036), plugins, skills
synced from claude.ai and the ones bundled in the CLI. In this repository it
finds 10 of the 63 a person can call. Codex has other folders again.

Both CLIs answer the question themselves, without a prompt and without a login:

- **Claude Code** 2.1.358, on the control channel of `-p --input-format
  stream-json`. `initialize` lists what a person can call: the skills and some of
  the CLI's own commands. `reload_skills` lists what the model can load, so it
  leaves out every skill with `disable-model-invocation`. Together they take
  under two seconds.
- **Codex** 0.179.0, through `skills/list` on `codex app-server`, in under one.

`claude -p` skips the workspace trust dialog. In a folder nobody had trusted,
this process ran the `apiKeyHelper` that the project's settings named, with
hooks switched off.

Codex refuses `/name` as an unknown command. It reads `$name`.

## Decision

**Ask the CLI.** `list_skills` starts the session's own binary once, in the
session's folder and under its profile, reads the answer and closes its input.
Nothing in factorai reads a `SKILL.md`.

**Only for a live agent that has been past its startup dialogs.** Its root must
have reported idle, working, done, an error or a question at least once. A request for permission
can be the trust dialog itself, and a title alone cannot tell (ADR-0082). So
the process loads only what the person already trusted the agent to load.

**Hooks and MCP servers stay off** for Claude Code, and no transcript is saved.
The process has 15 seconds. It is stopped when its session closes, and both
CLIs leave when their input closes, so it cannot outlive the app (ADR-0005).

**List skills, not commands.** A built-in such as `/model` opens a dialog that
only Terminal shows. Claude Code marks what came with it, and those entries are
skills when the model can load them or when they carry a line for the menu. A
skill the model can load and a person cannot call is left out.

**Enter never swaps a built-in for a skill that starts with its name.** Neither
CLI lists all its own commands, so `lib/builtInCommands.ts` names them.

**Insert what the CLI reads**: `/name` for Claude Code, `$name` for Codex,
whichever character opened the list.

## Consequences

- The list is exactly what the agent can run, plugins included.
- Two protocols we do not own. `tests/skills_conformance.rs` checks both
  against the real CLIs, and is run by hand after an upgrade. When one changes,
  Chat says it cannot list skills, and a name typed by hand still works.
- The names of the built-in commands go stale. The cost is small: for a new one,
  Enter offers the skill that starts with its name, and Escape then Enter sends.
- A stopped session has no list, and neither does one whose CLI sends no
  status reports. Chat cannot send to either.
- The Routines editor (#15) has no live agent to vouch for a folder. It has to
  settle the trust question before it can ask the same way.
