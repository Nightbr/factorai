# ADR-0129 — An agent is updated by its own updater, and only when its vendor's installer put it there

Extends [ADR-0127](0127-an-agent-is-installed-by-its-vendors-own-installer.md) and
[ADR-0128](0128-an-agents-latest-version-is-asked-of-what-installed-it.md), which
ended at showing the command.

## Context

The card says that a newer version exists and gives the command. What is left is to
open a terminal, paste it, and come back to see whether it worked.

Claude Code and Codex each ship an updater, `claude update` and `codex update`. Both
know their own install, their channel and how to replace the version in use. Both also
call a package manager when one installed them, and a package manager can ask for a
password, change other packages, or belong to a project.

Codex can have a background server that sessions attach to. `codex update` updates
that server after the CLI and restarts it if it runs, "which may interrupt active or
queued work" in the words of its help. Claude Code has nothing like it.

## Decision

**factorai runs the agent's own updater, and nothing else.** The binary that the finder
found, with `update` as its one argument and no shell around it. The renderer names an
agent, as for an install. Rust reads the disk again at that moment and refuses an
install that is not the vendor's.

**Only an install that the vendor's installer made has Update.** A package manager's
files are its own. Its card keeps the command to copy.

**It runs under the store that it needs.** Claude Code reads its release channel in
the default profile, which is where the check read it. Codex recognises its install
only under the `CODEX_HOME` that holds it, so that is the one it gets, whichever
profile is the default. When that is not `~/.codex`, the command to copy names it too.

**It asks nothing.** `codex update` runs the vendor's installer, and before 0.135.0 it does
not tell it that nobody is there to answer. The run has `CODEX_NON_INTERACTIVE=1` in its
environment, for the reason ADR-0127 has it in the command of an install.

**What would fail is said before, not after.** An install whose folders cannot be
written, and a Codex older than 0.126.0, have no Update. The card gives the reason and
the command. For that Codex it is the installer's command, because `codex update` would
start a session with the word as its prompt. A Codex that does not say its version when
the update is about to run is refused as well.

**The button is the confirmation.** It is beside the command it runs, and an update
replaces what the vendor's installer put there. Codex's can also put its folder on the
`PATH` in a shell's startup file, when it is not there and the line that the install added
is gone. There is one question, for the one case that can lose work: the update restarts a
background server while a session of that agent is working. Which sessions are attached is
known only to the server, so any at work is enough to ask. A server can be newer than the
last check, so Rust looks for it again at the click and starts nothing when the question
has not been asked.

**The version decides whether it worked.** The finder cannot, since the agent was
found before the run as well. When the version has not moved, a clean exit is *not
updated*. When it has moved, an error after it is said as what it is: Codex reports a
server that could not be updated in that way. A window that reloaded no longer knows the
version the run started from. There the feed decides, and without its answer the dialog
gives the version and says that it could not check.

The run is a PTY of the kind ADR-0127 added, with its output, **Cancel** and
kill-on-quit. It is in the same dialog, and a key of its own tells the two apart after a
reload.

Two other ways were set aside. Running the package manager for the other installs
means passwords and side effects that factorai cannot foresee. Updating without
being asked is what the vendors' own settings are for.

## Consequences

An update that is cancelled leaves the version that was there: both updaters put the new
version beside the old one and then switch.

factorai reads two things that are Codex's own and can change: the first version with
`codex update`, and the folders and the setting that say a background server is there.
When they are wrong, a card promises too much or asks one question too many.

Windows has no cheap answer to whether a folder can be written, so an update that is
refused there fails in sight.

A WSL window has no Update until its backend can check ([ADR-0098](0098-native-windows-and-wsl-hosts.md),
issue #307).
