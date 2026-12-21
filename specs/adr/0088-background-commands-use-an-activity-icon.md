# ADR-0088 — An activity icon identifies a background command

**Accepted 2026-12-21.** Supersedes only the choice of a hollow amber ring
in [ADR-0077](0077-session-status-reads-the-process-tree-when-the-title-is-idle.md).
See [F10](../05-features.md) and #152.

## Context

A ring now marks an unread reply (ADR-0083). A session can have a reply
to read and a command still running. Two concentric rings are hard to
distinguish on a small avatar.

## Decision

Draw `awaiting_process` with a steady amber activity waveform. The outer
ring still belongs to the unread reply. Give an explicit request priority
as in ADR-0082 and keep the running command in its tooltip and header.

## Consequences

Reading a reply leaves the waveform visible while the command runs.
The status source, project ranking, notification settings and close
confirmations stay the same. Only Claude Code currently supplies this
state.
