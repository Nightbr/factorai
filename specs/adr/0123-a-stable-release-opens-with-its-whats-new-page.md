# ADR-0123 — A stable release opens with its What's new page

Amends [ADR-0064](0064-alpha-builds-itself-and-stable-is-a-promoted-alpha.md):
the headline of a stable's notes is no longer typed into the promote form, and
the promote deploys the site. The rest of the promote is unchanged.

## Context

0.58 was the first release with a What's new page: the highlights in words and
pictures, above the generated list of every change. It was written after the
promote, and two things went wrong because of the order:

- **The GitHub release never linked to it.** Its notes were built before the
  page existed. The link was added to `CHANGELOG.md` by hand, in the page's own
  pull request.
- **The headline was written twice**, once in the promote form and once on the
  page, in different words.

A third problem had been there since the changelog became a page of the site.
The promote's bump commit writes `CHANGELOG.md` and is marked `[skip ci]`, so
that it starts no Quality run and no alpha (ADR-0064, consequence 4). GitHub
reads that mark for every workflow, `pages.yml` included. After 0.58 shipped
at 12:37 on 2026-12-22 the site's changelog ended at 0.57 until an unrelated
push deployed it at 13:05.

The address of a page is known before the release is: `docs/releases/v0-59` is
0.59's. Nothing has to ship first for the notes to link to it.

## Decision

**The page comes first, and the promote reads it.** `promote.yml` finds
`apps/docs/docs/releases/vX-Y.mdx` on `main`, for the version it promotes. The
notes open with the page's `description`, then a link to the page, then the
generated features and fixes. The `headline` input stays, and replaces the
description when given. The link is there either way.

**No page, no promote.** The plan fails before anything is tagged when the file
is missing, when it has no `description`, or when its address does not answer:
the page being on `main` does not prove that its deployment succeeded.

**The page is read from `main`, not from the alpha's commit.** It is written
about an alpha that exists, so that commit cannot hold it.

**The promote starts `pages.yml` itself** after the bump is pushed, with a
`workflow_dispatch`, the one event `GITHUB_TOKEN` may start a run with. Only
the job that does it gets `actions: write`.

## Consequences

- The site announces a version for the length of a promote before it can be
  downloaded: about fifteen minutes, if the promote follows the page.
- The page's `description` is read by people three times over: on the GitHub
  release, in the changelog and in a search result. It is written as a
  sentence for them.
- One page serves a minor. Patch versions are unused (ADR-0064, consequence 2).
  The first one would link to its minor's page.
- A promote cannot be used to ship in a hurry without writing the page. A page
  of one paragraph is enough, and that is less than the headline used to be.
- Rejected: dropping `[skip ci]` from the bump. It would deploy the site, and
  run Quality and an alpha build for a commit that only moves version numbers.
- The `release` skill has the order of the work around the promote.
