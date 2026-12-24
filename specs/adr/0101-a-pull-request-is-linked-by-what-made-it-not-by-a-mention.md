# ADR-0101 — A pull request is linked to a session by what made it, not by a mention

**Accepted 2026-12-24.** Adds to
[ADR-0082](0082-forges-are-read-through-their-own-cli.md) for
[F33](../05-features.md#f33--pull-requests) and #143.

## Context

F33 finds a session's pull requests by the branch its checkout is on. That
misses the ones a session opened from another branch, in another repository, or
in a worktree that is gone. #143 asked for two more ways: a URL the session
printed, and a link by hand.

**A transcript is full of pull requests the session has nothing to do with.** In
77 Claude Code transcripts on one machine, `gh pr create` printed 24 URLs, Claude
Code's own `pr-link` event named those and 14 more, and 56 others were only
mentioned: listed, read, quoted in a review. In 27 runs of `gh pr create` by
Codex, 25 printed the URL alone on a line. The other two printed none that way.

A transcript is also text that anyone can put a URL in, on any host.

## Decision

**Two things in a transcript link a pull request to its session**, and any other
mention links nothing:

- a URL alone on a line in what `gh pr create`, `gh pr new`, `glab mr create` or
  `glab mr new` printed, for Claude Code and Codex;
- the URL of a `pr-link` event, which Claude Code writes for a pull request that
  the session created or worked on. The event is undocumented, so a transcript
  without one is read as it was before.

A sub-agent's pull request is linked to the session that started it.

**Two things outside it do**: a URL the human pastes, and the agent's
`linkPullRequest`. Each is linked once its forge has confirmed it. The tool links
to its own session only, and there is no tool to unlink, for the reasons of
[ADR-0028](0028-an-agent-schedules-work-but-does-not-unschedule-it.md).

**An unlink holds.** The row stays, dismissed, and only the human undoes it: with the
tab's Undo, or with a link by hand.

**Only the link is stored.** What a pull request says is read from its forge each
time, as the branch's are.

**`gh` and `glab` are asked only about a host they already know.** With
`GH_ENTERPRISE_TOKEN` set, `gh` sends that token to whichever host it is told to
ask, and here a transcript says which.

## Consequences

- A pull request that a Codex session only edited is not linked. Codex has no
  `pr-link`. The agent can link it, and so can the human.
- A command is read for what it runs, not for what it prints. One that creates a
  pull request and also lists others by their URL alone on a line, as
  `gh pr list --jq '.[].url'` does, links them all.
- One made without either CLI, through an MCP server or the browser, is linked
  only if Claude Code writes a `pr-link` for it.
- Every transcript is read again once, at the first launch.
- While a session with linked pull requests is in front, its panel makes one more
  call a minute per forge host, until none of them can change.
- Offline, a linked card has only its reference and the reason. There is no last
  known title to show.
