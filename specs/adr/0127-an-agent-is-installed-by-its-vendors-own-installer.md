# ADR-0127 — An agent is installed by its vendor's own installer, in sight

Adds to F30 § "An agent that is not installed". Extends the kinds of PTY of
ADR-0031 with a third.

## Context

Without Claude Code or Codex there is nothing to supervise, and the app could
only say so. A human new to both had to leave, find the right page, open a
terminal and come back.

Each vendor publishes an installer that is one line to run. It downloads a
script and runs it with the human's rights, and it can change their shell's
startup files. That is the kind of action this app never takes without asking.

## Decision

**factorai runs the vendor's published command and nothing of its own.** No
package manager, no copy of the binary in the app, no script of ours between.
The commands are constants in the agent's descriptor. The renderer names an
agent and never sends a command, so nothing it can be made to do runs another.

**The human reads the exact command and the site before it runs, and sees all it
prints.** What is shown is the string that is run. Codex's installer asks two
questions of whoever has a terminal; the command sets
`CODEX_NON_INTERACTIVE=1`, where it can be read, and the output takes no typing.

**It is a PTY in the terminal manager, of kind `installer`.** That brings the
stream, the exit, the kill and kill-on-quit that exist. It has no session, no
project and no profile.

- A download that fails fails the install. `curl | sh` ends with the status of
  `sh`, which is a success when it was given nothing, so the command runs under
  `pipefail`. In PowerShell an error stops the script.
- Cancelling or quitting ends the whole process group, first with `SIGTERM` and
  then with `SIGKILL`. A hangup to the leader, which is what ends a shell, can
  leave a download or a half-written install running with no window to show it.
  On Windows the Job Object does this already.

**The finder decides whether it worked, not the exit code.** The dialog asks the
probe that sessions use. A clean exit with no agent found is its own answer, and
points to the path override.

**No install is offered while an override is saved.** An override has no fallback
(F11), so the agent would be installed and still not found.

Two other ways were set aside. Opening a footer shell with the command typed
needs a project, which a first run does not have, and cannot tell when it is
done. Running it unseen and showing a spinner hides what a script from the
network does to the human's computer.

## Consequences

The commands are the vendors' to change. When one does, the install fails in
sight, and the same command can be copied and compared with the vendor's page.

The installer picks the version and the folder. The finder has to know that
folder: Codex's on Windows was not in its list, and is now.

A cancelled install can leave files behind. The dialog says so, and nothing
removes them: only the installer knows what it wrote.

A WSL window has no such command. Its agents are in the distribution, and a
later change can install them there.
