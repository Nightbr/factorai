# ADR-0078 — The Rust toolchain is pinned

**Date.** 2026-12-20
**Status.** Accepted.

## Context

CI installed Rust with `dtolnay/rust-toolchain@stable`, so each run used the
newest stable release. Contributors and agent sessions run whatever stable
their machine last installed, and `.mise.toml` asked for `stable` too.

rustfmt's output changes between releases. On 2026-12-20, a fix for #79 was
formatted locally with rustc 1.99.1's rustfmt. That rustfmt also rewrote two
files the fix did not touch (`services/indexer.rs` and `services/jsonl.rs`).
CI's rustfmt, from 1.100.1, rejected those rewrites, so the PR went red for a
reason unrelated to its change. The cause took two CI runs to find, because the
diff looked like a CI problem. Clippy has the same risk: a new release adds
lints, and `-D warnings` makes each one a failure.

## Decision

**One Rust version is pinned in `rust-toolchain.toml` at the repository root**,
with the `rustfmt` and `clippy` components. It is 1.100.1, the stable release
CI was already using.

- `quality.yml` and `release.yml` run `rustup toolchain install`, which reads
  the file. `release.yml` then adds the macOS targets with `rustup target add`.
  No workflow names a Rust version.
- `.mise.toml` names the same version. mise exports `RUSTUP_TOOLCHAIN` for its
  shims, and that variable overrides `rust-toolchain.toml`, so a `stable` entry
  there would undo the pin for anyone who uses mise. The `rust` entry cannot be
  removed: without it, the mise `cargo` shim has no version and refuses to run.

## Consequences

- Local `cargo fmt --check` and `cargo clippy` give the same answer as CI.
- Bumping Rust is a deliberate PR. It changes `rust-toolchain.toml` and
  `.mise.toml` together, and it carries any formatting or new clippy fixes the
  new version asks for, in one reviewable diff.
- The two version strings can drift apart. When they do, mise users get the
  `.mise.toml` version and everyone else gets the pinned one, so the comment in
  each file names the other.
- The repo no longer gets new stable releases automatically. Someone has to
  open the bump PR.
