---
name: quality-gate
description: The full check list a task must pass before it is done — pnpm install/format/lint/typecheck/test/e2e/deps + cargo fmt/clippy/test — and why each check is in it. Use before declaring any task complete, when a gate command fails, or when adding a new check.
---

# The gate

```bash
pnpm gate                 # every check in order, stopping at the first red one
pnpm gate --from lint     # the same from one check on, once it is fixed
pnpm gate --list          # the checks and the command each one runs
```

`scripts/gate.mjs` is the list: the install, formatting, bytes, ADR numbers,
the workflows, lint, types, unit tests, e2e, the two dependency checks, then
`cargo fmt`, clippy and `cargo test`. It runs for longer than ten minutes, so start it as a
background command.

Run it **whole**: a scoped or filtered stand-in — `cargo test --lib`, an install
without `--frozen-lockfile` — reads green over the coverage it skips.

For UI / behaviour work, also: launch the app (`pnpm dev`) and **use the
feature** in the actual window. Type checking does not validate UX.
Screenshots in a commit are great.

## Why each check is in the list

**`--frozen-lockfile` leads because it is the one CI runs first and the one
nothing local reproduces**, added 2026-08-17 after it broke `main`. `pnpm
deps:fix` rewrites `package.json` to the exact version this repo pins to and
does **not** touch `pnpm-lock.yaml`, so the two disagree and a frozen install
refuses the tree. Neither of the checks below catches it: `deps:check` compares
`package.json` files to each other and is satisfied by the pin, and a developer
who already has `node_modules` never does a frozen install at all. It costs a
second when nothing has changed. If it fails, `pnpm install` is the fix, and the
lockfile it rewrites is part of the commit.

`deps:check` is in that list because it wasn't: a `@tauri-apps/plugin-updater`
caret drifted in with F14 and sat there failing for a day, in a repo that
otherwise pins exact versions. A check nobody runs is a check that doesn't
exist. `pnpm deps:fix` resolves the usual case.

`bytes:check` is the newest, added 2026-09-09, the day the thing it catches
nearly shipped. A `DiffView.tsx` was written with a literal U+0000 in a template
literal where the author meant a separator. **Every other check passed** —
the formatter formats a NUL, `tsc` parses it, and 605 unit tests plus 273 smoke
tests
ran green against the file. What noticed was git, which calls any file with a
NUL in its first 8000 bytes binary: `git diff` reported
`Bin 10692 -> 19617 bytes` instead of a diff, and factorai's own viewer, asking
the same question of the same bytes, drew the binary card for one of its own
source files. A human saw the `bin` badge in the Changes list. Nothing else in
the list would have.

`scripts/check-text-bytes.mjs` walks `git ls-files` and rejects any control byte
outside tab, newline and carriage return. It is **stricter than git** — any
offset, not just the first 8000 bytes — because "git happened not to notice" is
not a property to depend on. Files that are legitimately bytes are named by
extension in `BINARY_EXTENSIONS`, and the list **fails closed**: a new kind of
binary asset turns the check red until someone names it, which is the right
direction for a check whose whole job is telling text from not-text.

`adr:check` was added 2026-12-27. Two branches that each take the next ADR
number do not conflict, because the file names differ, so `main` keeps both and
one citation then means two decisions. 0076 and 0082 each merged twice that
way, and nothing noticed. `scripts/check-adr-numbers.mjs` fails on a number
with more than one file and names the next free one. CI checks a pull request
as merged into `main`, so the second branch to arrive is the one that fails.
The two collisions already on `main` are listed in the script and stay: a
merged ADR is never renumbered.

`actions:check` was added 2026-12-28 (ADR-0119). Seven of the nine workflows
never run on a pull request, so a change to one was first executed after it
merged. actionlint reads all of them, with shellcheck over every `run:` block.
`mise install` provides both at the versions Quality downloads; "actionlint:
not found" means that has not been run. A red result names the file and line.
It reads and does not run: a well-formed workflow that does the wrong thing
still passes.

**Formatting is gated as of 2026-08-16, both sides**, and the two fixers are
`pnpm format` (oxfmt, whole repo) and `cargo fmt`. It is in the list for the
same reason `deps:check` is: the repo was *not* format-clean, in 32 JS/TS/CSS
files and 16 Rust ones, and nothing said so. Two consequences of that had
already cost time and are now gone:

- `pnpm format` used to run `biome format --write src` in each of three
  packages — Biome was the formatter until ADR-0054 replaced it with oxfmt —
  so `tests/`, `knip.js` and every root config file were never
  formatted at all — and running it rewrote all of `packages/ui`, burying
  whatever you were actually changing. It is now one root command over the
  whole tree, and the vendored shadcn files have been formatted into house
  style once so they stop being a landmine.
- Rust has a `rustfmt.toml` (`hard_tabs`, `max_width = 100`,
  `use_small_heuristics = "Max"`) written to match the code that was already
  there — see its own comment for why that third setting is the load-bearing
  one.

`oxfmt --check` lists every file it would rewrite and ends with the count.
Under Biome, which capped output at 20 diagnostics by default, a 32-file
backlog read as a 20-file one and `format:check` had to raise the cap.

`deps:unused` (knip) is in the list too, as of 2026-08-15. It had drifted to 76
findings — 68 of them false, from a config whose ignores had outlived their
reasons — which is how a gate becomes decoration. `knip.jsonc` now states the
why beside every ignore, and colocated tests are **entry points rather than
ignored**: with tests invisible, anything exported solely so a test can reach it
reads as dead, and following that advice deletes the export and breaks the test.

## Before a push

**`git push` runs four of these by itself** (ADR-0114): `format:check`,
`cargo fmt --check`, `lint` and `deps:unused`, from `.githooks/pre-push`, which
`pnpm install` wires up. They take about twelve seconds together. A refused push
names the command that failed and the fixer. The hook covers the first push of a
branch, which goes out ahead of the gate; the gate stays the whole list above.

## CI

**CI runs all of this except `e2e`** — `.github/workflows/quality.yml`, on every
PR and every push to `main`. It is the net under the local gate, not a
replacement for it. Since ADR-0070 its two jobs are **required checks**: a PR
cannot merge until both are green, and nothing reaches `main` any other way.
`pnpm e2e` is declared in the PR template because CI cannot vouch for it. Since
ADR-0064 it is also the release gate: an alpha
builds only from a commit Quality passed on `main` (`alpha.yml` runs on its
`workflow_run`), and `promote.yml` refuses an alpha whose commit has no green
Quality run. In place of e2e's incidental coverage it
builds the renderer (`vite:build`), which catches a bundler-visible break that
`tsc` doesn't. A check is added in two places, `scripts/gate.mjs` and
`quality.yml`, and `scripts/gate.test.mjs` fails while only one has it.

## The quality floor these checks enforce

We use **oxlint** (lint) + **oxfmt** (format) + `tsc --noEmit` + `cargo clippy`
as the gate — ADR-0054. We do **not** wire CodeScene, Codacy, or any
third-party quality service. `.oxlintrc.json` and `.oxfmtrc.json` are the
contract; keep it that way, and keep the reason beside every rule turned off in
them.

- TypeScript: `strict: true`, `noUnusedLocals`, `noUnusedParameters`,
  `noFallthroughCasesInSwitch`. Don't disable these.
- oxlint `typescript/no-explicit-any: error`, `no-unused-vars: error` (which
  covers unused imports), `prefer-const`, `prefer-template`, `eqeqeq`.
- Rust: `cargo clippy --all-targets -- -D warnings`. `#[allow(...)]` needs a
  comment explaining why.
- Formatting is not a matter of taste and not reviewed by hand: `oxfmt` owns
  every JS/TS/CSS file and `rustfmt` owns every Rust one, both checked here.

AGENTS.md § "Code style" lists the escape hatches that are banned outright.

## Where tests live

Next to the code: `src/lib/foo.test.ts` next to `src/lib/foo.ts` on the TS
side; `tests/foo_integration.rs` for cross-module Rust tests, `#[cfg(test)] mod
tests` for in-module unit tests.

## Useful commands

```bash
pnpm dev                  # tauri dev — full app
pnpm typecheck            # tsc --noEmit across the workspace
pnpm lint                 # oxlint, per package through turbo
pnpm format               # oxfmt . — the whole repo, safe to run
pnpm format:check         # the same, read-only. In the gate.
pnpm deps:check           # syncpack — workspace version drift
pnpm deps:unused          # knip — dead code / deps

# Inside apps/desktop:
pnpm vite:dev             # renderer only, no Tauri (mock the bridge)
pnpm tauri build          # production build (.app/.dmg/.AppImage)

# Inside apps/desktop/src-tauri:
cargo fmt                 # rustfmt.toml is written to match the existing style
cargo check
cargo clippy --all-targets -- -D warnings
cargo test
```
