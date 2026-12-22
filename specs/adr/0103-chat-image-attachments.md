# ADR-0103 — Send local images through the agent's paste handler

## Context

A path mention gives an agent a file reference. To include a screenshot in
the actual message, both CLIs accept a path pasted on its own and then
show an image marker in the prompt. Screenshots often live outside the
project. The OS picker and a native file drop express the user's choice of
a local file.

## Decision

Give these two gestures a narrow exception to F3's checkout requirement
for images. Keep F20 unchanged. Check the file type, signature, size and
absolute path. Keep project references and tree gestures in scope even
when the path points through a symlink.

On explicit send paste one quoted absolute path at a time into the live
CLI. Require a new matching image marker before each subsequent step.
Use ADR-0102's delivery checks and the PTY's draft guard. Refuse an
intervening edit, a changed session or a blocked prompt. Send Enter once,
at the end. Keep the system clipboard untouched.

## Consequences

The CLI loads and encodes the file and applies its own model limits.
Image data stays out of normal terminal input. A partial paste leaves
an unsent CLI draft for the user to inspect. Marker changes can disable
this path until the renderer recognizes the new layout. No background
uploads or automatic retries.
