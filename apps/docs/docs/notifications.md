---
id: notifications
title: Notifications
---

import Shot from '@site/src/components/Shot';

# Notifications

[Session status marks](sessions#status) tell you which agent needs you
inside factorai. Desktop notifications can alert you while you work in
another window or while a [routine](routines) runs without a tab.

## What sends one

| Notification | When | Default |
| --- | --- | --- |
| **When a session is blocked on a decision** | The agent asked you a question, or needs a permission or a sign-in, even while a command is running. | On |
| **When a session finishes its turn** | The agent stopped and waits for your next message. | Off |
| **When a session ends by itself** | Its process exited and you did not close it. | On |
| **When a session waits on a background process** | Claude Code starts waiting on a background command, shown by the [amber waveform](sessions#when-a-command-runs-in-the-background). | Off |

- A session with no tab, such as a routine's, notifies like any other.
- A finished turn sends nothing by default: the ring around the session's mark already says there is
  a reply you have not read. A question asked in plain text ends the turn, so it counts as one.
- A routine firing sends nothing. Its session asking for a decision does.
- What you did yourself is never announced: closing, restarting or deleting a session, or quitting.
- The brief idle period at startup is quiet. An explicit request, such as a
  folder trust prompt, can still trigger a notification during startup.
- Claude Code and Codex can both notify you when they are blocked, finish a turn or exit. Older
  versions of Codex say less. Before 0.174, its folder trust prompt sends nothing. Before 0.163, it
  says that it is waiting but not for what, so the notification reads *Decision needed*.
- Codex's sign-in screen sends no notification.
- Codex can ask a question and keep working. You are told once, when it asks, and the session's
  header says *Still working* beside the question.
- The background command notification applies to Claude Code only.

## When you get one

- **Never for the session on screen while factorai has focus.** You are already looking at it.
  A different session, or any session while factorai is in the background or minimised, gets the
  banner.
- **Changes that arrive together share one banner.** Each banner waits 1.5 seconds; everything in
  that window leaves as one. Four sessions asking at once are one banner titled
  *4 sessions want you*, with one line per session.
- **Only if it is still true.** A session whose question you answered within those 1.5 seconds is not
  announced.

A banner about one session is titled with the session and reads, for example,
*Question to answer · billing-api*.

## Clicking a banner

- **One session:** factorai comes to the front, un-minimised, and opens that session. A session
  with no tab gets one, as if you had opened it from the sidebar.
- **Several sessions:** factorai comes to the front and opens nothing. Pick one from the sidebar,
  where the status marks show which sessions need you.

## Settings

<Shot
  src={require('../../../assets/images/guide/notifications-settings@2x.png').default}
  alt="Settings → Notifications: the Desktop notifications master switch on, When a session is blocked on a decision and When a session ends by itself on, When a session finishes its turn and When a session waits on a background process off, and a Send test button"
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
