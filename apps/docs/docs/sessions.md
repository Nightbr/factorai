---
id: sessions
title: Sessions
---

import Shot from '@site/src/components/Shot';

# Sessions

A session is one agent process (`claude` or `codex`) and its transcript; see [Agents](agents).

## Starting and resuming

<Shot
  src={require('../../../assets/images/guide/sessions-project-page@2x.png').default}
  alt="The billing-api project page: its path, Sessions and Routines tabs, a New session button, one pinned session and five recent sessions with turn counts and ages"
/>

- **New session**: the `+` on a project row, **New session** on the project page or in the
  project's right-click menu, or `Mod+N`. With both agents installed, the chevron beside `+` and
  **New session with ▸** pick one.
- **Resume**: click any session.
- **Close**: `×` in the session header (**Close session**) kills the process and closes the tab.
- **Restart**: when the process exits on its own, its output stays and **Restart** replaces `×`.
  Clicking a stopped tab also restarts it.

## Status

<Shot
  src={require('../../../assets/images/guide/sessions-status@2x.png').default}
  alt="The sidebar with every project expanded: a green dot on the working billing-api session, amber on the docs-site session waiting for input, grey on the stopped homelab session, and the same colour badged on each project's avatar"
/>

Look for the same status on the session, its tab and its project’s avatar.
You can set [desktop notifications](notifications) separately for requests
and background commands.

| Mark | Meaning |
| --- | --- |
| Green dot | Working. |
| Amber dot | Waiting for your next prompt. |
| Amber diamond | A request needs your attention. It takes priority even if a command is still running. |
| Amber waveform | A background command started by Claude Code is still running. You can leave it to finish. Closing the session stops it. |
| Blue | Working with no tab open: a routine running in the background. |
| Grey | Stopped. |
| Hollow grey | Live, but the agent has not said what it is doing yet: a Codex session in its first second. |

## Tabs

<Shot
  src={require('../../../assets/images/guide/sessions-tabs@2x.png').default}
  alt="Three session tabs across the top bar, each with its project's avatar and status; the active tab's session header shows billing-api, the agent, a pin and the session title above the agent's terminal output"
/>

- Each open session has a tab that stays after the process exits. Drag to reorder.
  The sidebar and project list follow your tab order within each pinned or
  unpinned group. Replies leave those rows in place.
- Tabs return, stopped, on relaunch (**off**: **Settings → Sessions → Restore open tabs on
  launch**).
- `Mod+W` closes the focused tab, `Mod+PageDown` / `Mod+PageUp` step through tabs, `Mod+1` …
  `Mod+8` jump to a tab by position and `Mod+9` to the last, middle-click closes a tab.
- Closing a working session asks first. **Settings → Confirmations**: **Ask before closing
  a running session** and **Ask when a middle-click closes a tab**.

## Pinning

**Pin session** in the right-click menu, or the pin in the session header. Pinned sessions lead
their project's list.

## Deleting

<Shot
  src={require('../../../assets/images/guide/sessions-row-menu@2x.png').default}
  alt="The right-click menu on a session row in the sidebar: Pin session, Copy transcript path and Delete session"
/>

The right-click menu also has **Copy transcript path** and **Delete session**. Deleting asks,
stops the session, and moves the transcript to the system trash, where you can restore it.

## Next session needing attention

Press `Mod+Shift+A` to step through sessions across projects, including routines
that have no tab. You can change the shortcut in **Settings → Keyboard**.
Open **Search** with `Mod+K` and leave the field empty to see the same order.
Permissions come first, followed by questions, other requests, failures,
unread results and agents that only report readiness. Visiting a request
leaves the decision to you.

A ring around a session’s status mark pulses gently until you see the
reply. With reduced motion, the ring stays still. Select **Unread** in the project list to
read it without starting the agent. The shortcut and the attention rows in
Search also open stopped results read-only. Press Escape to return. To resume
a stopped session, open its tab or search for it by name.

## Search

<Shot
  src={require('../../../assets/images/guide/sessions-search@2x.png').default}
  alt="Search results for retry: four hits across billing-api, homelab and docs-site, each with its project, session title, a matching snippet and whether the user or the assistant said it"
/>

`Mod+K`, or **Search** at the top of the sidebar, opens the command palette. Type a few letters
of a session, a project, a routine or an action and press Enter to go there or run it. With
nothing typed it lists the sessions needing attention, then your most recent ones, your projects,
and a few ways to start work. Arrows move, Enter opens, Escape closes, as the strip under the list
reminds you.

Actions are the app's commands, each with its shortcut when it has one: **Open settings**,
**Toggle the file panel**, **Open a terminal**, **Add a project**, **Switch theme** and the rest.
Whichever group matches what you typed best comes first, so `sett` puts **Open settings** at the
top. **New session in…** asks which project next: type to narrow the list, Enter to start, Backspace
to go back.

A session is found by its title or by what was said in it. Sessions that match only by their
conversation come after the title matches, with the line that matched under the title. Every
added project is searched; every word must match.
