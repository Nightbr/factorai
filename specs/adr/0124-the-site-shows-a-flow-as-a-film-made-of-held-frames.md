# ADR-0124 — The site shows a flow as a film made of held frames

Adds a third kind of picture to
[ADR-0066](0066-the-guide-is-illustrated-from-scripted-shots-of-the-mock-bridge.md),
beside its stills and GIFs. Everything else it decided holds: the same scripts,
the same invented world, the same folder.

## Context

A GIF of the guide shows one gesture in four to nine frames. The first thing
0.59 has to show is a flow: a session changes from Terminal to Chat, a message
is typed and queued, the turn ends and folds, and the message goes by itself.
That is about 70 frames of a whole window. As a GIF it would have 128 colours
for a window with coloured code in it, and be several times the size.

A recording of the window has the opposite problem. Playwright's own video is
at scale 1 and compressed for debugging, and a screen capture depends on the
speed of the computer: a slow frame is a pause in the film.

## Decision

**A film is a sequence of held screenshots, like a `Gif`, encoded as video.**
`Film` in `tests/docs-shots/capture.ts` shares its frames with `Gif`.

- **The page's clock is stopped**, and moves on by the time each frame is held.
  A counter such as `Working for 12s` agrees with the film, whatever the
  screenshots cost to take.
- **Two encodes, WebM (VP9) and MP4 (H.264)**, and the last frame as a PNG
  poster. All three are committed, as the images are. 0.59's are 0.5 to 0.7 MB
  each for 14 seconds at scale 2.
- **The site's `Film` component** plays it muted and looping, with controls. A
  reader who asked for less motion gets the poster and starts it themselves.

Use a still for a state, a GIF for a gesture, a film for a flow. One film a
page is enough.

## Consequences

- `pnpm docs:shots` takes about a minute and a half longer for each film.
- GitHub does not play a file of the repository inline in a Markdown page, so a
  film is for the site only. The README keeps stills and GIFs.
- Motion inside a frame, such as a CSS transition, is not sampled. A film shows
  states and typing, not easing.
