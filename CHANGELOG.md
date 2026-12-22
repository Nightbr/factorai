# Changelog

Stable releases, newest first. Written by `promote.yml` from the `feat:` and `fix:` commits each
release adds (ADR-0064); alphas are listed only on their GitHub prereleases.

Releases before 0.49.0 are on [GitHub](https://github.com/Nightbr/factorai/releases).

## 0.58.0 — 2026-12-22

factorai runs natively on Windows, pull requests and issues from GitHub, GitLab and Linear sit beside the session, and unread replies are marked.

The highlights, with pictures: [What's new in 0.58](https://factorai.build/docs/releases/v0-58).

### Features

- show Claude permission requests and questions while background work runs (#135)
- read a checkout's pull requests through gh, storing no credential (#136)
- the panel's tabs are icons, the active one named, with a count on Changes (#137)
- Settings › Integrations shows gh's state and types its sign-in into a terminal (#138)
- the panel lists the pull requests on the checkout's branch, with their checks (#139)
- show unread session replies and read them without restarting an agent (#140)
- jump to the next session needing attention (#141)
- GitLab checkouts list their merge requests through glab, with pipeline jobs and merge status (#145)
- bound terminal output and reserve capacity for the focused pane (#146)
- show an amber activity icon while a background command runs (#153)
- the command palette runs actions, with their shortcuts, from the keymap registry (#151)
- a crash costs one surface, not the whole window (#180)
- say what failed and why in a toast (#183)
- connect Linear in Settings, with the key in the system keychain (#182)
- an Issues tab with the Linear issues a session is about (#184)
- link the issues a session's branch and prompts name (#185)
- an agent links the issue it works on to its session (#186)
- the unread ring takes the colour of the mark it surrounds (#188)
- a project's GitHub issues in the Issues tab (#191)
- a project's GitLab issues in the Issues tab (#193)
- Settings › About links to the guide and the changelog (#195)
- a notification when a session is blocked on a decision, and none for a finished turn by default (#198)
- run factorai natively on Windows with optional WSL workspaces (#120)
- Codex sessions say when and why they are blocked, startup prompts included (#202)

### Fixes

- preserve terminal output from startup through exit (#144)
- show Codex sub-agents as read-only transcripts under their parent (#149)
- keep session rows steady and pulse the status mark for unread replies (#150)
- even out the gap around pull request cards in the panel (#156)
- avoid redundant selection redraws in hidden terminals (#164)
- keep the unread ring steady and render the latest reply as markdown (#165)
- emit exact CRLF bytes in the synthetic terminal benchmark (#169)
- show whether Claude's turn is over when a background command outlives it (#170)
- recognise background commands that replace Claude’s Bash shell (#171)
- keep reported background commands protected after 30 minutes (#175)
- surface pending Codex approvals in session status (#179)
- a larger Settings window, so Integrations scrolls less (#196)
- side panel tabs all show their names or none, so selecting one never moves the others (#197)
- menus highlight quietly and import rows stay on one line (#199)
- looking at a reply that ends in a link or other markdown clears its unread ring (#204)
- request labels sit on the same baseline as the title beside them (#209)
- a background test run keeps its waveform when a test opens a throwaway port (#205)

## 0.57.0 — 2026-12-20

Desktop notifications when a session needs you, a Routines page for every project, and a command palette on Mod+K.

### Features

- switch to session tab 1–9 with Mod+digit, configurable as one row (#73)
- a routine can open its session in a tab (#83)
- a session waiting on its own background script gets a calm hollow-amber mark instead of amber (#85)
- a desktop notification when a session you are not looking at needs you (#112)
- a Routines page for every project, reached from the sidebar, with the sessions routines started (#114)
- Mod+K opens a command palette for sessions, projects and routines (#115)

### Fixes

- Option alone cannot bind the tab digits on macOS (#74)
- a checkout switch does not carry another checkout's open file (#76)
- load Codex session titles on first detection (#78)
- list a project's sessions in the same order in the sidebar and on the project page (#84)
- stop a checkout root open in the viewer from aborting the app (#82)
- a Ctrl/Cmd-click on a link opens it once, not twice, in Claude Code (#81)

## 0.56.0 — 2026-11-02

### Features

- Shift+Enter adds a line break in the terminal instead of sending the prompt (#67)
- reveal in Finder / file manager from the tree menu and the viewer tabs (#69)
- choose the AWS profile that decrypts a SOPS file keyed by AWS KMS (#70)

## 0.55.0 — 2026-10-12

### Fixes

- the Linux AppImage renders on Mesa 25+, with @tauri-apps/cli 2.12.1 no longer bundling libwayland-client (#66)

## 0.54.0 — 2026-10-09

### Features

- project tiles hash the display name to a curated 22-swatch palette (#63)
- a light theme, chosen in Settings → Appearance or following the OS (#57)

### Fixes

- the viewer's editor shows the re-read file, not the text it was leaving (#62)
- + no longer reopens a session whose transcript moved to a worktree (#60)
- project tiles never collide within a workspace, on a 30-swatch white-ink palette (#64)

## 0.53.0 — 2026-10-04

### Fixes

- a session indexed before its first message keeps the id as its title
- the crash screen's report opens the bug form

## 0.52.0 — 2026-09-27

macOS builds are now signed with a Developer ID and notarized: factorai opens on first launch with no right-click → Open or xattr step, and updates install without the App Management prompt. Because the signing identity changed, macOS asks for folder access and App Management one last time on this release. Allow them once and they stay allowed from here on.

### Features

- macOS releases are Developer ID signed and notarized

### Fixes

- the hero pins from the first pixel; skip stays through every step

## 0.51.0 — 2026-09-27

### Features

- import from Codex, and one import dialog for every door
- the first run is a centred hero with two amber doors
- the first-run doors are tiles at the optical centre

## 0.50.0 — 2026-09-26

### Features

- a toast primitive, and a failed update says so
- scripted illustrations for the guide

### Fixes

- a panel drag no longer re-renders the app or resizes the PTY per frame
- the alpha pointer's manifest names the alpha's own download URLs
- a first session open paints its header before it builds the terminal
- the Confirmations note no longer says quitting always asks
- a session that cannot start no longer blames claude
- the profile badge names the session's own agent
- the confirmations say an agent is working, not Claude
- a terminal selection can be copied
- isCopyChord is module-private
- a menu never draws two separators in a row

## 0.49.0 — 2026-09-23

The first release with two update channels. Stable, which you are on, is now promoted by hand from an alpha that has already shipped. To get every build as it lands, switch to Alpha in Settings > Advanced.

### Features

- alpha builds itself from green main, stable is a promoted alpha

### Fixes

- the alpha pointer job runs although the installer job is skipped
