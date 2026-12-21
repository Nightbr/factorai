# ADR-0083 — Unread replies belong to the session

**Accepted 2026-12-21.** Extends ADR-0053, ADR-0062 and ADR-0082.

## Context

Two sessions can share a checkout. A routine can finish with no tab and a
desktop banner can be suppressed. A file touch, rename or prompt can change
session recency without giving the human a new result to read.

## Decision

Use the assistant text that the indexer already extracts for search. Record
the latest timestamped reply and the reply last viewed for each top-level
session in SQLite. Use the transcript timestamp and event ordinal together
so an append in the same millisecond is distinguishable. Use the messages
row id only to retrieve the text. A full parse can replace those rows.

Record the migration time once. Only replies newer than that instant count,
even for a project imported later. The renderer acknowledges the specific
reply it displayed. SQLite compares the supplied version with the current
one in the write itself. Acknowledgement has no path to a PTY or notification.

## Consequences

The indexer handles both agents and work completed while the app was closed.
There is no full scan at upgrade and no new transcript watcher. Unread means
there is text to read. It says nothing about whether work has finished or
whether a decision is still needed. This relies on the transcript clock.
Missing timestamps and older out-of-order events cannot advance the marker.
Rendered terminal text can differ from the transcript. When the display
cannot be matched, the human can read the indexed reply directly.
