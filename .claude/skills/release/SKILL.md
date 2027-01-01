---
name: release
description: Ship a stable release of factorai — list what changed since the last stable, close the guide's gaps, re-shoot outdated pictures, write the What's new page with its pictures and film, promote an alpha and check what was published (ADR-0064, ADR-0123). Use when asked to prepare, cut, start or announce a release, to promote an alpha, or to write a What's new page or a changelog.
---

# A stable release

A stable is an alpha, promoted. The work is everything that has to be true
**before** the promote: the guide covers what shipped, and the What's new page
is live. `promote.yml` refuses to run without that page (ADR-0123).

`CHANGELOG.md` and the version fields are written by the promote. Never edit
them for a release.

Merge what changes `.github/workflows` first, since it decides which alpha can be
promoted (step 5).

## 1. What is in it

```bash
git fetch origin --tags
LAST=$(node scripts/release/cli.mjs newest stable)
node scripts/release/cli.mjs notes "$LAST" origin/main     # the notes, as they will read
node scripts/release/cli.mjs newest alpha                  # the candidate
```

For each `feat:`, read the pull request's body (`gh pr view <n>`): it says what
the user gets, and its file list says whether it touched `apps/docs/docs`.

Then settle with the human, in one round of questions: which feature leads,
whether the release waits for anything, and which build to promote if more is
merged meanwhile.

## 2. The guide

One branch, `docs/release-X-Y`, holds steps 2 to 4.

- **Find the gaps.** For each feature, search the guide for the words the app
  shows. A page that describes a setting of a feature nobody introduced is a
  gap too: Chat had four sections in the guide and no introduction.
- **Check each claim against `specs/05-features.md`**, not against the pull
  request, which a later one may have changed.
- **Re-shoot everything**, since a change to the shell is in every picture:

  ```bash
  pnpm docs:shots
  git status --short assets/images
  ```

  Compare each changed image with the old one, by eye. Keep the ones where the
  app changed, and `git checkout` the ones where only a time moved. Update the
  alt text of the ones you keep.
- **On another system every picture changes**, because the font is the system's.
  0.59's were shot on Linux, so on macOS all 60 came out different and none showed
  a change in the app. Put old and new side by side, and keep only the ones where
  the app itself changed.
- **Never keep a re-shot `release-*` picture of an older release.** Its page is
  about the app as it was: `git checkout` those.
- To shoot one page, name the file in full, `pnpm docs:shots chat.shots`. The
  filter matches the whole path, so `chat` or `release` also matches the
  worktree's folder and shoots everything.

## 3. The What's new page

`apps/docs/docs/releases/vX-Y.mdx`, and its id in `apps/docs/sidebars.ts`,
newest first. Follow the last one.

- **`description` is the headline** of the GitHub release and the changelog.
  One plain sentence, naming what leads.
- Three to five highlights, the leading one first. Each has a picture, what it
  does for the reader, and a link into the guide. The rest go in "Also in X.Y".
- **Say when a default changed**, and when a feature is off until it is chosen.
- Link the download as `/?modal=download`.
- Pictures come from `tests/docs-shots/release-X-Y.shots.ts`, or are the
  guide's own. Nothing is taken from a real workspace.
- Use a film (the `Film` component, ADR-0124) for a flow over several steps, and
  a GIF for one gesture. Look at the frames before committing it:
  `ffmpeg -i <film>.mp4 -vf "fps=1/2,scale=900:-1,tile=2x5" -frames:v 1 sheet.png`.
- **A film stops the page's clock**, so nothing that waits for a timer appears by
  itself: focus, Monaco, a poll. Move the clock on while you wait, as `appears`
  in `release-0-60.shots.ts` does. Typing in the editor also needs the stub for
  `performance.getEntriesByName` from that file.

Build the site and look at the pages: `pnpm --filter @factorai/docs build`.

## 4. Merge, and wait for the page

Merge the pull request as the `pull-requests` skill says. Then:

```bash
gh run list --workflow pages.yml -L 1
curl -fsSL -o /dev/null "$(node scripts/release/cli.mjs whats-new-url X.Y.0)" && echo live
```

## 5. Promote

**The candidate has to have `main`'s workflows.** GitHub refuses to tag a commit
whose `.github/workflows` differ from `main`'s (ADR-0122), so a workflow merged
since the alpha means waiting for the next one:

```bash
ALPHA=$(node scripts/release/cli.mjs newest alpha)
git diff --stat "$ALPHA" origin/main -- .github/workflows   # must print nothing
git log --oneline "$ALPHA"..origin/main                     # what stays out
```

If a feature landed after the page was written, the page is updated first or an
earlier alpha is named.

**Ask before this step, every time**, with the alpha, the headline and the
notes. It publishes to every stable install and permanently deletes old alphas.

```bash
node scripts/release/cli.mjs notes "$LAST" "$ALPHA" \
  "$(node scripts/release/cli.mjs headline X.Y.0)"           # what will be published
gh workflow run promote.yml -f alpha="$ALPHA"
```

It takes about fifteen minutes. Wait with `gh run watch <id> --exit-status`, as
a background command.

## 6. Check what was published

- `gh release view vX.Y.0`: Latest, the headline and link on top, and the same
  kinds of asset as the release before.
- `curl -fsSL https://github.com/Nightbr/factorai/releases/latest/download/latest.json`
  names the version and every platform.
- `main` has `chore: bump to X.(Y+1).0`, and `pages.yml` ran after it.
- <https://factorai.build/docs/changelog> starts with the new version.

Tell the human what is published, with the links, and anything that is not
right. Then write down what went wrong in this skill, in the next pull request.
