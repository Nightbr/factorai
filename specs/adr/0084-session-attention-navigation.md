# ADR-0084 — One order for sessions needing attention

**Accepted 2026-12-21.** Extends ADR-0046, ADR-0081, ADR-0082 and ADR-0083.

## Context

A readiness title, an explicit request and a completed reply can all have the
same execution status. The palette has indexed titles but a new session can
ask for approval before its first transcript exists. A tabless routine can
also exit before the human visits. F16 normally restarts a stopped tab.

## Decision

Preserve the agent's additional evidence alongside execution and requests.
Rank the union of live sessions, unreviewed failed exits and unread replies
by session id (F28). The shortcut uses this list directly. The empty palette
joins it to indexed titles and appends recent sessions. Typed search keeps
its existing order and open behaviour.

A live jump is for a particular PTY. It cannot authorize a fresh spawn if
the target exits, disappears or changes identity during navigation. A stopped
result opens the read-only reader. Show a failed exit there even when there
is no reply. A nonzero exit belongs to one run in this window. Only the
reply's read position survives a restart.

## Consequences

The shortcut requires no scan of transcript history. A case where the CLI
reports only readiness remains ambiguous. We cannot tell a specific decision
from that signal. A request can still outrank everything else after it has
been seen. Neither closing the reader nor visiting a live tab answers it.
