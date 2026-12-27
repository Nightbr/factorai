# Codex CLI 0.180.0

One thread, recorded on 2026-12-27 on Linux x86_64 with the 0.180.0 CLI, a
disposable home, one empty Git repository and a scripted Responses server on
loopback: the model and the PTY of [`osc-codex.py`](../../../../scripts/qa/osc-codex.py).
No account and no API call. The chat reader's tests in `services/chat.rs` read
it, and [ADR-0111](../../../../specs/adr/0111-chat-folds-an-ended-turn-to-its-answer.md)
rests on what it shows.

| Turn | Keys | What Codex wrote at its end |
| --- | --- | --- |
| `Run FIXTURE.` | Escape two seconds into the model request | a `user` message that opens with `<turn_aborted>`, then `event_msg` / `turn_aborted` with `reason: "interrupted"` |
| `Run FIXTURE again.` | none | `event_msg` / `task_complete` |

- Both end records name the turn as its own root and carry `started_at`,
  `completed_at` and `duration_ms`.
- The marker message is the user's here. codex-cli 0.155.1 wrote the same marker
  as the developer's, so the reader takes it in either role and ends the turn at
  the event.

## Sanitization

The rollout retains the actual line order, timestamps, ordinals, thread and
turn IDs, record kinds, the message text of this exercise, and the times of the
two end records. The working directory became `/home/alice/code/halt`. Git
details, internal metadata, model configuration, usage counts and instruction
bodies were removed or redacted. The environment message retains only its
wrapper and the substituted directory. The file exercises factorai's reader. It
is unsuitable for resuming in Codex itself.
