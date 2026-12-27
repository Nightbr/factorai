# Codex CLI fixtures

One real thread, recorded on 2026-09-22 with `codex-cli 0.155.1` under an
isolated `CODEX_HOME`, one turn ("Reply with exactly the word: pong"), then
sanitised: the working directory became `/home/alice/code/pong`, the
`base_instructions` (Codex's own system prompt) were redacted, and the `git`
block was dropped. Everything else is byte-for-byte what Codex wrote — the
record kinds, the `input_text` / `output_text` blocks, `history_mode:
"paginated"`, and `session_index.jsonl` carrying Codex's auto-title.

Read by `agents::codex` tests and by the indexer's integration tests. The
title sequence the same turn produced is in `agents/codex.rs`'s tests, as
literals. `specs/05-features.md` § F30 cites what each fact changed.

[CLI 0.179.0](0.179.0/) adds five threads and the title sequences with
and without the spinner. The nested directory keeps the original
0.155.1 store independent of the new one.

[CLI 0.180.0](0.180.0/) adds one thread whose first turn the human
interrupted, with the records that end each turn.
