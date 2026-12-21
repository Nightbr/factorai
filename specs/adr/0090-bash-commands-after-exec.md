# ADR-0090 — Recognise Bash commands after exec

**Accepted 2026-12-21.** Amends the direct-child test in
[ADR-0077](0077-session-status-reads-the-process-tree-when-the-title-is-idle.md)
for [F10](../05-features.md#f10--status-indicators) and #168.

## Context

A Bash tool command can replace the wrapper with `exec`. The process
keeps its PID but loses the snapshot path in its argument vector. The
session then looks ready for input and closing it can kill work without
a warning. Long-lived helpers are direct children too.

## Decision

Keep the snapshot test. Also accept a direct child whose environment
contains both `CLAUDE_CODE_CHILD_SESSION=1` and `CLAUDE_PID=<root>`,
where the root is the Claude PID owned by this PTY. The
[CLI probe](../../scripts/qa/osc-status.md#commands-after-exec-168)
found both entries after replacement on Linux and macOS.

Compare complete NUL-delimited entries in a bounded buffer. On Linux
read the child's `environ` only if the arguments did not match. On macOS
use the bytes following the argument vector in the existing
`KERN_PROCARGS2` response. Keep only the verdict. Never log the buffer,
expose it to the renderer or walk environments of descendants.

## Consequences

The listener, age, turn and request rules still apply. The two markers
are observations about this CLI, not an authentication mechanism.
A command that clears its environment can still go unrecognised.
A missing or unreadable marker pair is insufficient evidence. No
guessing from a process name or a list of known helpers is required.
