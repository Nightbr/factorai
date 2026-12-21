---
id: pull-requests
title: Pull requests
---

# Pull requests

On a project whose remote is on GitHub, the panel has a fourth tab after **Graph**, marked with
GitHub's logo. It lists the pull requests whose head is the branch of the checkout the panel shows.
The open one comes first and is expanded. Closed and merged ones follow, collapsed.

A pull request shows its state, `base ← head`, the lines it adds and removes, when it last changed,
its review decision and its checks. Failed checks come first, then running ones. Click a check to
open its page, or **Open in browser** for the pull request itself. The sessions working in the same
checkout are listed under it, one click away.

The dot beside the tab's logo is the open pull request's checks: green passed, amber running, red
failed. It is there whichever tab you are on.

## Setting it up

factorai reads pull requests through the [GitHub CLI](https://cli.github.com), `gh`, and stores no
token of its own. **Settings › Integrations** shows whether `gh` is installed and signed in. If it
is not signed in, **Open a terminal** types `gh auth login` into a terminal in the project for you
to run. GitHub Enterprise hosts work once `gh` is signed in to them.

The tab asks `gh` once when the panel opens, then once a minute while it is the tab in front and
the window has focus. Turn **Show pull requests on sessions** off in the same section to remove the
tab and stop every call.
