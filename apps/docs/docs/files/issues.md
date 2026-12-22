---
id: issues
title: Issues
---

import Shot from '@site/src/components/Shot';

# Issues

With [Linear](https://linear.app) connected, the panel has an **Issues** tab. It lists the issues
linked to the session in front, or to any session of the project when no session is in front.

<Shot
  src={require('../../../../assets/images/guide/issues-tab@2x.png').default}
  alt="The Issues tab: the field to search Linear, then two linked issues. BIL-142 is open, with its state, priority, assignee, the start of its description and why it is linked"
/>

factorai only reads from Linear. Nothing in the app creates, edits or closes an issue.

## Connecting Linear

Open **Settings › Integrations**, find **Linear** under **Issue trackers**, paste a personal API key
and press **Connect**. A key with read access is enough. The native Windows app uses Windows
Credential Manager. macOS uses the login keychain. Linux, including each WSL distribution, uses
its own keychain. If Linux has none, factorai says so and keeps the key in a file only your user
can read. Connect separately in each host where you use Linear.

<Shot
  src={require('../../../../assets/images/guide/issues-connect@2x.png').default}
  alt="Settings, Integrations: under Issue trackers, the Linear card connected to a workspace"
/>

One workspace is connected at a time. **Disconnect** deletes the key.

Once Linear is connected, every project has the tab by default. To leave one out, open the project's menu and
set **Issue tracker** to **None**, or change the default in the same section of the settings.

## Linking an issue

An issue is linked to a session, so the search field is there when a session is in front.

- **Search.** Type a key or a few words in the field at the top of the tab, or paste an issue's URL.
  An empty field lists the open issues assigned to you.
- **From the branch.** A branch named `ada/bil-142-double-invoices` links `BIL-142`.
- **From your prompt.** An issue's Linear URL in something you typed links it.
- **By the agent.** An agent can link the issue it works on to its own session over MCP. It cannot
  unlink one. Only sessions started after Linear was connected have the tool.

Each card says which of these linked it. **Unlink** removes the link from the session, and only you
can put it back: neither the branch, a prompt nor the agent links that issue to that session again.

**Add to prompt** types the issue's key, title and URL into the session, and does not send it.

## When Linear is asked

The linked issues are refreshed when you open the tab, then once a minute while the tab is in front
and the window has focus. The refresh button asks at once. Linear is also asked when you search, when
an agent links an issue, and when you connect or open **Settings › Integrations**. factorai never asks
it at launch.

When Linear cannot be reached, the issues stay as they were last read, and the tab says so.
