---
id: agents
title: Agents
---

import Shot from '@site/src/components/Shot';


# Agents

factorai runs [Claude Code](https://claude.com/claude-code) and
[Codex](https://developers.openai.com/codex/cli). Install either or both, here or yourself, and log
each in yourself.

## What factorai knows about each

<Shot
  src={require('../../../assets/images/guide/agents-settings@2x.png').default}
  alt="Settings → Agents with the Claude Code card open: its detected binary, version 2.3.0 is available with its upgrade command and an Update button, and the Override path field. Under it, the Codex card"
/>


**Settings → Agents** has one card per agent: `ACTIVE` with its version, or `NOT DETECTED`.
Expand it for:

- **Detected binary**: the path factorai found.
- **Updates**: what installed the agent, the command that upgrades it, and **Update** when factorai
  can run it for you.
- **Override path**: use a different binary. Applies from the next session; leave empty to
  auto-detect.

Nothing found? Install it, or see [Troubleshooting](troubleshooting#claude-not-found).

## Installing an agent

<Shot
  src={require('../../../assets/images/guide/agents-install@2x.png').default}
  alt="The dialog Installing Codex: the command curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh with a copy button, what the installer prints while it downloads, and Cancel"
/>

An agent that is `NOT DETECTED` has an **Install** button on its card. With no agent at all, the
buttons are also on the empty workspace's first screen.

factorai shows the command of the agent's official installer and the site it downloads from. Nothing
runs until you press **Install**. You then see what the installer prints, and **Cancel** stops it. The
installer can change your shell's startup files, to put the agent on your `PATH`.

When it is done, new sessions can use the agent at once. Start one to log in.

- **The button is not there**: an **Override path** is saved. Clear it and save first.
- **The agent was not found**: the installer finished, but put it in a folder factorai does not
  search. If the output names the folder, paste the path into **Override path**.
- **You work in WSL**: Windows and each distribution have their own agents. Install from the window of
  the distribution, and the agent goes inside it. If the output says `curl: command not found`,
  install `curl` in the distribution first.

## When an agent has a newer version

<Shot
  src={require('../../../assets/images/guide/agents-update@2x.png').default}
  alt="The list above Agent update at the foot of the file panel: Claude Code 2.1.4 to 2.3.0 and Codex 0.44.0 to 0.45.0, each with a View button, and Check again under them"
/>

factorai looks for new versions of your agents when it starts and every six hours. When there is
one, **Agent update** appears at the bottom of the file panel. Click it for the list, then **View**
to open the agent's card.

Click **Update** on the card. You see what the agent's own updater prints, and **Cancel** stops it.
New sessions use the new version at once, and running sessions keep the one they started with.

No **Update** button? Copy the command on the card and run it in a terminal. The button is only
there for an agent from its own installer, in a folder you can write to.

Codex can have a background server that its sessions connect to, for example for remote control.
Updating Codex restarts that server if it is running. The card says so, and factorai asks first if a
Codex session is working. Codex's updater can also add its folder to your shell's startup file, as
its installer does.

| Installed with | factorai tells you about a new version |
| --- | --- |
| The agent's own installer, npm, pnpm, Bun, Homebrew | yes |
| WinGet, apt, dnf, apk, mise, asdf | no, upgrade it there |

Homebrew and Claude Code's stable channel get a version some days after the latest channel. factorai
compares with the one your install follows. If Claude Code's settings turn updates off, factorai does
not check.

In a WSL window, all of this is about the agents inside that distribution. factorai checks them while
the window is open, and **Update** runs there.

The check asks the place your agent was installed from for its latest version. It sends nothing about
you or your computer.

## How much of the plan is used

<Shot
  src={require('../../../assets/images/guide/agents-usage@2x.png').default}
  alt="The Usage card above the foot of the sidebar: Claude Code at 34% of its 5-hour limit and 58% of its weekly one, whose chart is open and says at this pace, it is full before the reset, and Codex at 12% and 21%"
/>

The foot of the sidebar shows each agent's mark and how much of its plan is used, for the limit
closest to its cap. It is the open project's [profile](advanced/profiles) for the agent the project
runs, and the default profile for the other. It turns red from 90%.

Click it for every profile and every limit, with the time each one starts over. Click a limit for its
chart: this period against the last few, and where the pace leads. factorai saves the figures as it
gets them, so the chart starts empty and fills in as you work.

**Sign in** opens a terminal under that profile with the login command typed: press Enter to run it.

factorai asks the agent's own command-line tool. It sends no prompt and uses none of the plan. An
API key has no plan limits, so it has no entry. To turn it off: **Settings → Agents → Show usage**.
Under it, **Show usage as** swaps the figure for a circle that fills around each mark.

## Which agent a project runs

<Shot
  src={require('../../../assets/images/guide/agents-new-session-with@2x.png').default}
  alt="The billing-api project's right-click menu with New session with open, offering Claude Code and Codex, Codex highlighted"
/>

- Each [profile](advanced/profiles) belongs to one agent. A project runs its profile's agent, or
  the **starred** default's. Both are set in **Settings → Profiles**; with two or more profiles the
  project's right-click menu has a **Profile** submenu.
- To start the other agent once: the chevron beside `+` on the project row, or **New session with
  ▸** in the project's menu (only when both are installed).

## What is the same, and what differs

| | Claude Code | Codex |
| --- | --- | --- |
| Transcripts read from | `~/.claude/projects/` | `~/.codex/sessions/` |
| Isolated by | `CLAUDE_CONFIG_DIR` | `CODEX_HOME` |
| Session title | your `/rename`, else Claude's own, else the first prompt | Codex's own thread name, else the first prompt |
| Status | the title glyph | the title's run state |
| New session id | assigned by factorai before the process starts | Codex's, adopted at the first turn |
| Add to agent context | yes, into the composer | yes, as a new turn (`codex queue`), once the thread has had its first message |
| Viewer follows the files the agent reads | yes | not yet |

## Tools for the agent

Both agents get factorai's MCP tools at launch: they can list, create and update the project's
[routines](routines), and switch one off or on, but not delete one. Where the project has an
issue tracker, they can also link an [issue](integrations/issues) to their session, but not unlink one.

Codex hides MCP tools behind its tool search, so name them: "use the factorai MCP server to list
the routines".
