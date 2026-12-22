---
id: gitlab
title: GitLab
---

import Shot from '@site/src/components/Shot';

# GitLab

GitLab gives a project two tabs in the panel: its merge requests, in the place of
[pull requests](./pull-requests.md), and its [issues](./issues.md). factorai reads both through the
[GitLab CLI](https://gitlab.com/gitlab-org/cli), `glab`. It stores no token: signing in is `glab`'s
own, and so is the token.

## Configuration

1. Install `glab` from [its install guide](https://gitlab.com/gitlab-org/cli#installation).
2. Open **Settings › Integrations**. The **GitLab** card opens by itself while something is missing.
3. Press **Open a terminal**. It types `glab auth login` into a terminal in the project. Press Enter
   there to run it, and follow its questions. With no project open, run the command in any terminal.
4. Come back to **Settings › Integrations**. The badge says **Connected**. Unfold the card to see each
   account and its host.

<Shot
  src={require('../../../../assets/images/guide/gitlab-setup@2x.png').default}
  alt="Settings, Integrations: the GitLab card open with the badge Not signed in, the path of glab, and the command glab auth login beside the button Open a terminal"
/>

| Badge | What it means | What to do |
|---|---|---|
| **Connected** | `glab` is signed in to at least one host | Nothing, unless a host has a red cross. That one did not answer, or its login no longer works: check your VPN, then run `glab auth login --hostname <host>` |
| **Not signed in** | `glab` is there, and no login works | **Open a terminal**, then **Check again** |
| **Unreachable** | `glab` could not reach its host | Check your connection or VPN, then **Check again** |
| **Not detected** | No `glab` was found | Install it, then **Check again** |

### If `glab` is not detected

factorai looks on your `PATH`, in a login shell, then in the usual install folders. If yours is
somewhere else, put its full path in **Override path** and save. That path is then the only one used.
Clear the field to go back to detecting it.

On Windows, factorai looks for `glab.exe`, and does not use a login shell. In a WSL workspace,
install `glab` in the distribution.

### Self-managed GitLab

Sign in to your host with `glab auth login --hostname gitlab.example.com`, then open
**Settings › Integrations** once, so that factorai learns the host. If the
**MR** tab does not show, close the panel and open it again a minute later.

If the instance has a separate host name for SSH, give the project an HTTPS remote: factorai
recognises a host by the name `glab` is signed in to.

## Forge platform

The tab is **MR**, and a merge request reads `!42`. Two things differ from GitHub:

- **Checks are the jobs of its latest pipeline.** A retried job counts once. A job allowed to fail is
  drawn as skipped when it fails, so it does not turn the dot red. Manual and cancelled jobs are
  drawn as skipped too.
- **The merge status takes the place of a review decision**: ready to merge, needs approval, changes
  requested, has conflicts, needs a rebase, pipeline running, pipeline must pass, unresolved threads,
  still being checked, or blocked by another rule. Only an open merge request has one.

<Shot
  src={require('../../../../assets/images/guide/gitlab-merge-requests@2x.png').default}
  alt="The MR tab on fix/duplicate-invoices: merge request !42 expanded, its merge status saying it needs approval, and its pipeline's jobs with lint failed and unit still running"
/>

What the tab lists and how often it refreshes are on [Pull requests](./pull-requests.md).

### Which project is asked

The project of the remote named `upstream` when it is on the same host as the one you push to. If
there is none and you push to another project than `origin`'s, it is `origin`'s. Otherwise it is the
project you push to. In a fork, you see the merge requests you opened from it.

## Issue tracker

Choose **GitLab** or **By remote** as the [issue tracker](./issues.md#choosing-a-tracker). There is
nothing more to connect.

<Shot
  src={require('../../../../assets/images/guide/gitlab-issues@2x.png').default}
  alt="The Issues tab for a project on GitLab: issue #142 expanded with its labels, its assignee and the start of its description, and a closed issue under it"
/>

- **Whose issues.** Those of the `upstream` remote's project, else of `origin`'s.
- **The search field**, when empty, lists the project's open issues, yours first. The URL of an issue
  in another project on the same host works too.
- **Branches.** `feat/93-double-invoices`, `93-double-invoices`, `fix/93` and `issue-93` link `#93`.
  The number has to open a part of the name. Dates and anything under `release/` do not count.
- **Prompts.** An issue's URL links it when it is of the project's own repository.
- **A card** shows the issue as open or closed, with its labels and assignee. An issue of another
  project reads `group/name#93`.

If the project was renamed or moved on GitLab, update the remote's URL. GitLab does not follow the old
path here, and the tab says that `glab` can see no such project.

Linking, unlinking and **Add to prompt** are on [Issues](./issues.md#linking-an-issue).
