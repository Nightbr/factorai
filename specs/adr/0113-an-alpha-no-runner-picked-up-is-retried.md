# ADR-0113 — An alpha no runner picked up is retried by itself

Amends [ADR-0064](0064-alpha-builds-itself-and-stable-is-a-promoted-alpha.md),
which made an alpha build itself and left a failed build to a person. Keeps
[ADR-0014](0014-alpha-releases-publish-themselves.md)'s rule that a release
missing a platform stays a draft.

## Context

An alpha is three hosted builds, and it publishes only when all three upload.
GitHub does not always have a macOS arm64 runner to give. When none picks the
job up for 15 minutes, GitHub cancels it with "The job was not acquired by
Runner of type hosted even after multiple attempts". The job has no runner and
no steps. Nothing about the commit was tried.

In the week of 2026-12-20 to 2026-12-27 that happened to 21 of 65 alpha builds,
every time on the macOS job. One was re-run by hand and the other 20 stayed
failed. Four more builds failed for real reasons (an expired notarization
agreement three times, a link error once). So five failures in six said nothing
about the code.

Each starved build had already tagged its commit and uploaded the Linux and
Windows installers into a draft. The draft stays a draft, which is right, and
nobody is told. 15 of the 21 were still the newest alpha when they failed, so
`main` had no alpha until the next merge: between 12 minutes and 48 hours
later, and on 2026-12-27 the two newest commits had none at all. 21 drafts had
piled up.

The alpha re-run by hand, v0.58.0-alpha.41, was starved twice and built on the
third attempt. It was later promoted to 0.58.0.

## Decision

`alpha-retry.yml` runs when an Alpha run ends in failure, and re-runs its failed
jobs when all of these hold:

- No job failed. A job that ran and failed is a person's to read.
- A job was cancelled with no runner and no steps.
- The run has been attempted fewer than three times.
- Its tag is the newest alpha tag, and no other Alpha run is under way.

The rule is `alphaRetry` in `scripts/release/lib.mjs`, tested beside the other
release rules. The workflow gathers its inputs and prints the reason, retried
or not.

Only the failed jobs run again. `release.yml` already supports that: the draft
is found by tag, each platform uploads into it by id, and `publish` re-counts
the assets and re-reads `latest.json` before the release goes live.

## Consequences

1. **A starved alpha publishes without a person**, 15 to 30 minutes late. A
   retry costs one macOS build; the Linux and Windows installers are kept.
2. **An older alpha is never published after a newer one.** Once a newer alpha
   is tagged or running, the starved one stays a draft, as it does today. The
   alpha channel only moves forward.
3. **Three attempts, then red.** A run starved three times stays failed, and a
   person re-runs it or lets the next merge build. Real failures are never
   retried, so a red Alpha run now means something a person has to read.
4. **`workflow_run` runs from `main`**, so this could not be exercised from its
   own pull request. The rule was replayed over that week's 25 failed first
   attempts instead: it re-runs the 15 starved builds that were still the
   newest alpha, and leaves the 6 superseded ones and the 4 real failures
   alone.
5. **Drafts of superseded alphas still pile up.** Pruning them is promote's
   job (ADR-0064, consequence 3) and is not changed here.
