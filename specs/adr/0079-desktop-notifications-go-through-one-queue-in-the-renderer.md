# ADR-0079 — Desktop notifications go through one queue in the renderer

**Date.** 2026-12-20
**Status.** Accepted. Adds `tauri-plugin-notification` to the registered
plugins and moves Tauri core from 2.11 to 2.12. Builds on
[ADR-0015](./0015-session-status-from-the-terminal-title.md) and
[ADR-0077](./0077-session-status-reads-the-process-tree-when-the-title-is-idle.md)
for the trigger, [ADR-0013](./0013-preferences-storage-split.md) for where the
switches live, and [ADR-0026](./0026-a-routine-runs-without-a-tab.md) for the
requirement that nothing here assumes a tab. Specified in
[`05-features.md` § F31](../05-features.md); issue #30.

## Context

The status dot says which session wants you, and it says it inside the window.
The moment it matters most is when you are in another window: an agent you
started, or a routine that fired with no tab at all, has stopped and is waiting.
Nothing reached you there.

The trigger already existed. `terminal:status` reports the edge to
`waiting_input` as it happens, so no detection work was needed, and the CLI's
own notification channel (ADR-0015, alternative 3) stays unused: it is slower
than the signal we have and needs a settings file injected.

Three things had to be decided: what sends the notification, where the decision
to send is made, and what shape it takes so that the next notification is not a
second mechanism.

## Decision

### 1. `tauri-plugin-notification`, and the Tauri 2.12 it needs

The banner is sent with `tauri-plugin-notification` 2.8. **A click on the banner
has to open the session**, and on desktop the plugin reports clicks only from
release 2.6 on. Those releases require Tauri core `^2.12`, so adding the plugin
moves `tauri` 2.11.2 to 2.12.7, `wry` 0.55 to 0.57, `tao` 0.35 to 0.37 and
`@tauri-apps/api` 2.11.0 to 2.12.5. Plugin 2.4 would have kept Tauri 2.11 and
reported no clicks. The owner chose the bump, in the same PR.

The capability file grants four plugin permissions and no more: `allow-notify`,
`allow-register-listener` and `allow-remove-listener` for the click, and
`allow-is-permission-granted`, which the plugin's own init script calls at load.
Bringing the window forward on a click is the app's own `focus_window` command
and needs no window permission: the window API's `unminimize` and `setFocus`
leave a minimised window in the taskbar on GNOME, so the command asks GTK to
`present` it.

### 2. The renderer decides and sends

Every input to "should this interrupt somebody" lives in the renderer and
nowhere else: which session is on screen, whether the window has focus, the
switches (`prefsStore`, because only the renderer reads them, ADR-0013), and the
session and project titles a banner is made of. Rust knows the status and
nothing about who is looking. So the renderer watches `terminalStore.bySession`
and sends through the plugin's own command; Rust gains a plugin registration
and no code of its own.

`bySession` is the record of every live session with or without a tab, which is
what makes a routine's session notify like any other (ADR-0026).

### 3. One queue, a table of kinds, and sources that call `notify()`

Notifications are not built as a session feature. There are three pieces, and
only the last knows what a session is:

- **`NOTIFICATION_KINDS`** (`lib/notifications.ts`): a table of every
  notification the app can send, each with an id, a default, and the words of
  its switch.
- **`notify(notice)`** (`hooks/useNotificationCenter.ts`): the one way in. A
  notice names its kind, a subject, its text, what a click opens, and a
  `stillRelevant()` the queue asks later. The queue applies the same rules to
  every notice: the kind's switch, relevance at the moment of sending, and
  coalescing.
- **A source**: whatever noticed something. Sessions are the first
  (`lib/sessionNotifications.ts`, `hooks/useSessionNotifications.ts`).

**Adding a notification is a row in the table and a call to `notify()`.** Its
switch appears in Settings › Notifications by itself, because the section draws
its rows from the table.

The switches are stored as **overrides of the table's defaults**
(`prefsStore.notifyKinds`), the shape `keymapOverrides` already has. A kind
added in a later release needs no key in storage and starts at its own default,
including for somebody who pressed Save before it existed.

What a click opens is a tagged union, `NotificationTarget`, with `session` as
its one member today. It travels in the notification's own `extra` and comes
back with the click, so there is no table of sent notifications to keep.

### 4. The rules every notice goes through

- **A master switch and a switch per kind.** A notification nobody can switch
  off is a bug.
- **Coalescing in a fixed 1.5 second window.** The first notice opens the
  window; everything that arrives inside it leaves as one banner. One notice is
  that notice's own banner. Several are one summary, and a click on a summary
  brings the window forward and opens nothing: choosing one of several is the
  human's call. A fixed window rather than a debounce, so a steady trickle
  cannot postpone the banner. A later notice about the same subject replaces
  the earlier one.
- **Relevance is asked when the window closes.** A session that reported
  `waiting_input` and is `working` again 1.5 seconds later is not announced.
  Neither is the session on screen.

### 5. Permission is the OS's question, asked at the first banner

The plugin reports the permission as granted on every desktop and never
prompts. macOS asks by itself the first time a notification is delivered, which
is the first time one would fire and never at launch. After a refusal macOS
drops every later notification without telling the sender. **The app cannot
detect that**, so it shows no "blocked" state. Settings has a *Send test*
button and one line saying where the OS keeps its switch.

## Consequences

- **Tauri core moved a minor version in a feature PR.** A regression from
  `wry` 0.57 lands together with this feature and bisects to the same commit.
  The gate and the real-window check ran against the new core on Linux.
- **A window that reloads loses what the queue held.** A dead web process is
  reloaded (ADR-0059) and the 1.5 seconds of notices in flight go with it. The
  status dot is unaffected, so what is lost is a banner and not a state.
- **A reloaded window does not announce what it missed.** A terminal seen for
  the first time has no "before", so it reports nothing until its next change.
- **Every banner is 1.5 seconds late.** That is the price of four sessions
  finishing together being one banner.
- **A boot is not a turn ending, and the rule that tells them apart is a
  duration.** A PTY is `working` from spawn until its first title, and Claude's
  first title is the idle one, about two seconds in. The edge out of that first
  spell is ignored when the spell lasted under 10 seconds. Two errors remain. A
  machine that takes longer than that to boot Claude, for a session that is not
  on screen, gets one false "waiting for input". And a first turn that began
  with the spinner as its very first title and ended inside 10 seconds of the
  spawn is not announced. The status source cannot tell a boot from a turn
  (ADR-0015), so a duration is the only rule available without changing it.
- **ADR-0077's known limit is inherited.** A session blocked on a permission
  prompt while its own background shell is alive reads `awaiting_process`, so
  it is announced as that kind, which is off by default, until the shell exits.
- **Codex sessions need no boot rule.** Their status comes from their own
  title (ADR-0060) and is `unknown` until the first one, which is never an
  edge. After that `Ready` and `Action Required` announce like Claude's idle
  title does.
- **In a dev build on macOS the banner is attributed to Terminal.** The plugin
  sets that bundle identifier when `tauri::is_dev()`, so the dev build's
  permission prompt and its click behaviour are not the release's.
- **A notification from Rust needs a road that does not exist yet.** The queue
  is in the renderer. A future source in Rust emits an event and a small hook
  turns it into a `notify()` call, as the session source does with
  `terminal:exit`.
