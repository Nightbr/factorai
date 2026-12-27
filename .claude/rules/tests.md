---
paths:
  - "tests/**"
  - "apps/desktop/src/**/*.test.ts"
  - "apps/desktop/src-tauri/tests/**"
  - "playwright.config.ts"
---

# Test traps

- Smoke tests inject data with `installMockBridge(page, fixture)` before
  `page.goto(...)`; the mock layer reads `window.__FACTORAI_TEST__`. One fixture
  factory per shape of state, in `tests/smoke/fixtures.ts`. Tag titles `@smoke`.
- **Data fixtures a test reads from disk live in `tests/fixtures/`**, not beside
  the spec that happens to use them first — `tests/fixtures/media/` holds the
  clips the media viewer plays, and the next lane that needs a sample file puts
  it there too. The smoke lane reaches them through a `page.route()` intercept
  rather than `apps/desktop/public/`, which Vite copies verbatim into the
  shipped `.app` and `.AppImage`.
- **`pnpm e2e` serves the renderer on a port of this checkout's own**, read off
  its path in `playwright.config.ts`. It runs beside `pnpm dev` and beside
  another worktree's suite as it is. `PLAYWRIGHT_PORT` overrides the port.
- **A test that waits thirty seconds for a control that is always there is
  usually the network, not the selector.** Chromium aborts in-flight requests
  with `net::ERR_NETWORK_CHANGED` on any netlink event, and docker or tailscale
  make those constant. `installMockBridge` logs every aborted script;
  `retries: 1` keeps it off the gate.
- **A locator that is unique only once a lazy chunk lands is a strict-mode
  violation, not a wait.** The README fixture has two mermaid fences, and both
  render as `mermaid-diagram` until mermaid loads and rejects the broken one into
  `mermaid-error`. A bare `getByTestId('mermaid-diagram')` therefore matched two
  elements for as long as the chunk was in flight, and a slow load reported
  itself as "resolved to 2 elements" rather than as the timeout it was. Take the
  one you mean with `.first()`.
- **dnd-kit reports `over` one move behind** — it collides against rects measured
  on the previous frame. Move twice, a pixel apart, per aim. See the helpers in
  `tests/smoke/sidebar.spec.ts`.

Longer form: the `smoke-tests` skill; native verification is the `manual-qa`
skill.
