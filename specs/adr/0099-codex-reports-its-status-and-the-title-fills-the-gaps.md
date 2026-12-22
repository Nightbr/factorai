# ADR-0099 — Codex reports its status, and the title fills the gaps

**Accepted 2026-12-22.** Extends
[ADR-0082](0082-claude-reports-attention-separately-from-work.md) to Codex, and
supersedes what [ADR-0097](0097-a-blocked-session-and-a-finished-turn-are-two-notifications.md)
says about Codex for every version that sends reports. Issue
[#201](https://github.com/Nightbr/factorai/issues/201), for
[F30 and F31](../05-features.md#f30--agents-codex-cli-behind-one-seam).

## Context

factorai read a Codex session from its title alone. The title is empty during
the startup prompts, gives no reason, and says `Action Required` for as long as
an asynchronous question has no answer. So folder trust was silent, and an
approval that came after such a question changed nothing that factorai could see.

Codex also writes OSC 7501, the protocol factorai reads for Claude, without
being asked. [Ten captures of 0.179.0](../../tests/fixtures/codex/0.179.0/status.json)
show a record with its own ID for folder trust and for hook review, and a root
record that goes from `working` to `blocked` with a kind when an approval
follows a question. In the Codex source, the root is reported from 0.163.0, its
kind from 0.164.0 and the startup records from 0.174.0.

A report has one gap. Codex calls itself `blocked` only when it cannot go on, so
a question it asks while it works on leaves the root `working`. The title still
says `Action Required`.

## Decision

Give Codex a reader beside Claude's, with the same record parser and limits.
Reports decide the state. The title keeps three jobs: the thread id (ADR-0062),
the question asked while Codex works on, and the state when no root is known.

Show that question as a `question` over a session that is still `working`. It is
announced when it is asked, and once: not again when it becomes what Codex waits
for, nor when an approval that covered it is answered. The session header says
*Still working* beside it.

Never answer Codex. It asks nothing, and the one reply in the app stays
Claude's.

Show a dialog record ahead of the root. The two are separate records, and only
the dialog's own ID clears it.

Keep the last root when Codex clears it. It does so to hand the terminal to an
editor, and the title it leaves can be older than the root.

## Consequences

- A Codex request says whether it is a permission, a question or a sign-in.
  Folder trust and hook review are announced. `Decision needed` is left for a
  Codex that sends no report.
- Still silent, because Codex writes neither a report nor a title: its sign-in
  screen, the choice of folder on resume and the model migration notice.
- A second question that stops Codex while the first is unanswered has the same
  reason, so it is not announced.
- `working` can now carry a request. The close and quit guards still see a
  session at work, which it is.
- Codex reports `idle`, `done` and `error`, so F28 treats it like Claude: a
  failed turn ranks as an error, and a session with nothing unread is not a stop.
- Codex decides whether to report from its terminal. It does not under a VTE
  older than 0.54, and then the title rule applies whole, gaps included.
- Captured on Linux only. A native Windows session (ADR-0098) reads its PTY
  through ConPTY, and whether that passes these records on is not checked. If it
  does not, the title rule applies there.
- The protocol has no authentication. As with Claude, a report is a hint for
  display. It approves nothing.
- Title and report are two writes. Between them an approval can read as a
  question for a moment. The 1.5 second notification window absorbs it.
- `scripts/qa/osc-codex.py` repeats the captures against a scripted local model.
  Run it when Codex changes what it writes.
