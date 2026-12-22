# ADR-0095 — Adopt the desktop performance budgets

**Accepted 2026-12-22.** [Issue #9](https://github.com/Nightbr/factorai/issues/9).

## Context

The September audit and the December terminal runs used proposed targets.
The file tree improved from 3 804 ms to 1 911 ms for 2 000 entries in
the browser test (PERF-10), still well above the 100 ms target.

Other measurements only approximate what a user sees. In the
[Linux typing trace](../10-performance.md#linux-typing-trace-161),
49 of 180 loaded keystrokes took over 50 ms to reach the frame estimate.
Only one took that long to reach the matching DOM draw. The virtual display
could not establish when the glyph reached a physical screen. Changing
the target to match either observation would hide that uncertainty.

## Decision

Adopt all 15 [P3 budgets](../10-performance.md#p3--budgets) with the
machine class, workspace, loads and limits in the
[original table](https://github.com/Nightbr/factorai/blob/b7b681ed9be4930dac1a1c29c64d51412aad8fd3/specs/10-performance.md#L80-L100).
Use P4 to measure each surface on WKWebView and WebKitGTK. Keep the P1
rule that pooled terminals stay attached and alive.

## Consequences

- [M6](../06-milestones.md#m6--public-first-release) still requires a
  measurement for each surface. Fix each miss or explicitly record
  acceptance of that specific miss. This decision grants no exceptions.
- Keep estimates and incomplete measurements labelled. P9 timings guide
  investigation without adding CI thresholds. The benchmark continues
  to reject lost or reordered output and violations of the
  [PTY delivery limits](0086-bound-output-until-xterm-consumes-it.md).
- Record before and after results against the same target and workload.
  Once a surface meets its budget, further optimisation is optional.
