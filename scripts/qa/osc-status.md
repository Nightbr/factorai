# Can Claude tell us when a background session needs a person?

[Investigation #123](https://github.com/Nightbr/factorai/issues/123) · 2026-12-21 ·
[Captures](../../tests/fixtures/osc-7501/) · [Current rule](../../specs/05-features.md#f10--status-indicators)

**Proceed with a narrow experiment in [#124](https://github.com/Nightbr/factorai/issues/124).
Keep negotiation off in the app until it can consume reports and preserve
the work guards.** With Claude Code 2.1.353, a root `blocked` record distinguished
a permission request from an explicit question while a real background test
ran. A listening server and a test produced indistinguishable working states.
Replying also removed the title glyph that factorai uses today.

## Evidence

50 real PTY captures. Every supported pair used the same CLI version,
terminal identity, task and permission mode. Only one side answered the
capability query. The CLI itself rendered the UI, invoked tools, managed
background jobs and wrote all the terminal sequences.

- **44 local captures** across macOS 26.6.2 arm64 and Debian arm64 on OrbStack.
  Eleven paired scenarios per OS with a scripted loopback Messages server.
  This controls the tool requests and timing independently of model choices.
- **Four live model captures** on macOS, one pair each for Write and
  AskUserQuestion using a signed-in Claude Code 2.1.353 profile in safe mode.
  Both prompts were dismissed with Escape. No write was approved.
  The live runs exercised single prompts. Overlap with a background test
  was exercised with the loopback server on both platforms.
- **Two controls** running 2.1.294, one per OS with a responder ready. Neither
  CLI queried or reported. No unsolicited bytes were sent.

The 48 runs on 2.1.353 each emitted one query. Only the 24 answered runs
emitted status reports. The captures contain 148 reports in total. The CLI
used OSC 0 for titles. OSC 2 and the alternate ST terminator are covered by
synthetic tests. These are observations of the sampled versions, not a
claim that all clients require a handshake.

### What changed

The table gives the existing F10 verdict at the relevant checkpoint with the
query unanswered, then what the CLI reported after negotiation. The two
platforms agreed at these checkpoints. “Child” means a nonempty ID. Root
records omitted the ID. Repeated working frames are collapsed here.

| Task | Unanswered, title and process | Answered, root and child reports |
| --- | --- | --- |
| Normal turn | `working → waiting_input` | `idle → working → done` |
| Permission to write | `waiting_input` during and after | `blocked:permission → idle` on dismissal |
| AskUserQuestion | `waiting_input` during and after | `blocked:question → idle` on dismissal |
| Background unit test | `awaiting_process → waiting_input` | Root working, child working, child cleared, root done |
| Listening TCP server | `waiting_input` while listening | Same sequence as the test |
| Write approval over test | `awaiting_process` with and without the prompt | Root blocked for permission, then idle while the child still worked |
| Question over test | `awaiting_process` with and without the prompt | Root blocked for a question, then idle while the child still worked |
| Test finishes before dismissal | `awaiting_process → waiting_input` | Child cleared while the root stayed blocked for permission. Dismissal led to working, then done |
| Agent tool | `working → waiting_input` | Child worked and cleared under a working root, then root done |
| Resume a saved conversation | `waiting_input` on return | New PTY queried again, reported idle, then working and done on a new turn |
| Manual `/compact` | Another working and idle cycle | Another working and done cycle |
| Folder trust before the live turns | No distinct tool reason | `blocked:permission → clear → idle` before the first turn |
| 2.1.294 normal turn | Working and idle title glyphs | No query, reply or reports |

**A concrete overlap.** In [the macOS approval-test pair](../../tests/fixtures/osc-7501/mac.json)
the answered PTY emitted child working at 1,870 ms, root blocked for
permission at 2,898 ms and root idle at 3,425 ms after dismissal. The Rust
process sample still found the shell. Child clear came at 4,438 ms and
root done at 5,465 ms. The silent run had the same F10 verdict across
dismissal. Nothing in that verdict told a supervisor a decision was pending.

**The title fallback has a boundary.** Without a reply the idle title began
with `✳` and working frames with `◐` or `◑`. Answered runs switched to plain
titles. Feeding the answered bytes to the production title scanner reports
`working` even at the prompt. Restoring the previous classifier after a
silent interval cannot restore a glyph Claude stopped sending.

**IDs and silence.** The observed shell and agent records each had a distinct
ID within their PTY and ended with `clear`. These captures do not establish
a stable ID format or a way to map IDs to PIDs. A child clearing never
answered a root question. A root returning to idle did not prove the child
had stopped. No new bytes can mean still blocked, still busy, or a lost
report. Plain prose that ends in a question was not tested as a tool call.

## Turn boundaries and child IDs (#160)

Added 2026-12-21 for [ADR-0089](../../specs/adr/0089-pty-activity-decides-a-working-root-with-a-child.md).
Claude Code 2.1.353 on Linux x86_64, loopback server, query answered. The
probe was wrapped to record the time of every PTY read and the raw report IDs.
Those IDs are not stored in the fixtures.

| Run | PTY reads |
| --- | --- |
| 10 s foreground Bash call | every ~112 ms, longest gap 228 ms |
| Same with `prefersReducedMotion: true` | same, longest gap 228 ms |
| Turn ended, background test or server alive | silent apart from two reads 15 ms apart, ~4.5 s after the turn |
| Turn ended with nothing running | the same two reads at ~4.5 s |

- Background shells were reported as `bgow31dec`, `bgwn7eo4t` and
  `ber2568bs`: `b` and 8 lowercase letters or digits.
- The agent was `a58bad3b056716919`: `a` and 16 hex digits.
- A foreground Bash call produced no child record. Only the root reported
  `working`.
- A turn that ended with a background shell sent one more root `working`
  record. Its `msg` decoded to "1 shell still running". The reader discards
  that text.

## How a turn ends (#249)

Added 2026-12-27 for [ADR-0112](../../specs/adr/0112-chat-messages-wait-in-a-queue-factorai-keeps.md).
Claude Code 2.1.358 and codex-cli 0.180.0 on Linux x86_64, loopback server, no
account.

| Case | Claude Code | Codex |
| --- | --- | --- |
| Turn finishes | root `done` | root `done` |
| Escape or Ctrl+C during a turn | `working` to `idle` within ~60 ms | the same |
| The same, before any output | the message is back in the prompt, and the next paste is added to it | the prompt is empty |
| The API answers 400 | root `error`, and the prompt takes the next message | the same |

A pasted prompt and its Enter are followed by the root's `working` after ~17 ms
in Claude Code and ~2 ms in Codex.

## Recommendation for #124

1. **Keep one live responder per Claude PTY.** Install a bounded parser before
   the first output. Answer only an exact capability query from the live
   stream with a fixed capability list, before the device-attributes reply.
   Keep the same owner for hidden sessions and tabless routines. Do not
   answer from restored scrollback, from multiple xterms, or for shells or
   Codex. The [wire protocol](https://www.superlogical.com/rex/docs/build/program-status)
   and [Orca's responder](https://github.com/stablyai/orca/blob/467598cdba9b10db0125f260ee481c04da844e3e/src/shared/program-status/query-responder.ts)
   informed the probe. No reported value goes back to the terminal.
2. **Separate attention from active work.** A verified root block wins
   attention until a newer root state, root clear or PTY exit. A permission
   can be workspace trust. Use a generic permission label unless another
   trusted source identifies a tool. Never interpret a status as authorization.
   A child can update its own record only. Keep the current process detector
   for the listening-server exception and protect active work on close,
   restart and quit even while the user is being asked a question.
3. **Keep uncertainty visible.** With no handshake use the current title
   and process path. After answering, require an attributable root record.
   Treat missing, malformed, stale or child-only evidence as unknown. Do
   not silently clear a known block on a timeout or infer completion from
   a plain title. Exit is final and a fresh PTY starts with empty state.
4. **Before enabling replies**, verify actual delivery order through factorai
   on both WebViews, visibility changes, restart and replay, the close guard
   and notification deduplication. Test the listening server explicitly.
   This probe does not establish a general mapping from structured working
   states to work the user must protect. Authentication, errors, answered
   rather than cancelled prompts, nested agents, automatic compaction,
   live Linux model turns and other CLI versions remain unverified.

## Reproduce

Run from the repo root with Python 3.9+, the normal desktop build dependencies,
`python3` on the system path and Claude Code installed. The default uses
a disposable home, a dummy credential and an HTTP server bound to loopback.
It does not use a signed-in profile. The example samples the real
[process classifier](../../apps/desktop/src-tauri/src/services/proc_tree.rs)
at checkpoints, including while the title says working. This is a comparison
of the rule at those instants. The app normally polls only when idle.

```bash
cargo build -p factorai --example osc-status
python3 -B scripts/qa/osc-status.py --out target/osc-status.json
python3 -B scripts/qa/osc-status.py --case approval-test --out target/overlap.json
python3 -B scripts/qa/osc-status.py --control --binary /path/to/claude-2.1.294 --out target/control.json
```

**Optional and billable.** Each invocation below submits two real turns,
one unanswered and one negotiated. Set `PROFILE` to an existing signed-in
Claude config directory. The CLI may save ordinary session history there.
The probe accepts folder trust only in its own empty temporary checkout,
limits the available tool, runs in manual permission mode and cancels the
tool dialog. Use a fresh output filename for each pair.

```bash
python3 -B scripts/qa/osc-status.py --case permission --live-profile "$PROFILE" --out target/live-permission.json
python3 -B scripts/qa/osc-status.py --case question --live-profile "$PROFILE" --out target/live-question.json
```

### Read or replay offline

```bash
python3 -B scripts/qa/osc-status.test.py
cargo test -p factorai --test osc_status
```

Each event begins with milliseconds since PTY launch. `out` and `in`
preserve the direction, sequence boundaries and terminators using JSON
escapes. Only OSC 0, 2 and 7501 are stored. Text in titles is replaced,
message and encoded title fields are removed, and IDs are pseudonyms local
to a run. `submit`, `trust` and `cancel` mark input actions. A `check`
records the UI checkpoint, sampled background bit, F10 verdict, root state
and child map. These are sanitized frames, not a recording of terminal text
or the original sizes of OS reads.

Python replays the output one byte at a time, in seven-byte reads and in
one read. Synthetic cases put a child working and finishing on either side
of a parent block, with both orderings coalesced. The Rust test feeds the
same fixtures to `TitleScanner` and checks the F10 verdict at each checkpoint.
Neither replay answers queries. A future CLI changing the observations is a
reason to investigate before replacing these fixtures.

## Commands after exec (#168)

Probed Claude Code 2.1.353 on macOS 26.6.2 (Bash and zsh) and Debian 13
arm64 (Bash). Use the loopback test case above with a disposable stdio
MCP helper alongside the Bash tool. Compare `python3 task.py test` with
`exec python3 task.py test` in the same fixture. While the task is alive,
check its parent, compare two environment entries inside the fixture,
and inspect the targets of descriptors 1 and 2. Record only verdicts.

| Process | Direct child of Claude | Child session marker is 1 | CLAUDE_PID matches Claude |
| --- | --- | --- | --- |
| Python under the normal wrapper | No | Yes | Yes |
| Python after exec | Yes | Yes | Yes |
| stdio MCP helper | Yes | No | No |

Both entries were visible **inside** the task. The macOS process reader
returned no environment for `/bin/sleep` and `/bin/cat`, so those entries
are unsuitable for detection.

The ordinary wrapper had the snapshot argument. After `exec`, the direct
child was a session leader and both output descriptors still pointed to
`…/claude-<uid>/<project>/<session UUID>/tasks/<Bash task ID>.output`.
The basename matched the reported child ID plus `.output`. The MCP
helper held pipes. On macOS, `exec /bin/sleep 12` retained the same
descriptor pattern and the helper `caffeinate` had neither marker.
Recheck the pattern after CLI upgrades.

## Codex

Added 2026-12-22 for [ADR-0099](../../specs/adr/0099-codex-reports-its-status-and-the-title-fills-the-gaps.md).
codex-cli 0.179.0 on Linux x86_64, with the title override factorai uses, a
disposable home and a scripted Responses server on loopback. No account and no
API call. The [captures](../../tests/fixtures/codex/0.179.0/status.json) are
replayed by `cargo test --test codex_fixtures`.

| Case | Title at the checkpoint | OSC 7501 at the checkpoint |
| --- | --- | --- |
| Folder trust | none | `startup/trust` is `blocked:permission`, no root |
| Hook review | none | `startup/hooks` is `blocked:permission`, no root |
| Command approval | `Action Required` | root `blocked:permission` |
| `request_user_input` | `Action Required` | root `blocked:question` |
| `request_user_input_async`, still working | `Action Required` | root `working` |
| Approval while that question waits | `Action Required`, unchanged | root `blocked:permission` |
| Turn ends, question unanswered | `Ready` | root `done` |
| Turn fails | `Ready` | root `error` |
| Resume | `Ready` | root `idle` |

- Codex sent no query. Nothing was written back except answers to the device
  attributes and cursor position requests.
- Title and report are separate writes, in either order. In the captures they are
  up to 40 ms apart when one event changes both, and the `Working` title comes
  up to 200 ms after its report.
- The recorder keeps one title frame of each spinner run.
- Not captured: an MCP elicitation, a sign-in, the update prompt, an external
  editor, macOS, and a Codex older than 0.179.0.

```bash
python3 -B scripts/qa/osc-codex.py --out target/osc-codex.json
python3 -B scripts/qa/osc-codex.py --case trust --debug --out target/trust.json
```
