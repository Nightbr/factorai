# 0086 — Bound PTY output until xterm consumes it

## Context

ADR-0085 routes one chunk to one xterm. P9 measured bursts up to 318,344
bytes pending in xterm. The 32 KiB event limit leaves both the reader
buffer and the sum of outstanding writes unbounded. A busy hidden session
can compete with the shell the user is typing into.

## Decision

Use one raw-byte budget from admission after the live status scan through
the xterm write callback. Retain the unacknowledged suffix in Rust. Sending
a piece moves its cursor without freeing capacity. Batch cumulative receipts
from the renderer. Keep base64 events, the 16/100 ms cadence, the pooled
hosts and the single live status responder.

A 512 KiB per-PTY ceiling fits the largest measured burst plus almost one
more 16 ms interval at the measured million-line throughput. Resume a paused
reader at 256 KiB. Share four such ceilings across the window. Background
readers may fill three, leaving a fourth for the focused xterm, including
a footer pane. Resume background admission at two ceilings after saturation.
Serve contending background readers in FIFO order for one read each.
Changing focus moves eligibility immediately. Previously admitted bytes
stay charged until consumed.

Keep the PTY UUID for its full lifetime. A new renderer changes the delivery
epoch for adopted streams and receives the suffix after the last confirmed
byte. It recreates a hidden host on demand if the terminal has no open view.
A lost receipt can therefore repeat bytes in a **fresh** xterm. No acknowledged
history is replayed. The Rust title and status parsers never see a replay.

## Consequences

The bounds cover decoded payload, including IPC in flight. They exclude one
8 KiB read per PTY, encoding scratch space, OS buffers, WebKit overhead and
xterm scrollback. A slow consumer eventually blocks its child. A status
sequence already read is scanned before waiting for capacity. One still
behind a blocked write has to wait for the renderer to make progress.

A normal exit waits for consumption. A confirmed stop or quit can release
the stream without a renderer. The protocol and drain rules live in the
[backend spec](../03-backend-rust.md#terminalmanager). Revisit binary
transport and idle wake-ups independently.
