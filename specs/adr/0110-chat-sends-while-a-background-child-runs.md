# ADR-0110 — Chat sends while a background child runs

Amends the readiness rule of
[ADR-0102](0102-chat-shares-the-session-terminal.md). Builds on
[ADR-0089](0089-pty-activity-decides-a-working-root-with-a-child.md). See
[F3 and F10](../05-features.md).

## Context

ADR-0102 lets Chat send only with positive evidence that the CLI is at a
prompt. The rule that shipped read that as `waiting_input` with a root report
of `idle` or `done`.

Claude Code keeps its root `working` for as long as a background child runs,
and reports `done` only once the child clears (ADR-0089). So a session whose
agent ended its turn beside a test run, a sub-agent or a dev server never met
the rule. The composer said "Check the prompt in Terminal" or "Waiting on a
background process" and stayed shut until the child exited. With a dev server
that is the rest of the session. The prompt was there the whole time, and
Terminal took the same message at once.

The renderer could not tell this case from a title. Both read `waiting_input`
with no signal, and a title must stay shut: Claude Code's title says idle while
a dialog is open.

## Decision

Rust decides whether Chat may send, once, and says so. `prompt_ready` travels
in `terminal:status` and `terminal_list` beside the status, the request and the
signal, and an event goes out when it alone changes. The composer reads nothing
else to enable Send. The writer rechecks the same rule before the bytes go.

A session is ready when its turn is over, as `waiting_input` or
`awaiting_process`, and its root either

- reports `idle` or `done`, or
- reports `working` over at least one working child, while the PTY is quiet.

The second case is the state ADR-0089 already rules "the turn is over" for the
dot. A request replaces the root report with `blocked`, so a permission, a
question or a sign-in over the same child is never ready. Neither is a title,
an `error` root, a root with no report, or a Codex `Action Required` title.

`awaiting_process` no longer shuts the composer by itself. What the process
tree holds says whether closing the session would kill a script. It says
nothing about whether the prompt takes a message.

## Consequences

A message goes to an agent that is waiting on its own script, which is the
moment a person most often has something to add. Claude Code takes it as the
next turn and the script keeps running.

The quiet PTY is an inference from the spinner's timing, with the limits
ADR-0089 records. A reader held back by flow control for over 3 s, or a spinner
that stops mid-turn, reads as quiet. Chat can then send during a turn. Claude
Code queues a prompt typed while it works, so the message is delayed, not lost
and not taken as an answer: a dialog would have changed the root first.

A new turn that starts while the root stays `working` is seen about a second
later. A send in that second is queued the same way.

The renderer no longer derives readiness from `status` and `signal`. A status
payload without `promptReady` leaves the composer shut, which is the safe
reading of a payload from an older backend.
