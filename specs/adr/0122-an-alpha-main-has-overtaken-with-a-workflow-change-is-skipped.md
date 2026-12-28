# ADR-0122 — An alpha main has overtaken with a workflow change is skipped

Adds one reason to skip to the alpha plan of
[ADR-0064](0064-alpha-builds-itself-and-stable-is-a-promoted-alpha.md), and
names a failure of the tag job both release paths share.

## Context

A release starts by tagging the commit it was verified on, with the job's own
token, so that the tag starts no workflow (ADR-0064). GitHub refuses that tag
in one situation nothing here named: when the commit's workflow files are not
the default branch's. It asks for `workflows: write`, which a job token cannot
be given, and answers `403 Resource not accessible by integration`.

For that, `main` has to change a workflow between the commit and its tag. The
window is short for an alpha, a few seconds after Quality passes, and as long
as you like for a promote, which tags an alpha built earlier.

Of the 83 tag jobs the two release workflows have run, 81 succeeded and 2
failed, and the two are exactly the two whose commit no longer had `main`'s
workflows:

| When | Run | Tagging | `main` had since changed |
|---|---|---|---|
| 2026-12-20 20:14 | promote, `v0.57.0` | `447d815` | `pages.yml`, 31 seconds before the run started |
| 2026-12-28 10:43 | alpha, `v0.59.0-alpha.21` | `d7bb6a4` | `alpha.yml` and `quality.yml`, 6 seconds after the run started |

Both ended red on the 403, which says neither what was refused nor why. The
first cost a second promote 18 minutes later. The second is read by the retry
of [ADR-0113](0113-an-alpha-no-runner-picked-up-is-retried.md) as a failure a
person has to look at, correctly, and there was nothing for a person to do:
the commit that changed the workflows got the next alpha, and carried the
first one's changes.

## Decision

**The alpha plan skips a commit whose workflows are no longer `main`'s.** It
fetches `main`, compares `.github/workflows` between the two with git, and
when they differ ends green with the workflows named. The comparison is made
with git in the workflow, not by `scripts/release/cli.mjs`: the workflow file
is `main`'s and the scripts are the commit's, which can be older than the
check.

**The tag job says what happened when GitHub refuses.** On a 403 it compares
the workflow files of the commit with the default branch's, by their blob
ids, and fails with the ones that differ and what to do: release a commit that
has the change. A 403 with no such difference is thrown as it was.

Nothing is tagged with another credential. The deploy key the promote holds
could make the tag, and it would start workflows, which is what ADR-0064
chose the job token to avoid.

## Consequences

- An alpha overtaken this way is a green skip, like the other reasons there
  is nothing to build. The later commit's Quality run starts the alpha that
  carries both.
- A window is left between the plan and the tag job, about fifteen seconds in
  the run above. A workflow change that lands in it still fails the tag job,
  now with its reason.
- A promote of an alpha older than the last workflow change fails at the tag
  job, before anything is built or published, and says to promote a later
  alpha. That is a limit of promoting, and it is GitHub's: the alternative is a
  tag that starts workflows.
- Neither workflow runs from a pull request. The plan was replayed against a
  scratch remote and the tag step against a fake GitHub; the first real proof
  is the next alpha.
