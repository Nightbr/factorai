---
id: issues
title: Issues
---

import Shot from '@site/src/components/Shot';

# Issues

The **Issues** tab of the panel lists the issues linked to the session in front, or to any session of
the project when no session is in front. They come from [Linear](./linear.md),
[GitHub](./github.md) or [GitLab](./gitlab.md), whichever the project uses.

<Shot
  src={require('../../../../assets/images/guide/issues-tab@2x.png').default}
  alt="The Issues tab: the field to search for an issue, then two linked issues. BIL-142 is open, with its state, priority, assignee, the start of its description and why it is linked"
/>

factorai only reads. Nothing in the app creates, edits or closes an issue.

## Choosing a tracker

Open **Settings › Integrations**, pick the **Default issue tracker** and save. Until you pick one,
it is Linear once Linear is connected.

- **Linear** gives every project the tab.
- **GitHub** or **GitLab** gives it to the projects hosted there.
- **By remote (GitHub or GitLab)** gives it to the projects hosted on either, each with its own
  issues.
- **None** gives it to no project.

A project can have its own: open its menu and choose under **Issue tracker**. A link belongs to its
tracker. Changing the tracker hides the links made with the one before, and changing back shows them
again.

Each tracker is set up on its own page: [Linear](./linear.md#configuration),
[GitHub](./github.md#configuration), [GitLab](./gitlab.md#configuration).

## Linking an issue

An issue is linked to a session, so the search field is there when a session is in front.

- **Search.** Type a few words in the field at the top of the tab, a Linear key or an issue's number,
  or paste its URL. An empty field lists open issues.
- **From the branch.** A branch named after an issue links it. What counts as a name depends on the
  tracker: [Linear](./linear.md#issue-tracker), [GitHub](./github.md#issue-tracker),
  [GitLab](./gitlab.md#issue-tracker).
- **From your prompt.** An issue's URL in something you typed links it, when it is of the project's own
  repository or, on Linear, of the connected workspace. A key or a number alone does not.
- **By the agent.** An agent can link the issue it works on to its own session over MCP. It cannot
  unlink one. Only sessions started once the project had a tracker have the tool.

Each card says which of these linked it. **Unlink** removes the link from the session, and only you
can put it back: neither the branch, a prompt nor the agent links that issue to that session again.

**Add to prompt** types the issue's key, title and URL into the session, and does not send it.

## When the tracker is asked

The linked issues are refreshed when you open the tab, then once a minute while the tab is in front
and the window has focus. The refresh button asks at once. The tracker is also asked when you search
and when an agent links an issue. factorai never asks it at launch.

When it cannot be reached, the issues stay as they were last read, and the tab says so.
