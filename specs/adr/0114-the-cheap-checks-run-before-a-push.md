# ADR-0114 — The cheap checks run before a push

Adds to [ADR-0070](0070-the-roadmap-is-github-issues-and-every-change-is-a-pr.md),
which made Quality the gate on a pull request. Changes nothing about what
Quality runs.

## Context

A pull request is opened early, as a draft, so the branch is visible. That puts
the first push ahead of the local gate, which takes minutes: the end-to-end
suite alone is longer than everything else together. Until now nothing ran
between `git push` and Quality. The repository had no git hook of any kind.

In the week of 2026-12-20, 33 Quality jobs failed on pull requests, across 30
runs and 19 branches. 19 of the 33 failed on one of four steps:

| Step | Failed jobs |
|---|---|
| `pnpm deps:unused` | 12 |
| `cargo fmt --check` | 3 |
| `pnpm format:check` | 2 |
| `pnpm lint` | 2 |

None of the four needs a build, and all four give the same answer on a laptop
as on a runner. Each failure cost a wait for the job, a commit that fixes one
line, and a second run of every Quality job, the Windows installer included.

## Decision

**`.githooks/pre-push` runs those four checks, and `pnpm install` points git at
it.** The root `prepare` script runs `scripts/install-git-hooks.mjs`, which sets
`core.hooksPath` to `.githooks`.

- **Before a push, not before a commit.** Commits here are one Red to Green step
  each, and a step may leave an export unused until the next one. The push is
  where CI starts, so the push is where the answer is wanted.
- **Only what takes seconds.** Measured on a busy machine: `format:check` 1.3 s,
  `cargo fmt --check` 1.4 s, `lint` 1.0 s, `deps:unused` 8.2 s. Types, tests,
  the end-to-end suite and clippy stay in the gate a task passes before it is
  called done.
- **Cheapest first.** A formatting mistake is reported in about a second.
- **A push that sends no commits runs nothing.** Deleting a branch is not held
  up.
- **A checkout with no `node_modules` is refused**, with the command that fixes
  it. The checks cannot run there, and a hook that passes without checking is
  worse than none.

`--no-verify` stays banned.

## Consequences

- A push takes about twelve seconds longer: 11.1 to 16.1 s measured, with the
  machine also running two end-to-end suites.
- The four checks named above stop on the machine that can fix them. That was 19
  of the 33 failed jobs of the week measured.
- **The hook checks the working tree, not the commits being pushed.** A fix that
  is on disk but not committed lets a bad commit through, and Quality still
  catches it. Checking the pushed commit would mean a second checkout and a
  second install on every push.
- `core.hooksPath` belongs to the clone, and every worktree of it shares the
  setting. A worktree on a branch older than this ADR has no `.githooks` folder
  and runs no hook. A hook someone keeps in `.git/hooks` stops running, and
  moves to `.githooks` if it should apply to everyone.
- CI runs `prepare` too. No workflow both installs and pushes, so the hook does
  not run there.
- A fifth check joins the hook only if it also takes seconds and needs no
  build. Anything slower belongs to the gate.
