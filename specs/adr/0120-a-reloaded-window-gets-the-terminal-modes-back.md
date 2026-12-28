# ADR-0120 — A reloaded window gets the terminal modes back from Rust

Changes one line of
[ADR-0116](0116-chat-messages-wait-in-a-queue-factorai-keeps.md): the xterm made
for a running CLI is no longer given bracketed paste by assumption.

## Context

A PTY outlives the renderer. The window reloads when its web process dies
([ADR-0059](0059-a-dead-web-process-is-reloaded-not-left-on-screen.md)), from the
crash screen, and on a reconnect to WSL. The fresh xterm receives only what the
last one had not confirmed
([ADR-0086](0086-bound-pty-output-until-xterm-consumes-it.md)).

A program turns its input modes on once, as it starts. Claude Code 2.1.358 asks
for bracketed paste, focus reports, the alternate screen and mouse reports in the
SGR encoding. The fresh xterm never heard any of it. So it reported no click, and
a question or a permission prompt answered to keys and ignored the mouse until
the session was restarted.

ADR-0116 met the same gap for bracketed paste, and turned that mode on for every
adopted agent because both CLIs ask for it. The mouse cannot be handled that way.
Codex does not ask for it, and neither does Claude Code with its classic
renderer. A program that did not ask would read each report as typed text.

## Decision

Rust reads the modes out of the output, in the reader thread, and keeps the ones
that are on. `terminal_list` carries them as `modes`, and the renderer sets them
on the xterm it builds for a PTY that already runs, before that PTY's first byte.
This replaces the assumption about bracketed paste, and covers shells as well.

Kept: application cursor keys, mouse tracking and its encodings, focus reports,
the alternate screen and bracketed paste. The rules for what one sequence does to
another are xterm's.

Not chosen:

- **Replay the output from the start.** Rust keeps only the unconfirmed suffix,
  and that bound is the point of ADR-0086.
- **Save the modes in the renderer.** A web process that dies has no last moment
  to save anything in, and storage would outlive the PTY it describes.

## Consequences

Every read is scanned for `ESC`, as the title and status scanners already do for
an agent. A shell's output is now scanned too.

The snapshot can be newer than the first byte that is replayed. The replayed
bytes then set the same modes again, so both end in the same state.

The new xterm still starts blank until the program draws. Modes outside the list,
such as a hidden cursor, are not restored.
