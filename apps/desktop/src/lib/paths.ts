// A WSL window receives POSIX paths even on Windows (ADR-0098). Detect
// Windows roots rather than changing the meaning of '\\' in a Linux filename.
const WINDOWS_ROOT = /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+(?:\\|$))/i;

export function isWindowsPath(path: string): boolean {
	return WINDOWS_ROOT.test(path);
}

export function lastSeparator(path: string): number {
	const slash = path.lastIndexOf('/');
	return isWindowsPath(path) ? Math.max(slash, path.lastIndexOf('\\')) : slash;
}

export function basename(path: string): string {
	const clean = trimSeparator(path);
	return clean.slice(lastSeparator(clean) + 1) || path;
}

export function trimSeparator(path: string): string {
	if (path === '/' || /^[a-z]:[\\/]$/i.test(path)) return path;
	return path && lastSeparator(path) === path.length - 1 ? path.slice(0, -1) : path;
}

/** Normalize only for comparison, never for a clipboard or filesystem call. */
export function comparablePath(path: string): string {
	return isWindowsPath(path) ? path.replaceAll('\\', '/').toLowerCase() : path;
}

/** Git and the agent can spell the same Windows checkout differently (F21). */
export function samePath(a: string, b: string): boolean {
	return comparablePath(trimSeparator(a)) === comparablePath(trimSeparator(b));
}

/**
 * `path` expressed against the project root, for "Copy relative path" (F12).
 *
 * The root is the only base that isn't a guess — it is already threaded into
 * every tree row for `list_dir`. No leading `./`: a path you copy is a path you
 * paste into a shell or an agent prompt, and `./` there is noise. The root row
 * itself is `.`, which is the only honest name a directory has for itself.
 *
 * A path that isn't under the root comes back untouched rather than as a pile
 * of `../` — a symlink target outside the project is somewhere else, and saying
 * so absolutely is more useful than a relative path that only resolves from one
 * working directory.
 */
export function relativeToRoot(path: string, root: string): string {
	if (!root || !path) return path;
	const normalized = comparablePath(root);
	const base = normalized.replace(/\/$/, '');
	const target = comparablePath(path);
	if (target === base || target === `${base}/`) return '.';
	const prefixLength = root.length + (normalized.endsWith('/') ? 0 : 1);
	return target.startsWith(`${base}/`) ? path.slice(prefixLength) : path;
}

/**
 * Is `path` inside `root`, as paths rather than as strings?
 *
 * The separator check is what makes it a path test: `/repo-old/a.ts` starts
 * with `/repo` and is not in it, which a bare `startsWith` would get wrong —
 * and would get wrong in the direction that shows one checkout's files under
 * another's name. A root is inside itself, the way `git -C` treats it.
 */
export function isWithin(path: string, root: string): boolean {
	const target = comparablePath(path);
	const base = comparablePath(root).replace(/\/$/, '');
	return target === base || target.startsWith(`${base}/`);
}

/** The folder `path` is in. A root is its own parent. */
export function parentPath(path: string): string {
	const clean = trimSeparator(path);
	const at = lastSeparator(clean);
	const parent = clean.slice(0, at);
	return parent === '' || /^[a-z]:$/i.test(parent) ? clean.slice(0, at + 1) : parent;
}

/** `paths` without the ones that are inside another of them: what is left takes
 *  the rest along. */
export function outermost(paths: readonly string[]): string[] {
	return paths.filter((path) => !paths.some((other) => other !== path && isWithin(path, other)));
}

/** `path` after `from` became `to`: itself, something inside it, or neither, and
 *  then it is untouched. */
export function rebasePath(path: string, from: string, to: string): string {
	return isWithin(path, from) ? to + path.slice(trimSeparator(from).length) : path;
}

/**
 * A record keyed by path, after `from` became `to`.
 *
 * What was left under `to` goes: a rename never replaces a file, so it belonged to
 * one that was already gone.
 */
export function rebaseKeys<T>(
	record: Readonly<Record<string, T>>,
	from: string,
	to: string,
): Record<string, T> {
	return Object.fromEntries(
		Object.entries(record)
			.filter(([path]) => isWithin(path, from) || !isWithin(path, to))
			.map(([path, value]) => [rebasePath(path, from, to), value]),
	);
}

/** Collapse `.` and `..` segments and duplicate separators. Purely textual —
 *  symlinks are the filesystem's business, and `path_kinds` asks it. */
export function normalizePosix(path: string): string {
	const absolute = path.startsWith('/');
	const out: string[] = [];
	for (const segment of path.split('/')) {
		if (!segment || segment === '.') continue;
		if (segment === '..') {
			// A `..` that would climb past the root is dropped, not kept: `/..`
			// is `/` on every filesystem we target.
			if (out.length && out[out.length - 1] !== '..') out.pop();
			else if (!absolute) out.push('..');
			continue;
		}
		out.push(segment);
	}
	const joined = out.join('/');
	return absolute ? `/${joined}` : joined;
}

/** Resolve a link against a directory. Keep a Windows drive or UNC share
 *  outside the segments that '..' is allowed to pop. */
export function resolvePath(base: string, link: string): string {
	const volume = (WINDOWS_ROOT.exec(link) ?? WINDOWS_ROOT.exec(base))?.[0];
	if (!volume) return normalizePosix(link.startsWith('/') ? link : `${base}/${link}`);
	const root = volume.replace(/[\\/]$/, '');
	const tail = isWindowsPath(link)
		? link.slice(root.length)
		: /^[\\/]/.test(link)
			? link
			: `${base.slice(root.length)}/${link}`;
	return root + normalizePosix('/' + tail.replaceAll('\\', '/')).replaceAll('/', '\\');
}
