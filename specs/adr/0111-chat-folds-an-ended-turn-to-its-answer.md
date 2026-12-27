# ADR-0111 — Chat folds an ended turn to its answer

Extends [ADR-0102](0102-chat-shares-the-session-terminal.md). See
[F3](../05-features.md).

## Context

Chat drew every record of a conversation at the same weight. A turn of forty
calls put its answer two screens under the question, and the next question
under that. To read a session back was to scroll through work that was over to
find what it had produced.

Nothing said whether a turn was still going either, or how long it had taken.
The only sign of work was the last call's "Running".

Both CLIs write one record when a turn is over, with the time they counted.
Claude Code writes `turn_duration`, for a short turn too. Codex writes
`task_complete`, also for a turn inside another one, where the root's id is not
its own. Neither marks a turn as failed.

A turn the human stops gets no such record. Claude Code writes a message,
`[Request interrupted by user]`. Codex writes a `turn_aborted` event, and
before it a message that opens with `<turn_aborted>`, in the user's role or the
developer's depending on its runtime. The recordings are in
`tests/fixtures/claude/` and `tests/fixtures/codex/0.180.0/`.

## Decision

**The reader hands the end of a turn to the renderer as a row.** `read_chat`
gains one row kind, `end`, with `durationMs` when the CLI counted and
`interrupted` when the turn was stopped. It comes from `turn_duration`, from a
`task_complete` whose root is itself or absent, and from an interruption, after
its notice: Claude Code's message, or Codex's `turn_aborted` event for a root
turn the human interrupted. Codex's message gives only the notice, since the
event is always there and the message's role is not. An end is not a message:
it does not count toward a page.

**The renderer groups rows into turns.** A turn opens at a message of the
human, or after the turn before it ended. It closes at an end row. The human's
next message closes a turn that has none, so a session recorded before this
change still reads as turns.

**The agent's header says what the turn is doing.** `Working for` with a clock
while the CLI works, `Waiting for you` while it waits for an answer or an
approval, `Worked for` once it ended, `Interrupted after` when it was stopped.
An ended turn's time is the CLI's count. An interruption has none in Claude
Code, so both CLIs time it from the span of the turn's records, and Codex's own
count for an aborted turn is not read: one rule for both is worth more than a
second source for one. The running clock counts from the turn's first record.

**An ended turn is folded behind that line.** What stays is what the human
wrote and decided, what they were told and the agent's closing reply: every
reply after its last call, or its last reply when the turn ended on one. The
line opens the turn and folds it again. There is no setting, because one click
opens a turn, and no "Failed" wording, because no transcript says so.

**What someone is reading does not close under them.** The turn the reader
follows folds when its end is read. It stays open if a row of it is open, or if
they had left the latest row since the last read. Chat stops reading the latest
page while the reader is elsewhere (F3), so "since the last read" is the only
form of "was away when it ended" that can be known.

**A reply's copy action and time sit under it.** The header now names the
agent, so no reply has a line of its own to hold them. Over the reply's first
line they covered a code sample's own copy action.

## Consequences

The Chat contract has one more row kind, mirrored by hand in `packages/types`.

A message sent while the agent works closes a turn. The part before it folds to
its last reply, timed from its records, and the agent is named again after the
message. The CLI counts the whole from the first prompt, so the part after the
message is timed from its own records as well.

The clock of a running turn and the time of an ended one are two measures. The
clock is this computer's count since the turn's first record, a wait for the
human included. The settled time is the CLI's, which can be shorter. A header
can read `Working for 12m` and settle on `Worked for 1m 24s`.

A turn with no recorded end is timed only once the next message closes it. As
the last turn it shows no state once the CLI stops, and stays open. A CLI closed
mid-turn leaves one, and so does one too old to write the record. Its header
does not take the state of what the CLI does next: after the CLI sat at its
prompt, or while it starts, the header waits for a new row.

A turn that ended before the agent said or did anything has no header, so an
interruption there shows its notice and no time.

A turn cut by the top of the loaded page has no time unless the CLI counted
one.

A page of folded turns is short, so Chat reads earlier pages sooner to fill the
pane.

Which turns are open is held like the rows the reader opened: Chat forgets it
when it leaves the screen.

Keeping the reader's place when an earlier page joins is computed from where
they were. It used to add the page's height to wherever the browser had left
them, which moved them twice when the browser had already kept their place.
