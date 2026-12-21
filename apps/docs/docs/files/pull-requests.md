---
id: pull-requests
title: Pull requests
---

import Shot from '@site/src/components/Shot';

# Pull requests

On a project whose remote is on GitHub, the panel has a fourth tab after **Graph**, marked with
GitHub's logo. It lists the pull requests whose head is the branch of the checkout the panel shows.
The open one comes first and is expanded. Closed and merged ones follow, collapsed.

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

## Setting it up

factorai reads pull requests through the [GitHub CLI](https://cli.github.com), `gh`, and stores no
token of its own. **Settings › Integrations** shows whether `gh` is installed and signed in. If it
is not signed in, **Open a terminal** types `gh auth login` into a terminal in the project for you
to run. GitHub Enterprise hosts work once `gh` is signed in to them.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-integrations@2x.png').default}
  alt="Settings, Integrations: under Forge platforms, the GitHub card folded with gh connected, a GitLab card marked for later, and the switch that shows pull requests on sessions"
/>

The tab asks `gh` once when the panel opens, then once a minute while it is the tab in front and
the window has focus. Turn **Show pull requests on sessions** off in the same section to remove the
tab and stop every call.
