---
id: installation
title: Installation and updates
sidebar_label: Installation
---

import Shot from '@site/src/components/Shot';


# Installation and updates

Install and sign in to [Claude Code](https://claude.com/claude-code) (`claude auth login`) or
[Codex](https://developers.openai.com/codex/cli) (`codex login`). See [Agents](agents).

## Download

[Choose your platform](/?modal=download) or browse all
[GitHub releases](https://github.com/Nightbr/factorai/releases).

| Platform | What you get |
| --- | --- |
| macOS | Universal `.dmg` (Apple Silicon and Intel), signed and notarized, for macOS 11 or later. Drag `factorai.app` to Applications. |
| Linux | x86-64 `.AppImage`. Make it executable and run it. Needs glibc 2.39+: Ubuntu 24.04+, Debian 13+, Fedora 40+. |
| Windows x64 | Run `factorai_<version>_x64-setup.exe` on Windows 10 21H2 or Windows 11 with WebView2. It installs for your user. WSL 2 is optional. |

The first native **Windows** release was `0.58.0-alpha.39`. If GitHub's **Latest**
release only offers the old `factorai-setup-<version>.exe`, choose the Windows
Alpha in [Download](/?modal=download). Already using the old installer?
[Keep your WSLg workspace when you switch](#migrate-from-the-wslg-installer).

## First launch, and what looks broken

- **macOS asks for permissions again** once on v0.52.0. See
  [macOS permission prompts](troubleshooting#macos-permission-prompts).
- **Windows says it protected your PC.** SmartScreen may warn because the installer lacks a
  Windows publisher signature. Download only from the official site or GitHub releases.
  The app verifies a separate signature on each update.
- **Linux says `GLIBC_2.38 not found`.** Your distribution is older than Ubuntu 24.04. Build from
  source.

## Updates

<Shot
  src={require('../../../assets/images/guide/installation-update@2x.gif').default}
  alt="The file panel's footer: Check for updates, then Checking…, Downloading update…, and Update ready"
/>


factorai checks on launch and every six hours, then downloads and verifies newer
versions in the background. To check now, click **Check for updates** in
**Settings → About**, or at the bottom of the file panel.

New installs follow **Stable**, even if you installed an Alpha. To keep receiving
prereleases, choose **Settings → Advanced → Update channel → Alpha** and press
**Save**. This checks for updates immediately. If you switch back to **Stable**,
factorai waits until a stable release is newer than your installed version.

You choose when to restart. Click **Update ready** at the bottom of the file panel or
**Update ready — restart** in **Settings → About**. Restarting ends live sessions.
If an agent is working, factorai asks for confirmation.

**On Windows**, manage updates in the Windows workspace. Finish your work and
close all other factorai windows, including WSL windows, before restarting to
install. Quitting without clicking **Update ready** discards the download.
If a check fails or the app won't restart, see [Windows updates](troubleshooting#windows-updates).

**Used the `0.58.0` Windows test installer?** The updater treats that build as
newer than any `0.58.0-alpha.N` and equal to Stable `0.58.0`. To switch to one
of those releases, [run the official installer](/?modal=download) once.
You can also keep the test build and wait for a version newer than `0.58.0`.

## Choose where your Windows projects run

For a project on a Windows drive, use the Windows window. Install a native
`claude.exe` or `codex.exe`, sign in on Windows and add the folder.
If the agent is missing, [set its executable path](troubleshooting#claude-not-found).
The footer shell uses PowerShell.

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
before choosing **Reconnect**. This reloads the window.

### Migrate from the WSLg installer

1. Quit the old Linux app. In Windows, uninstall **factorai (WSL 2)**.
2. Choose **No** when asked whether to delete your data. This keeps
   `~/.local/share/dev.factorai` in your distribution.
3. [Install the native Windows build](/?modal=download). The older `factorai-setup-<version>.exe`
   installs the Linux AppImage and cannot update into this build.
4. Open your original distribution from the **Windows** menu. Its workspace
   stays in Linux. The Windows window starts with its own workspace.
