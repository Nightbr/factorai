---
id: github
title: GitHub
---

import Shot from '@site/src/components/Shot';

# GitHub

GitHub gives a project two tabs in the panel: its [pull requests](./pull-requests.md) and its
[issues](./issues.md). factorai reads both through the [GitHub CLI](https://cli.github.com), `gh`. It
stores no token: signing in is `gh`'s own, and so is the token.

## Configuration

1. Install `gh` from [cli.github.com](https://cli.github.com).
2. Open **Settings › Integrations**. The **GitHub** card opens by itself while something is missing.
3. Press **Open a terminal**. It types `gh auth login` into a terminal in the project. Press Enter
   there to run it, and follow its questions. With no project open, run the command in any terminal.
4. Come back to **Settings › Integrations**. The badge says **Connected**. Unfold the card to see each
   account and its host.

<Shot
  src={require('../../../../assets/images/guide/github-setup@2x.png').default}
  alt="Settings, Integrations: the GitHub card open with the badge Not signed in, the path of gh, and the command gh auth login beside the button Open a terminal"
/>

| Badge | What it means | What to do |
|---|---|---|
| **Connected** | `gh` is signed in to at least one host | Nothing, unless a host has a red cross. That one did not answer, or its login no longer works: check your VPN, then run `gh auth login --hostname <host>` |
| **Not signed in** | `gh` is there, and no login works | **Open a terminal**, then **Check again** |
| **Unreachable** | `gh` could not reach its host | Check your connection or VPN, then **Check again** |
| **Not detected** | No `gh` was found | Install it, then **Check again** |

### If `gh` is not detected

factorai looks on your `PATH`, in a login shell, then in the usual install folders. If yours is
somewhere else, put its full path in **Override path** and save. That path is then the only one used.
Clear the field to go back to detecting it.

On Windows, factorai looks for `gh.exe`, and does not use a login shell. In a WSL workspace, install
`gh` in the distribution.

### GitHub Enterprise

Sign in to your host with `gh auth login --hostname github.example.com`, then open
**Settings › Integrations** once, so that factorai learns the host. If the
**PR** tab does not show, close the panel and open it again a minute later.

### Several remotes

In a checkout with several remotes, `gh` decides which repository it is about. To choose it
yourself, run this in the checkout:

```bash
gh repo set-default
```

Both tabs follow it. When `gh` cannot decide, the **PR** tab asks you to run this command.

## Forge platform

The tab is **PR**. A pull request reads `#214`, and shows GitHub's review decision: approved, changes
requested or review required. Its checks are its check runs, such as GitHub Actions jobs, and its
commit statuses. Skipped and cancelled ones come last and do not turn the dot red.

<Shot
  src={require('../../../../assets/images/guide/github-pull-requests@2x.png').default}
  alt="The PR tab on a GitHub checkout: pull request #214 expanded, with changes requested, the integration check failed and the others passed"
/>

What the tab lists and how often it refreshes are on [Pull requests](./pull-requests.md).

### Which repository is asked

The one `gh` picks for the checkout, which is what `gh pr list` shows there. In a fork with an
`upstream` remote, that is normally the upstream, and you see the pull requests you opened from your
fork.

## Issue tracker

Choose **GitHub** or **By remote** as the [issue tracker](./issues.md#choosing-a-tracker). There is
nothing more to connect.

<Shot
  src={require('../../../../assets/images/guide/github-issues@2x.png').default}
  alt="The Issues tab for a project on GitHub: a linked issue reads as its number, with its labels where Linear has a priority"
/>

- **Whose issues.** Those of the repository `gh repo set-default` chose, else of the `upstream`
  remote, else of `origin`.
- **The search field**, when empty, lists the repository's open issues, yours first. The URL of an
  issue in another repository on the same host works too.
- **Branches.** `feat/93-double-invoices`, `93-double-invoices`, `fix/93`, `issue-93` and `gh-93` link
  `#93`. The number has to open a part of the name, and to be an issue and not a pull request. Dates
  and anything under `release/` do not count.
- **Prompts.** An issue's URL links it when it is of the project's own repository.
- **A card** shows the issue as open, closed, not planned or duplicate, with its labels and assignee.
  An issue of another repository reads `owner/name#93`.

Linking, unlinking and **Add to prompt** are on [Issues](./issues.md#linking-an-issue).
