# ADR-0092 — Include the spinner in Codex approval titles

**Accepted 2026-12-21.** Amends the launch argument in
[ADR-0062](0062-a-session-id-the-agent-mints-is-adopted-from-its-title.md)
for [F30](../05-features.md#f30--agents-codex-cli-behind-one-seam) and #178.

## Context

The [paired Codex 0.179.0 captures](../../tests/fixtures/codex/0.179.0/)
show a tool approval with the title stuck on `Working`. Adding the
`spinner` item let Codex emit both phases of `Action Required` while
waiting for the same decision.

## Decision

Request `tui.terminal_title=["run-state","thread-id","spinner"]` through
the existing per-process override for both new and resumed sessions.
Keep the first two fields in order. The first carries status and the
second carries the prefix needed to adopt a thread. Both approval phases
map to the same action-required signal (ADR-0084).

## Consequences

The CLI emits more title frames during work. The existing status path
emits changes only when status, attention or the navigation signal
changes. A trailing spinner does not change thread identity. The
override takes effect on the next launch of each PTY. It changes
neither the user's config file nor how approvals are granted.
