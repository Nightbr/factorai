---
id: pull-requests
title: Pull requests
---

import Shot from '@site/src/components/Shot';

# Pull requests

On a project whose remote is on [GitHub](./github.md) or [GitLab](./gitlab.md), the panel has one
more tab, the last one, marked with that forge's logo. It lists the pull requests (merge requests,
on GitLab) whose head is the branch of the checkout the panel shows, and the ones
[linked to the session](#linked-to-a-session) in front. The open ones come first, and the first one is
expanded. Closed and merged ones follow, collapsed.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-tab@2x.png').default}
  alt="The PR tab on fix/duplicate-invoices: an open pull request expanded with its review state, five checks with one still running, the sessions in the checkout, and a closed pull request under it"
/>

A pull request shows its state, `base ← head`, the lines it adds and removes, when it last changed,
its review decision (its merge status, on GitLab) and its checks. Failed checks come first, then
running ones. Click a check to open its page, or **Open in browser** for the pull request itself. Under
it are the sessions it is linked to, one click away, or when there are none, the sessions working in
the same checkout.

The dot beside the tab's logo is the first pull request in the list, whichever tab you are on. While it is
open, the dot is its checks: green passed (or there are none), a hollow ring while running, red failed. Once
it is **merged the dot turns purple**, and the session that made it can usually be closed. Grey means closed
without merging, and no dot means there is no pull request to describe. Hover the tab to read it in words.

A collapsed pull request that is still open has a dot for its own checks beside its title.

Pull requests that sit on each other are drawn as [one stack](#stacks).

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

## Stacks

When the base of one pull request is the branch of another, the two are a **stack**, and the tab draws
them as one card. The top of the stack comes first, so each pull request sits on the one below it, and
the branch they all merge into is at the end of the header.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-stack@2x.png').default}
  alt="The PR tab with a stack of three pull requests on main: #217, a draft with a failed check, #214, expanded and marked as linked, and #212 at the bottom"
/>

The pull request of the checkout's branch is expanded. Click any other to expand it too. Fold the stack
and its header has one dot per pull request, in the same order.

**On GitHub the whole stack is shown**, when GitHub itself has the pull requests as a stack, even if your
session opened only one of them. The ones linked to the session then have a link mark, and the header
counts them. To link another, expand it and click the link icon beside **Not linked to this session**.

On GitLab, and for pull requests that GitHub does not have as a stack, factorai compares the branches of
the open ones already in the tab. If one is missing, the header shows the branch that the stack sits on.

The dot on the tab is the worst of your session's own pull requests in the stack: red if a check failed
on one of them, whatever the others say.

## Linked to a session

A session can open a pull request from another branch, in another repository, or in a worktree that is
gone. It is linked to the session, and stays in its tab wherever the session works next.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-linked@2x.png').default}
  alt="The PR tab with two pull requests: ada/docs-site#31, open and expanded, with its checks, the two sessions it is linked to and the line Linked from the transcript, and #214 collapsed under it"
/>

- **When the session creates it.** The URL that `gh pr create` or `glab mr create` prints links the
  pull request, in Claude Code and Codex. Claude Code also notes the ones it worked on, and those are
  linked too. One that a session only read or mentioned is not.
- **By hand.** While the tab has no pull request to show, a field at its top takes a URL. Press Enter
  to link it.
- **In a stack.** Click the link icon on a pull request of the [stack](#stacks) that is not linked yet.
- **By the agent.** Ask it to link a pull request, a second one for example. It can link one to its own
  session over MCP, and cannot unlink one.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-field@2x.png').default}
  alt="The PR tab on a branch with no pull request: a field that says Paste a pull request URL to link it"
/>

Each card says which of these linked it. **Unlink** removes the link from the session, and only you can
put it back: press **Undo** at the top of the tab before you leave the session, or paste the URL
again.

A session with a linked pull request has the tab on any project, on GitHub or GitLab or not. A pull
request of another repository shows that repository's name, as in `ada/docs-site#31`.

A pull request is read with `gh` or `glab`, so the CLI must be signed in to its host. If it is not, or
if the forge does not answer, the card says why.

## When the forge is asked

The tab asks once when the panel opens, then once a minute while the window has focus. On another tab
of the panel, it stops asking once the pull request is merged or closed. It also asks when the branch
changes, when a pull request is linked and when you press the refresh button. Nothing is asked while
the panel is closed.

To remove the tab and stop every call for pull requests, turn **Show pull requests on sessions** off
in **Settings › Integrations** and save.

<Shot
  src={require('../../../../assets/images/guide/pull-requests-integrations@2x.png').default}
  alt="Settings, Integrations: under Connections, the GitHub, GitLab and Linear cards folded, and under On sessions the switch that shows pull requests"
/>
