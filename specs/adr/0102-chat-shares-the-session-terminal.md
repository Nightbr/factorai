# ADR-0102 — Chat shares the session terminal

## Context

A person switching between the CLI and a conversation needs the same
history, checkout, login and pending decisions. A second agent resuming
the same file could compete with the first. F3 also records a WebKitGTK
freeze from mounting a whole event log.

## Decision

Keep one pooled terminal and one agent. Start in Terminal. Chat reads a
bounded slice of the indexed transcript file, projects only conversational
content and tool activity, and follows the existing index notifications.
The index decides which file belongs to this session. A byte boundary lets
a reader move back through long files without rescanning the prefix.

Send one user gesture to the live agent through its existing PTY. Require
positive evidence that the CLI is at a prompt. Recheck session identity,
execution and attention in Rust. Never synthesize an answer to a request.
Accept file references under the same checkout boundary as F20.

## Consequences

The CLI owns approvals, interruption, authentication and history. Chat
can lag the terminal until a record reaches disk. Unsupported prompt
states require going back to Terminal. Drafts are local to the running
window. No agent store writes, new credentials or subprocess lifecycle.
