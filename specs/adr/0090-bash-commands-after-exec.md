# ADR-0090 — Recognise Bash commands after exec

**Accepted 2026-12-21.** Amends the direct-child test in
[ADR-0077](0077-session-status-reads-the-process-tree-when-the-title-is-idle.md)
for [F10](../05-features.md#f10--status-indicators) and #168.

## Context

A Bash tool command can replace the wrapper with `exec`. The process
keeps its PID but loses the snapshot path in its argument vector. The
session then looks ready for input and closing it can kill work without
a warning. Long-lived helpers are direct children too.

The [CLI probe](../../scripts/qa/osc-status.md#commands-after-exec-168)
found two environment markers in the replacement itself, but macOS
returned no environment for system binaries such as `/bin/sleep`.
A new process group alone also says nothing about who launched a tool.

## Decision

Keep the snapshot test. For a direct child without the wrapper, check
whether stdout or stderr points to Claude's Bash task output. Require
the Claude user directory, a project directory, a session UUID, the
`tasks` directory and a file named for a Bash task ID. Inspect only
descriptor targets. Never open those files, read environments or store
paths. Never turn a task ID into a PID.

On Linux use `readlink` in procfs. On macOS check for a session leader
before asking `lsof` for the two descriptor names. This skips the usual
stdio helpers. Keep the existing separate subtree check for listeners.

## Consequences

The listener, age, turn and request rules still apply. The path layout
is an observation about this CLI, not an authentication mechanism.
A command that redirects both streams or a future change in the layout
can leave a replacement unrecognised. In doubt keep the amber dot.
On macOS a candidate replacement costs one additional bounded selection
of descriptors with `lsof` per sample.
