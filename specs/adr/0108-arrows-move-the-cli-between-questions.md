# ADR-0108 — Arrows move the CLI between questions

Extends ADR-0103, whose answers only went forward.

## Context

Both CLIs move between the questions of a set with the left and right keys.
Chat had no way back to an answer and no way to look ahead. Captures of Claude
Code 2.1.358 and Codex 0.180.0 in a real PTY show how they differ:

- Claude Code stops at each end and marks what was given with a `✔`. Its
  review lists a skipped question as "Not answered" and still submits.
- Codex wraps around and has no review. An answer to its last question submits
  the set, or opens a dialog when others are open.
- In a custom answer the same keys move the text cursor.
- Codex keeps a note when a listed choice replaces it. It then sends both:
  `["Hand it over", "user_note: My notes"]`.

## Decision

An arrow in Chat sends one `previous` or `next` key and waits for the CLI to
show another question. Chat keeps no page of its own, so what is on the card
is always what the next key would act on. Refuse the key while the CLI is in a
text field, and do not wrap.

An arrow never answers. A choice that was not submitted stays in the card and
is there on return. Without one, start from the answer on the CLI's screen.

Changing an answer sends only what differs from that screen. Remove a custom
answer with a new `clear` step before typing another one. In Codex remove the
note before any new answer. Each step still waits for its matching redraw.

Let Claude Code submit with skipped questions, because its review names them.
Require at least one answer. Hold back the last Codex answer until the others
are given.

## Consequences

Keys that were typed in Terminal still block Chat until the CLI takes them,
as before. A choice made in the card and left with an arrow is not an answer,
and the review says so. A note on a listed Codex choice, which only Terminal
can make, sends the reader back to Terminal.
