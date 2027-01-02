---
name: factorai
description: A calm dark control room for supervising coding agents.
colors:
  background: "oklch(16% 0.008 250)"
  foreground: "oklch(96% 0.004 250)"
  card: "oklch(18% 0.008 250)"
  popover: "oklch(18% 0.008 250)"
  secondary: "oklch(22% 0.008 250)"
  secondary-foreground: "oklch(82% 0.006 250)"
  muted: "oklch(20% 0.008 250)"
  muted-foreground: "oklch(56% 0.006 250)"
  border: "oklch(25% 0.008 250)"
  input: "oklch(22% 0.008 250)"
  primary: "oklch(81.3% 0.165 75)"
  primary-foreground: "oklch(16% 0.008 250)"
  destructive: "oklch(58% 0.22 25)"
  dev: "oklch(68% 0.19 300)"
  done: "oklch(64% 0.19 292)"
  status-working: "oklch(68% 0.17 150)"
  status-waiting: "oklch(81.3% 0.165 75)"
  status-stopped: "oklch(55% 0.01 250)"
  status-background: "oklch(68% 0.16 255)"
  status-unknown: "oklch(55% 0.01 250)"
  lane-0: "oklch(70% 0.15 255)"
  lane-1: "oklch(72% 0.16 145)"
  lane-2: "oklch(68% 0.19 25)"
  lane-3: "oklch(70% 0.17 300)"
  lane-4: "oklch(74% 0.13 195)"
  lane-5: "oklch(78% 0.15 65)"
  lane-6: "oklch(72% 0.17 340)"
  lane-7: "oklch(76% 0.16 115)"
  terminal: "oklch(16.3% 0.009 264)"
  terminal-foreground: "oklch(87.1% 0.005 286)"
  git-added: "oklch(69.6% 0.17 162.48)"
  git-modified: "oklch(76.9% 0.188 70.08)"
  git-deleted: "oklch(64.5% 0.246 16.439)"
  git-renamed: "oklch(68.5% 0.169 237.323)"
typography:
  title:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 500
    lineHeight: "20px"
    letterSpacing: "normal"
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
    letterSpacing: "normal"
  label:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: "16px"
    letterSpacing: "0.05em"
  mono:
    fontFamily: "JetBrains Mono, Fira Code, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
    letterSpacing: "normal"
rounded:
  chip: "4px"
  sm: "4px"
  md: "6px"
  lg: "8px"
  full: "9999px"
spacing:
  hair: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.title}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
    height: "32px"
  button-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.secondary-foreground}"
    typography: "{typography.title}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
    height: "32px"
  button-outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    typography: "{typography.title}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
    height: "32px"
  icon-button:
    backgroundColor: "transparent"
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.sm}"
    padding: "2px"
    size: "14px"
  icon-button-hover:
    backgroundColor: "transparent"
    textColor: "{colors.primary}"
  input:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
    height: "32px"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.muted-foreground}"
    typography: "{typography.mono}"
    rounded: "{rounded.chip}"
    padding: "1px 4px"
  menu-item:
    backgroundColor: "transparent"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "4px 8px 4px 28px"
    height: "28px"
  menu-item-highlighted:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.foreground}"
  session-tab:
    backgroundColor: "transparent"
    textColor: "{colors.muted-foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "30px"
  session-tab-active:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.foreground}"
    typography: "{typography.title}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "30px"
---

# Design System: factorai

## Overview

**Creative North Star: "The Control Room"**

factorai is a dark console you sit in front of all day while agents work. Its
job is not to be looked at; its job is to be glanced at. Everything is arranged
so that a developer returning to the window after twenty minutes away can tell,
without reading, which sessions are still working, which one wants them, and
which stopped. That is why the surface is quiet almost everywhere: a control
room where every panel glows is a control room where nothing means anything.

The system is built from four near-black lightness steps at one hue (250) and a
single warm accent. Colour is spent, not applied. Amber means *your move* —
it is the accent, the ring, the brand mark and the `waiting` status, all at the
same value, so the one thing that asks for the human always looks the same.
Green means working, grey means inert, purple means it landed, violet means this
is the development build. Every other hue in the app is categorical rather than semantic: the
commit graph's eight lane colours mean only "not the same as my neighbour".

Density is deliberate and non-negotiable. Rows are 28–30px, type has exactly two
sizes, chrome heights are fixed rather than derived from their tallest child, and
icon affordances paint no background at any time. The reference points are
Linear's construction discipline and Factorio's palette; the anti-reference is a
16px-body web app with generous padding, which at this row count reads as a
different, chunkier application borrowed from elsewhere.

**Key Characteristics:**

- Dark-first: the dark theme is the identity, not a mode; a light theme exists
  and is a translation, never a tint.
- Two type sizes, 14px and 12px, with no third step.
- One accent, used where the human must act — and almost nowhere else.
- Flat: depth is four lightness steps and a hairline border.
- Quiet until asked: affordances appear on hover; only state stays lit.
- Machined chrome: explicit heights, hairline dividers, no decoration.

## Colors

A single near-neutral cool-grey ramp at hue 250, cut once by a warm amber, with
a small set of signal and categorical hues that never leave their jobs.

### Primary

- **Factorio Amber** (`oklch(81.3% 0.165 75)` / `#FFB020`): the accent, the focus
  ring, the brand mark's `F`, and the `waiting` status — one value for all four
  on purpose. It appears on primary buttons, on the icon that has just been
  hovered, on a selected item's marker, and on the session that wants you. The
  light theme uses a darker step (`oklch(58% 0.17 75)`) because `#FFB020` on a
  98% ground is unreadable; **one brand amber does not mean one token value in
  every theme.**

### Secondary

- **Session Green** (`oklch(68% 0.17 150)`): `working`. A steady mark. No
  session mark animates, unread replies included (Status Dot below).
- **Inert Slate** (`oklch(55% 0.01 250)`): `stopped`. Nearly colourless by
  design. This state asks nothing of you, so it gets the least colour in the app
  — it took over the grey that the deleted `idle` state left behind, after
  spending a year as the loudest red on screen.

### Tertiary

- **Build Violet** (`oklch(68% 0.19 300)`): the development-build marker, and the
  one hue nothing else in the palette uses. A release window and a dev window are
  otherwise identical on screen, and confusing them costs a live session.
- **Landed Purple** (`done`, `oklch(64% 0.19 292)`): work that is finished and in,
  which is a merged pull request and a completed issue, on the icon, the state
  word and the PR tab's dot. It is worth a hue because it is worth noticing: a
  session whose PR merged can be closed. It is darker and bluer than Build
  Violet, which keeps its own token, and it is never a session status.
- **The lane scale** (`lane-0`…`lane-7`): eight categorical hues for the commit
  graph's rail, chosen for legibility at a 6px pitch, for adjacent-pair contrast
  including the wrap from 7 back to 0, and for hue spacing wide enough to survive
  both themes. They deliberately reuse hues the semantic tokens hold; the rail is
  not a signal surface, so the overlap costs nothing.
- **The project tiles** (`lib/icon.ts`, ADR-0072, ADR-0073): 30 categorical
  swatches for the initials tile beside a project's name — fifteen hand-spaced
  oklch hues, each at a deep weight (`oklch(45% 0.12 h)`) and a vivid one
  (`oklch(56% 0.17 h)`), both with near-white initials. Picked by hashing the display
  name, so the same name draws the same tile in every checkout. The band
  around amber is empty on purpose: the `waiting` badge sits on the tile's
  corner, and a tile that was itself amber would always look like your turn.
  Fill and ink are fixed values, not tokens, so the pair holds in both themes.
  Within one workspace two projects never share a tile while the palette has
  room: a collision bumps the later project, by `id`, seven slots on
  (ADR-0073).

### Neutral

- **Console Black** (`oklch(16% 0.008 250)`): the app ground.
- **Panel Charcoal** (`oklch(18% 0.008 250)`): raised chrome — the sidebar, the
  top bar, popovers and menus. Two lightness points above the ground is the whole
  elevation cue.
- **Pressed Graphite** (`oklch(22% 0.008 250)`): a selected row, an active tab,
  an input's field.
- **Hairline** (`oklch(25% 0.008 250)`): every divider and border in the app, and
  the shell's own outline against the desktop.
- **Mercury** (`oklch(96% 0.004 250)`): focused text — a selected row, a hovered
  row, the thing you are reading now.
- **Resting Text** (`oklch(82% 0.006 250)`): repeated text at rest — a commit
  subject, a filename in a list.
- **Metadata Grey** (`oklch(56% 0.006 250)`): counts, SHAs, timestamps, section
  headers, and every icon affordance at rest.
- **Terminal Well** (`oklch(16.3% 0.009 264)`, text `oklch(87.1% 0.005 286)`):
  the agent's PTY, a shell and the sub-agent transcript. A hair deeper and cooler
  than the ground, so a pane full of output reads as a well rather than as
  chrome. xterm cannot read a variable, so `components/terminal/themes.ts` reads
  these and hands xterm hex.

### Content colours

- **Git hues** (`git-added`, `git-modified`, `git-deleted`, `git-renamed`): what
  git says about a path — `A`/`U`, `M`, `D`/`C`, `R` — and the graph's tag and
  remote chips. They are content, not signals: green here is not `working`, and
  none of them asks anything of you.

### Light Theme

Selected in Settings → Appearance (`system` by default, following the OS). It is
a translation of everything above, never a tint: every token has its own value
on `[data-theme="light"]`.

- **Ground and chrome** go up rather than down: the ground is `oklch(98% 0.004
  250)`, while card, popover and the terminal well are white. Depth is still
  steps of lightness and a hairline (`oklch(88% 0.006 250)`).
- **Amber** is `oklch(58% 0.17 75)` (`#B36600`) — see § Primary. `waiting` takes
  it too, because it *is* the accent.
- **Status, git and lane hues** drop roughly 15–20 lightness points: `working`
  and `background` to 55%, `done` to 50%, the git hues to about the Tailwind 700 steps, the
  lanes to 50–58%. A dot that reads on near-black at 68% is a pale smudge as text
  on white. The lanes were judged at a 6px pitch on 2026-10-07 and held.
- **The terminal** keeps xterm's ANSI defaults in dark and uses a palette made
  for white paper in light (GitHub's Primer light colours): xterm's default
  `white` and `yellow` vanish on a light ground.
- **The editor** is `factorai-light`, restating `factorai-dark`'s roles against
  the light ladder, with the diff at a ground's weight rather than `vs`'s lime.

### Named Rules

**The One Amber Rule.** Amber means *the human's turn*. It is the accent, the
ring, the mark and the `waiting` status at a single value, and it must not be
spent on decoration, on a chart series, or on a state that resolves itself. If
two ambers would ever sit three percent apart on screen, one of them is wrong.

**The Focus-Not-Default Rule.** Full `foreground` is a focus, not a default. Text
repeated down a list rests at `secondary-foreground` and takes `foreground` from
its row's hover; a *selected* row keeps `foreground` permanently, because
selection is a state and not a hover. A column where every row is at 96%
lightness has no focus at all.

**The Chrome-Is-One-Colour Rule.** The previous rule is about rows in a list, not
about chrome. Top-bar icons are all one colour, and a toggled-on control does not
brighten: state that a surface already shows needs `aria-pressed`, not a second
colour.

## Typography

**Body Font:** Inter (with `system-ui`, `sans-serif`)
**Mono Font:** JetBrains Mono (with `Fira Code`, `monospace`) — terminal, SHAs,
paths, chips
**Display Font:** none. There is no hero on any surface in this product.

**Character:** Grid-fit Inter at 14px, with `rlig` and `calt` on. At this size
FreeType snaps stems to whole pixels, which makes the face read denser and
squarer than its outlines actually are — that density is the app's voice, and the
brand lockup has to condense 6% to imitate it at large sizes.

### Hierarchy

- **Title** (500, 14px/20px): tab labels in all three strips, sidebar project and
  session rows, commit subjects, menu items, buttons. Anything you read to
  navigate.
- **Body** (400, 14px/20px): the same size, unweighted — prose in dialogs,
  settings descriptions, viewer content.
- **Label** (500, 12px/16px, +0.05em, often uppercase): metadata, status,
  section headers. `PROJECTS`, a turn count, `missing`, the indexer line, chip
  text.
- **Mono** (400, 12px/16px): terminal output, SHAs, file paths, branch chips.

### Named Rules

**The Two Sizes Rule.** There are exactly two type sizes and 14px is the floor
for anything you read to navigate. There is no 13px step and there must not be
one, so the only question a new string raises is which of the two it is.
Hand-written sizes (`text-[11px]`) are how the scale erodes; the single standing
exception is a 16px avatar's initials.

**The Shrink-The-Padding Rule.** Making a component denser means reducing its
padding, never its labels. A menu row is tightened from 32px to 28px by its
`py-*`, and its item text stays at 14px.

**A menu rule separates two groups, or it is not drawn.** The separator in
`@factorai/ui`'s context and dropdown menus hides itself when it would be first,
last, or directly after another rule, so a menu assembled from optional blocks
never shows a double line where a block is absent.

## Layout

A fixed three-column desktop shell inside a bordered window: **sidebar** (resizable, ~288px default, collapsible to a 48px rail) · **session area** (flex, min-width 0) · **file panel** (resizable, collapsible to nothing). The shell itself draws a hairline border on its sides and bottom only — the titlebar caps the top — which is what gives the window a defined silhouette against the desktop. Bottom corners are rounded (12px) on macOS only; on Linux, where the WM clips nothing, a radius takes a bite out of the shell and reads worse than a square corner.

There is no responsive breakpoint system. This is a desktop application with a
minimum window size, and the two side panels are user-resized rather than
media-queried. Density is constant across widths; what changes is how much a
truncating string shows, which is capped in proportion to its own column rather
than by a constant. The one exception is the file panel's tab strip: its names
appear when all of them fit (Q18), and below a panel of about 280px its tabs give
up 2px of padding a side, so five icons and a count fit the narrowest panel.

**Chrome heights are explicit, never derived.** Top bar 42px (`h-10.5`); file
panel header, file panel footer, sidebar footer and the project's shell footer
36px (`h-9`); session tab 30px (`h-7.5`); menu row 28px; sidebar rows 26–28px;
**collapsed sidebar 48px wide, on a 36px cell**. The three footers share a height
because they share a **line**: they sit level across the bottom of the window, and
6px between them read as a misalignment rather than as separate surfaces. A row sized by padding moves the moment a taller
child appears in it, and the thing that appears is by definition the thing you
were already looking at — this footer once grew 6px to announce a staged
update the badge inside it was already announcing.

**Spacing rhythm** is 4 / 6 / 8 / 12px. Gaps inside a row are 4–8px; a chrome
row's horizontal padding is 8–12px; content panels use 12px. Nothing in the app
uses a 16px+ step except modal internals.

### Named Rules

**The Fixed-Chrome Rule.** Every chrome row declares its height. If a child can
grow, it truncates or scrolls; it does not push its container.

**The Rail Rule.** A column collapsed to 48px carries **icons only, one per
cell, at the size the expanded row drew them** — a project's avatar is 20px in
both. Collapsing takes the label away, not the identity, so a glyph that grew to
fill the rail would read as a different object from the row it replaced. Nothing
that needs to be typed into or read as prose belongs there: it either routes
somewhere with room for it, or folds into an overflow menu. The cell is 36px
tall, off the 4/6/8/12 rhythm for the same reason `GUIDE_X` is — it is sized to
a 20px glyph plus a hit target, not to the space between two things.

**The One-Fact Row Rule.** 28px is the height of a row carrying one fact. A row
that describes an *object* rather than an action may stack a 12px subtitle under
its label — a checkout picker row does — because a name and a branch side by side
in one row truncate each other down to the prefix they share.

## Elevation & Depth

**The system is flat and tonal.** Depth is carried by four lightness steps at one
hue — ground 16%, panel 18%, pressed 22%, border 25% — plus a hairline border,
and by nothing else. There are no ambient shadows, no gradients, no bevels, no
glows on resting surfaces — with one named exception, the First-Run Halo, which
exists on exactly one screen and nowhere else (ADR-0067). A panel is above the ground because it is two points
lighter and separated by a 1px line.

Shadows exist only where a surface genuinely floats above the app rather than
being part of it: the dialog, the popover, the dropdown and context menus, the
toast, and the card primitive. They are a statement that the surface is temporary, not a
decoration.

### Shadow Vocabulary

- **Resting surface** (`box-shadow: none`): every panel, row, tab, input and
  button in the app. This is the default and the overwhelming majority.
- **Floating surface** (`box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05)` and its
  `-md` step for menus and dialogs): applied only to overlays and to `Card`.
- **Lifted surface** (`ring-1 ring-border` over the `secondary` ground, no
  shadow): the one row or tab currently being dragged. A **ring**, not a
  `border` — a border appearing would change the element's height in the middle
  of the gesture. See The Lifted-Row Rule.

### Named Rules

**The Flat-By-Default Rule.** A surface that stays on screen gets tone and a
hairline. A surface that appears over the app and will be dismissed gets a
shadow. Nothing gets both a shadow and a tonal step to say the same thing twice.

**The Group Row Rule.** A container in a list is named in the **12px uppercase
tracked style the section header uses**, not in the 14px the rows inside it use. A
group is a heading over its contents, and matching its children's weight makes the
list read as one flat sequence with a stray label in it. A container also does not
borrow its children's affordances: no avatar where there is no identity to hash,
no action button where there is no single object to act on. Its count is shown
**only when collapsed** — open, it repeats what the eye can already see while
competing with the name for a 180px row.

**The Three-Zone Rule.** A row that is also a **container** is three drop targets,
not one: its top quarter means *before it*, its bottom quarter *after it*, and the
half between them *into it*. A container that only ever meant "into" leaves the
positions beside it unreachable — there is nothing else near a group to aim at, so
a project could not be placed between two groups or after the last one. An
ordinary row is two zones, split at the middle. And the space **below the last
row** is a target in its own right, meaning the end of the list: collision
detection always resolves to some row, so without it every drop near the bottom
snaps into whatever container happens to be last.

The position must come from where the pointer *is*, never from which direction it
travelled: a rule that infers "after" from "you came from above" cannot be drawn
honestly, because the mark has to be chosen before the drop and the direction is
not visible in it.

**The Nothing-Moves Rule.** A list does not rearrange itself to show where a drop
will land. A 2px accent line on the target's edge says it, and the rest of the
list holds still. Displacing every other row to open a gap is the library's
default and it fails twice here: it assumes a flat list of equal-height siblings,
which a tree of expandable rows is not, and it *moves the row you are aiming at* —
fatal when aiming means resting on a row long enough to mean something. What you
are carrying rides in an overlay as a **compact chip**, narrower than a row, so it
never covers the target or the mark drawn on it.

**The Drop-Target Rule.** A container that can accept a drop must have something
to aim at even when it is empty. The placeholder that says the container is empty
*is* that target — one muted row, taking the lifted row's `secondary` ground and
hairline ring while the pointer is over it, so "this will accept the drop" is said
with the elevation model rather than a new colour. An empty container with prose
but no target is a container the gesture cannot reach.

**The Dwell Rule.** A gesture that depends on *time* must show the time passing,
and must show it only where the time counts — and it must mean exactly one thing.
A timed hold that meant "create a group" over a project and "open this" over a
group wore the same filling ring for both, so the ring appeared over the one row
where a group would *not* be created and read as a promise the drop would break.
One meaning per indicator: if a second timed behaviour is wanted, it needs its own
mark or it does not belong on a timer. A drag resting on a row draws a
filling ring in that row's own trailing slot — taking a slot rather than adding
one, so the row does not change width mid-gesture — and nothing at all for the
first third of the wait, so a row crossed on the way somewhere else stays quiet.
When the wait completes, the target takes an **accent** ring and names what the
drop will now do. A hold with no feedback is a hold nobody performs: there is no
reason to keep holding. The arc is driven by the measured elapsed fraction, not
by a CSS keyframe of the same duration — a second clock telling a similar story
is a clock that drifts from the one that decides the outcome.

**The Lifted-Row Rule.** An element being dragged says so with the model's own
two devices — the `secondary` tonal step and a hairline `ring` — and **not** with
a shadow. A dragged row is still part of the list it is in; it is going to land
in that list, not be dismissed, so the shadow would be claiming the wrong thing.
The tone alone is not enough, because the selected row it may be passing over
already carries it, which is what the ring is for. See
`specs/08-inconsistencies.md` for the one place that does not yet follow this.

Where the drag is carried by an **overlay** rather than by the row itself — the
sidebar, per the Nothing-Moves Rule — the two marks split: the *source* row stays
in place at 40% opacity, a placeholder for where the thing came from and
deliberately competing with nothing; and the chip in the overlay takes a border
and the floating shadow, because it genuinely floats above the app and will be
gone in a moment. That is the one condition the Flat-By-Default Rule allows a
shadow for.

## Shapes

Corners are small and consistent: 8px (`--radius`) for cards and dialogs, 6px for
buttons, inputs and selects, 4px for the dense objects — tabs, menu items, icon
buttons, chips — and full-round only for a status dot and a badge pill. Nothing
in the app is square-cornered except the panel edges themselves.

Borders are always 1px and always `border`. There are no 2px rules, no double
borders, no dashed edges. Emphasis is made by tone or by colour, never by weight
of line.

The recurring silhouette is **the chip**: a 4px-radius bordered pill with 12px
text, 1px×4px padding, and a `border-X/30 bg-X/12 text-X` tint mixed from one
hue. Branch refs use it, tags use it, the dev badge uses it. A chip that picks
its own geometry is a chip that drifts, so the shape is imported from one
constant rather than re-written per component.

The brand mark carries the only other geometry the system recognises: a
full-bleed rounded square (3.5 of 16 cells) with three port notches cut to
transparency on the left and right edges, and a single 45° terminal on the `F`'s
mid bar. That 45° cut is the identity's one piece of character and is used
exactly once.

## Components

### Buttons

- **Shape:** gently rounded (6px), 32px tall at default, 28px at `sm`, 36px at
  `lg`. Icons inside are 14px.
- **Primary:** amber ground, near-black text (`{components.button-primary}`),
  12px horizontal padding.
- **Hover / Focus:** primary and secondary darken their own ground by 10–20%;
  focus is a **1px** amber ring with a 1px offset in the surface colour.
  Transitions are colour-only.
- **Secondary / Outline / Ghost / Link:** secondary is a `22%` ground; outline is
  a bordered transparent field; ghost fills with accent on hover; link is amber
  text with an offset underline.
- **Quiet:** muted text and glyph going to **amber** on hover, with no ground in
  any state. It is the **labelled sibling of the Icon Button** and carries that
  section's rule for the same reason: in a chrome strip a filled hover block
  outweighs the content beside it. Reach for it when a control needs a word but
  must not read as a widget — the session footer's `+ Terminal` is the case it
  was made for. **Never add a hover ground to it**, or every quiet control in the
  app gains a block at once.
- **A glyph beside a label is centred, and centring is not alignment.** The flex
  line centres the glyph's box against the text's *line* box, and the cap box the
  letters actually draw in is not centred inside that line box — WebKit lays the
  baseline out from the face's ascent and descent, which for Inter put the cap
  box 1.5px above the centre of a 12px label's 16px line. So a glyph that is
  centred is a glyph that reads low. Match the glyph to the label's size **and
  lift it a pixel**: measured off the project footer, glyph ink centre 22.0
  against a cap box centre of 20.5, and the lift takes 1.5px of error down to
  0.5px. A whole pixel and not the 1.5px, because a half-pixel translate blurs a
  1px stroke and half a pixel of residual is not visible where 1.5px was. The
  lift is not optional and not taste — dropping it is what put the footer's four
  glyphs a pixel and a half under their words twice.
- **The scale is a desktop scale, not a stock web one.** It was derived from what
  the app's dense surfaces were already overriding to by hand. If you find
  yourself writing a seventh inline override, the scale is wrong again — not the
  call site.

### Host label on Windows

The top bar carries the current host beside the brand, in muted text.
The Windows label is a quiet button with a chevron for the WSL menu.
A distribution window shows its name with a WSL prefix and truncates it
to keep the tab strip usable. A disconnect puts a single error row under
the bar with a Reconnect action.

### Icon Buttons

The house style for every icon-only control, and **not** a ghost button.

- **Shape:** 4px radius, 2px padding around a 14px glyph (`sm`), 4px around 16px
  (`md`).
- **Rest / Hover:** muted grey at 70% opacity, going to **amber**. It paints no
  background in any state.
- **Why:** at 14px a filled hover block is bigger than the thing it highlights
  and reads as a widget rather than an affordance.
- It carries no `cursor-pointer` class on purpose, so the global base rule stays
  in charge of withholding the pointer from disabled controls.

### Rows and Disclosure

- **Chevrons take colour on hover too** — the sidebar's expand toggle from its
  own hover, the file tree's from its row's, since there the whole row is the
  click target.
- **The row you act on repeatedly** — the selected one — keeps its hover
  affordances permanently visible. Everything else stays quiet until hovered.
  This read "pinned, selected" until pinning was replaced by a hand-ordered
  sidebar; selection was always the load-bearing half.

**The Pointer Base Rule.** Anything clickable shows `cursor: pointer`, granted by
one base rule covering `button`, `a[href]`, `select`, `summary`, `label[for]` and
the ARIA interactive roles — never a utility class per control, which gets
forgotten exactly where a control is hand-rolled. Disabled controls are excluded:
a pointer on something inert is a lie. A new interactive role joins the base rule
rather than being patched onto the component.

**The Subtree Guide Rule.** An expanded project's sessions hang from a 1px
`border/60` line at **its own chevron's centre** — 13px at the top level, 29px
for a project inside a group — running the full height of the block, from the
top of the first row to the bottom of the last. The x is measured off the glyph,
not taken from the 4/6/8/12 rhythm: snapped to 12 the line misses the chevron's
tip by a pixel, invisible on one project and visible down a column of ten. The
guide spans *every* row in the block — pending sessions, the pinned/unpinned
divider, `N more…`, `Loading…`, `No sessions yet` — because it describes the
container rather than its contents, and one that started where the query
finished would move as data arrived. It is drawn **over** the rows' full-bleed
hover and selection fills: a line interrupted by the selected row reads as a
rendering bug, and selection is already carried by the fill. Inert and
`aria-hidden` — the `<ul>`/`<li>` nesting states the same thing to a screen
reader, and a decoration that took a click would owe a keyboard path the chevron
above it already is. The session indent steps with the guide (`pl-8` → `pl-12`),
so a grouped project's sessions never share an x with an ungrouped project's.

**Nothing crosses the guide.** The pinned/unpinned divider inside the block
starts 4px to its right rather than at a fixed inset — at `mx-2` it began 21px
left of the guide inside a group and ran straight through it, and two hairlines
meeting at a T read as a rendering artifact rather than as two marks.

**Both hairlines in the block are `border/60`** — the guide and the pinned
divider that stops beside it. They agree by choice rather than by coincidence:
two rules a row apart at different weights read as one of them being broken, and
agreement was judged worth more than either being individually optimal. It is
still a quiet mark — on the panel it is drawn on, `border/60` is a 10/255 step in
the dark theme — so the nesting is carried by the indent and the line sits under
it as a hint rather than as the statement. Raise both together or neither. Two
alternatives were rendered and rejected: `border/40` (a 6/255 step, which fades
out at a glance) and a dedicated per-theme `--guide` token at roughly 50/255,
too loud for a mark repeated once per expanded project.

### Inputs / Fields

- **Style:** 32px tall, 6px radius, 1px `input` border, app-ground fill, 14px
  text, muted placeholder.
- **Focus:** **1px** amber ring at a 1px offset — the same ring every control
  uses. It was 2px until 2026-08-29, when a user called it heavy: at this
  density a 2px ring plus a 2px offset is 4px of new geometry around a 32px
  field, which reads as the control resizing rather than as focus moving.
- **Disabled:** 50% opacity and a not-allowed cursor.
- **The embedded editor's own widgets are the exception**, and the find widget
  is the one that exists (F7). Monaco draws a 24px field and 20px buttons inside
  it. Its **colours** are restated here — app ground, hairline border, the amber
  ring on focus, the accent for a match — because those are documented theme
  keys; its **metrics** are not reachable without styling Monaco's internal
  class names, which are not API and change under an upgrade. So this widget
  reads as ours in colour and as Monaco in density, deliberately, and it is the
  only control in the app that does.
- **A select's option** starts with its own glyph when it has one, then its
  name, and the chosen option carries a check at the end of its row. The check
  has no gutter at the start: that is where the glyph goes, and a gutter held
  open there indents every option by 24px for a mark only one of them has.
  Menus keep theirs, where a checked row's mark shares a column with the glyphs
  of the action rows around it.

- **A choice whose options carry their own actions** is a list of bordered rows,
  6px apart, not a select: a radio glyph, the name at 14px, what it is for at
  12px muted, and the action at the end. The chosen row takes the question card's
  amber border and wash. Settings' two speech models are the one use.

### Menus (Dropdown and Context)

- **Row:** 28px, 4px vertical padding, a 28px indicator gutter on the left, 4px
  radius, highlighted on a `secondary` ground with `foreground` text. Never on
  the accent: a pointer passing over a row is not the human's turn (the One Amber
  Rule). A row whose submenu is open holds the same ground, and a select's
  options highlight the same way.
- **One line per row.** A menu grows to fit its longest label rather than
  wrapping it.
- **Section label:** 12px uppercase in the same voice as `PROJECTS` — a menu's
  section label is a section header, not a bolded title.
- These metrics live on the primitives so every menu inherits them, rather than
  on the one menu whose padding somebody happened to notice.

### Command Palette

- **Dialog:** 576px wide (less 16px a side on a narrow window), top edge at 18%
  of the window rather than centred, so the list grows down into room. The
  floating `-md` shadow and a hairline, like any dialog; the overlay is lighter
  (40% black) because what is behind it is what you are choosing between.
- **Field:** 44px, no border of its own, a search glyph in `muted-foreground`
  and a hairline under it. It is the dialog's header, not a form input.
- **Rows:** the menu row's metrics (28px, 14px text, `secondary` ground when
  selected), a 16px project icon or glyph first, and the project's name at the
  end in the 12px label voice. Group headings are the `PROJECTS` voice.
- **Footer:** a hairline above, then the keys that drive the list —
  `↑↓ Navigate`, `↵ Open`, `Esc Close` — in the 12px label voice, each key in
  a 4px-radius hairline box. Every type-to-jump surface carries the same strip.
- **An attention row** in the empty palette shows the reason after the project
  name in the 12px label voice. Use waiting amber for requests, destructive
  for failures and muted foreground for readiness and unread replies. Keep
  the session mark and its unread ring. For a stopped failure use the read-only
  reply dialog with the exit code above any reply (F28, ADR-0084).
- **A session found by what was said** takes a second line under its title:
  the matching excerpt, 12px, `muted-foreground`, truncated.
- **An action row** is a 16px glyph in `muted-foreground`, the action's name,
  and its chord at the end in the 12px label voice, written as Settings ›
  Keyboard writes it. An unbound action shows no chord. **New session in…**
  ends in a chevron instead: Enter leads somewhere, it does not run.
- **The project step** is the same dialog with a new field ("New session
  in…"), one group of project rows (icon and name), and its own footer:
  `↑↓ Navigate`, `↵ Start`, `⌫ Back`, `Esc Close`.
- **The sidebar trigger** is an outline button dressed as the field it
  replaced: search glyph, "Search" in `muted-foreground`, and the chord in force
  at the end in the 12px voice. It is how the key gets learned.

### Chips

- **Style:** 4px radius, 1px border at 30% of its hue, a 12% tint behind, and the
  hue itself as text. 12px, medium weight, 1px×4px padding, 4px gap for an inline
  icon.
- **Truncation:** capped against the width of the *text* column it sits in, never
  a constant, and never past 55% of it — two long branch names on one row still
  have to leave the subject something.

### Cards / Containers

- **Corner:** 8px. **Background:** `card`. **Border:** hairline.
- **Shadow:** the small floating step (see Elevation).
- **Internal padding:** 24px — the one place in the app that uses a spacing step
  this large, and it is a modal-scale container rather than a row.

### Pull Request Stack

Pull requests that sit on each other, in the PR tab (F33). One card with a tree in
it, in the frame a single pull request has there: hairline border, 4px radius.

- **Header:** a card's row. Chevron, a 16px muted `layers` mark, *Stack of 3* in
  14px. At its end, the base branch in 12px muted mono. Folded, one 6px dot per pull
  request takes the branch's place, 4px apart, the top of the stack first.
- **The guide** hangs from the header chevron's centre, 15px in, as the Subtree Guide
  does. It turns into each row with a 6px corner and ends at the last one, because
  here the line is the claim: each row sits on the one below. It is in full `border`,
  the tone of the frame that it hangs inside.
- **Rows** start at 28px and have no chevron of their own. The guide already says
  what is under what, and a second column of chevrons would cost the titles 20px. An
  expanded body lines up with its row's icon and has no rule over it.
- **A fork** is 16px further in. Its line runs from its icon's left leg to the icon of
  the pull request that it sits on, and the guide has no corner for it.
- **Merged or closed:** the title is muted and the row keeps its place.
- **Linked or not** is a 14px `link` mark at the row's end, never a dimmed title: the
  rest of the stack is what the session's work lands with. The mark has a slot on
  every row while there is one, so the check dots stay in one column. No row has one
  when all are linked.

### Metadata Panel

The block above a rendered markdown document holding its frontmatter — the one
place in the app that lays out arbitrary key/value data.

- **Frame:** hairline border, 4px radius, a `secondary` ground at 30% — one tonal
  step off the page it sits on, which is enough for "this is not the prose". No
  card shadow: it is content, not a floating surface.
- **Header:** a 36px disclosure row, chevron then a 12px uppercase label in the
  `PROJECTS` voice. It is a section header, not a title. Collapsed, the row's right
  edge carries the field count; open, it carries nothing — a count beside an open
  panel restates what the reader is already looking at.
- **Fields:** a two-column grid. Keys are 12px mono in `muted-foreground` — they
  are literal document text, not a label somebody wrote for the UI — and values are
  14px in `secondary-foreground`. The key column sizes to its longest key and stops,
  so a one-word value never sits half a pane from its name.
- **No value** is an em dash at 60% muted, never a blank cell: a field with nothing
  in it is a fact about the document, and an empty cell reads as a rendering that
  gave up.
- **Lists** are chips in the neutral hue, borrowing `CHIP_SHAPE`. The coloured
  chips are git refs and mean something *by* their colour; a value does not.
- **Failure** keeps the source in the dashed frame a missing image and an
  unparseable diagram use — one reason line above, mono below.

### Session Tabs (signature)

The horizontal strip that stands in for an editor's file tabs, one tab per live
agent session.

- 30px tall, capped at 240px wide, 4px radius, 14px label, an 8px status dot on
  the left and a close affordance on the right that appears on hover or focus.
- Active tab: `secondary` ground and full-strength text. Inactive: transparent
  and muted.
- Reordering is pointer-based (dnd-kit) with a 4px activation distance so a click
  stays a click, and every drag ships a keyboard path beside it — `Alt`+arrows,
  never a lift-and-drop mode, since space and Enter both activate the thing being
  dragged. The sidebar's project and group rows are the other surface with this
  gesture.

### Agent chat

An active question uses one conversation card with a header, progress for
multiple questions, a plain-language question and full-width options.
Give options a visible radio or check mark, a label and secondary detail.
Use the primary action for an explicit answer. Keep submitted choices
readable in history without leaving live controls on an old question.

One 24px select in the session header switches between Terminal and Chat. It
shows the current view's glyph and name, and only the glyph when the viewer
narrows the session. Centre a reading column
up to 48rem wide on the terminal ground. That is the Boxed width, and the
default. Expanded drops the cap: the conversation takes the session pane inside
a 24px margin on each side, and nothing in it keeps a fixed measure of its own.
A human message is a bubble at the
right of the column, as wide as its text and at most 85% of the column at
either width: a muted
secondary fill, a hairline border, the card radius. It carries no name and no
glyph. A 20px row under it holds its copy action and its date and time in 12px
muted, shown on hover or keyboard focus. The row is always there, so nothing
moves when it shows. Its images sit above the text in 176 by 112px frames, whole and
uncropped, with a hairline border on the background. Agent prose sits directly on the ground.
A 20px header names the agent once a turn: its mark, a 12px medium name, the
time it started in muted, then a middle dot and the turn's state in 12px, with
figures of one width so a running clock does not move its own words. A state
that is still true, working or waiting, takes the foreground. One that is over
is muted. When the turn has something folded, that state is a quiet control
with a 12px chevron after its words, pointing right when the turn is folded and
down when it is open. The fold has no transition. A 16px row under a reply
holds its copy action and its time in 12px muted, shown on hover or keyboard
focus. Like the human's, the row is always there, so nothing moves when it
shows and it covers none of the reply. The images a reply names sit under the
block that names them in 352 by 224px frames, twice a sent image's, with a
hairline border on the background: whole, and never enlarged.

A tool call is a 28px row with no frame, directly on the ground: chevron, 14px
glyph, verb, target. The verb is muted and the target takes the secondary
foreground. Only literal text is monospace: a command, a pattern, a tool's
name. A row about one file wears that file's icon instead of a glyph. Quieter
detail follows and truncates first. A failure is the word "Failed" in
destructive at the end of the row, and a running call takes the full
foreground. A folded run is the same row holding a sentence, with its calls on
a guide at its chevron's centre. Opening a row puts one bordered card under it,
split by hairlines into labelled parts, each with a copy action. An image in the
output shows whole, at most 18rem tall and never enlarged, with a hairline
border, and opens the same larger preview as an attached one. A plan is a
list of check marks in that card, with the current step in medium weight.

A background task's notice is a 28px row on the same grid, with no chevron
because nothing opens. Its glyph takes the tool rows' glyph column and says how
the task ended, in the pull request checks' marks: a `working` green check, a
destructive cross, a muted slash for one that was stopped, a muted bell for
news of one still going. The words are the CLI's own. The task's name takes the
secondary foreground and truncates before the outcome does. Other notices, such
as an interruption, stay centred.

Messages that wait for the agent sit in one tray between the reason and the
composer, with the composer's measure, fill, hairline and radius. Its 30px
header holds a fold chevron, the state in medium weight and what it waits for in
muted, all at 12px. The state takes the primary amber when the queue has stopped,
and so does a wait that needs an answer from the human. Rows are 32px, split by
hairlines: one truncated line, muted chips for what the message carries, then
its actions, which are quiet and always shown. A failure is its reason in
destructive 12px before **Retry**. Six rows show before the tray scrolls. The
send button keeps its place and size and reads **Queue** with the list glyph
when that is what it does.

Fenced code uses one quiet surface with its
language and copy action above a horizontally scrollable code sample.
Colour the sample with the file viewer's syntax theme, so code reads the same
in both places. A diff takes the git hues on its text, with no tinted lines.
Truncate branch, profile and checkout names before session controls.
Keep the composer on the same measure below
the scroll region, at either width, with a single focus ring around the field and its
actions. The `@` and `/` lookups open one popover above it, with a 12px header
that names the list and its key. A file is a one-line row. A skill has its name
in medium weight with a muted argument hint and source, over one muted 12px line
of description. Its list stops half way through the seventh row, which shows
that there is more to scroll. File references use the chip shape and expose
their full path on hover. While dictating, the actions' row becomes the dictation's, at the same
height: a primary microphone, its state, a 4px level bar in primary on the
secondary fill, the time in tabular figures, then Cancel and Done. The bar
follows the voice and nothing else in the row moves. A notice about dictation
is one 28px line above the composer, with its action at the end. An attached image shows a small, uncropped thumbnail next to
its name. Use the same removal control as a reference and identify images
from outside the checkout in a second line.

### Status Dot (signature)

An 8px round mark in `working` green, `waiting` amber, or `stopped` grey, with
the state's name as its title.

**A fifth mark, `unknown`: hollow, `status-unknown` grey, 1px ring, no fill.**
For a session whose PTY is live but whose agent has told us nothing — a Codex
session before its first title, or any agent with no status capability (F30,
ADR-0060). It shares `stopped`'s hue and lightness because it is the same
"nothing to act on" weight, and it is hollow because the one fact it carries is
the opposite of stopped: something is running. Its title is *live, status
unknown*. It is never a default a filled dot falls back to: a dot that says
`working` because nothing said otherwise is worse than no dot, and this mark is
how a truthful "we don't know" is drawn without inventing a state.

**Background command (`awaiting_process`, ADR-0088).** Use a steady
12px activity waveform in `status-awaiting` amber. Centre it in the existing
status slot. On a project or tab avatar use a 10px waveform with a
card-coloured backing to keep the initials legible. Its title is *Waiting on a
background process*. A filled amber dot still means it is your turn.
Project badges rank the waveform below a prompt and above green.

**An explicit request takes the same slot.** Use a still, filled amber
diamond in the dot's box (F10, ADR-0082). A diamond survives a collapsed
sidebar and differs from the round mark for an ordinary prompt. Keep the
request name visible in 12px amber text beside the session title in the
sidebar and tab, and spell out the request in the session header. Keep the
title on one line. When a command runs under the request, show “Background
process running” in muted text in the header and include it in the tooltip.
When the agent works on past its own question (F30), the same place says
“Still working”.
The mark is informational. Only the CLI takes an answer.

**Unread replies.** A thin ring around the status dot, waveform or request
diamond marks a reply the human has yet to see (F10, ADR-0083). Draw the ring
in the colour of the mark it surrounds, at full strength, so the two read as
one mark. The ring's presence says unread; its colour adds no meaning.
Leave the centre, its colour and its meaning intact. On a closed session
use a small neutral centre with a ring in the same foreground. Keep the ring steady, with a little space
between ring and centre. A pulse in every list that shows the session was
a Christmas tree, not a signal. It takes up no layout space.
Give it a text alternative. Remove it once the reply is seen. In the
project list and session header keep the 12px “Unread” button to open the
reply without starting a terminal. The dialog renders the reply as
Markdown with the file viewer's prose styles, wraps long lines and lets
the reader select the text. Single line breaks inside a paragraph are kept.
Raw HTML shows as literal text. Web links open in the browser. Relative
links and images stay text.

**A fourth colour, and not a fourth state: `background` blue** — `working` for a
session running with **no tab**, which today means a routine's until somebody
opens it (F22). Blue because the ramp is a scale of how involved you are, and
this is one step further out than green: work you scheduled rather than work you
started. It sits at the green's lightness and chroma so the two read as the same
kind of mark. `waiting` amber still wins over it, because "your move" is true
wherever the session runs.

**In a list, the dot gets a reserved column — it never sits inline before a
title.** Added 2026-08-29 on user feedback about the project page: a dot printed
in front of the name moved every titled row 16px right of every untitled one, so
the column of names read as ragged and could not be scanned down. The slot is
present whether or not there is a dot to put in it. Where the dot is
*right*-aligned instead (the sidebar's session rows) the same property already
holds, and those rows are unchanged.

**That column is 32px — the 8px dot with 12px of air on each side — and it is
the row's only leading space.** It doubles as the disclosure gutter, because no
row draws both marks. It went 72 → 40 → 32 → 20 → 16 and back out to 24 and then
32 across one afternoon, and the lesson is in the shape of that path rather than
in any number: a reserved column is judged by how the mark *sits* in it, and the
early narrow ones read as cramped even when the arithmetic said they were fine —
because the space in front of a dot was being counted along with the space
between the dot and the title it precedes.

**Nothing else may add space on that side.** A `gap` on the row put 12px on the
dot's right and none on its left, so the mark was off-centre in its own column;
the gutter is a sibling of the row's link rather than its first child for that
reason.

### Tab Chips

Two or three sibling lists inside one route — the project page's
`Sessions | Routines` — are **chips**: 12px label, 8px horizontal padding, the
card's `rounded-md` corner so the control and the box beneath it agree, and a
1px border on **every** chip — `border` on the selected one, `border/50` on the
others. The border is on all of them because a chip that only becomes a box when
selected changes width as you switch, and its label steps sideways. Bare text tabs were tried
first and read as a heading, because the row sits directly under one.

**The project footer's shells are chips too** (F23, F24). Same 12px label,
same `rounded-md`, same border on every chip — plus a `SquareTerminal` glyph
before the label, a `×` inside the chip, `invisible` until hover or
`focus-within`, its space always reserved so the label's box does not move when
the pointer arrives, and at two or more panes a columns glyph with the count. No
chip elsewhere in the app closes; the affordance is the Session Tabs
signature's, borrowed rather than invented.

The label is **static — the shell's basename, `zsh` — and the chip hugs it.**
The first version fixed the width at 120px because the label was the terminal's
own `OSC 0` title, which most prompts rewrite on every command, and a chip sized
to that label would have resized whenever a build started — the stepping-
sideways this section chose chips to avoid. A name that never changes keeps the
property without the constant, and 50px of empty box behind `zsh` was the
constant's whole cost.

**So the tooltip is what tells two of them apart**, and since the footer became
the project's it has to. Every chip in a project reads the same `zsh`, and two
chips in two checkouts of one repository are now an ordinary thing to have open;
the tooltip therefore names the panes' directories relative to the project root,
after the `zsh · 3 panes` part. It goes there rather than in the chip because
the paragraph above is the reason chips were chosen at all — a checkout mark
inside the box would spend the width that keeps the label from stepping.

**A `title` is one line here.** WebKitGTK draws it as a GTK tooltip and renders
only the first line, so `\n` between the directories showed nothing in the app
while looking right in a browser. Anything a tooltip has to say in this shell is
joined with ` · ` — which is also why the project root is left out of that list
rather than printed as a `.` nobody can act on.

### Empty Hero

A route's empty state is centred in the pane — a 24px muted glyph, a `text-lg`
title, one line of `text-sm` muted description, and the action the list is empty
of. The house original is the "nothing selected" home. **Not a grey sentence in
the top-left**: that reads as a loading state that never finished.

The empty *workspace* is the one hero whose action is two: the wordmark in place
of the glyph, **No projects yet**, one line, and two Door Tiles side by side,
**Add a folder** and **Import history ▾**. Neither is secondary, so both are the
same tile. It sits at the optical centre, not the geometric one: spacers of 2 : 3
above and below, because a block at the true middle of a pane reads low.

With no agent found, one `text-xs` muted line sits 24px under the tiles, and
12px under it an outline `sm` button for each agent that can be installed, with
the agent's mark (F30). Buttons and not tiles: installing is a command, and
which project to start with is still the choice the tiles ask for.

### Door Tile

A choice between ways to start, where a button would be a command (ADR-0068).
240px wide, `rounded-lg`, the panel tone, a 1px amber edge at 60%. Inside, left
aligned on 16px padding: a 20px amber mark, then a `text-sm` semibold title and a
`text-xs` muted hint. A tile that opens a menu carries a 16px muted chevron in its
top-right corner. Hover steps the fill to `secondary` and the edge to full amber —
never the amber fill `outline` gives, because the edge already says whose move it
is. Built on `Button`, so focus and disabled are the primitive's. Used only by the
First-Run hero today; a second use should be the same kind of fork in the road.

### Usage

How much of a plan is used (F36), in the sidebar's 36px footer and in the popover
it opens.

- **Grey, then destructive red from 90%.** Never amber: a limit filling up is not
  your turn. The mark, the figure and the bar turn together.
- **In the footer**, an agent's 14px mark and a 12px figure in tabular numerals,
  6px apart, 12px between agents. No bar: the figure is the whole message, unless
  it is shown as a circle.
- **As circles**, a 22px ring with a 2px line around a 12px mark, in one tone. It
  fills clockwise from twelve o'clock over a track at 25%, with flat ends: round
  ones close it at 97%. The strip stays 36px, and the ring's room is there before
  the first answer.
- **Without a figure**, the mark at 50% and a warning triangle in the same grey. A
  profile that is signed out is not a fault, so it is not red.
- **The footer's button has no focus ring.** Closing the popover gives it focus
  back, and a ring round the strip would stay. Focus is `foreground` instead, and
  red stays red.
- **In the popover**, one 12px line a limit: its name, when it starts over at 70%,
  and the figure at the right in full tone. Under it a 4px bar on `secondary`,
  filled in the muted grey.
- **A limit with a chart** has a 12px chevron after its name, which turns down when
  it is open. The whole line and its bar are the button, and quiet: no block on
  hover.
- **The chart** is 56px tall and as wide as the bar, between two hairlines: nothing
  and 100%, the only one that is labelled. This period is a 2px line in full tone,
  or red from 90%, with an 8px dot at its last answer. Past ones are 1.5px in the
  muted grey at 60%, all alike: which week is which matters less than whether this
  one stands out. Its sentence is above, in full tone. The start, the reset and a
  legend are under it, muted. While the pointer is on the chart, the sentence is the
  moment and the legend's words are the figures. The sentence keeps its line when
  there is none, so that nothing moves.
- **The popover** is 320px wide, on the menus' surface and shadow. It is not a
  menu: it holds text, a meter and buttons, so it is announced as a dialog. Its
  footer is a 28px strip with a 12px link to Settings, no louder than the limits.

### Crash Box

What a surface leaves when it could not draw itself (F17, ADR-0093). It stands
where the surface stood, on that surface's own ground: no card, no scrim, nothing
floating, because the frame round it is still working.

- **Centred, one column, 448px at most**, 16px from the edges, 12px between its
  parts. In a short surface the error block is what shrinks, so the actions stay on
  screen; past that the box scrolls.
- **Title:** a 14px destructive triangle and `<Surface> crashed` in 14px medium.
  The triangle is the only red. The surface is one the reader can point at, so
  *The file panel*, never a component's name.
- **What survived**, one 12px muted sentence. It is the first thing a person with
  an agent running wants to know, so it comes before the error.
- **The error:** 12px mono on `background` with a hairline and 6px radius, 56px to
  192px tall. The message in full tone, the component stack muted under it.
- **Actions:** Try again is `outline`; Copy details and Report an issue are
  `quiet`. Never Reload, which belongs to the full screen.
- **Where 448px has no meaning**, in the 48px rail and the file panel's 36px
  footer, the box is one destructive
  triangle Icon Button whose name says what crashed and what pressing it does.

### First-Run Halo

The one glow in the app (ADR-0067), and the exception the elevation model names.
It rings the two Door Tiles of the empty workspace and nothing else, ever: an empty
workspace is the moment the human's move is the *only* move, and the rest of the
product is built on amber meaning exactly that.

- **A ring, not a blur.** A spread `box-shadow` in the primary, 1px at 10% at
  rest to 4px at 22% with a faint 16px bloom at the peak, on a 3s ease-in-out
  loop. A wide blur at high opacity turns amber brown on this ground; a tight
  ring stays amber. One animation shared by both tiles.
- **Its own layer.** The halo is a span behind the tile, not the tile's
  shadow, so it never stops: hovering or focusing a tile fades *its* layer out
  and the other keeps breathing in step. A restarted animation falls out of
  phase with its twin, which reads as two things competing.
- **Reduced motion holds it still** at a resting glow rather than removing it —
  the emphasis is the point, the motion is not.
- **Never copy it.** A second glowing thing makes both mean nothing; a surface
  that wants attention gets amber, and one that wants more is asking for this
  rule to be superseded.

### Graph Rail (signature)

A 6px-pitch lane rail beside the commit list, drawn in the eight categorical
lane colours. Lanes are allocated left-first and recycled, so the palette is
chosen for *adjacent-pair* contrast including the wrap, not for looking distinct
as swatches. The renderer cycles `index % LANE_COUNT`; a ninth colour token
without that constant would simply never be drawn.

## Do's and Don'ts

### Do:

- **Do** use one of the two type sizes — 14px to navigate by, 12px for metadata,
  status and section headers.
- **Do** give every chrome row an explicit height, and let its children truncate.
- **Do** use `IconButton` for every icon-only control, and let its hover be the
  icon taking amber.
- **Do** keep repeated text at `secondary-foreground` and let hover or selection
  promote it to `foreground`.
- **Do** import the chip shape from its constant rather than re-deriving its
  border, radius, padding and size.
- **Do** let a chevron take colour from whatever the click target is — its own
  hover when it is the target, its row's when the row is.
- **Do** ship a keyboard path beside every pointer gesture — a feature only a
  mouse can reach is half a feature.
- **Do** give a light-theme token its own value rather than a tint of the dark
  one; lane colours drop ~20 lightness points and move per hue between themes.
- **Do** report while a manual refresh works, and stop on a rotation boundary so
  a 20ms refetch is one clean turn rather than a one-frame flash.

### Don't:

- **Don't** spend amber on anything that is not the human's turn to act.
- **Don't** paint a background behind an icon button in any state, including
  hover, active and toggled-on.
- **Don't** brighten a chrome icon to show it is toggled on — the surface it
  toggles is already visible; use `aria-pressed`.
- **Don't** introduce a third type size, and don't hand-write one
  (`text-[13px]`) to sneak past the scale.
- **Don't** add a shadow to a surface that stays on screen; tone and a hairline
  are the elevation model. The First-Run Halo is the one exception.
- **Don't** animate a session status mark, the unread ring included. A list
  of sessions stays still.
- **Don't** use HTML5 drag-and-drop; it is dead in this shell on macOS. Drag with
  pointer events.
- **Don't** grant the pointer cursor with a per-control class; extend the base
  rule instead, so disabled controls keep being excluded.
- **Don't** put a raw `<input>`, `<button>` or `<select>` in app code — the
  primitives carry the scale, and an element that opts out of them is the next
  inline override.
