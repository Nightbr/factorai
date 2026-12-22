# ADR-0095 — Native Windows with a backend in each WSL workspace

**Date.** 2026-12-20

**Status.** Accepted. Supersedes [ADR-0044](0044-windows-is-wsl2-not-a-second-port.md).

## Context

The WSLg bootstrapper excludes people who develop on Windows. A Windows process
reading a Linux repository through a network share loses inotify, and an agent
inside a distribution cannot depend on reaching the IDE and tool servers on
Windows loopback. Conversely, Linux inotify cannot track a Windows checkout
under `/mnt/c`. Reinstalling the application is acceptable for this transition.

## Decision

Ship NSIS for x86-64 Windows using WebView2. Use ConPTY and kill-on-close
Job Objects for native sessions, native filesystem notifications and Explorer.
The Windows build also carries a headless Linux executable from the same
Rust crate. Build it without desktop dependencies.

A window owns exactly one host. The default is Windows. Opening a distribution
or choosing its UNC folder explicitly starts another native window in its own
process. Each host owns its SQLite database, settings, CLI selection, credentials,
watchers, git operations, PTYs and loopback bridges. A project belongs to the
host whose database contains it. A Linux path remains a Linux path across the
wire. The Windows shell handles platform UI, including picking folders and
opening Explorer. Reading the sidebar never starts a distribution.

For Linear (ADR-0094), use a generic credential in Windows Credential Manager
for the current user on this machine. A failed operation never falls back to
a file. A WSL window uses the Linux credential store in that distribution,
including its private file fallback when there is no Secret Service.

Use one multiplexed, versioned stream over `wsl.exe --exec`. Install the bundled
server into the user's home on demand. Check compatibility before accepting
commands. Exit on pipe closure, kill sessions on quit (ADR-0005) and keep the
working-session confirmation (ADR-0020). A lost connection requires explicit
reconnection. Never retry a write or reroute it to Windows.

## Consequences

- Existing WSLg users install the native build separately and can open their old
  distribution. Its data stays in place. Quit the old app before using that host.
- A single window cannot mix projects from multiple hosts. There is no agent
  login migration or shared database. The protocol is a new compatibility
  surface and large transfers share bandwidth with terminal output.
- Windows stays tier 2 for support. Quality must build the native target.
  The updater uses `windows-x86_64` and verifies the Tauri signature. Test
  installers may lack Authenticode while publisher signing is pending.
  ARM64 needs a matching Linux server and is deferred.
