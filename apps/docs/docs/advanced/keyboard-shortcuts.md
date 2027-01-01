---
id: keyboard-shortcuts
title: Keyboard shortcuts
---

import Shot from '@site/src/components/Shot';


# Keyboard shortcuts

`Mod` is Command on macOS and Control on Linux and Windows, including WSL windows.

| Shortcut | Action |
| --- | --- |
| `Mod + N` | New session in the active project |
| `Mod + K` | Search: open the command palette, from anywhere |
| `Mod + Shift + A` | Next session needing attention |
| `Mod + F` | Find in the focused viewer |
| `Mod + Shift + E` | Toggle the file panel |
| `Mod + W` | Close the focused tab: the session, or the file while the viewer has focus |
| `Mod + PageDown` | Next tab |
| `Mod + PageUp` | Previous tab |
| `Mod + 1` … `Mod + 8` | Session tab at that position |
| `Mod + 9` | Last session tab |
| `Mod + Shift + D` | [Dictate a message](../chat.md#dictating-a-message) in Chat. Hold it to talk, or tap it to start and again to end |
| `Mod + ,` | Open settings |
| `Mod + Q` | Quit factorai |

On macOS, Quit is the app menu's `Cmd+Q` and is not listed in Settings.

Some actions ship with no shortcut: **New session in…**, **Toggle the sidebar**, **Open a
terminal**, **Add a project**, **Go to Routines**, **Switch theme** and **Switch chat width**. Run them from the
command palette (`Mod + K`, then type their name), or give them one in **Settings → Keyboard**,
where they read *Unbound*.

## In the file tree

These two work while a row of the [file tree](../files/browse.md#change-files) has focus, and cannot be
rebound. A right-click, `Tab` or a `Cmd`-click or `Ctrl`-click gives a row focus.

| Shortcut | Action |
| --- | --- |
| `F2` | Rename the file or folder |
| `Cmd + Backspace` on macOS, `Delete` elsewhere | Move the selection to the trash, after asking |

## Rebinding

<Shot
  src={require('../../../../assets/images/guide/keyboard-rebind@2x.gif').default}
  alt="Settings → Keyboard: clicking Close the focused tab shows Press keys…, pressing Ctrl+Shift+W sets it with a reset arrow beside it, and Save lights up"
/>

In **Settings → Keyboard**, click a chord and press the new one (`Escape` cancels, `Backspace`
clears).

- Taking a chord another row holds leaves that row unbound.
- **Switch to tab 1–9** is one row for all nine digits: press any digit with the modifier you want
  (`Alt+3` gives `Alt+1–9`). On macOS, Option alone is refused because Option+digit types
  characters on many layouts; use it with `⌘` or `⌃`. It is never split: a chord that would take one of its digits, or a
  modifier where another row holds a digit, is refused and the row says which one is in the way.
- `×` unbinds, the reset arrow restores one row, **Reset all** restores every row.
- Nothing is written until you press **Save**.
- Your changes survive updates; defaults you have not overridden follow the app.

## When the terminal has focus

Every shortcut except `Mod+F` still fires; the terminal never sees it. On Linux, `Mod+W` takes
readline's `Ctrl+W`; rebind the row to get it back. `Mod+F` in a terminal or text field stays the
field's.

## Quitting

Quitting while an agent is working always asks first; there is no switch for it. Quitting then
kills every child process.
