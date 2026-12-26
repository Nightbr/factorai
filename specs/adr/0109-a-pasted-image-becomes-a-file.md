# ADR-0109 — A pasted image becomes a file before it is sent

Extends ADR-0104, which staged images from the OS picker and a native drop only.

## Context

A screenshot is often on the clipboard and nowhere else. Pasting one in Chat
did nothing. Both CLIs load an image from a path (ADR-0104), and the clipboard
has none to give.

Codex and Claude Code can also read the clipboard themselves, on a key sent to
the terminal. That reads whatever is there when the message is sent, not what
the human pasted and previewed. In WSL the CLI runs in another system.

## Decision

A paste in the composer is the third gesture that can stage an image from
outside the project. Take the image from the paste event, and never read the
clipboard at any other time or write to it.

`save_pasted_image` writes it to `pasted-images/` in the app's data directory,
on the host the agent runs on. Only the user can read the file. Check its
signature and the 8 MiB limit first. From there it is an image like any other:
same preview, same limits, same delivery.

Text wins when the clipboard holds both, because an app that copies cells or
prose can add a picture of them. When it offers one picture in several formats,
attach it once.

Remove files over a day old at launch. Do not remove one on send or with its
chip: the CLI loads it in its own time, and a failed send keeps the draft.

## Consequences

A pasted screenshot stays on disk for a day, or until the next launch after
that. The transcript has its own copy, so history never needs the file.
A format the CLIs do not take, such as GIF, is refused with the reason.
