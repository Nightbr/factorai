# ADR-0077 — Session status reads the process tree when the title is idle

**Date.** 2026-12-20
**Status.** Accepted. Extends [ADR-0015](./0015-session-status-from-the-terminal-title.md)
with a second status source. ADR-0015's title rule is unchanged. Arises from
[`05-features.md` § F10](../05-features.md) and issue #75.

## Context

ADR-0015 reads Claude's state from the first glyph of its terminal title: `✳`
is idle, anything else is working. Claude shows `✳` in two different
situations:

1. **Idle at the prompt.** Claude has finished and needs the human.
2. **Waiting on its own background work.** Claude started a command with
   `run_in_background` and ended its turn. It wakes itself when the command
   exits, so nothing needs the human yet.

Both show the same amber dot, so sessions that need the human are mixed in with
sessions that are only waiting on a script. The title cannot carry the
difference, and ADR-0015 already rejected hooks and transcript tailing.

factorai already holds the pid of every PTY child, and the agent's background
shell is a child of that process.

## Decision

**While the title reads idle, factorai reads the session's process tree. If the
agent has a background shell of its own, the status is a fifth value,
`awaiting_process`.** The rule is in `services/proc_tree.rs`:

- **Only the Bash tool's shells count, and only direct children of `claude`.**
  The Bash tool's shell sources a snapshot first:
  `bash -c source <config dir>/shell-snapshots/snapshot-bash-….sh && …`. That
  marker is what is matched. Any other shell is too loose: a stdio MCP server
  can start its own `sh -c` (observed: `npm exec @playwright/mcp` →
  `sh -c playwright-mcp`), and LSPs and MCP servers are long-lived children too.
- **A shell whose subtree holds a listening TCP socket does not count.** A dev
  server, watcher or tunnel that the agent started is not work it waits on. The
  whole subtree is walked, because the listener is usually a grandchild of
  `turbo`, `pnpm` or `node`. A shell found listening is remembered for the rest
  of its life, so it is classified once.
- **A shell older than 30 minutes does not count.** Watchers like `tsc --watch`
  hold no socket. The age cap is the backstop.
- **Every doubt answers `waiting_input`.** An unreadable age, a process gone
  mid-walk, a platform with no reader: the dot goes back to amber. A false calm
  mark hides a session that is blocked on the human. A false amber costs one
  look.

**When it is read.** On the title's change from working to idle, and then every
1.5s for as long as the title stays idle. A working session is never read.

**How it is read.**

- **Linux and WSL:** `/proc/<pid>/task/*/children`, `cmdline`, `stat` against
  `uptime` for the age, and the `fd` socket inodes against the `LISTEN` rows of
  `net/tcp{,6}`.
- **macOS:** `proc_listchildpids`, `KERN_PROCARGS2` and `PROC_PIDTBSDINFO` from
  `libc`. Listening sockets come from `lsof -a -p <subtree> -iTCP
  -sTCP:LISTEN`, not from `proc_pidfdinfo(PROC_PIDFDSOCKETINFO)`. The
  `socket_fdinfo` struct is not in the `libc` crate, and a hand-written copy of
  a kernel union would misread silently if the SDK changed it. `lsof` runs only
  for a candidate shell under the age cap, and a server is remembered after the
  first check.

**What `awaiting_process` means to the rest of the app.**

- **It counts as working** for `working_count`, the quit and restart guards, and
  `CloseSessionConfirm`. Closing or quitting kills the script, and that is work
  in progress lost.
- **Project rows rank it between the two:**
  `waiting_input > awaiting_process > working > stopped`. A real "your move"
  still wins. A session waiting on its own script beats a working one because
  it becomes the human's move by itself.
- **It is drawn as a hollow amber ring** (`DESIGN.md` § Status Dot). Amber's hue
  because it is about to be the human's move. Hollow because it is not yet.

**Claude only.** The snapshot marker belongs to Claude Code's Bash tool. Codex
sessions (F30) are not read. A Codex rule waits until its shell is known.

## Consequences

**Positive.**

- The amber dot means "your move" again when several sessions run background
  scripts.
- Nothing is written and nothing is configured, so this stays inside
  [ADR-0004](./0004-claude-dir-is-read-only.md), as ADR-0015 does.
- The rule is pure over a small `ProcSource` trait. Fixture trees test it on
  every platform, and a fake `/proc` directory tests the Linux reader.

**Negative.**

- **A second piece of undocumented CLI behaviour.** The snapshot path is how
  Claude Code runs its Bash tool today. If it changes, the marker stops
  matching and every idle session reads `waiting_input`, which is the behaviour
  before this ADR. The failure is safe, but it is silent. Re-check with
  `ps -o pid,ppid,args` under a session that has a background command.
- **A session that is blocked on the human can read `awaiting_process`.** This
  is the false calm mark the Decision calls the worse error, and it is not
  prevented. The title reads `✳` while a permission dialog is open (ADR-0015,
  Negative), and it reads `✳` when Claude ends its turn with a question. If a
  background shell is alive at that moment, younger than the cap and not
  listening, the rule above is satisfied and the session shows the hollow
  ring, says "Waiting on a background process", and ranks below
  `waiting_input` in its project row, while it is in fact waiting on the
  human. The usual way in: the agent starts a test run in the background,
  keeps working, and reaches a permission prompt.
  - **Neither source can tell the two apart.** The title is `✳` in both. The
    process tree says the shell is alive. It does not say whether `claude` is
    waiting on the shell or on a person.
  - **It lasts as long as the shell lives, up to the 30 minute age cap.** The
    dot turns amber when the shell exits or passes the cap, whichever is
    first.
  - **Not mitigated.** A candidate that is not built: the notification channel
    ADR-0015 lists among its alternatives (`OSC 777` / `OSC 9`), which carries
    text for permission prompts. By ADR-0015's account it has to be asked for
    through `--settings` and arrives 6s after a permission prompt, so it would
    shorten this case, not remove it. ADR-0015 does not say whether it would
    tell a turn that ended with a question from one that ended on a background
    command, so nothing is claimed for that half.
- **A background command the agent forgot about is calm for up to 30 minutes.**
  That is the age cap working as designed. Below the cap, a socket-less command
  that never exits looks the same as one about to finish.
- **The macOS reader spawns `lsof`, and the first spawn of an idle spell is on
  the PTY's reader thread.** `lsof` runs for a young candidate shell until
  that shell is found listening or exits. A read usually costs one spawn: the
  walk stops at the first shell that counts, and a shell found listening is
  not checked again. While the title stays idle the read is the idle watch's,
  on its own thread, every 1.5s. The read on the title's change from working
  to idle is not: `spawn_reader`'s thread calls `idle_status` itself before it
  records the status, and `lsof` is run to completion there
  (`Command::output`). So on macOS, when a session with a young candidate
  shell goes idle, that PTY's output is not read, and so not shown, until
  `lsof` returns. How long that is has not been measured. Each PTY has its
  own reader thread, so other sessions are not held up. Linux and WSL make
  the same read on the same thread, but it is a few files under `/proc` and
  no spawn.
- **Polling, where ADR-0015 needed none.** It is bounded to idle Claude
  sessions with a live PTY, at 1.5s, and reads a few small files.
