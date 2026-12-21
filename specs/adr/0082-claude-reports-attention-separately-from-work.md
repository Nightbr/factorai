# ADR-0082 — Claude reports attention separately from work

**Accepted 2026-12-21.** Extends ADR-0015, ADR-0060, ADR-0077 and ADR-0079
for [F10, F30 and F31](../05-features.md). Issue #124.

## Context

The [50 PTY captures](../../scripts/qa/osc-status.md) include a Write prompt
over a running test. Dismissing it changed the root report while the shell
continued. In another run the shell exited first and the prompt stayed open.
Before negotiation the idle title looked the same either way. After negotiation
Claude Code 2.1.353 removed the glyph. A test and a listening server both
produced working records. Neither a title nor a report can replace the process
check. Version 2.1.294 never queried.

## Decision

Give the Claude Status capability one incremental
[OSC 7501](https://www.superlogical.com/rex/docs/build/program-status)
reader per live PTY. Enable the reply only once the status consumers are in
place. Answer the first exact startup query inline, before exposing those
bytes to any WebView. Use a constant response. The renderer, snapshots and
scrollback have no responder. Visibility and tab ownership are irrelevant.
No hooks, settings changes or extra CLI flags.

Use the legacy title and process rules until a successful answer. Then only a
valid root report attributed to `claude-code` establishes a state. Missing
evidence and root clear give unknown. Silence preserves the last report.
Reject ambiguous records, including duplicate fields and invalid IDs. Bound
frames and child tracking. Validate and discard free text. Treat reports as
untrusted hints scoped to that PTY. They cannot approve, answer or execute
anything. The protocol has no authentication or sequence numbers.

Keep an explicit root request alongside the work status. A new valid root
replaces it. A root clear or PTY exit removes it. Child records never change
it. Keep the ADR-0077 shell check, including its listener and age exclusions,
even under a block. A root still reporting work with a child is ambiguous.
Prefer a guard to assuming that foreground work ended. Never derive a PID
from a record ID. Order both fields together and discard obsolete process
samples. A stopped PTY stays stopped. Restart creates a new reader.

## Consequences

The dot and notification can name a decision even while closing would kill
a script. A permission may be folder trust. Do not claim a particular tool.
Requests bypass the boot delay. Resolution alone needs no second banner.
Read state is separate. Codex retains its title and thread adoption. Shells
have no Status capability.

A lost report can leave the last state visible until the next report or
exit. A server alone does not qualify as a background script, but Claude may
itself continue reporting working until the server stops. An unnegotiated
session retains ADR-0077's ambiguity. Keep the paired captures as regression
tests and recheck when Claude changes its wire behaviour.
