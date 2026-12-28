<div align="center">

<a href="https://factorai.build"><img src="assets/brand/factorai-lockup.png" alt="factorai" width="200"></a>

### IDE is dead. Long live the ADE

Agentic Development Environment for the AI era

[![site: factorai.build](https://img.shields.io/badge/site-factorai.build-FFB020?style=flat-square&labelColor=272B31)](https://factorai.build)
[![status: alpha](https://img.shields.io/badge/status-alpha-FFB020?style=flat-square&labelColor=272B31)](https://github.com/Nightbr/factorai/releases)
[![platform: macOS, Linux and Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-3A4048?style=flat-square&labelColor=272B31)](#install)
[![CI](https://img.shields.io/github/actions/workflow/status/Nightbr/factorai/quality.yml?branch=main&style=flat-square&labelColor=272B31&color=FFB020&label=CI)](https://github.com/Nightbr/factorai/actions/workflows/quality.yml)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-3A4048?style=flat-square&labelColor=272B31)](LICENSE)

[Download](https://factorai.build/?modal=download) · [Guide](https://factorai.build/docs/first-run) · [Roadmap](https://github.com/users/Nightbr/projects/1) · [Contributing](CONTRIBUTING.md)

</div>

> [!NOTE]
> **Early, and used daily by several senior engineers.** New installs follow
> **Stable**, even if you downloaded an Alpha. To get prereleases, choose
> **Settings → Advanced → Update channel → Alpha** and press **Save**.
> Alpha can ship several times a day. Switching back to Stable never
> downgrades. Point factorai at work your version control can recover.

You stopped writing most of the code. Your editor never noticed.

factorai is built the other way round: **the unit of work is a session, not a
file.** You supervise, decide, review, and set the rules. Agents do the rest.
Free, open source, community-driven: no company, no paid tier.

### Run several agents at once

Each session is the real `claude` or `codex` CLI in a real terminal, and keeps
running when you look away. A dot says whether it is *working*, *waiting for
you* or *stopped*, and a desktop notification reaches you when one is
blocked on your decision while you are elsewhere.

![Three sessions open as tabs, one agent mid-task in its terminal, and the sidebar's dots saying which is working, waiting or stopped](assets/images/factorai-sessions.png)

### Terminal or Chat, one session

Read the same live session as a conversation: each command and edit is a line
you can open, and a finished turn folds to its answer. Queue messages while the
agent works, or dictate them.

![The session as a chat: a finished turn folded to its answer, and one that is still running, with an edit and a test run](assets/images/factorai-chat.png)

### Agents on a schedule

A routine is a saved prompt on a cron, per project. It runs in the background
without taking a tab, and catches up on runs missed while factorai was closed.

![A project's Routines tab: a nightly triage, a weekly dependency bump and a disabled monthly job, each with its schedule and next run](assets/images/factorai-routines.png)

### Arranged the way you think

Drag projects into groups you name, or sort by name or recent. Keyboard too.

![Projects dragged into the Pro and Side projects groups in the sidebar](assets/images/guide/projects-organise@2x.gif)

### Every message, every session

Full-text search across every transcript, read in place from `~/.claude` and
`~/.codex`. Nothing imported, nothing copied.

![A search for "retry" finding matches in four sessions across three projects, each with the line it matched](assets/images/factorai-search.png)

### Audit whenever you choose

Changes, diffs and the commit graph sit beside the terminal, and keep up with
an agent mid-edit.

![The Changes panel grouping a merge conflict, staged and unstaged files, a diff of one of them open, and the agent that made them beside it](assets/images/factorai-changes.png)

![The Graph tab: a merged branch, tags and the current branch, with one commit open on its changed files](assets/images/factorai-graph.png)

### Local and private

No telemetry, no factorai account, no cloud service. factorai drives the CLIs
you already logged into and never touches their credentials. A Linear key goes
to Windows Credential Manager, the macOS login keychain or the Linux Secret
Service. Linux hosts, including WSL, use a user-only file if no keychain is
available. Dictation turns speech into text on your computer, with a model you
download once from Hugging Face. Closing the window kills every agent it started.

## Install

[Download factorai](https://factorai.build/?modal=download) for macOS (`.dmg`),
Linux (`.AppImage`, glibc 2.39+) or Windows x64. You need
[Claude Code](https://claude.com/claude-code) or
[Codex](https://developers.openai.com/codex/cli), already logged in.
factorai downloads and verifies updates in the background. You choose when to restart.

### Windows x64

Choose `factorai_<version>_x64-setup.exe` for Windows 10 21H2 or Windows 11
with WebView2. SmartScreen may
warn because the installer lacks a Windows publisher signature.

Use a native agent executable for Windows projects. WSL is optional.
To work with a Linux checkout, choose **Windows** in the top bar and open
its WSL 2 distribution, or select `\\wsl.localhost\Ubuntu\home\…` when adding
a folder. The app starts a separate window and installs its own backend in
the distribution. Use the agent login inside that distribution.

Manage [updates](https://factorai.build/docs/installation#updates) in the
Windows workspace. Close the other factorai windows, including WSL windows,
before clicking **Update ready**.

**Switching from the old WSLg installer?** Quit factorai, uninstall
**factorai (WSL 2)** and choose **No** when asked to delete your data.
Install the native build and open the same distribution to reuse its projects.
Older releases named `factorai-setup-<version>.exe` still use WSLg.

Something look broken? See [installation](https://factorai.build/docs/installation)
and [troubleshooting](https://factorai.build/docs/troubleshooting). Building from
source is in [CONTRIBUTING.md](CONTRIBUTING.md).
