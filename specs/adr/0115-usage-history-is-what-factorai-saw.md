# ADR-0115 — Usage history is what factorai saw

**Accepted 2026-12-27.** Extends
[ADR-0112](0112-usage-is-asked-of-the-agents-cli.md). Issue
[#233](https://github.com/Nightbr/factorai/issues/233), for
[F36](../05-features.md#f36--usage).

## Context

A percentage says how much of a limit is used. It does not say whether that is a
lot for a Tuesday, or whether the limit lasts until it starts over.

Neither CLI answers that:

- **Claude Code** returns the limits as they are now, and no history.
- **Codex** has `account/usage/read`, in tokens for each day. Its transcripts have
  the percentage after each turn.
- **Both** write token counts in their transcripts, for this computer only. No
  vendor says how many tokens a plan has, so they do not become a percentage.

## Decision

**Save the answers factorai already gets**, as percentages, in its own database.
They are the footer's own numbers and count the whole account.

**Ask nothing more for it.** A chart with gaps is worth less than a process every
five minutes for each profile nobody is looking at.

**Save a percentage once, with the time it stood for.** Most answers repeat the
last one.

**A period is told by a reset time that is close, not equal.** A CLI moves it by
seconds from one answer to the next. Codex moves it with the clock while nothing is
used, so that such a period starts when it is first used. The next period's is at
least a whole window later, so half a window is a safe line between the two.

**Do not save what has no period or no name**: a limit without a length or a reset
time, and two limits that nothing tells apart. Mixing two limits in one line would
be worse than having none.

**Keep what is drawn**, the current period and four past ones. They are counted and
not dated: nobody uses a five-hour limit at night, and Monday's past periods are
Friday's. A write drops the rest, a deleted profile takes its rows with it, and a
limit that no answer has had for 90 days goes.

**A period that never started is not a past one.** An unused Codex limit has a new
reset time in every answer, a whole window later. Asked once a day, it would leave
an empty period each day.

**The pace is the average since the period started**, not the last hour's. It is
the question a limit asks, and one busy hour does not make it jump.

## Consequences

- The chart starts empty and takes a period to become useful: five hours or a week.
- A line is straight where nobody asked. It is right at both ends and a guess
  between them.
- A failed save costs a point, never the answer.
- A profile that signs in to another account keeps one history. The account's id
  is not kept (ADR-0112), so nothing says that it changed.
- Codex's past percentages could be read from its transcripts later, into the same
  table.
