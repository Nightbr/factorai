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

## Chat width

**Chat** centres the conversation in a reading column. To give it the whole width of the session,
choose **Settings → Appearance → Chat width → Expanded**. The message field widens with it.

**Switch chat width** in the command palette (`Mod+K`) moves between the two without opening
Settings. It has no shortcut until you give it one in **Settings → Keyboard**.

## Queueing messages in Chat

You can write to an agent that is busy. While it works or waits for an answer, the button in **Chat**
reads **Queue** and `Enter` adds your message to a list above the field. Each time the agent finishes
a turn, factorai sends the next one, also while you look at another session.

- **Delete** removes one message and **Clear** removes them all.
- If you interrupt the agent or a turn fails, the queue pauses. Press **Resume** to go on, or **Send**
  on one message to send only that one.
- Messages stay when you close the session or quit factorai. They wait for **Resume** when you open
  the session again.

## Calling a skill in Chat

In a session's **Chat** view, type `/` to see the skills the session can run, with what each one
does: the project's, your own, and those from plugins, claude.ai and the agent itself. Keep typing to
filter, then press `Enter` or `Tab` to put the skill in your message. Nothing is sent until you send
it.

- It works anywhere in the message, and `Esc` closes the list.
- In a Codex session `$` opens it too, and the message gets the `$name` that Codex expects.
- Built-in commands such as `/compact` are not in the list. Type them in full and send.

## Dictating a message

In a session's **Chat** view, press the microphone beside **Attach** or `Mod+Shift+D`, speak, then
press **Done** or `Enter`. The words go into your draft at the caret, and nothing is sent until you
send it. Hold the shortcut instead of tapping it to talk only while it is down.

- The first time, factorai offers to download the speech model (463 MB) from Hugging Face. After
  that, dictation works offline.
- Your voice is turned into text on your computer. It is not saved or sent anywhere.
- English, French, German, Spanish, Italian, Portuguese, Dutch, Polish and 17 more European
  languages are recognised without choosing one. Keep to one language per dictation.
- For any other language, choose **Whisper** in **Settings → Dictation**. It knows about 100, is a
  larger download (845 MB) and is slower, by several seconds per message on Linux and Windows. If it
  mistakes your language for another, choose yours there too.
- **Settings → Dictation** also chooses the microphone, deletes a model you no longer need, and
  switches dictation off.
- macOS asks for the microphone the first time. If you refused, allow factorai in **System Settings
  → Privacy & Security → Microphone**.
- On Linux and Windows, dictation needs a processor with AVX2, which most have had since 2013.

## Status

Look for the mark beside the session title or on its tab. In the example
below, you can leave the Stripe tests running. The checkout session is ready
for your next prompt, and the agent working on proration is still busy.

<Shot
  src={require('../../../assets/images/guide/sessions-status@2x.png').default}
  alt="Three session rows. Stripe retries has an amber waveform, the checkout test has a solid amber dot and proration has a green dot."
/>

| Mark | Description | Meaning |
| --- | --- | --- |
| <img src={require('../../../assets/images/guide/sessions-mark-request@2x.png').default} width="24" height="24" alt="" /> | Amber diamond | The agent needs a decision. Check the label for a permission request, question, sign-in or other input. |
| <img src={require('../../../assets/images/guide/sessions-mark-waiting@2x.png').default} width="24" height="24" alt="" /> | Amber dot | The agent is waiting for input. |
| <img src={require('../../../assets/images/guide/sessions-mark-awaiting@2x.png').default} width="24" height="24" alt="" /> | Amber waveform | A background command started by Claude Code is running. Closing the session stops it. |
| <img src={require('../../../assets/images/guide/sessions-mark-working@2x.png').default} width="24" height="24" alt="" /> | Green dot | The agent is working. |
| <img src={require('../../../assets/images/guide/sessions-mark-background@2x.png').default} width="24" height="24" alt="" /> | Blue dot | A [routine](routines) is working without an open tab. |
| <img src={require('../../../assets/images/guide/sessions-mark-stopped@2x.png').default} width="24" height="24" alt="" /> | Grey dot | The session has stopped. |
| <img src={require('../../../assets/images/guide/sessions-mark-unknown@2x.png').default} width="24" height="24" alt="" /> | Hollow grey circle | The session is live and its status is still unknown. |
| <img src={require('../../../assets/images/guide/sessions-mark-unread@2x.png').default} width="24" height="24" alt="" /> | Ring around a mark | You have an [unread reply](#unread-replies). The ring takes the colour of the mark inside, which still shows the session’s status. |

The project avatar shows which session needs you most. A request takes
priority over an ordinary prompt, and both take priority over a background
command. You can set [desktop notifications](notifications) separately for
requests, finished turns and background commands.

### When a command runs in the background

The waveform appears while Claude Code waits for a background command.
If Claude still reports that same command as running, the waveform and
close warning stay in place past 30 minutes. When factorai cannot match
the report to the command, it stops counting the command after 30 minutes.
The command itself can keep running.

Servers listening on a fixed TCP port, such as a dev server, do not count.
A temporary port that the system picks for a test does not make its run a
server.
Codex sessions do not report this state.

## Tabs

A request can arrive while a command is running. Here the checkout tests
are still running when Claude Code asks to edit a file. The tab shows
**Permission** and the header shows both **Permission needed** and
**Background process running**.

<Shot
  src={require('../../../assets/images/guide/sessions-tabs@2x.png').default}
  alt="The active checkout tab has an amber diamond and a Permission label. The header reports a running background process above a prompt to edit the checkout test."
/>

Answer in the terminal. If the command is still running after you dismiss
the request, the waveform returns.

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

## Unread replies

A steady ring in the same colour surrounds the status mark until you see the
latest reply.
Here the Stripe tests are still running, and the checkout session has
closed. Both have a reply to read.

<Shot
  src={require('../../../assets/images/guide/sessions-unread@2x.png').default}
  alt="Unread buttons beside two sessions. An amber ring surrounds the amber Stripe waveform, and a neutral ring surrounds the neutral dot beside the closed checkout session."
/>

Select **Unread** in the project list or session header to read the latest
reply without starting a terminal. The reply is formatted as the agent
wrote it in Markdown, and web links open in your browser. Press Esc to
return. Reading clears that reply’s ring and leaves any running command or
pending request alone.

<Shot
  src={require('../../../assets/images/guide/sessions-reply@2x.png').default}
  alt="The Latest reply dialog for the closed checkout session, formatted: a bold line says the test passes in all three browsers, followed by a two-item list."
/>

The attention shortcut and the attention rows in Search also open stopped
results for reading. To resume a stopped session, open its tab or search
for it by name.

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
