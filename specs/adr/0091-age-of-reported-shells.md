# ADR-0091 — Age of reported Bash tasks

**Accepted 2026-12-21.** Amends the age rule in ADR-0077, ADR-0082
and ADR-0089 for [F10](../05-features.md#f10--status-indicators) and
#167. Uses the descriptor evidence from [ADR-0090](0090-bash-commands-after-exec.md).

## Context

A title cannot distinguish a forgotten watcher from a job Claude will
resume when it completes. The 30-minute cap limits how long the former
can hide a prompt. Applying the same cap to a poll Claude still tracks
also removes its close warning. One session can have both a server and
a watcher, so the presence of just any child report is insufficient.

## Decision

Keep the cap unless a live direct Bash child has the same task ID on
its output descriptor as a working Bash child report in this PTY.
Compare the leaf of the report ID with the filename stem. Keep these
IDs inside the existing bounded status observation, so a change of IDs
also invalidates older process samples. Never infer a PID from an ID.

The exception bypasses only age. Require a readable start time and
exclude listening subtrees even on the first check after 30 minutes.
A cleared child, a missing path and the title fallback get the original
cap. A busy turn stays green. Explicit requests keep display priority.
The usual close and quit guards follow execution.

## Consequences

A reported poll can run for hours without losing its guard. If Claude
keeps reporting a forgotten watcher indefinitely, it can also keep the
waveform indefinitely. A command that redirects both output streams can
lose the exception. On macOS checking an old wrapper against active
reports costs an extra descriptor lookup while the reports persist.
