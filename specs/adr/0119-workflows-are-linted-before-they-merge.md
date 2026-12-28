# ADR-0119 — Workflows are linted before they merge

Adds a check to the required JS job of
[ADR-0070](0070-the-roadmap-is-github-issues-and-every-change-is-a-pr.md).
Pins its two tools the way [ADR-0078](0078-the-rust-toolchain-is-pinned.md)
pinned the Rust toolchain, and for the same reason.

## Context

The repository has nine workflows. A pull request runs two of them: Quality,
and the headless-backend workflow Quality calls. The other seven start from
`main` or from a tag, on events a pull request does not raise:

| Workflow | Starts on |
|---|---|
| `alpha.yml`, `alpha-retry.yml` | `workflow_run` |
| `triage.yml` | `issues` |
| `promote.yml` | `workflow_dispatch` |
| `release.yml` | called by `alpha.yml` and `promote.yml` |
| `pages.yml` | push to `main` |
| `release-guard.yml` | push of a version tag |

A change to any of the seven is first executed after it has merged, and the
ones that publish (`alpha.yml`, `release.yml`, `promote.yml`) are executed for
the first time by a release.

Nothing read them before that. actionlint, run over the workflows as they
stood at each of the 37 commits that changed one, reports three distinct
findings, all from shellcheck, and one of them is on `main` today: the alpha
plan asks `git tag --points-at "$SHA" | grep -q` under `pipefail`, where a
`grep` that leaves at its first match can fail the pipe and send an already
tagged commit on to be built again. It has sat there for 16 of those commits.

## Decision

`pnpm actions:check` runs actionlint over `.github/workflows`, and Quality runs
it in the JS job, after the ADR numbers and before lint.

actionlint runs shellcheck over every `run:` block, so there are two tools and
both are pinned: `actionlint` 1.7.12 and `shellcheck` 0.12.0, in `.mise.toml`
for a laptop and in `quality.yml` for the runner. The runner downloads both
from their release pages and checks each archive against the SHA-256 its
release publishes before unpacking it. A script test fails when the two files
name different versions.

The runner image ships a shellcheck of its own, and it is not used. It changes
when the image does, and the finding above is one no version before 0.12.0
makes: 0.9.0, 0.10.0 and 0.11.0 pass the same file.

The alpha plan now asks git for the alpha tags on the commit, with no pipe.

## Consequences

- A workflow that cannot parse, an expression that names a context or an
  output that does not exist, a `needs` that names no job, and a shell mistake
  shellcheck knows are red on the pull request, in the job that is already
  required.
- It reads the files. It does not run them: a workflow that is well formed and
  wrong still merges, and the seven above still execute for the first time on
  `main`. Nor does it know the fields of an event payload:
  `github.event.workflow_run.sha`, which does not exist, passes.
- The job downloads two binaries from GitHub releases, 3.8 MB together. A
  release that is withdrawn, or an archive that changes, fails the job at the
  checksum and merges nothing.
- A version is changed in two places, and the test names the other when one is
  forgotten. A new version brings a new checksum, taken from the release page.
- Someone without mise installs the two tools by hand, or reads the finding on
  the pull request.
