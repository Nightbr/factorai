# `scripts/qa/` — agent-driven verification

Desktop verification tools, including Linux/X11 shell wrappers and the
[macOS and Linux terminal benchmark](#terminal-benchmark-on-macos-and-linux).

## What works

| Script | What it does | Verified |
| --- | --- | --- |
| `launch.sh` | `pnpm tauri dev` in background, polls `wmctrl` until the window appears, writes pid to `/tmp/factorai-qa.pid` | ✓ window in ~4–10s |
| `focus.sh` | Brings factorai to the front via `wmctrl -a` | ✓ |
| `screenshot.sh OUT.png` | Captures the active window via `gnome-screenshot` (fallback: `import`, `scrot`) | ✓ |
| `geometry.sh` | Prints `WIDTH HEIGHT X Y` of the content window | ✓ |
| `doc-shot.sh OUT.png` | A documentation image: 1440x900 of the client area, no frame, no shadow, no resampling. Launch with `VITE_FACTORAI_SCREENSHOT=1` first so the DEV badge is absent | ✓ README until 2026-10-01 (now scripted, ADR-0071) |
| `fixture-workspace.py build\|seed\|env` | Builds a **fabricated workspace** to photograph — four repositories with history, their Claude transcripts, and the workspace rows and groups that put them in the sidebar. Points the app at it with `CLAUDE_CONFIG_DIR` + `XDG_DATA_HOME`, so the real store and database are untouched | ✓ built and booted, 2026-09-21 |
| `redact.py IN OUT X,Y,W,H…` | Blurs regions before an image ships; `--probe` writes a coordinate grid to read the boxes off | ✓ |
| `drag.sh FX FY TX TY [STEPS]` | Press, step, release — a real pointer drag for the dnd-kit surfaces (session tabs, project rows). **Content-relative coordinates**, unlike `click.sh` — see below | ✓ project reorder, 2026-08-26 |
| `kill.sh` | Descends pgrep tree from launcher pid, kills children deepest-first; sweeps stray dev factorai subtrees | ✓ exit 0, no survivors |
| `_resolve_wid.sh` | Internal helper: picks the right factorai window from `wmctrl -lG` (skips the 10×10 phantom + outer frame) | — |
| `osc-probe.sh` | Boots a real `claude` in a PTY and prints the OSC sequences it writes — the re-check for F10's status rule | ✓ both modes, macOS 2026-08-18 |
| `osc-codex.py --out FILE` | Drives a real `codex` through ten scripted cases against a loopback model, with no account and no API call, and records its titles and OSC 7501 reports. See [the status investigation](osc-status.md#codex) | ✓ 10 cases, Linux 2026-12-22 |
| `f19-links.sh` | Prints one line per file-link case — run it *inside* a footer shell pane and the agent's terminal and click what it says should link (F19) | ✓ both surfaces, macOS 2026-09-16 |

## `f19-links.sh` — manual checks without X11

It drives nothing and only prints, so it is the same on macOS and Linux.
Paste it into a terminal **in the app**:

```bash
bash scripts/qa/f19-links.sh
```

Fifteen cases, each labelled `SHOULD link` or `should NOT link`: the compiler
shapes, a bare filename, an absolute path, a `~/` one, terraform's
`on main.tf line 42` (the file links, the line does not), a directory, a long
path for the wrap join — and the negatives that matter, a missing path, a
version string, a directory outside the project, a path with a space in it.

Every path comes off the terminal's own cwd, so it is equally valid in another
project, and the last case is the accepted limit: a `cd` inside the pane, whose
relative paths stop resolving because the recorded cwd is the *spawn* cwd.

Run it in **both** terminals. The bases differ per surface — the session's cwd
for the agent, the pane's own for a shell — and that is where a regression would
land. What this catches that `pnpm e2e` cannot: `path_kinds` answered by a real
filesystem, from output a real shell really wrote.

## Agent status probes

For the OSC 7501 capture matrix, live-model opt-in and offline replay, see
[the status investigation](osc-status.md). The default capture uses local
scripted responses with a real Claude CLI.

### `osc-probe.sh` — the title probe

Everything else here drives our app. This one interrogates the **CLI**, because
F10 reads session status out of the terminal title Claude Code writes (`✳` =
idle, any other glyph = working) and ADR-0015 accepts that undocumented
dependency only on the condition that re-checking it stays cheap.

```bash
scripts/qa/osc-probe.sh                       # boot only — no API call
scripts/qa/osc-probe.sh --prompt 'say hi'     # one real turn, so costs tokens
```

Booting is enough to see the idle marker. Seeing the *working* glyph needs a
turn, which is why that mode is opt-in and says so before it runs. Output is a
timeline plus a verdict, and it exits non-zero when the CLI stops matching what
F10 assumes:

```
t=  1.8  OSC 0  idle     '✳ Claude Code'
t=  6.1  OSC 0  working  '◐ Claude Code'
t= 10.0  OSC 0  idle     '✳ Session'
```

**Run it after a Claude update**, or on a platform we have not tried. It is the
Linux answer in particular: the Rust tests are fixture-only by design, which
proves the parser on every platform and proves nothing about the CLI on any of
them.

It runs in a throwaway directory so it never adds a transcript to a session list
you care about, and it strips `CLAUDE_CODE_*` from the child — an inherited
bypass-permissions mode changes what a turn does, and `CLAUDE_CODE_CHILD_SESSION`
switches transcript saving off, so a probe that inherits this machine's agent
environment is measuring something other than what the app does.

This probe also works on macOS and under Wayland without X11.

## Terminal benchmark on macOS and Linux

Use the usual desktop build prerequisites, Python 3.9+, Git, `ps` and
`/usr/bin/seq`. From a clean checkout, leave the window visible and
unobstructed, with no keyboard input or competing builds.

```bash
pnpm install --frozen-lockfile
python3 scripts/qa/terminal-bench.py
```

This builds an unbundled release executable under Cargo's `target/release`
with the `terminal-bench` feature and a QA-only renderer. It launches that
executable by path with the identifier `dev.factorai.bench`. Each repetition
gets a fresh home, XDG directories, agent configuration, database and empty
Git checkout. A local Python producer stands in for Claude. No agent turns,
telemetry, screenshots or installation are involved. Use a normal Tauri
build for packaging afterward.

The default is three repetitions, roughly 20 seconds each after the build.
Set `--runs N --out PATH` to change the count and destination. The runner
overwrites `target/terminal-bench.json` by default, saving after each run.
It exits nonzero on incomplete output. Inspect `runs[].rejected` and keep
the failed capture. Run `python3 scripts/qa/terminal-bench.test.py` for the
offline validator checks.

For Linux without a desktop, install Xvfb, xauth, D-Bus and a monospace font
alongside the WebKitGTK development packages. Run as an ordinary user.

```bash
dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24" python3 scripts/qa/terminal-bench.py
```

### Diagnosing a rejected replay

Run `python3 scripts/qa/terminal-bench.py --runs 1 --diagnose` in the
same environment. Use a separate `--out` path to retain the first
report. This adds work on both Rust threads. Exclude these runs from
timing comparisons.

During the million lines, `busy.replay.reader` measures what the
synthetic PTY returned and `busy.replay.flusher` measures the pieces
before IPC. Both start at the trigger and cover only the foreground
terminal. Each records bytes, a rolling hash, the number of repeated
carriage returns and the zero-based offset of the first extra CR
(`firstRepeatedCrAt`, null if absent). The counters span chunk boundaries.
If the run fails during replay, check the error record too.

Compare the two stages with the independently formatted reference.
A reader mismatch puts the difference upstream of the queue. With a
matching reader, check the flusher, then delivery and consumption.
Subtract `loaded.foreground.consumed` from `busy.foreground.consumed`
for bytes through the xterm callback. The foreground hash includes
the typing prefix, so the runner checks that separately.

The producer supplies CRLF explicitly in raw mode. Do not repair
duplicate CRs in the captured data. See [the macOS replay investigation](../../specs/10-performance.md#macos-replay-integrity-166).

### Comparing PTY transports

Pass `--compare --runs 4` to run eight windows per engine. The first
pair starts with base64 events, the second with the raw channel and so
on. Use the same command under Xvfb on Linux. Finish one platform before
starting the next on a shared host. Without `--compare`, every run uses
events. The runner builds once and selects the path for each fresh process.

The QA channel replaces only the data listener. Each raw message carries
the terminal and epoch as two 36-byte UUIDs, an eight-byte little-endian
cumulative offset and the original bytes. Tauri 2.12.7 uses the size of
the **whole message** to choose its delivery path. The receiver counts
`ArrayBuffer` messages below 1,024 bytes in `small` and the rest in
`large`. These counts restart on reload. Rust's `raw` and `events` count
channel sends and total chunks respectively across both renderers.

For each phase, `cpuPerChunk` divides CPU time by the number of chunks
sent in that phase. `sendUs` times framing or base64 encoding through the
return of the send call on the flusher thread. It excludes asynchronous
WebKit work. On Linux, `rendererUs` uses the run time of the WebKit web
process's main thread from `/proc/<pid>/schedstat` when a single such
child is identifiable. This includes xterm, other UI work and benchmark
checks. Treat it as total phase CPU per chunk. For a combined mean,
divide the sum of the phase deltas by the sum of their chunk counts.
`busyMiBPerSec` uses the million lines through the last write callback.

### Reading the report

Compare clean revisions on the same host, display and WebKit version. Keep
the JSON for each revision. See [P9](../../specs/10-performance.md#p9--repeatable-terminal-workload-126)
for the first baseline. Each run records the viewport, grid, raw samples,
cumulative Rust delivery counts and a nearest-rank summary.

1. The short producer prints one line and exits. Use the same dispatcher as
   the pooled terminals. Record spawn, data and exit in arrival order. Reject
   missing output and an exit that overtakes data separately.
2. Nine pooled tabs and one tabless routine share a checkout. Count Rust
   flusher wake-ups across the ten quiet PTYs for two seconds.
3. Inject 30 keys through xterm, waiting 50 ms after each observed frame.
   The three times per key start at synthetic input, excluding OS dispatch.
   They end at entry to `xterm.write` after IPC and decoding, its consumption
   callback, and a frame with the expected marker in the terminal DOM.
   The last uses `requestAnimationFrame` followed by a zero-delay timer.
   It estimates an opportunity to display the glyph, not physical paint.
4. Switch through the nine tabs twice. Time navigation until the target
   header and visible pooled host match at a frame opportunity.
5. Repeat typing while the other nine PTYs each produce a numbered 1,024-byte
   block every 20 ms. Reject any stream below 70% of that rate during typing.
   Drain the streams, then time the foreground trigger through the last
   xterm callback for `seq -f %.0f 1 1000000`, including process startup.
   Fixed formatting avoids scientific notation on macOS. The million lines
   occupy 7,888,896 bytes with CRLF.
6. After the comparable timing phases, hold writes for the nine hidden
   xterms. Each produces another 768 numbered KiB. Wait until within one
   8 KiB read of the shared 1.5 MiB limit, measure one foreground echo
   through consumption, then switch focus to a held terminal. At reveal,
   before releasing its writes, require the numbered `END` line from the
   earlier stream in the DOM. Release all nine. Reject a missing echo,
   an over-budget peak, or a nonzero balance.
7. Check lengths, ordered byte hashes, event and write counts, pending bytes
   and pool identity. The hash and DOM checks add overhead. Compare runs
   with the same instrumentation.
8. Start a footer shell with the local producer. Acknowledge the prompt
   and handshake, then hold three fragments spanning a UTF-8 character
   and an OSC title. Reload the renderer. The new xterm must show only
   the retained suffix with the title sequence consumed. Hold a final
   write and stop the shell. Require the killed exit and zero credit in use.

### Reading the typing trace

For each `quiet` and `loaded` phase, pair `samples[i]` with `draws[i]`.
The old sample columns still mean input to write, consumption and the
frame probe's final timer. The draw record adds these times in ms.

| Field | Observation |
| --- | --- |
| `start` | Input on the renderer's `performance.now()` clock |
| `drawMs` | Elapsed until xterm fires `onRender` with the marker in the DOM |
| `seenMs` | Elapsed until the benchmark's animation frame sees the marker |

Compute differences per key. The summary reports `consumeToDrawMs`,
`drawToProbeMs` and `probeToTimerMs`. The two frame callbacks can run in
either order. A probe that ran before xterm drew waits for another frame.
Neither observation times physical presentation.

`gaps` lists the start and end of timer intervals of at least 50 ms on
the same clock as `start`. Subtract 16 ms for drift. A phase includes
stream startup and drain. Compare the intervals to actual key windows
before attributing a delay to typing. `hiddenRenders` counts public
xterm render callbacks on the other nine terminals during the key loop.
Some selection and scroll work bypasses that callback.

For native profiling, use a separate run with WebKit's Timelines
instrument and look between the `p9-load-start` and `p9-load-end`
timestamps. The first burst can stall just **before** the start marker,
so keep the preceding 250 ms. Inspect the stack for synchronous layout,
alongside script and garbage collection events. Avoid adding nested
timeline durations together.

The driver gives every window a fresh cache. For the Mesa comparison
in [the Linux findings](../../specs/10-performance.md#linux-typing-trace-161),
use a disposable copy of the runner. Set `MESA_SHADER_CACHE_DIR` in
`capture`'s child environment to an empty temporary directory outside
the benchmark home. Run twice with that directory, then repeat with a
fresh directory for each pair. Keep the two conditions separate from
the normal benchmark. An environment variable set only in the parent
shell will not reach the child.

### Counters and memory

Through the million-line phase, `readerPeakBytes` measures the largest
unsent buffer for one reader and `xtermPeakBytes` counts writes pending
across the pool. In the raw phases, `streamPeak` and `windowPeak` include
both unsent and unconfirmed bytes. `flightPeak` counts only the latter,
including IPC, xterm and receipts in transit. `charged` samples the current
window balance. These counters measure decoded bytes and exclude allocator
and WebKit overhead. RSS samples cover the app PID every 500 ms,
excluding WebKit helpers and child processes. Delay beyond a 16 ms interval
is a stall proxy and includes scheduling effects. Use a profiler to attribute
long delays. Compare timings with the [P3 budgets](../../specs/10-performance.md#p3--budgets).
The JSON field `overProposedTarget` retains its original name for comparison
with earlier captures. Timing overruns are informational. Output integrity
and delivery limits are checked independently.

## Window automation targets the dev build

The launch, input, screenshot and kill scripts target the **dev** build specifically. A release factorai is usually open on the same desktop — it is where the user actually works, and the `claude --resume` PTYs under it are live agent sessions, quite possibly the one driving this loop. It has the same process name and its children have the same argv, so name matching alone would put the wrong window under the cursor and the wrong process under `kill -9`.

Two markers keep them apart, and both are set by the build itself rather than configured here:

- **Window title.** A debug build titles itself `factorai DEV` in `setup()` (`src-tauri/src/lib.rs`, `#[cfg(debug_assertions)]`). `launch.sh`, `_resolve_wid.sh` and everything downstream of it match that, not a bare `factorai`. The header carries the same marker visually (`components/layout/DevBadge.tsx`) — a screenshot without the violet `DEV` pill is a screenshot of the wrong app.
- **Executable path.** A debug binary runs out of this repo's `target/`; an installed one never does. `kill.sh` resolves `/proc/PID/exe` (macOS: `ps -o comm=`) before signalling anything, and reaches `claude` PTYs only through such a parent's subtree.

This is enough to verify the **boot phase** — does the app start, does the first paint look right, do the projects appear in the sidebar. Catches `WebKitGTK / WebGL / PTY-flood` regressions in the boot path.

Use `FACTORAI_DEVTOOLS=1` before `launch.sh` to keep DevTools auto-open — handy when you want the DOM inspector available in the same session. Without the env var, devtools stay closed (cleaner screenshots).

## Synthetic input: it works here (corrected 2026-08-15)

**This section used to say the opposite.** It claimed WebKitGTK drops synthetic XTest input before React sees it, called that a deliberate anti-clickjacking feature, and built a two-option "what to do instead" on top. That is **wrong on this machine**, and it was wrong for long enough to steer QA strategy away from an approach that works.

What was actually done with plain `xdotool`, in one session: clicked the sidebar's *Add project* button, drove the GTK folder chooser it opened, clicked a file in the tree to open the viewer, clicked the viewer's zoom-in twice and read the readout change, and clicked *Copy image* and then confirmed `image/png` on the X clipboard. None of that is a window-decoration click; all of it is WebView content.

| Script | Status |
| --- | --- |
| `click.sh X Y` | ✓ reaches React — but its origin is **not** the content area, see below |
| `key.sh KEYS` | ✓ — sends through XTest after activating the window, and asserts by **pid** that factorai actually holds focus before sending |
| `type.sh "text"` | ✓ same as `key.sh` |

**Both of those scripts used `--window` until 2026-08-27**, which is the XSendEvent path this section says is filtered — so for months neither could put a character into the WebView, while the table above marked them ✓. Found by trying to rename a sidebar group: the inline editor kept its selected default text and never saw a keystroke. They now activate the window and send through XTest, and they refuse to send at all if the focused window belongs to another pid.

**A popup dismisses itself if you activate the window before clicking it.** `click.sh` and `drag.sh` both call `xdotool windowactivate --sync`, which is right for the first click of a sequence and wrong for the second: activating while a Radix menu is open closes the menu, so the click lands on whatever was behind it. For a click *inside* an already-open menu, skip the activation and click by absolute coordinate — the window is already focused, and the pid assertion still holds. The same applies to `screenshot.sh`: `gnome-screenshot` takes focus, so a capture between opening an inline editor and typing into it will blur the editor.

**`--window` is filtered, `windowactivate` + XTest is not.** That is the whole of the rule, and it is why the two paragraphs above exist.

**`click.sh`'s coordinates are frame-relative, not content-relative** (measured 2026-08-17). Its doc comment says "relative to the top-left of the factorai content area". That is wrong: `_resolve_wid.sh` reports the origin `wmctrl -lG` gives for the **decoration** window, while `xwininfo -id <wid>` reports the client area, and on X11 + Mutter here those differ by **(47, 73)**. Two consequences:

- everything lands 47px right and 73px below where you aimed — enough to hit the row under the one you meant, which is exactly how a click meant for `factorai` selected `zack-health-planner`;
- the **top 73 rows of the content area are unreachable**, since reaching them needs a negative argument. The session header and the panel's tab strip both live there.

Until the script is fixed, click those by absolute coordinate off `xwininfo`:

```bash
read -r WID DEC _ _ _ _ < <(scripts/qa/_resolve_wid.sh)
CX=$(xwininfo -id $WID | awk '/Absolute upper-left X/{print $4}')
CY=$(xwininfo -id $WID | awk '/Absolute upper-left Y/{print $4}')
xdotool mousemove --sync $((CX + X)) $((CY + Y)); xdotool click 1
```

To convert a full-window screenshot to those `X`/`Y`: the client area starts at **(48, 72)** in the capture, so subtract that from what you measured.

**`drag.sh` does not have this bug**, deliberately — it resolves its origin from `xwininfo -id <wid>` rather than from `wmctrl -lG`, so its coordinates really are content-relative and the top 73 rows are reachable. It is the shape `click.sh` should take when C7 is settled, and it is worth reading before fixing that one. It also asserts focus by **pid** before pressing, which `click.sh` does not do at all.

**Do not read this as "synthetic input is fine".** It is sharp in a way that has already cost something real: a stale window origin once sent a click into the user's Slack and opened an emoji picker on a live conversation. Before every click, in the same shell invocation:

1. re-resolve geometry with `xwininfo -id <wid>` — never reuse coordinates across tool calls, the window moves;
2. assert the target owns the focus. Compare **PIDs**, not window titles: `xdotool getactivewindow getwindowpid` against the dev binary's pid. A GTK dialog's autocomplete popup is a different window id with no name, so a title check fails there while a pid check holds.

When GUI verification isn't essential, prefer **Playwright against `pnpm vite:dev`** — it cannot touch anything outside its own browser. That lane is no longer "deferred, write when needed": it exists, with 75 smoke tests. `ydotool` (Linux `uinput`, needs sudo and a setuid daemon) remains unnecessary.

**A screenshot can lie about all of this.** With the screen locked, `gnome-screenshot` returns an all-black PNG and reports success. The tell is `xdotool getactivewindow` failing with `XGetWindowProperty[_NET_ACTIVE_WINDOW] failed`; check `Image.getextrema()` before trusting a capture.

## Typical loop

```bash
# Boot, capture, tear down.
scripts/qa/launch.sh
scripts/qa/screenshot.sh /tmp/qa-boot.png
scripts/qa/kill.sh
```

```bash
# With devtools for debugging.
FACTORAI_DEVTOOLS=1 scripts/qa/launch.sh
scripts/qa/screenshot.sh /tmp/qa-debug.png
scripts/qa/kill.sh
```

## Documentation images

**`doc-shot.sh` grabs the whole screen and crops, rather than reusing
`screenshot.sh`.** `gnome-screenshot -w` includes the decoration *and* the
compositor's drop shadow, and the shadow's width is reported nowhere — so
cropping the client area out of that capture means guessing a margin, and a wrong
guess ships a README image with a slice of desktop in it. That is exactly what
happened on the first attempt. A full-screen grab needs no guess: the client area
sits at the absolute coordinates `xwininfo` reports. The trade is that it fails
loudly on a scaled display rather than quietly producing a soft image.

It also resizes the window instead of resampling the capture. The app is 12px and
14px type throughout, and scaling a screenshot down turns the sidebar to mush.

**An image that ships gets its private names blurred**, and the `app-screenshot`
skill owns that checklist — what to blur, what to leave legible, and why framing
the shot to avoid the problem beats blurring it away.

**Better still, photograph a workspace with nothing to blur.**
`fixture-workspace.py` builds one: `billing-api`, `docs-site`, `homelab` and
`recipes`, in the groups `Pro` and `Side projects` — the same invented world the
site's hero mock draws (`apps/docs/src/mock`) — with git history a graph can
draw, a dirty tree for Changes, eight transcripts, and one routine. The app is
pointed at it by two variables and writes nothing outside it:

```bash
scripts/qa/fixture-workspace.py build
eval "$(scripts/qa/fixture-workspace.py env)"     # CLAUDE_CONFIG_DIR, XDG_DATA_HOME
VITE_FACTORAI_SCREENSHOT=1 scripts/qa/launch.sh   # first boot: creates the db
scripts/qa/kill.sh
scripts/qa/fixture-workspace.py seed              # projects, groups, routine
VITE_FACTORAI_SCREENSHOT=1 scripts/qa/launch.sh
```

Two boots, because `seed` writes into the database the migrations create. The
indexer only parses a directory once its project is in the workspace (migration
`0004`), so the sessions appear on the second one.

**`CLAUDE_CONFIG_DIR` had to be added to `turbo.json`'s `globalPassThroughEnv`**
for this to work under `pnpm dev` — turbo strips everything it is not told to
keep, so the app honoured the variable when run directly and silently ignored it
under the dev task. That was a real bug for anyone with a non-default config
directory exported, not only for this fixture.

**What the fixture cannot show is a signed-in agent.** Opening a session spawns
`claude --resume` in the fixture's config directory, where no account is set up,
so the pane shows the trust prompt and then a sign-in screen. Running `claude`
once interactively with `CLAUDE_CONFIG_DIR` pointed at the fixture store is the
fix, and it is a human's job at the keyboard.

## Tooling deps

- `wmctrl` (X11 window management) — `apt install wmctrl`
- `gnome-screenshot` (GNOME default) — preinstalled on most GNOME distros
- `xdotool` (only useful for window decoration clicks / cursor movement) — `apt install xdotool`

Wayland users: swap `wmctrl` for `swaymsg` / `gnome-screenshot` for `grim`.
Not currently supported.
