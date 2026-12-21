# 0085 — Bind the terminal before spawn

## Context

A short process can write before its spawn command returns. Even with
listeners installed, the waiter has announced exit ahead of buffered output
(P9 in [the performance spec](../10-performance.md)). Each pooled xterm
also incurred a callback on every other terminal's output.

## Decision

Have the renderer choose the PTY's UUID and install its route before
launch. Rust validates and reserves that ID. A single listener pair
dispatches by terminal ID, independent of the session name (ADR-0062).
Keep the existing event transport and live reader's status negotiation.
The waiter publishes exit only after the flusher finishes. The renderer
lets lifecycle observers see an early exit as soon as the spawn result
has populated the store.

## Consequences

Startup needs no replay of unknown terminals, decoded bytes or control
queries. A launch can hold one exit record. The limits and recovery are
in [the frontend spec](../04-frontend.md#terminal-component). The backend
bounds the wait for inherited slave descriptors in
[the IPC contract](../03-backend-rust.md#terminalmanager). Backpressure
during sustained output and the base64 cost remain separate work.
