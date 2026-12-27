---
id: profiles
title: Profiles
---

import Shot from '@site/src/components/Shot';


# Profiles

A profile is a name, an agent, and a configuration directory, set as `CLAUDE_CONFIG_DIR` for
`claude` or `CODEX_HOME` for `codex`. Login, settings and transcripts live under it.

## Setting them up

<Shot
  src={require('../../../../assets/images/guide/profiles-settings@2x.png').default}
  alt="Settings → Profiles: Claude Code profiles Default (starred), Work and Client, each with its config directory, and a Codex Default profile"
/>

**Settings → Profiles** saves as you click; there is no Save.

- **New**: a name, a directory (suggested from the name), and the agent if both are installed. The
  **agent cannot be changed later**.
- Each agent has one **Default** profile (**Make default** in the row's menu). With both agents,
  one default is **starred** — **Use for new projects** — for projects with no profile.
- **Rename** and **Delete** are in the row's menu. The default cannot be deleted. Deleting leaves
  the directory, login and transcripts on disk.

### Sign in to a profile

The quickest way: open a project, click the usage at the foot of the sidebar, and
click **Sign in** beside the profile. A terminal opens under that profile with
the command typed. Press Enter to run it.

By hand, sign in once per directory on the host that runs the agent. Use the profile
directory shown in Settings in place of the example path.

On **Windows**, open a fresh PowerShell window. Run the two lines for your
agent, then close the window so the next command uses your usual profile.

```powershell
# Claude Code
$env:CLAUDE_CONFIG_DIR = "$HOME\.claude-work"
claude.exe auth login

# Codex
$env:CODEX_HOME = "$HOME\.codex-work"
codex.exe login
```

On **macOS, Linux or WSL**, run the command for your agent in that environment.

```bash
CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude auth login
CODEX_HOME="$HOME/.codex-work" codex login
```

## Which profile a session gets

<Shot
  src={require('../../../../assets/images/guide/profiles-project-menu@2x.png').default}
  alt="The billing-api project's right-click menu with the Profile submenu open: the project is on Work, and the submenu lists Default profile, the Claude Code profiles and the Codex default"
/>

- **New sessions** and footer shells use the project's profile, or the starred default. Assign one
  from the project's right-click **Profile** submenu (with two or more profiles), or from the
  chevron on a profile's row in Settings. The profile also decides the agent.
- A session under a non-default profile shows its name in the header.
- A **resumed session** keeps the profile it started with.
- A **running session** cannot change profile; changes apply to new sessions.
