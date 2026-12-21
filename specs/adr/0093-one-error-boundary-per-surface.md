# ADR-0093 — One error boundary per surface, and the router's off

**Accepted 2026-12-21.** For [F17](../05-features.md#f17--error-boundaries) and
#27.

## Context

F17 shipped one error boundary, at the root, and called it a first cut. Two
things were wrong with stopping there.

A render error anywhere cost the whole window. A file tree that could not draw a
row took the terminals down with it, and the only way back was a reload, which
empties the scrollback of every terminal that was fine.

And the root boundary was not reached. TanStack Router wraps its matches in a
`CatchBoundary` of its own, which sits inside ours and renders the router's
default "Something went wrong!". The whole shell lives under the root route, so
that page took every crash in it. This was found by throwing inside the mounted
app; no test had done so.

## Decision

Turn the router's boundary off with `disableGlobalCatchBoundary`, and give each
surface of the shell a `SurfaceBoundary` of our own. The table in
[F17](../05-features.md#f17--error-boundaries) lists them. The root
`ErrorBoundary` stays as the floor for the frame.

Routes keep no `errorComponent`. It is handed the error without the component
stack, which the report needs, and it knows only about routes, where most of the
surfaces are not one.

A box offers to draw its surface again and never to reload. It clears when the
surface changes subject, and it does so after commit rather than while deriving
state: an error thrown by the render that changed the subject arrives together
with the change, and clearing it there would hand the same crash to the boundary
above.

Tests throw by rewriting a component's module on its way from the dev server.
There is no crash switch in the app.

## Consequences

A new surface needs its own boundary, or a crash in it costs the surface it sits
in. A surface that has a strip leading out of it (tabs, a header, chips) needs the
boundary under that strip, with a second one round the whole.

A route that wants the router's error handling has to opt in with its own
`errorComponent`, since the default is gone.

A crash is quieter than it was. The rest of the window keeps working, so each box
logs to the console and carries the same report as the full screen.
