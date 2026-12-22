---
id: installation
title: Installation and updates
sidebar_label: Installation
---

import Shot from '@site/src/components/Shot';


# Installation and updates

For macOS, Linux, and Windows x64. Needs a logged-in agent CLI:
[Claude Code](https://claude.com/claude-code) (`claude login`) or
[Codex](https://developers.openai.com/codex/cli) (`codex login`). See [Agents](agents).

## Download

[Releases page](https://github.com/Nightbr/factorai/releases/latest), or the site's
[Download](/#download) button.

| Platform | What you get |
| --- | --- |
| macOS | Universal `.dmg` (Apple Silicon and Intel), signed and notarized. Drag `factorai.app` to Applications. |
| Linux | x86-64 `.AppImage`. Make it executable and run it. Needs glibc 2.39+: Ubuntu 24.04+, Debian 13+, Fedora 40+. |
| Windows | `factorai_<version>_x64-setup.exe` installs the native app for your Windows user. Requires Windows 10 21H2 or Windows 11 x64 with WebView2. |

## First launch, and what looks broken

- **macOS asks for permissions again** on v0.52.0, once; see
  [macOS permission prompts](troubleshooting#macos-permission-prompts).
- **Windows says it protected your PC.** Windows may show a SmartScreen warning because the installer lacks a publisher signature. Only run a build from a source you trust.
- **Linux says `GLIBC_2.38 not found`.** Your distribution is older than Ubuntu 24.04; build from
  source.

## Updates

<Shot
  src={require('../../../assets/images/guide/installation-update@2x.gif').default}
  alt="The sidebar footer: Check for updates, then Checking…, Downloading update…, and Update ready"
/>


- Checked on launch and every six hours, downloaded in the background.
- Never restarts on its own: **Update ready** appears in the sidebar footer and **Update ready —
  restart** in **Settings → About**. Restarting mid-run asks first.
- **Check for updates** (same places) checks now.
- **Settings → Advanced → Update channel**: **Stable** (default) or **Alpha** (every passing commit on
  `main`). Leaving Alpha never downgrades.

## Choose where your Windows projects run

For a project on a Windows drive, use the Windows window. Install a native
`claude.exe` or `codex.exe`, sign in on Windows and add the folder.
If the agent is missing, choose its executable in Settings. A `.cmd` launcher
doesn't work as a binary override. The footer shell uses PowerShell.

For a Linux project, choose **Windows** in the top bar and select its WSL 2
distribution. You can also pick a folder such as
`\\wsl.localhost\Ubuntu\home\ada\code` and confirm **Open in WSL**.
The distribution starts if needed. The new window uses its own login,
projects, settings and terminal sessions. Keep Linux projects under your
Linux home directory. Open `C:\` projects in the Windows window.

Use an x86-64 distribution with glibc 2.35 or later, such as Ubuntu 22.04
or 24.04. Install and log in to your agent in that distribution. The Windows
app installs and updates its Linux backend in `~/.local/share/factorai-server`.
WSLg and mirrored networking are unnecessary.

Quitting a window ends its sessions. If WSL stops, copy any unsaved edits
before choosing **Reconnect**. This reloads the window. Close the other
factorai windows before restarting Windows factorai to install an update.

### Migrate from the WSLg installer

1. Quit the old Linux app. In Windows, uninstall **factorai (WSL 2)**.
2. Choose **No** when asked whether to delete your data. This keeps
   `~/.local/share/dev.factorai` in your distribution.
3. Install the native Windows build. The older `factorai-setup-<version>.exe`
   installs the Linux AppImage and cannot update into this build.
4. Open your original distribution from the **Windows** menu. Its workspace
   stays in Linux. The Windows window starts with its own workspace.
