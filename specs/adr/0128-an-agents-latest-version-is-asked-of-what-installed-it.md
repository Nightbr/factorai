# ADR-0128 — An agent's latest version is asked of what installed it

Extends [ADR-0010](0010-ota-updates-via-tauri-updater.md), which is about
factorai's own updates, and [ADR-0060](0060-an-agent-is-four-capabilities-each-of-which-may-be-absent.md).

## Context

factorai showed the version of each agent it runs and not whether a newer one
exists. Claude Code and Codex release several times a week, and a session started on
an old one lacks models and fixes that its user has read about.

Each can be installed in about ten ways, and each way has its own latest version.
Homebrew's `claude-code` cask follows the stable channel, days behind npm's
`latest`. Told that 2.3.0 is out, someone whose `brew upgrade` still gives 2.1.0
has been told something wrong.

The check is also the first request factorai makes unasked that is not for its own
release, or for an account somebody connected.

## Decision

**What owns the install decides who is asked.** The owner is read from the real path
of the binary, and on Linux from the package manager's own records.

| Owner | Asked | Host |
|---|---|---|
| The vendor's installer, Claude Code | the release channel its settings choose | `downloads.claude.ai` |
| The vendor's installer, Codex | the latest GitHub release of `openai/codex` | `api.github.com` |
| npm, pnpm, Bun | the package's tags | `registry.npmjs.org` |
| Homebrew | the cask that is installed | `formulae.brew.sh` |
| WinGet, apt, dnf, apk, mise, asdf | nobody | |
| Anything else | nobody | |

The last two rows have no feed that says what their upgrade would install: a mirror,
a pinned version or a delay of days sits between. They are never announced. The card
says so, and gives the upgrade command when there is one.

- **A request says nothing about this machine.** No version, no account, no
  identifier, and a user agent of `factorai`. It is not telemetry: the answer is the
  only thing that moves.
- **The agent's own settings win.** `autoUpdatesChannel` picks Claude Code's channel
  and `DISABLE_UPDATES` stops the check, as they do for `claude update`. Both are
  read from the default profile, and from the machine's managed settings files. So is
  the organization's `requiredMaximumVersion`: above it Claude Code neither updates nor
  starts, so nothing above it is announced.
- **An older version is never offered**, as in ADR-0010. An install that is ahead of its
  channel gets no command either, because the command would go back.
- **No answer is silent.** It is asked again in six hours, and a version found before
  stays known.
- **factorai only shows the command.** Installing from the app is the next step of
  issue #306, and only for an install the vendor's own updater owns. A package
  manager's files are its own.

The result lives in a store beside the updater's, for the reasons of
[ADR-0050](0050-the-updaters-state-is-a-store-not-a-hook.md). It is one answer seen
in two places.

Two other ways were set aside. Running `claude update` or `codex update` to find out
installs what it finds, and neither has a dry run. Comparing everything with npm
is one request for all, and is wrong for everyone who did not install from npm.

## Consequences

The app talks to four hosts it did not talk to before, one for each agent at most. A
network that blocks one hides the updates of the installs that
use it, and breaks nothing else.

GitHub allows 60 requests an hour from one address without an account. An office
behind one address can use them up, and Codex's update then shows up later.

An organization can also send its policy from a server, in a macOS profile or in the
Windows registry. factorai does not read those. There, an update that the policy turns
off is announced, and Claude Code refuses the command that the card gives. Reading them
is for when somebody meets this.

A new way to install an agent is unknown until it is added to
`services/agent_updates.rs`. Until then its card says that factorai cannot tell, which
is the safe answer.

A window on a WSL distribution does not check ([ADR-0098](0098-native-windows-and-wsl-hosts.md)).
Its agents are inside the distribution, and issue #307 brings the check to them.
