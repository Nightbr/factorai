---
id: pull-requests
title: Pull requests
---

import Shot from '@site/src/components/Shot';

# Pull requests

On a project whose remote is on [GitHub](./github.md) or [GitLab](./gitlab.md), the panel has one
more tab, the last one, marked with that forge's logo. It lists the pull requests (merge requests,
on GitLab) whose head is the branch of the checkout the panel shows. The open one comes first and is
expanded. Closed and merged ones follow, collapsed.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-tab@2x.png').default}
  alt="The PR tab on fix/duplicate-invoices: an open pull request expanded with its review state, five checks with one still running, the sessions in the checkout, and a closed pull request under it"
/>

A pull request shows its state, `base ← head`, the lines it adds and removes, when it last changed,
its review decision (its merge status, on GitLab) and its checks. Failed checks come first, then
running ones. Click a check to open its page, or **Open in browser** for the pull request itself. The
sessions working in the same checkout are listed under it, one click away.

The dot beside the tab's logo is the first pull request in the list, whichever tab you are on. While it is
open, the dot is its checks: green passed (or there are none), a hollow ring while running, red failed. Once
it is **merged the dot turns purple**, and the session that made it can usually be closed. Grey means closed
without merging, and no dot means the branch has no pull request. Hover the tab to read it in words.

A collapsed pull request that is still open has a dot for its own checks beside its title.

factorai only reads. Your agent opens a pull request with `gh` or `glab`, and you merge it on the
forge.

## Which ones are listed

The checkout is the one the panel shows: the session's own [worktree](../advanced/worktrees.md) when
it has one, otherwise the project's folder. Every pull request from its branch is listed, whatever
its state, up to 50.

Only those pushed from the same repository as your branch count. In a fork, you see the ones you
opened and not somebody else's from a branch with the same name. Which repository is asked is on the
page of each forge: [GitHub](./github.md#which-repository-is-asked),
[GitLab](./gitlab.md#which-project-is-asked).

## When the forge is asked

The tab asks once when the panel opens, then once a minute while the window has focus. On another tab
of the panel, it stops asking once the pull request is merged or closed. It also asks when the branch
changes and when you press the refresh button. Nothing is asked while the panel is closed.

To remove the tab and stop every call for pull requests, turn **Show pull requests on sessions** off
in **Settings › Integrations** and save.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-integrations@2x.png').default}
  alt="Settings, Integrations: under Connections, the GitHub, GitLab and Linear cards folded, and under On sessions the switch that shows pull requests"
/>
