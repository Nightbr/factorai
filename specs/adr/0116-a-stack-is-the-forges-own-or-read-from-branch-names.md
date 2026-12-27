# ADR-0116 — A stack is the forge's own, or read from branch names

**Accepted 2026-12-27.** Adds to
[ADR-0082](0082-forges-are-read-through-their-own-cli.md) and
[ADR-0101](0101-a-pull-request-is-linked-by-what-made-it-not-by-a-mention.md) for
[F33](../05-features.md#f33--pull-requests).

## Context

An agent often splits its work into pull requests that sit on each other. The PR
tab drew each as a card of its own, in the order of their last update. Nothing said
that they were one stack, or which one merges first.

Two things can say it:

- **The branches.** When the base of one pull request is the head of another, the
  first sits on the second. This needs both of them, and the tab only has the ones on
  the checkout's branch and the ones linked to the session. A session that opened one
  pull request of a stack of four sees one.
- **GitHub itself.** Its API has `PullRequest.stack`, with every pull request of the
  stack and its position in it. `gh pr list --json` does not offer the field, so it
  takes GraphQL. On a stack of four, one query for one of them returned all four with
  their checks in 0.8 seconds, for one point of the 5,000 an hour.

No such field was found in GitLab's API.

## Decision

**GitHub's own stack is used wherever it has one**, and it can hold pull requests
that are not the session's. They are shown because the stack is the unit that gets
reviewed and merged. Showing one does not link it: ADR-0101 still says what a link
is, the tab marks the linked ones, and the dot on the tab counts only the session's
own.

**Everywhere else a stack is read from branch names**, among the pull requests that
the tab already has: both open, in the same repository, and the base of one is the
head of the other. A branch named `main`, `master`, `trunk` or `develop` never joins
two, because a pull request from one of those is a release that everything else is
based on. No forge is asked for more.

**A host that does not know the field is asked without it.** A GitHub Enterprise
Server can be older than the field, and GraphQL refuses a whole query for one
unknown name. The refusal is kept per host until factorai restarts, so the retry is
paid once.

**A stack travels beside the pull requests, not inside one.** `PullRequests.stacks`
and `LinkedPullRequest.stack` hold whole pull requests, and a pull request holds no
stack, so the payload cannot nest.

## Consequences

- One question more a minute for a checkout whose branch has a pull request. The
  linked ones already go through GraphQL, and theirs is the same call.
- A stack that GitHub was not told of, or one on GitLab, is only as complete as the
  tab: the one below may be missing, and then the stack shows the branch it sits on.
- Only a stack read from branch names can fork. GitHub's is a line.
- A stack has at most 20 pull requests here.
- An upgrade of an Enterprise host shows after factorai restarts.
