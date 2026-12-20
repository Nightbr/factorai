---
id: notifications
title: Notifications
---

import Shot from '@site/src/components/Shot';

# Notifications

The status dot says which session wants you, but only inside the window. A desktop notification
says it when you are somewhere else: an agent that stopped while you were in your browser, or a
[routine](routines) that ran with no tab open, reaches you there.

## What sends one

| Notification | When | Default |
| --- | --- | --- |
| **When a session needs your input** | The agent stopped and it is your turn: a turn ended, a question, a permission prompt. | On |
| **When a session ends by itself** | Its process exited and you did not close it. | On |
| **When a session waits on a background process** | The agent started a script and wakes itself when it finishes. Nothing is asked of you yet (the hollow amber dot, see [Sessions](sessions#status)). | Off |

- A session with no tab, such as a routine's, notifies like any other.
- A routine firing sends nothing. Its session stopping to wait for you does.
- What you did yourself is never announced: closing, restarting or deleting a session, or quitting.
- A session starting up is not announced. A new Claude session sits idle for a moment before its
  first turn; that is not a turn ending.
- Claude Code and Codex sessions are announced the same way.

## When you get one

- **Never for the session on screen while factorai has focus.** You are already looking at it.
  A different session, or any session while factorai is in the background or minimised, gets the
  banner.
- **Changes that arrive together share one banner.** Each banner waits 1.5 seconds; everything in
  that window leaves as one. Four sessions finishing at once are one banner titled
  *4 sessions want you*, with one line per session.
- **Only if it is still true.** A session that asked for input and went back to work within those
  1.5 seconds is not announced.

A banner about one session is titled with the session and reads, for example,
*Waiting for input · billing-api*.

## Clicking a banner

- **One session:** factorai comes to the front, un-minimised, and opens that session. A session
  with no tab gets one, as if you had opened it from the sidebar.
- **Several sessions:** factorai comes to the front and opens nothing. Pick one from the sidebar,
  where the dots say which.

## Settings

<Shot
  src={require('../../../assets/images/guide/notifications-settings@2x.png').default}
  alt="Settings → Notifications: the Desktop notifications master switch on, When a session needs your input and When a session ends by itself on, When a session waits on a background process off, and a Send test button"
/>

**Settings → Notifications**:

- **Desktop notifications** switches them all off or on. While it is off, the switches below it are
  greyed and keep their values.
- One switch per kind of notification, as in the table above.
- **Send a test notification**: **Send test** sends one at once, ignoring the switches, to check a
  banner can reach you at all.

## Permission

factorai never asks for permission itself. The operating system decides.

- **macOS** asks once, the first time a notification is sent, never at launch. If you refused,
  macOS drops every later one without telling factorai, so the app cannot show that they are
  blocked. Allow factorai in **System Settings → Notifications**, then press **Send test**.
- **Linux**: check that your desktop's notification settings allow
  factorai and that Do Not Disturb is off. A desktop without a notification server drops banners
  silently.

*Sent to your desktop.* under **Send test** means the system accepted the request, not that a
banner appeared.

## Not yet

No sound, no per-project muting, no dock or taskbar badge, and no list of past notifications.
