# ADR-0082 — Forges are read through their own CLI, and factorai stores no credential

**Date.** 2026-12-21
**Status.** Accepted. Arises from issue #92 (a session shows the pull requests
linked to it) and is the ADR issue #32 said it owed. Spec:
[`05-features.md` § F33](../05-features.md).

## Context

A session's work often ends in a pull request, and the agent usually opens it
itself with `gh pr create`. Until now nothing in factorai connected the two.
The human left the app to find out whether a branch was in review, green or
merged.

Showing that means talking to a forge over the network. Before this, the only
network call the app made was the updater checking for a release (F14).
[ADR-0009](./0009-git2-for-repository-state.md) keeps every repository read in
`git2`, with no transport linked in, and this decision does not change that.
The question here is a different one: **how does factorai ask GitHub (and later
GitLab) about pull requests, and where does the credential live?**

There were two shapes:

1. **Shell out to `gh`, and later `glab`.** Anyone who would want this feature
   most likely already has these installed and signed in. Finding the binary is
   the same problem the agents' three-tier probe already solves
   (`services/agent_cli.rs`, annex A § A.1).
2. **A personal access token in the `settings` table.** That table is a plain
   SQLite column in the app's data directory. It is defensible only with a
   keychain dependency, and we do not have one.

## Decision

**factorai reads forges through their own CLI, and stores no credential.**

- **The binary.** `gh` is found the way an agent's binary is found: the user's
  override (`github.binary` in `settings`), then `PATH`, then a login shell,
  then the known install locations. As for the agents, an override that does
  not resolve is not quietly replaced by a probe.
- **Authentication is `gh`'s.** factorai never reads, stores or passes a
  token. Signing in is `gh auth login`, run by the human in a terminal. The
  settings page offers it in the project's footer shell, typed but not run.
- **What counts as GitHub.** A remote counts as GitHub when its host is
  `github.com` or a host that `gh auth status` lists. So GitHub Enterprise
  works once `gh` is signed in there, with no setting of ours.
- **Which repository is asked.** `gh` runs inside the checkout, so its own
  default-repo rule decides, and `gh repo set-default` is how the human
  overrides it. factorai adds no setting for a fork with an upstream.
- **Failure is a state, never an error.** Not installed, not signed in, offline
  and "`gh` could not pick a repository" each come back as a value the UI can
  explain.
- **Read-only.** This ADR covers reading. Creating, reviewing or merging a pull
  request is a write over the network, and it needs an ADR of its own (#32).

## Consequences

- No secret is stored by factorai, so there is nothing to leak, rotate or
  encrypt. Where the secret is has the answer "not here", the same reasoning
  as § 8's "no Claude OAuth helper".
- The feature needs `gh` installed and signed in. Without it, the panel's PR tab
  and the Integrations section explain why, rather than hiding it silently.
- Every refresh is a process spawn and one API call against the user's own
  rate limit (5000 an hour for a signed-in user). The renderer polls only what
  is visible, once a minute.
- The output we parse is `gh --json`, which is documented and stable across
  versions. A field `gh` drops reads as absent rather than failing the parse.
- GitLab (`glab`) is the same decision, one tool over. It lands later without a
  new ADR.
