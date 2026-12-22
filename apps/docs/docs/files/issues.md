---
id: issues
title: Issues
---

import Shot from '@site/src/components/Shot';

# Issues

The **Issues** tab of the panel lists the issues linked to the session in front, or to any session of
the project when no session is in front. They come from [Linear](https://linear.app), GitHub or
GitLab, whichever the project uses.

<Shot
  src={require('../../../../assets/images/guide/issues-tab@2x.png').default}
  alt="The Issues tab: the field to search for an issue, then two linked issues. BIL-142 is open, with its state, priority, assignee, the start of its description and why it is linked"
/>

factorai only reads. Nothing in the app creates, edits or closes an issue.

## Choosing a tracker

Open **Settings › Integrations** and pick the **Default issue tracker**. Until you pick one, it is
Linear once Linear is connected.

- **Linear** gives every project the tab.
- **GitHub** or **GitLab** gives it to the projects hosted there.
- **By remote (GitHub or GitLab)** gives it to the projects hosted on either, each with its own
  issues.
- **None** gives it to no project.

On GitHub and GitLab, the issues are those of the project's repository. In a fork with an `upstream`
remote, they are the upstream's.

A project can have its own: open its menu and choose under **Issue tracker**.

## Connecting Linear

Open **Settings › Integrations**, paste a personal API key in the **Linear** card and press
**Connect**. A key with read access is enough. The native Windows app uses Windows
Credential Manager. macOS uses the login keychain. Linux, including each WSL distribution, uses
its own keychain. If Linux has none, factorai says so and keeps the key in a file only your user
can read. Connect separately in each host where you use Linear.

<Shot
  src={require('../../../../assets/images/guide/issues-connect@2x.png').default}
  alt="Settings, Integrations: under Connections, the Linear card connected to a workspace, and under On sessions the default issue tracker"
/>

One workspace is connected at a time. **Disconnect** deletes the key.

## Using GitHub or GitLab

Issues are read through the [GitHub CLI](https://cli.github.com) or the
[GitLab CLI](https://gitlab.com/gitlab-org/cli), the same way as
[pull requests and merge requests](./pull-requests.md). Install `gh` or `glab` and sign in with
`gh auth login` or `glab auth login`. There is nothing else to connect, and factorai stores no token.
GitHub Enterprise and self-managed GitLab work once the CLI is signed in to them. If a
self-managed GitLab has a separate host name for SSH, give the project an HTTPS remote.

<Shot
  src={require('../../../../assets/images/guide/issues-github@2x.png').default}
  alt="The Issues tab for a project on GitHub: a linked issue reads as its number, with its labels where Linear has a priority"
/>

## Linking an issue

An issue is linked to a session, so the search field is there when a session is in front.

- **Search.** Type a few words in the field at the top of the tab, a Linear key or an issue's number,
  or paste its URL. An empty field lists open issues: on Linear those assigned to you, on GitHub and
  GitLab the repository's, yours first.
- **From the branch.** On Linear, a branch named `ada/bil-142-double-invoices` links `BIL-142`. On
  GitHub and GitLab, `feat/93-double-invoices`, `fix/93` or `issue-93` links `#93`: the number has to open a part
  of the name, and to be an issue and not a pull request.
- **From your prompt.** An issue's URL in something you typed links it. On GitHub and GitLab, only
  when it is an issue of the project's own repository.
- **By the agent.** An agent can link the issue it works on to its own session over MCP. It cannot
  unlink one. Only sessions started once the project had a tracker have the tool.

Each card says which of these linked it. **Unlink** removes the link from the session, and only you
can put it back: neither the branch, a prompt nor the agent links that issue to that session again.

**Add to prompt** types the issue's key, title and URL into the session, and does not send it.

## When the tracker is asked

The linked issues are refreshed when you open the tab, then once a minute while the tab is in front
and the window has focus. The refresh button asks at once. The tracker is also asked when you search
and when an agent links an issue, and Linear when you connect or open **Settings › Integrations**.
factorai never asks it at launch.

When it cannot be reached, the issues stay as they were last read, and the tab says so.
