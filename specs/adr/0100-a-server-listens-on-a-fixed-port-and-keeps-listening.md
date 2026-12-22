# ADR-0100 — A server listens on a fixed port and keeps listening

**Accepted 2026-12-22.** Amends the listener rule of
[ADR-0077](0077-session-status-reads-the-process-tree-when-the-title-is-idle.md)
for [F10](../05-features.md#f10--status-indicators) and #200.

## Context

ADR-0077 excludes a background shell when anything in its subtree listens on a
TCP socket, and remembers that for the rest of the shell's life. A test run
breaks both halves. Its tests open in-process servers with `listen(0)`, each
for a few seconds. Sampling one run for 40 s caught seven, all on ports the
kernel had picked. One sighting turned a 15 minute run into a server, and the
session showed the amber dot for all of it.

## Decision

**A listener on an ephemeral port does not count.** The kernel picked that
port, so nobody is meant to open it. The range is the kernel's own setting:
`ip_local_port_range` on Linux, `net.inet.ip.portrange.first` and `last` on
macOS, and the system's default when it cannot be read. A port below 32768 is
never ephemeral. Some machines widen the range to 1024-65535, which taken
literally would hide every dev server.

**A listener on a fixed port makes its shell a server while it listens.** The
shell is remembered as one only after every sample for 10 s has found the same
port open. A sample without it starts the count again, and so does a gap of
more than 5 s between samples, because nothing is sampled during a turn.

The alternative was to read an unconfirmed listener as work. Every dev server
would then show the waveform, and ask before closing, for its first 10 s.
ADR-0077's rule that every doubt answers `waiting_input` decides it.

## Consequences

- A test that briefly binds a fixed port turns the dot amber while it does,
  then the waveform returns. Tests that bind the same fixed port one after
  another, too fast for a 1.5 s sample to see it closed, can still add up to a
  server.
- While such a test holds its port the session is `waiting_input`, with all that
  follows from it. Closing it then does not ask first. With the finished-turn
  notification on (off by default, ADR-0097), each test that does this can send
  a banner, where a run used to send one.
- A server put on an ephemeral port on purpose reads as work, up to the age cap.
- A long-lived server on a fixed port started by a test run, such as
  Playwright's `webServer`, still makes the run a server.
- On macOS `lsof` runs on each sample until a server is confirmed, about 10 s,
  instead of once.
