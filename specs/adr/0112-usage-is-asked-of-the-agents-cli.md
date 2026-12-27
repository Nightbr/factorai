# ADR-0112 — How much of a plan is used is asked of the agent's CLI

**Accepted 2026-12-27.** Extends
[ADR-0060](0060-an-agent-is-four-capabilities-each-of-which-may-be-absent.md) with a fifth capability, and
uses the process of [ADR-0107](0107-a-sessions-skills-are-listed-by-its-own-cli.md)
for a second question. Issue [#232](https://github.com/Nightbr/factorai/issues/232),
for [F36](../05-features.md#f36--usage).

## Context

A plan has limits that count for five hours or a week, and an agent stops when
one is used up. Knowing how close it is means typing `/usage` or `/status` in a
session of each agent, and in one of each profile.

The vendors have an endpoint for it. Calling it takes the login that the CLI
stored, and factorai never reads one (ADR-0036).

Both CLIs answer the question themselves, without a prompt, in under a second:

- **Claude Code** 2.1.358 has `get_usage` on the control channel of
  `-p --input-format stream-json`. It lists each limit with a percentage and the
  time it starts over. By default it also reads every transcript of the profile,
  for a breakdown we do not show. `skip_behaviors` turns that off.
- **Codex** 0.180.0 has `account/rateLimits/read` on `codex app-server`.

Neither is a stable interface. Claude Code does not document its own.

`claude -p` skips the workspace trust dialog and loads the settings of the
folder it runs in, which can name a command to run (ADR-0107).

## Decision

**Ask the CLI**, one short-lived process for each profile, with the profile's
own configuration directory. `services::cli_question` holds what this shares with
listing skills.

**Usage is an optional capability of an agent**, as status is (ADR-0060). An
agent without it has no entry.

**Run it in an empty folder of our own**, with Claude Code's hooks and MCP
servers off. No project's settings are loaded, so nobody has to have trusted
one. The profile's own settings still apply, as in every session under it.

**An answer that cannot be read is an error, never 0%.** Signed out, no plan
limits and failed are three different answers. A changed protocol says that the
usage is unavailable. One limit that cannot be read fails the whole answer: it
may be the one closest to its cap.

**A question ends with the app** (ADR-0005). The CLI is not a terminal, so
quitting would not know of it, and most questions are asked with no session open.
The manager that ends the terminals counts the questions, tells each one to stop,
and waits up to half a second. No question starts after that.

**Keep the limits and drop the rest.** Both answers carry an account id, and
Claude Code's an email address. They do not leave the service and are not logged.

**A profile whose directory is gone is signed out and is not asked.** Claude
Code would create the directory and Codex would refuse to start.

**Sign in is typed, not run.** A shell in the project's footer runs under the
chosen profile, over the project's own, with the login command on its prompt.
Setting the variable on the process, and not in front of the command, needs no
quoting and works in every shell.

## Consequences

- factorai still holds no credential and makes no request of its own.
- Two more messages of two protocols we do not own.
  `tests/usage_conformance.rs` checks them against the real CLIs, by hand after
  an upgrade.
- A process starts every five minutes for each agent, and after a turn. A switch
  in Settings turns it off.
- An older CLI that does not know the question reads as unavailable until it is
  updated.
- The number is the vendor's own, for the whole account. It counts what was used
  on other computers, and cannot be split by project or by session.
