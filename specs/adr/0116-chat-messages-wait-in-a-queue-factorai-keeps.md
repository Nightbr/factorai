# ADR-0116 — Chat messages wait in a queue that factorai keeps

Amends the readiness rule of
[ADR-0110](0110-chat-sends-while-a-background-child-runs.md) for a failed turn,
the composer of [ADR-0102](0102-chat-shares-the-session-terminal.md), and the
sweep of [ADR-0109](0109-a-pasted-image-becomes-a-file.md). See
[F3 and F31](../05-features.md).

## Context

Chat writes only at a ready prompt (ADR-0102). While the agent worked, the
composer was shut: a thought for later had to wait in the draft, one at a time,
until the human came back and pressed Enter.

Both CLIs queue a message typed while they work. Chat cannot lean on that. The
queue lives in the CLI's screen, so Chat could not show it, take one message
out or say what became of it. The CLI also hands the message over in the middle
of the turn when it can. A message that arrives while a dialog is open would
answer the dialog.

What the CLIs do at the end of a turn was probed on Claude Code 2.1.358 and
Codex 0.180.0 (`scripts/qa/osc-status.md`):

- A finished turn reports the root `done`. An interrupted one goes from
  `working`, or from a request, to `idle`. A failed one reports `error`.
- After `error` the prompt is on screen and takes the next message. ADR-0110
  kept Chat shut there, which left no way to go on but Terminal.
- Claude Code interrupted before it wrote anything puts the message back in its
  prompt. The next paste is added to it, and the two go as one.
- A command such as `/model`, `/permissions` or `/resume` opens a dialog over the
  prompt and reports nothing: the root stays as the last turn left it.

## Decision

**factorai keeps the queue**, and sends one message at each ready prompt, in
order. The bytes go through the path of ADR-0102 and ADR-0104. The CLI's own
queue is never used.

**The rows are in SQLite**, in Rust. They outlive a reload, a closed tab and a
restart. A queue belongs to one PTY. With that PTY gone, or another in its
place, the queue is held until the human presses Resume: a message was written
for the conversation as it stood, and a restart can be days later.

**Rust decides that a queue pauses**, in the same step that reports the turn's
end and before the event leaves. So no renderer can see a ready prompt with a
queue that should have stopped. It pauses on an interrupted and on a failed
turn, because the next message was written for a turn that ended well.

**The renderer delivers**, for every session and not only the one on screen. An
image is confirmed on the parsed screen (ADR-0104), which Rust does not have.
Before any byte it claims the card in the database. A second trigger for the
same prompt gets nothing.

**A message is never sent twice by the app.** A card still claimed when a
renderer loads may have been sent. It becomes a failed card that says so. Every
failure stays on its card with the reason, keeps its place, and waits for
Retry.

**A failed turn is a ready prompt.** `prompt_ready` accepts a root that reports
`error`, beside `idle` and `done`.

**Nothing is added to text already in the prompt.** Rust knows what was typed in
Terminal. For what the CLI put back by itself, read the prompt on the parsed
screen: a prompt mark on the cursor's line, or above it inside the prompt's box,
with the cursor past it. A layout that is not recognised is taken as empty.

**After a message that started no turn, the prompt must be seen.** A dialog may
be open, and the next message would choose in it. So until a turn runs again,
Chat's queue writes only at an empty prompt it recognises: the mark in the first
column, under a rule, with the cursor just past it. Without one the message
stays with the reason.

**What could never be sent does not wait.** `queue_chat` runs the checks of a
send, so a text over the limit or a missing file goes back to the draft, where
it can be changed.

## Consequences

Enter always does something while the session lives: it sends, or it queues.
There is no setting, and the button says which.

A queue moves only while factorai is open, as its sessions do.

A turn that ends between two cards is not news, so F31 says nothing until the
queue is empty, stops or cannot use the prompt.

A slash command can start no turn. The queue goes on after 3 s without one, or
stops there when the prompt is not on screen. A
card also waits until the prompt has been ready for 600 ms, because the CLI
draws its prompt after it reports it. That delay is on every card.

Reading the prompt is a heuristic over two CLIs' screens. If one changes its
mark, the check passes and the behaviour is what it was before this ADR. Only
after a command would the queue stop, and say so.

An xterm made for a PTY that already runs has missed the CLI's request for
bracketed paste. It is given the mode when the terminal is adopted, since both
supported CLIs ask for it as they start. Without that Chat could not send after
a reload.

That xterm also starts blank, and the CLI draws only what changes. So after a
reload a message with an image can fail, because its image is never seen on the
screen, until the CLI draws its prompt again. The message stays with the reason.
A window reloaded over an open dialog has also forgotten that a command opened
it.
