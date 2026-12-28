# ADR-0117 — A pull request builds the installer only when it can change it

Narrows the Windows installer test that
[ADR-0098](0098-native-windows-and-wsl-hosts.md) added to Quality. Changes
nothing about the release gate of
[ADR-0064](0064-alpha-builds-itself-and-stable-is-a-promoted-alpha.md).

## Context

Quality builds the NSIS installer on a Windows runner, installs it and opens
the installed app. It is the one job that proves the package starts, and it is
also the slowest by a wide margin. Over the 66 pull request runs of it that
succeeded between 2026-12-22 and 2026-12-27:

| Job | Median | 90th percentile |
|---|---|---|
| Windows installer | 9.5 min | 14.1 min |
| Windows clippy and native tests | 3.3 min | 4.0 min |
| Rust | 2.7 min | 3.4 min |
| Headless backend | 2.4 min | 2.8 min |
| JS | 1.2 min | 1.5 min |

A pull request whose every check passed waited a median of 12.0 minutes for the
last one. Without the installer job it would have waited 3.4.

Some pull requests cannot change the installer at all: a spec, a guide page, a
skill, an end-to-end test. 14 of the 101 pull requests merged that week were of
that kind. They waited for the job like any other.

## Decision

**On a pull request, the installer job runs only when the pull request touches
something the installer could be built from. On a push to `main` it always
runs.**

- **The list is of what stays out, not of what goes in.**
  `scripts/installer-inputs.mjs` names the folders and files that
  `pnpm tauri build` never reads: `specs/`, `.claude/`, `.githooks/`,
  `apps/docs/`, `assets/`, `tests/`, the prose at the root, the pull request
  and issue templates, and the two Playwright configs. Every other path counts
  as an input. A new folder is built and tested until someone adds it to the
  list.
- **A workflow or a script is an input.** `quality.yml` is the job itself, and
  `scripts/` holds the build metadata writer and the installer test.
- **Not knowing means running.** An empty list of files, a list long enough to
  have been cut short, or a job that could not read the list all run the
  installer.
- **`main` is not filtered.** An alpha builds from a commit Quality passed on
  `main`, and that run exercises the installer every time. What a pull request
  skipped is still tested before anything ships.

The other four jobs run on every pull request as before, and the two required
checks are unchanged.

## Consequences

- A pull request that stays outside the installer has its last check done in
  about three and a half minutes, down from twelve.
- The saving in runner time is small. The 14 pull requests above ran the job 6
  times, for 44 minutes on Windows. The gain is the wait, not the bill.
- A file wrongly put on the list lets a break reach `main`, where the push run
  catches it and the alpha does not build. Removing a path from the list is the
  fix, and it is a one-line change.
- `tests/` is on the list although Rust tests read fixtures from it. Those
  tests run in the Rust and Windows jobs, which are not filtered. The installer
  build compiles no test code.
- The job shows as skipped, not passed, on such a pull request. It was never a
  required check, so nothing waits on it.
