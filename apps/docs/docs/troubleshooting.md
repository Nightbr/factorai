---
id: troubleshooting
title: Troubleshooting
---

import Shot from '@site/src/components/Shot';


# Troubleshooting

For first-launch warnings, see
[Installation](installation#first-launch-and-what-looks-broken).

## `claude` not found

<Shot
  src={require('../../../assets/images/guide/troubleshooting-override@2x.png').default}
  alt="Settings → Agents with Claude Code NOT DETECTED and an Install button: the card is open, Detected binary says Not found, and an Override path of /home/ada/.npm/bin/claude shows Nothing runnable at that path"
/>

**Settings → Agents** shows `NOT DETECTED`, and a new session prints a red line beginning
*Could not start the session:* (for example `NotFound: claude CLI not found`).
Same for `codex`.

Not installed yet? Press **Install** on its card; see
[Installing an agent](agents#installing-an-agent). If it is installed, find it in the same workspace
as your project.

- On **Windows**, open PowerShell and run `(Get-Command claude.exe).Source` or
  `(Get-Command codex.exe).Source`. If the executable is outside your `PATH`,
  locate it in File Explorer. The override requires a full path to a Windows
  `.exe`. A `.cmd` launcher or a path into WSL won't work.
- On **macOS, Linux or WSL**, run `command -v claude` or `command -v codex` in a
  terminal. For WSL, run it inside the distribution you opened in factorai.
  factorai checks its own `PATH`, your login shell, then `~/.local/bin`,
  `~/.claude/local`, mise and asdf shims, npm and pnpm global directories,
  nvm, Homebrew and `/usr/local/bin`.

In **Settings → Agents**, expand the card and paste the path into **Override path**.
Leaving the field checks it. *Nothing runnable at that path* means it is wrong.
Press **Save**. New sessions use it.

**A hook, MCP server or statusline command can't find a tool.** On macOS, Linux
and WSL, factorai reads your login shell's `PATH` once at startup. After changing
shell startup files, quit and relaunch factorai.

## Programs fail inside a session, but work in your own terminal (Linux AppImage)

- `python3` exits with `ModuleNotFoundError: No module named 'encodings'`.
- Another GTK or WebKit program (e.g. `pnpm dev` on a Tauri app) dies with *Failed to spawn child
  process … WebKitNetworkProcess*.

Check inside a session:

```bash
env | grep -c .mount_
```

Anything but `0` means a build before v0.18.1: update.

## Sessions you expected are missing

- **You added the parent folder.** Add the folder the agent ran in; see
  [First run](first-run#adding-your-first-projects).
- **The folder is under `/mnt/c`** (WSL). Open the folder on its Windows drive
  in the Windows window for native file watching.

## Windows updates

- If **Could not check for updates** mentions a missing Windows target, check
  that you have `0.58.0` or later under **Settings → About**. Older releases have no
  native Windows app: [run the official installer](/?modal=download) once.
- If **update controls are missing**, switch to the **Windows** workspace.
  One installation covers all WSL windows.
- If **Could not restart to update** mentions other windows, finish your work and close
  the other factorai windows, including WSL windows. Click **Update ready**
  again in the Windows workspace.

## Reporting an error

A crash box, the crash screen and an error message all have **Copy details**. It copies the error, where it
happened in the code, the page you were on and the last commands that failed. The crash box and screen
also have **Report an issue**, which opens a filled-in form on GitHub.

factorai sends nothing by itself, and adds no project names, paths or prompts to the report. The error's
own message can contain a path, so read the report before you post it.

## Linux

- **`GLIBC_… not found`**: your distribution is too old; see
  [Installation](installation#first-launch-and-what-looks-broken).
- **`Ctrl+W`, `Ctrl+PageUp` and `Ctrl+PageDown` go to the app, not the terminal.** Rebind them in
  **Settings → Keyboard**; see [Keyboard shortcuts](advanced/keyboard-shortcuts).
- **The renderer crashed**: factorai reloads it and says so. Sessions keep running.

## macOS permission prompts

- **App Management**: *"factorai was prevented from modifying apps on your Mac"*. From v0.52.0
  the app and its updates are signed by the same Apple team, so macOS stops asking. It can ask
  once more when updating into v0.52.0 from an older build: allow it in **System Settings →
  Privacy & Security → App Management**.
- **Everything asks again on v0.52.0.** That release changed the signing identity,
  which macOS ties every grant to. Allow each prompt once; later releases keep them.
- **Folder access**, when something factorai runs first touches a protected folder such as
  Documents or Desktop. Prompts after every release mean v0.32.0 or earlier: update.
