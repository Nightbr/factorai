#!/usr/bin/env node
/**
 * Point git at `.githooks/`, on every `pnpm install` (ADR-0114).
 *
 * `core.hooksPath` lives in the clone's config, which all its worktrees share,
 * so one install covers them all and each runs the hooks of its own branch. A
 * tree that is not a git checkout (a source archive) has nothing to configure,
 * and its install must still succeed.
 */

import { execFileSync } from 'node:child_process';

try {
	execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' });
} catch {
	// Not a checkout, or no git on the path.
}
