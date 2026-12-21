---
id: pull-requests
title: Pull requests
---

import Shot from '@site/src/components/Shot';

# Pull requests

On a project whose remote is on GitHub or GitLab, the panel has a fourth tab after **Graph**, marked
with that forge's logo. It lists the pull requests (merge requests, on GitLab) whose head is the
branch of the checkout the panel shows. The open one comes first and is expanded. Closed and merged
ones follow, collapsed.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-tab@2x.png').default}
  alt="The PR tab on fix/duplicate-invoices: an open pull request expanded with its review state, five checks with one still running, the sessions in the checkout, and a closed pull request under it"
/>

A pull request shows its state, `base ← head`, the lines it adds and removes, when it last changed,
its review decision and its checks. Failed checks come first, then running ones. Click a check to
open its page, or **Open in browser** for the pull request itself. The sessions working in the same
checkout are listed under it, one click away.

The dot beside the tab's logo is the open pull request's checks: green passed, a hollow ring while running,
red failed. It is there whichever tab you are on.

## On GitLab

On a GitLab checkout the tab is **MR**, a merge request reads `!42`, and its checks are the jobs of
its latest pipeline. In place of a review decision it shows GitLab's merge status: ready to merge,
needs approval, has conflicts, pipeline must pass, and so on. A job allowed to fail is drawn as
skipped when it fails, so it does not turn the dot red.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-gitlab@2x.png').default}
  alt="The MR tab on fix/duplicate-invoices: merge request !42 expanded, its merge status saying it needs approval, and its pipeline's jobs with lint failed and unit still running"
/>

A fork with a remote named `upstream` on the same host asks that project for the merge requests,
and keeps the ones opened from the fork.

## Setting it up

factorai reads pull requests through each forge's own CLI, the [GitHub CLI](https://cli.github.com)
`gh` and the [GitLab CLI](https://gitlab.com/gitlab-org/cli) `glab`, and stores no token of its own.
**Settings › Integrations** shows whether each is installed and signed in. If one is not signed in,
**Open a terminal** types `gh auth login` or `glab auth login` into a terminal in the project for
you to run. GitHub Enterprise and self-managed GitLab hosts work once the CLI is signed in to them.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-integrations@2x.png').default}
  alt="Settings, Integrations: under Forge platforms, the GitHub and GitLab cards folded with gh and glab connected, the switch that shows pull requests on sessions, and the issue trackers under them"
/>

The tab asks `gh` or `glab` once when the panel opens, then once a minute while it is the tab in front and
the window has focus. Turn **Show pull requests on sessions** off in the same section to remove the
tab and stop every call.
