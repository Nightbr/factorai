# Claude Code fixtures

## 2.1.358

One session, recorded on 2026-12-27 on Linux x86_64 with Claude Code 2.1.358,
a disposable home and a scripted Messages server on loopback: the model and the
PTY of [`osc-status.py`](../../../scripts/qa/osc-status.py). No account and no
API call. The chat reader's tests in `services/chat.rs` read it, and
[ADR-0111](../../../specs/adr/0111-chat-folds-an-ended-turn-to-its-answer.md)
rests on what it shows.

| Turn | Keys | What Claude Code wrote at its end |
| --- | --- | --- |
| `Run FIXTURE.` | none | `system` / `turn_duration`, with `durationMs` |
| `Run FIXTURE again.` | Escape after the first block of the reply | a `user` record, `[Request interrupted by user]`, and no `turn_duration` |
| `Run the fixture task.` | Escape while the command ran | the call's `tool_result`, then `[Request interrupted by user for tool use]`, and no `turn_duration` |
| `Run FIXTURE once more.` | none | `turn_duration` |

Escape before the first block of a reply is not in the file. Claude Code then
puts the message back in its prompt: the `user` record stays in the transcript
and no record ends the turn.

### Sanitization

The `user`, `assistant` and `system` records are whole, in their order, with
their timestamps and ids. Only the working directory changed, to
`/home/alice/code/halt`. Every other record keeps its place, its `type` and its
`timestamp` and loses the rest: the request log among them holds Claude Code's
own prompt. The file exercises factorai's reader. It is unsuitable for resuming
in Claude Code itself.
