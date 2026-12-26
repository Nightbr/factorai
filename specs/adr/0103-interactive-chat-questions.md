# ADR-0103 — Answer a live question in Chat

## Context

The two CLIs record structured questions, report a blocking question and
draw the choices in the terminal. These arrive separately. An old call can
look current in the index, a report can be stale and a number typed into a
different prompt could grant permission. The reports carry no authenticated
request ID (ADR-0082 and ADR-0099).

## Decision

Extend ADR-0102 with a narrow input path for explicit human answers. Keep
the normal composer disabled during every block. Use the latest unanswered
Claude Code `AskUserQuestion` or Codex `request_user_input` call. Require a
root question block and match the question and its numbered choices to the
live xterm screen. A title, a notification or a tool call alone cannot
enable input. The user chooses an answer and presses a submit button.

For each step check the current screen in the renderer and the call ID,
session, agent, block and latest output position at the backend. Reuse
ADR-0086's delivery epoch and cumulative offset. Each position can be used
once. Wait for the matching redraw before another step. Send only a choice,
a navigation key, one bracketed single-line answer or a confirmation.
Never queue up an unverified sequence or retry a failed write.

## Consequences

The CLI still owns the question, its review screen and the result. A UI
change in either CLI can require finishing in Terminal. A redraw in flight
can also stop an answer. PTY writes are inherently separate from a child's
screen update. No terminal integration can make those operations atomic.
Permissions, sign-in, trust and ambiguous prompts remain in Terminal.
