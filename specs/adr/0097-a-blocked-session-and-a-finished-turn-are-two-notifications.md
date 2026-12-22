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
`Action Required` title. That title carries no reason, so the banner says
`Decision needed`. The [0.179.0 source](https://github.com/openai/codex/tree/rust-v0.179.0/codex-rs/tui/src/bottom_pane)
raises it for approvals and for both kinds of question. One switch covers all
the reasons, because in each of them the agent has asked for you.

Keep the id `session-needs-input` for a turn that ended, relabel it *When a
session finishes its turn*, and turn it **off by default**. Read Codex's
request from the terminal signal (ADR-0084), not from its execution status.

When Codex goes from `Action Required` to `Ready`, announce a finished turn.
Codex keeps the title while it works on past an asynchronous question, and drops
the question with the turn, so this is the only edge the end of that turn makes.

## Consequences

- Anybody who never touched the switch stops getting a banner per finished
  turn. Anybody who had switched it off gets the blocked banner, which is new.
- Only differences from a default are stored. Somebody who wanted the old
  default on never had it recorded, and has to switch it back on.
- Denying a Codex approval makes the same edge as that finished turn. With the
  finished-turn switch on it can send a banner, unless the session is on screen,
  which it normally is when you deny.
- An approval that Codex reaches while an asynchronous question is pending
  changes nothing in the title, so it sends no second banner.
- Codex's startup prompts, such as folder trust, set no title and are not
  announced. Codex 0.179.0 does report them, with a reason, over OSC 7501, which
  factorai reads for Claude only. Reading it for Codex would close this gap, the
  one above and the missing reason.
- A question asked in plain prose ends the turn. No CLI reports it as a
  request, so it counts as a finished turn.
- A Claude Code that does not report status (2.1.294, ADR-0082) shows a
  permission prompt as an idle title. It is announced only as a finished turn,
  so by default not at all.
