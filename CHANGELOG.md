# Changelog

Stable releases, newest first. Written by `promote.yml` from the `feat:` and `fix:` commits each
release adds (ADR-0064); alphas are listed only on their GitHub prereleases.

Releases before 0.49.0 are on [GitHub](https://github.com/Nightbr/factorai/releases).

## 0.60.0 — 2027-01-01

factorai 0.60 lets you create, rename, duplicate, copy, paste and delete files from the file tree, opens the session's menu from its tab, and shows the images that a reply in Chat names.

The highlights, with pictures: [What's new in 0.60](https://factorai.build/docs/releases/v0-60).

### Features

- a reply in Chat shows the images it names (#282)
- right-click a session tab for the session's menu (#289)
- rename a file or folder from the file tree (#292)
- delete files and folders from the file tree, to the trash (#293)
- new file and new folder from the file tree (#294)
- duplicate files and folders from the file tree (#295)
- copy files from the file tree to the system clipboard (#296)
- paste files from the system clipboard into the file tree (#297)

### Fixes

- reading a reply in Chat clears its unread mark (#281)
- a long custom answer in Chat reaches the agent (#290)
- the example pull request of a CLI's help is no longer linked to a session (#300)
- unsaved edits survive switching tabs, and Save writes them (#291)
- the file menu keeps its shape with no session open (#299)
- a stack of more than 20 pull requests is drawn whole (#301)
- an answer from gh or glab is not lost to another program (#302)
- no command waits for a program that holds its output open (#303)

## 0.59.0 — 2026-12-28

factorai 0.59 adds Chat, a second view of the same live session, shows how much of each agent's plan is used, and draws pull requests that sit on each other as one stack.

The highlights, with pictures: [What's new in 0.59](https://factorai.build/docs/releases/v0-59).

### Features

- link a pull request to a session from its transcript, by hand or by the agent (#222)
- switch between chat and terminal in Claude Code and Codex sessions (#212)
- dictate a message in Chat (#223)
- arrows move between questions in Chat (#230)
- complete skill names in Chat by typing / (#226)
- your message in Chat is a bubble at the right, with its copy and time on hover (#243)
- Chat can use the full width of the session, with a Chat width setting (#244)
- Chat says how long a turn took and folds it to its answer (#247)
- move the update badge and zoom to the right panel's footer (#238)
- show how much of each agent's plan is used, at the foot of the sidebar (#248)
- see a limit's usage over time, and whether it lasts until the reset (#256)
- show usage as a circle around each agent's logo (#262)
- Chat queues the messages you send while the agent is busy (#260)
- a copied error report has the stack, and what the app was doing (#268)
- pull requests that sit on each other show as one stack (#265)
- attach any file to a Chat message, also from outside the project (#272)

### Fixes

- a merged pull request is purple, and one dot on the panel tab says how it stands (#211)
- the panel follows a worktree an agent reaches through ~/ or $HOME/ (#216)
- the panel follows a worktree whose path has a space in it (#218)
- a worktree reached through a symlink links its branch's issue to the session (#219)
- renaming a profile in Settings works, and Escape cancels only the rename (#221)
- the panel follows a Codex session into the worktree it works in (#220)
- Chat no longer shows Claude Code's own messages as if you typed them (#224)
- Chat shows when a background task ends while Claude Code is working (#228)
- Chat shows the images a tool returned (#229)
- Chat shows a question Claude Code has not saved yet (#227)
- Chat shows the images you sent and accepts a pasted one (#234)
- Terminal fits its pane after a resize in Chat (#236)
- macOS releases build again (#237)
- Chat keeps the conversation in one timeline (#235)
- a select marks its chosen option at the end of the row (#240)
- Chat drops the Open Terminal button above the composer (#239)
- a shortcut's reset and unbind sit left of its chord, so every chord ends on the same edge (#242)
- Chat sends while a background script, agent or server still runs (#245)
- choosing Chat with Enter leaves no line break in the message (#264)
- a resize the browser puts off to the next frame no longer shows as "Unexpected error" (#269)
- clicks in a running session still work after the window reloads (#273)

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
