# ADR-0097 — A blocked session and a finished turn are two notifications

**Accepted 2026-12-22.** Amends the kinds and defaults of
[ADR-0079](0079-desktop-notifications-go-through-one-queue-in-the-renderer.md)
and the single needs-input switch of
[ADR-0082](0082-claude-reports-attention-separately-from-work.md), for
[F31](../05-features.md#f31--desktop-notifications).

## Context

One switch, `session-needs-input`, covered two events. An agent that finished
its turn can wait: the unread ring (ADR-0083) keeps the reply visible until you
get to it. An agent blocked on a question or a permission has stopped halfway
through work it was asked to do. In use, the first event interrupted reviews
often enough that the switch was turned off, and the second went with it.

## Decision

Add the kind `session-blocked`, on by default, for every explicit request:
Claude's question, permission, sign-in and unnamed input, and Codex's
`Action Required`. Codex gives no reason, so its banner says `Decision needed`.
One switch covers all the reasons, because in each of them the agent cannot go
on without you.

Keep the id `session-needs-input` for a turn that ended, relabel it *When a
session finishes its turn*, and turn it **off by default**. Read Codex's
request from the terminal signal (ADR-0084), not from its execution status.

## Consequences

- Anybody who never touched the switch stops getting a banner per finished
  turn. Anybody who had switched it off gets the blocked banner, which is new.
- Only differences from a default are stored. Somebody who wanted the old
  default on never had it recorded, and has to switch it back on.
- A question asked in plain prose ends the turn. No CLI reports it as a
  request, so it counts as a finished turn.
- A Claude Code that does not report status (2.1.294, ADR-0082) shows a
  permission prompt as an idle title. It is announced only as a finished turn,
  so by default not at all.
