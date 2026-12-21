# ADR-0089 — PTY activity decides a working root with a child

**Accepted 2026-12-21.** Amends the rule for a working root with a child in
[ADR-0082](0082-claude-reports-attention-separately-from-work.md). Extends
[ADR-0077](0077-session-status-reads-the-process-tree-when-the-title-is-idle.md)
with a classification. See [F10](../05-features.md) and #160.

## Context

Claude Code 2.1.353 keeps its root report `working` while a background child
runs. It reports root `done` only after the child clears. The same report
therefore covers two states. In the first, the turn is still going. In the
second, the turn is over and only the child remains. ADR-0082 resolved the
ambiguity toward a guard: such a report read `working`, unless the process tree
found a qualifying shell. The result had two faults:

- A session holding only a dev server, or a poll older than the age cap, showed
  green at the prompt.
- A foreground Bash call mid-turn looks like a background shell in the process
  tree, so a busy session flickered between the waveform and green.

A probe on the loopback fixture (`scripts/qa/osc-status.md`) measured the
terminal:

- During a turn, Claude's spinner redraws about every 112 ms. The longest gap
  was 228 ms, and the same with `prefersReducedMotion`.
- At the prompt, the PTY is silent apart from one short redraw about 4.5 s after
  every turn.
- Background shells had IDs of `b` and 8 characters. Agents had `a` and 16 hex
  digits. Foreground Bash calls had no child record.

When Claude ends a turn with a background shell, it sends `msg="1 shell still
running"`. That is English free text, and ADR-0082 discards free text.

## Decision

For a root reporting `working` with at least one working child, the PTY's output
decides whether the turn is over.

- The PTY is **busy** after about 1 s of output with no gap over 500 ms, or at
  once when the root changes to `working` from another state.
- It becomes **quiet** after 3 s without output.
- While the PTY is quiet, output within 150 ms of input or a resize is echo
  and does not count. A busy PTY counts every read, so typing during a turn
  cannot end it.

A busy PTY reads `working`. When the PTY is quiet, the process tree, now a
classification (`Work`, `Server`, `Stale` or `None`), and the child kinds decide:

| Under `claude`, PTY quiet | Status |
|---|---|
| A Bash-tool shell that is work (ADR-0077) | `awaiting_process` |
| A reported agent child | `awaiting_process` |
| Only a server or a shell past the age cap | `waiting_input` |
| A reported shell the tree cannot classify | `waiting_input` |
| Only children of an unknown kind, nothing in the tree | `awaiting_process` |

The child kind comes from the ID prefix observed above. Any other ID is of an
unknown kind, and the process tree alone decides about it. The tree is not read
while the PTY is busy. Blocked, idle, done and error roots and the title path are
unchanged. Guards follow execution as before.

## Consequences

A session that only holds a server or a stale shell reads amber once its turn
ends. It then closes without confirmation, as it does on the title path. A busy
session stays green whatever its process tree holds. A background agent at the
prompt shows the waveform.

The dot leaves green up to about 4.5 s after the turn ends: 3 s of quiet plus
the 1.5 s idle sample. When a new turn starts while the root stays `working`, the
dot turns green within about 1 s.

Typing at the prompt within 3 s of a turn's end keeps the dot green until the
typing stops. A reader held back by output flow control (ADR-0086) for more
than 3 s reads as quiet, and the dot can leave green mid-turn until output
resumes.

The rule depends on two more undocumented behaviours: the spinner's timing and
the ID prefixes. If the spinner stops redrawing during a turn, a turn with a
background child can look over. If the IDs change format, every child is of an
unknown kind, and that is the behaviour #160 proposed. Recheck both with the
probe after a Claude update.

Commands that replace their shell with `exec` (#168) and the age cap on this
path (#167) are open.
