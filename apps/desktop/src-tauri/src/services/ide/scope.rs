//! The boundary a connected IDE client cannot cross (F20, ADR-0017 § 3).
//!
//! Three layers protect the bridge — a per-session token, a loopback bind, and
//! this. **This is the one that matters.** The token lives in a file readable by
//! anything running as the user, so it authenticates *a process on this
//! machine*, which is a much weaker claim than it looks. What stops a connected
//! client being a general-purpose file oracle is that every path it names has to
//! be inside the session's own project.
//!
//! Guarded by tests rather than by a comment, deliberately: getting this wrong
//! turns a developer tool into a local RCE, and it is the kind of wrong that no
//! user ever reports. The unit tests below cover the function; ADR-0017's
//! `tests/ide_ws_scope.rs` arrives with the handshake, where there is a socket
//! to drive them through and a wrong-token case to add beside them.

use std::path::{Component, Path, PathBuf};

use crate::error::{AppError, AppResult};

/// Resolve `requested` and confirm it is inside `root`.
///
/// **Symlinks are resolved before the comparison**, which is the whole point: a
/// textual `..` check is defeated by a link inside the project pointing out of
/// it, and repositories contain links. `canonicalize` is what makes the answer
/// about the filesystem rather than about the string.
///
/// A path that does not exist is still answered rather than refused, because
/// "which file do you mean" and "does it exist" are different questions and the
/// caller wants different errors for them. The deepest ancestor that *does*
/// exist is canonicalised and the remainder appended — so a request for
/// `<project>/new/file.ts` resolves, and one for `/tmp/evil/../../etc/passwd`
/// does not, whether or not either exists.
///
/// Relative paths are refused outright. The protocol sends absolute ones, and
/// there is no working directory here that a relative path would sensibly mean.
pub fn resolve_within(root: &Path, requested: &str) -> AppResult<PathBuf> {
	resolve_within_any(std::slice::from_ref(&root.to_path_buf()), requested)
}

/// Resolve `requested` and confirm it is inside **one of** `roots`.
///
/// This is the primitive; [`resolve_within`] is the one-root case. The set is
/// every checkout of the session's repository plus the session's own cwd —
/// derived from git in `services::git::worktree_paths`, never from anything the
/// client sent, which is the whole of ADR-0019 § 2. An agent naming a path does
/// not put it in scope; git saying "that is a checkout of this repository" does.
///
/// **Recomputed by the caller on every resolve, not cached.** A worktree the
/// agent created a second ago is exactly the case the feature exists for, and a
/// set captured at connect time would refuse it.
///
/// An **empty** set refuses everything. That is the correct direction to fail
/// in, and it is why the session's own cwd is always in the set — a project that
/// is not a repository has no checkouts, and it must keep working exactly as it
/// did before any of this.
pub fn resolve_within_any(roots: &[PathBuf], requested: &str) -> AppResult<PathBuf> {
	let requested = Path::new(requested);
	if !requested.is_absolute() {
		return Err(AppError::InvalidInput(format!(
			"path must be absolute: {}",
			requested.display()
		)));
	}

	// A root we cannot canonicalise is dropped rather than fatal: with several
	// roots, one checkout being unreadable must not take the others down with
	// it. All of them unreadable lands in the same refusal as none at all.
	let roots: Vec<PathBuf> = roots.iter().filter_map(|r| dunce::canonicalize(r).ok()).collect();
	if roots.is_empty() {
		return Err(AppError::InvalidInput("no readable project root".into()));
	}
	let resolved = canonicalize_lexically_deep(requested)?;

	if !roots.iter().any(|root| resolved.starts_with(root)) {
		// Deliberately terse, and deliberately the same message whether the path
		// exists or not: a refusal that distinguishes the two is a probe for
		// what is on this disk.
		return Err(AppError::InvalidInput(format!(
			"path is outside the project: {}",
			requested.display()
		)));
	}
	Ok(resolved)
}

/// Which of `roots` contains `path`, longest match first.
///
/// Used to answer "which checkout is the agent working in" from a path it just
/// sent (F21). Longest wins because a checkout nested inside another — legal,
/// if unusual — would otherwise resolve to its parent.
///
/// **Roots are canonicalised before the comparison, exactly as
/// [`resolve_within_any`] does**, and `path` reaches here already canonical
/// (every caller resolves it through that function first). Without this the two
/// sides can name the same directory through different symlinks — a checkout
/// under macOS's `/var -> /private/var`, say — share no path prefix, and the
/// containment silently reads as "not inside", so the worktree signal never
/// fires. A root that cannot be canonicalised is dropped rather than fatal, the
/// same call this makes for the security boundary above.
pub fn containing_root(roots: &[PathBuf], path: &Path) -> Option<PathBuf> {
	roots
		.iter()
		.filter_map(|root| dunce::canonicalize(root).ok())
		.filter(|root| path.starts_with(root))
		.max_by_key(|root| root.as_os_str().len())
}

/// Canonicalise as much of `path` as exists, then append the rest.
///
/// `fs::canonicalize` fails outright on a missing path, which would make every
/// not-yet-created file unanswerable. Walking down from the deepest existing
/// ancestor keeps the symlink resolution — the part that carries the security
/// property — while still returning an answer for a leaf that isn't there.
fn canonicalize_lexically_deep(path: &Path) -> AppResult<PathBuf> {
	let mut existing = path.to_path_buf();
	// Owned rather than borrowed: `existing` is popped as we walk up, so a
	// slice into it would not survive the loop.
	let mut rest: Vec<std::ffi::OsString> = Vec::new();

	loop {
		match dunce::canonicalize(&existing) {
			Ok(base) => {
				let mut out = base;
				// `rest` was pushed leaf-first.
				for part in rest.iter().rev() {
					out.push(part);
				}
				return Ok(out);
			}
			Err(_) => {
				// Only a *normal* component can be popped and re-appended safely.
				// A trailing `..` must never be re-appended after canonicalising
				// its parent — that is exactly the escape this function exists to
				// close, and it is reachable only for a path that doesn't exist.
				match existing.components().next_back() {
					Some(Component::Normal(name)) => {
						rest.push(name.to_os_string());
						if !existing.pop() {
							return Err(AppError::InvalidInput(format!(
								"cannot resolve path: {}",
								path.display()
							)));
						}
					}
					_ => {
						return Err(AppError::InvalidInput(format!(
							"cannot resolve path: {}",
							path.display()
						)))
					}
				}
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::fs;
	use tempfile::tempdir;

	#[test]
	fn a_file_inside_the_project_resolves() {
		let dir = tempdir().unwrap();
		let root = dir.path();
		let file = root.join("src/main.rs");
		fs::create_dir_all(file.parent().unwrap()).unwrap();
		fs::write(&file, "").unwrap();

		let got = resolve_within(root, file.to_str().unwrap()).unwrap();
		assert_eq!(got, dunce::canonicalize(&file).unwrap());
	}

	#[test]
	fn a_file_that_does_not_exist_yet_still_resolves() {
		let dir = tempdir().unwrap();
		let root = dir.path();
		let got = resolve_within(root, root.join("not/here.ts").to_str().unwrap()).unwrap();
		assert!(got.starts_with(dunce::canonicalize(root).unwrap()));
		assert!(got.ends_with("not/here.ts"));
	}

	#[test]
	fn dot_dot_cannot_climb_out() {
		let dir = tempdir().unwrap();
		let root = dir.path().join("project");
		fs::create_dir_all(root.join("src")).unwrap();
		fs::write(dir.path().join("secret.txt"), "").unwrap();

		let escape = root.join("src/../../secret.txt");
		assert!(resolve_within(&root, escape.to_str().unwrap()).is_err());
	}

	#[test]
	fn dot_dot_cannot_climb_out_through_a_path_that_does_not_exist() {
		// The lexical half: `canonicalize` can't help here because nothing along
		// the way exists, so the walk must refuse rather than pop-and-reappend.
		let dir = tempdir().unwrap();
		let root = dir.path().join("project");
		fs::create_dir_all(&root).unwrap();

		let escape = root.join("nope/../../../etc/passwd");
		assert!(resolve_within(&root, escape.to_str().unwrap()).is_err());
	}

	#[cfg(unix)]
	#[test]
	fn a_symlink_pointing_out_of_the_project_is_refused() {
		// The reason canonicalize is used at all. A textual check passes this.
		let dir = tempdir().unwrap();
		let root = dir.path().join("project");
		fs::create_dir_all(&root).unwrap();
		let outside = dir.path().join("outside.txt");
		fs::write(&outside, "secret").unwrap();

		let link = root.join("innocent.txt");
		std::os::unix::fs::symlink(&outside, &link).unwrap();

		assert!(resolve_within(&root, link.to_str().unwrap()).is_err());
	}

	#[cfg(unix)]
	#[test]
	fn a_symlink_inside_the_project_is_fine() {
		let dir = tempdir().unwrap();
		let root = dir.path().join("project");
		fs::create_dir_all(root.join("src")).unwrap();
		let target = root.join("src/real.rs");
		fs::write(&target, "").unwrap();
		let link = root.join("alias.rs");
		std::os::unix::fs::symlink(&target, &link).unwrap();

		assert_eq!(
			resolve_within(&root, link.to_str().unwrap()).unwrap(),
			dunce::canonicalize(&target).unwrap()
		);
	}

	#[test]
	fn an_absolute_path_elsewhere_is_refused() {
		let dir = tempdir().unwrap();
		let root = dir.path().join("project");
		fs::create_dir_all(&root).unwrap();

		assert!(resolve_within(&root, "/etc/passwd").is_err());
	}

	#[test]
	fn a_relative_path_is_refused_rather_than_guessed_at() {
		let dir = tempdir().unwrap();
		assert!(resolve_within(dir.path(), "src/main.rs").is_err());
	}

	#[test]
	fn a_sibling_project_sharing_a_prefix_is_not_inside() {
		// `starts_with` on `Path` compares components, not bytes, so this is
		// already right — pinned because a string-prefix rewrite would break it
		// and every test above would still pass.
		let dir = tempdir().unwrap();
		let root = dir.path().join("project");
		let sibling = dir.path().join("project2");
		fs::create_dir_all(&root).unwrap();
		fs::create_dir_all(&sibling).unwrap();
		fs::write(sibling.join("f.txt"), "").unwrap();

		assert!(resolve_within(&root, sibling.join("f.txt").to_str().unwrap()).is_err());
	}

	#[test]
	fn the_root_itself_resolves() {
		let dir = tempdir().unwrap();
		let got = resolve_within(dir.path(), dir.path().to_str().unwrap()).unwrap();
		assert_eq!(got, dunce::canonicalize(dir.path()).unwrap());
	}

	#[cfg(unix)]
	#[test]
	fn containing_root_matches_a_root_named_through_a_symlink() {
		// The `/var -> /private/var` shape in miniature: the checkout is named to
		// us through a symlink, while the request has already been canonicalised
		// past it. The two must still be recognised as the same tree, or the F21
		// worktree signal silently never fires.
		let dir = tempdir().unwrap();
		let real = dir.path().join("checkout");
		fs::create_dir_all(real.join("src")).unwrap();
		let link = dir.path().join("via-link");
		std::os::unix::fs::symlink(&real, &link).unwrap();

		let file = dunce::canonicalize(&real.join("src")).unwrap();
		assert_eq!(containing_root(&[link], &file), Some(dunce::canonicalize(&real).unwrap()));
	}
}
