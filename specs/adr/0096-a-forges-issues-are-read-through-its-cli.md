# ADR-0096 — A forge's issues are read through its CLI, and a bare number counts only where it opens a part of the branch

**Date.** 2026-12-22
**Status.** Accepted. For issue #177 (GitHub) and #187 (GitLab). Spec:
[`05-features.md` § F34](../05-features.md) and § F11, Integrations.

Related:
[ADR-0082 — forges are read through their own CLI](0082-forges-are-read-through-their-own-cli.md) ·
[ADR-0094 — Linear is read over its own API](0094-linear-is-read-over-its-api-with-a-key-in-the-keychain.md)

## Context

The Issues tab came with one tracker, Linear. Many projects keep their issues on
the forge that hosts them, and there three things differ:

- **There is a CLI that is already signed in**, and factorai already runs it for
  pull requests.
- **Issues belong to a repository**, not to one workspace for the whole app. Two
  projects have two.
- **An issue is named by a number.** `BIL-142` in a branch can hardly be anything
  else. `93` can be a date, a version, a port or a pull request.

## Decision

1. **`gh` and `glab` read issues**, as they read pull requests. factorai stores no
   credential for a forge, and everything ADR-0082 says about that holds.
2. **What is stored is a choice; what it comes to is worked out each time.** A
   project's tracker, and the app's default, are one of a fixed list of names.
   Which repository that means is read from the project's remotes when it is
   asked: the one `gh repo set-default` chose, else `upstream`, else `origin`,
   else another. In a fork, `upstream` is where the work is tracked. A remote can
   change, and a stored copy of it would go stale in silence.
3. **A default that does not fit is silent, and a choice that does not fit says
   so.** With GitHub as the default, a project hosted elsewhere has no Issues tab:
   nobody asked for one. A third default, by remote, takes GitHub or GitLab,
   whichever hosts the project. With GitHub chosen in that project's own menu, the tab is
   there and says that the project has no remote on GitHub.
4. **A number in a branch counts only where it opens a part of the name**:
   `93-retries`, `feat/93-retries`, `fix/93`, and `issue-93` or `gh-93`. Not after
   `release/`, and not as a piece of a date (`2026-12-22-notes`, `2026/12/22`). What is
   left is still only a candidate: it links when the forge says that the
   repository has an *issue* by that number, and a pull request is not one.
5. **A prompt links by URL only, and only the project's own issues.** People paste
   links to other repositories' issues to compare. By hand, or by the agent's
   `linkIssue`, any issue on the same host can be linked: there somebody chose it.
6. **One link table for every tracker.** A link carries its tracker, so changing a
   project's tracker hides the links of the one before and deletes nothing.

### Rejected

- **The forge's REST or GraphQL API with a token of ours.** A second credential
  for something the CLI already does.
- **`gh issue list` and `gh issue view`.** One process and one request per issue,
  where the tab refreshes them all every minute. `gh api graphql` asks once.
- **Any number in a branch.** `v2.0-3` and `utf-8` would each ask, and small
  numbers nearly always exist: a wrong link is worse than a missing one, which is
  one paste away.
- **Asking for the project's remote once and storing it.** See 2.
- **Several trackers in one project.** One tab, one field and one list are simple
  because there is one answer to "where do this project's issues live".

## Consequences

- Without `gh`, or signed out of it, the tab says so and points to Settings. It
  does not offer another way in.
- A branch with the number at the end (`retries-93`) links nothing by itself.
- The transcripts are read in full once more at the first launch, to find the
  numbers and URLs that the indexer did not note before.
- When a project's repository changes, because an `upstream` was added or `gh repo
  set-default` run, the numbers in its branches are asked about again in the new
  one. What they linked before stays until it is unlinked.
- GitLab does not answer to a project's former path. After a rename there, the
  remote has to be changed before the tab works again.
- A new tracker is a name in the list, a way to say where a project's issues are,
  and the two questions the tab asks: "these ones" and "ones like this".
