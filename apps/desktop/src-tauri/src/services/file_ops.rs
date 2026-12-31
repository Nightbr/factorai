//! Changing what a project holds rather than what a file says
//! (specs/05-features.md F12, ADR-0126).
//!
//! `services::files` reads, and writes the contents of one file. This is the
//! other half: the name a file has, and whether it is there. Only the renderer
//! calls it, only from a row the human acted on, and none of it is offered to an
//! agent over the MCP tool server (ADR-0029, ADR-0039).
//!
//! **Nothing here overwrites.** A name that is taken is refused by the kernel
//! rather than by a check before the call, because an agent is writing in the
//! same folders and the gap between the two is where its file would go.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::{fs, io};

use serde::Serialize;

use crate::error::{AppError, AppResult};

/// Give a file or a folder another name in the folder it is in, and answer with
/// its new path.
///
/// `new_name` is a name and never a path: moving is another act, with rules of
/// its own. A symlink is renamed itself, since nothing here follows the last
/// component.
pub fn rename_path(path: &str, new_name: &str) -> AppResult<String> {
	let from = absolute(path)?;
	let name = valid_name(new_name)?;
	let (Some(parent), Some(old_name)) = (from.parent(), from.file_name()) else {
		return Err(AppError::InvalidInput(format!("cannot rename {path}")));
	};
	let to = parent.join(name);
	if old_name == OsStr::new(name) {
		return Ok(text(&to));
	}

	#[cfg(unix)]
	let renamed = if is_same_entry(from, &to) {
		// `readme.md` to `README.md` where the disk folds case: the new name is
		// taken, by the file being renamed.
		fs::rename(from, &to)
	} else {
		rename_noreplace(from, &to)
	};
	// Windows tells the two apart by itself, folder by folder.
	#[cfg(windows)]
	let renamed = rename_noreplace(from, &to);
	renamed.map_err(|e| refusal(&e, name, path, "renaming"))?;
	Ok(text(&to))
}

/// Make an empty file or folder called `name` in the folder `parent`, and answer
/// with its path. The parent is not made: a missing one is an error.
pub fn create_path(parent: &str, name: &str, is_dir: bool) -> AppResult<String> {
	let to = absolute(parent)?.join(valid_name(name)?);
	let created = if is_dir {
		fs::create_dir(&to)
	} else {
		fs::OpenOptions::new().write(true).create_new(true).open(&to).map(drop)
	};
	created.map_err(|e| match e.kind() {
		// What Windows says of a new file where a folder has the name.
		io::ErrorKind::PermissionDenied if fs::symlink_metadata(&to).is_ok() => taken(name),
		_ => refusal(&e, name, parent, "writing in"),
	})?;
	Ok(text(&to))
}

/// Copy a file or folder beside itself, and answer with the copy's path.
pub fn duplicate_path(path: &str) -> AppResult<String> {
	let from = absolute(path)?;
	let Some(parent) = from.parent() else {
		return Err(AppError::InvalidInput(format!("cannot duplicate {path}")));
	};
	copy_into(from, parent, None).map(|to| text(&to))
}

/// Copy files and folders from anywhere into the folder `into`. One that fails does
/// not stop the others.
pub fn paste_files(paths: &[String], into: &str) -> AppResult<PasteOutcome> {
	let sources = paths.iter().map(|path| absolute(path)).collect::<AppResult<Vec<_>>>()?;
	let folder = absolute(into)?;
	let real_folder = fs::canonicalize(folder).map_err(|e| copy_error(folder, &e))?;
	let mut outcome = PasteOutcome::default();
	for (path, from) in paths.iter().zip(sources) {
		// A link to a folder is copied as a link, so it can go anywhere.
		let is_dir = fs::symlink_metadata(from).is_ok_and(|m| m.is_dir());
		let copied = if is_dir && fs::canonicalize(from).is_ok_and(|f| real_folder.starts_with(f)) {
			// It would be copying its own copy for ever.
			Err(AppError::InvalidInput("A folder cannot be pasted into itself.".into()))
		} else {
			copy_into(from, folder, from.file_name())
		};
		match copied {
			Ok(copy) => outcome.pasted.push(text(&copy)),
			Err(e) => {
				outcome.failed.push(PathFailure { path: path.clone(), reason: e.message().into() })
			}
		}
	}
	Ok(outcome)
}

/// Copy `from` into the folder `into`, as `own_name` where one is given and free,
/// or under the first free name of [`copy_names`].
///
/// Built in a temporary folder there and renamed into place, so that half a copy
/// never has the copy's name, and a copy that fails takes what it wrote with it.
fn copy_into(from: &Path, into: &Path, own_name: Option<&OsStr>) -> AppResult<PathBuf> {
	let failed = |e: io::Error| copy_error(from, &e);
	let Some(name) = from.file_name() else {
		return Err(AppError::InvalidInput(format!("cannot copy {}", from.display())));
	};
	// Through a link, as the tree draws it. The copy itself is still a link.
	let is_dir = fs::metadata(from).is_ok_and(|m| m.is_dir());
	let temp = building_site(into).map_err(failed)?;
	let built = temp.path().join("copy");
	let mut folders = Vec::new();
	copy_entry(from, &built, &mut folders)?;
	// From the inside out, since a folder may close the way to what it holds. The
	// owner keeps every right until the copy is in place: a folder nobody may write
	// in cannot be moved to another folder, or cleaned up.
	folders.reverse();
	for (folder, permissions) in &folders {
		fs::set_permissions(folder, open_to_owner(permissions)).map_err(failed)?;
	}

	for candidate in own_name.map(OsStr::to_owned).into_iter().chain(copy_names(name, is_dir)) {
		let to = into.join(candidate);
		match rename_noreplace(&built, &to) {
			Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
			Err(e) => return Err(failed(e)),
			Ok(()) => {}
		}
		for (folder, permissions) in folders {
			let folder = to.join(folder.strip_prefix(&built).unwrap_or(&folder));
			// The copy is whole and has its name. What fails here is a folder that
			// someone has already moved, and it is theirs.
			let _ = fs::set_permissions(folder, permissions);
		}
		return Ok(to);
	}
	unreachable!("copy_names never ends")
}

/// Where a copy is built: beside where it goes, since a rename does not cross
/// disks. Closed to everyone else, because what is copied may be, and out of git's
/// sight, because an agent may be staging everything.
fn building_site(into: &Path) -> io::Result<tempfile::TempDir> {
	let mut site = tempfile::Builder::new();
	site.prefix(".factorai-copy-");
	#[cfg(unix)]
	{
		use std::os::unix::fs::PermissionsExt;
		site.permissions(fs::Permissions::from_mode(0o700));
	}
	let site = site.tempdir_in(into)?;
	fs::write(site.path().join(".gitignore"), "*\n")?;
	Ok(site)
}

#[cfg(unix)]
fn open_to_owner(permissions: &fs::Permissions) -> fs::Permissions {
	use std::os::unix::fs::PermissionsExt;
	fs::Permissions::from_mode(permissions.mode() | 0o700)
}

/// A read-only folder can be written in, moved and removed there.
#[cfg(windows)]
fn open_to_owner(permissions: &fs::Permissions) -> fs::Permissions {
	permissions.clone()
}

/// Copy one entry, and what is in it. The folders made are noted with the
/// permissions they are to have, a folder before what it holds.
fn copy_entry(
	from: &Path,
	to: &Path,
	folders: &mut Vec<(PathBuf, fs::Permissions)>,
) -> AppResult<()> {
	let failed = |e: io::Error| copy_error(from, &e);
	let meta = fs::symlink_metadata(from).map_err(failed)?;
	let kind = meta.file_type();
	if kind.is_symlink() {
		copy_symlink(from, to).map_err(failed)
	} else if kind.is_dir() {
		fs::create_dir(to).map_err(failed)?;
		folders.push((to.to_path_buf(), meta.permissions()));
		for entry in fs::read_dir(from).map_err(failed)? {
			let entry = entry.map_err(failed)?;
			copy_entry(&entry.path(), &to.join(entry.file_name()), folders)?;
		}
		Ok(())
	} else if kind.is_file() {
		// With its permission bits, which is `fs::copy`'s own promise.
		fs::copy(from, to).map(drop).and_then(|()| unlock(to)).map_err(failed)
	} else {
		// A pipe would be waited on for ever, and leaving it out would be a copy
		// that is not one.
		Err(AppError::InvalidInput(format!(
			"{} is not a file, a folder or a link, so it cannot be copied.",
			from.display()
		)))
	}
}

/// `fs::copy` takes the Finder's "Locked" along, and a locked file can be neither
/// moved nor removed.
#[cfg(target_os = "macos")]
fn unlock(path: &Path) -> io::Result<()> {
	use std::os::macos::fs::MetadataExt;
	use std::os::unix::ffi::OsStrExt;

	const LOCKED: u32 = libc::UF_IMMUTABLE | libc::UF_APPEND;
	let flags = fs::symlink_metadata(path)?.st_flags();
	if flags & LOCKED == 0 {
		return Ok(());
	}
	let path = std::ffi::CString::new(path.as_os_str().as_bytes())?;
	// SAFETY: `path` is a NUL-terminated string that outlives the call.
	match unsafe { libc::chflags(path.as_ptr(), flags & !LOCKED) } {
		0 => Ok(()),
		_ => Err(io::Error::last_os_error()),
	}
}

#[cfg(not(target_os = "macos"))]
fn unlock(_: &Path) -> io::Result<()> {
	Ok(())
}

#[cfg(unix)]
fn copy_symlink(from: &Path, to: &Path) -> io::Result<()> {
	std::os::unix::fs::symlink(fs::read_link(from)?, to)
}

#[cfg(windows)]
fn copy_symlink(from: &Path, to: &Path) -> io::Result<()> {
	use std::os::windows::fs::{symlink_dir, symlink_file};
	let target = fs::read_link(from)?;
	// Windows has two kinds, and only the thing at the other end says which.
	if fs::metadata(from).is_ok_and(|m| m.is_dir()) {
		symlink_dir(target, to)
	} else {
		symlink_file(target, to)
	}
}

/// `notes copy.md`, `notes copy 2.md`, and so on. A folder's name has no extension,
/// whatever dots are in it.
fn copy_names(name: &OsStr, is_dir: bool) -> impl Iterator<Item = OsString> {
	let path = Path::new(name);
	let (stem, extension) = match (is_dir, path.file_stem(), path.extension()) {
		(false, Some(stem), Some(extension)) => {
			(stem.to_os_string(), Some(extension.to_os_string()))
		}
		_ => (name.to_os_string(), None),
	};
	(1u32..).map(move |n| {
		let mut name = stem.clone();
		name.push(" copy");
		if n > 1 {
			name.push(format!(" {n}"));
		}
		if let Some(extension) = &extension {
			name.push(".");
			name.push(extension);
		}
		name
	})
}

fn copy_error(path: &Path, e: &io::Error) -> AppError {
	match e.kind() {
		io::ErrorKind::NotFound => AppError::NotFound(format!("path {}", path.display())),
		io::ErrorKind::PermissionDenied => {
			AppError::Io(format!("permission denied copying {}", path.display()))
		}
		_ => AppError::Io(format!("{}: {e}", path.display())),
	}
}

fn refusal(e: &io::Error, name: &str, path: &str, doing: &str) -> AppError {
	match e.kind() {
		io::ErrorKind::AlreadyExists => taken(name),
		io::ErrorKind::NotFound => AppError::NotFound(format!("path {path}")),
		io::ErrorKind::PermissionDenied => {
			AppError::Io(format!("permission denied {doing} {path}"))
		}
		_ => AppError::Io(format!("{path}: {e}")),
	}
}

/// What became of each path [`trash_paths`] was given.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashOutcome {
	/// No longer at its path: moved to the trash, or gone before it was reached.
	pub trashed: Vec<String>,
	/// Still where it was.
	pub failed: Vec<PathFailure>,
}

/// What became of each path [`paste_files`] was given.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteOutcome {
	/// The copies, by the names they got.
	pub pasted: Vec<String>,
	pub failed: Vec<PathFailure>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathFailure {
	pub path: String,
	pub reason: String,
}

/// Move files and folders to the OS trash (ADR-0027, ADR-0126).
///
/// One at a time, and past a failure: the caller closes the tabs of what went and
/// keeps the unsaved edits of what did not, so it has to know which is which.
///
/// **A trash that refuses is a failure and never a delete.**
pub fn trash_paths(paths: &[String]) -> AppResult<TrashOutcome> {
	trash_each(paths, move_to_trash)
}

fn trash_each(
	paths: &[String],
	to_trash: impl Fn(&Path) -> Result<(), trash::Error>,
) -> AppResult<TrashOutcome> {
	// All of them before the first one moves.
	let targets = paths.iter().map(|path| absolute(path)).collect::<AppResult<Vec<_>>>()?;
	let mut outcome = TrashOutcome::default();
	for (path, target) in paths.iter().zip(targets) {
		let refused = if is_gone(target) { None } else { to_trash(target).err() };
		// The disk is asked, and not only the call: what the renderer closes is
		// decided by this answer.
		if is_gone(target) {
			outcome.trashed.push(path.clone());
		} else {
			outcome.failed.push(PathFailure {
				path: path.clone(),
				reason: refused
					.map_or_else(|| "It was not moved to the trash.".into(), trash_reason),
			});
		}
	}
	Ok(outcome)
}

/// The system's own words where it gave some. The crate prints its errors as Rust
/// values, and puts its own words before the system's.
fn trash_reason(error: trash::Error) -> String {
	let said = match error {
		trash::Error::Unknown { description } | trash::Error::Os { description, .. } => description,
		#[cfg(all(unix, not(target_os = "macos")))]
		trash::Error::FileSystem { source, .. } => source.to_string(),
		other => other.to_string(),
	};
	["`trashItemAtURL` failed: ", "windows error: "]
		.iter()
		.find_map(|before| said.split_once(before))
		.map_or_else(|| said.clone(), |(_, reason)| reason.to_owned())
}

/// Asked of the entry itself, so a symlink to nothing is still there.
fn is_gone(path: &Path) -> bool {
	matches!(fs::symlink_metadata(path), Err(e) if e.kind() == io::ErrorKind::NotFound)
}

/// `NSFileManager` rather than the crate's default, which asks the Finder through
/// AppleScript: that waits for a permission the person may never have given. The
/// crate warns that the Finder's "Put Back" can be missing this way on some systems.
#[cfg(target_os = "macos")]
fn move_to_trash(path: &Path) -> Result<(), trash::Error> {
	use trash::macos::{DeleteMethod, TrashContextExtMacos};

	let mut context = trash::TrashContext::default();
	context.set_delete_method(DeleteMethod::NsFileManager);
	context.delete(path)
}

#[cfg(not(target_os = "macos"))]
fn move_to_trash(path: &Path) -> Result<(), trash::Error> {
	trash::delete(path)
}

fn absolute(path: &str) -> AppResult<&Path> {
	let path = Path::new(path);
	if path.is_absolute() {
		Ok(path)
	} else {
		Err(AppError::InvalidInput(format!("not an absolute path: {}", path.display())))
	}
}

/// The name as the filesystem would take it, or why it would not. Worded for the
/// person who typed it, since the tree shows it under the field.
fn valid_name(name: &str) -> AppResult<&str> {
	let refuse = |why: &str| Err(AppError::InvalidInput(why.into()));
	if name.trim().is_empty() {
		return refuse("A name is required.");
	}
	if name == "." || name == ".." {
		return refuse("This name is reserved.");
	}
	if name.contains('/') || (cfg!(windows) && name.contains('\\')) {
		return refuse("A name cannot contain a path separator.");
	}
	if name.contains('\0') || (cfg!(windows) && name.contains([':', '*', '?', '"', '<', '>', '|']))
	{
		return refuse("A name cannot contain this character.");
	}
	Ok(name)
}

fn taken(name: &str) -> AppError {
	AppError::InvalidInput(format!("“{name}” already exists in this folder."))
}

/// Do these two names, differing only in case, lead to one entry?
///
/// Asked of the names first: two hard links to one file are one inode under two
/// names, and renaming one over the other does nothing while reporting success.
#[cfg(unix)]
fn is_same_entry(from: &Path, to: &Path) -> bool {
	let folded = |p: &Path| p.file_name().map(|n| n.to_string_lossy().to_lowercase());
	folded(from) == folded(to) && same_file(from, to)
}

#[cfg(unix)]
fn same_file(a: &Path, b: &Path) -> bool {
	use std::os::unix::fs::MetadataExt;
	match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
		(Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
		_ => false,
	}
}

/// Rename, failing with `AlreadyExists` when anything has the new name.
///
/// `std::fs::rename` replaces a file without a word on every platform.
#[cfg(unix)]
fn rename_noreplace(from: &Path, to: &Path) -> io::Result<()> {
	use rustix::fs::{renameat_with, RenameFlags, CWD};
	use rustix::io::Errno;

	match renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE) {
		// A filesystem without the flag, such as a network share: check, then
		// rename, which is what is left.
		Err(Errno::NOSYS | Errno::INVAL | Errno::NOTSUP) => {
			if fs::symlink_metadata(to).is_ok() {
				return Err(io::ErrorKind::AlreadyExists.into());
			}
			fs::rename(from, to)
		}
		other => Ok(other?),
	}
}

#[cfg(windows)]
fn rename_noreplace(from: &Path, to: &Path) -> io::Result<()> {
	super::windows_files::rename_noreplace(from, to)
}

fn text(path: &Path) -> String {
	path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
	use super::*;
	use tempfile::tempdir;

	fn write(dir: &Path, name: &str, contents: &str) -> String {
		let path = dir.join(name);
		fs::write(&path, contents).unwrap();
		text(&path)
	}

	fn names(dir: &Path) -> Vec<String> {
		let mut names: Vec<_> = fs::read_dir(dir)
			.unwrap()
			.map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
			.collect();
		names.sort();
		names
	}

	#[test]
	fn renames_a_file_and_answers_with_its_new_path() {
		let dir = tempdir().unwrap();
		let from = write(dir.path(), "notes.txt", "kept");

		let to = rename_path(&from, "notes.md").unwrap();

		assert_eq!(to, text(&dir.path().join("notes.md")));
		assert_eq!(fs::read_to_string(to).unwrap(), "kept");
		assert_eq!(names(dir.path()), ["notes.md"]);
	}

	#[test]
	fn renames_a_folder_with_what_is_in_it() {
		let dir = tempdir().unwrap();
		fs::create_dir(dir.path().join("old")).unwrap();
		write(&dir.path().join("old"), "a.ts", "a");

		let to = rename_path(&text(&dir.path().join("old")), "new").unwrap();

		assert_eq!(names(Path::new(&to)), ["a.ts"]);
	}

	#[test]
	fn a_taken_name_is_refused_and_both_files_survive() {
		let dir = tempdir().unwrap();
		let from = write(dir.path(), "a.txt", "a");
		write(dir.path(), "b.txt", "b");

		let err = rename_path(&from, "b.txt").unwrap_err();

		assert!(matches!(err, AppError::InvalidInput(_)), "{err}");
		assert!(err.to_string().contains("“b.txt” already exists"), "{err}");
		assert_eq!(fs::read_to_string(&from).unwrap(), "a");
		assert_eq!(fs::read_to_string(dir.path().join("b.txt")).unwrap(), "b");
	}

	/// `rename(2)` would replace an empty folder without a word.
	#[test]
	fn an_empty_folder_with_the_name_is_not_replaced() {
		let dir = tempdir().unwrap();
		fs::create_dir(dir.path().join("a")).unwrap();
		fs::create_dir(dir.path().join("b")).unwrap();

		assert!(rename_path(&text(&dir.path().join("a")), "b").is_err());
		assert_eq!(names(dir.path()), ["a", "b"]);
	}

	/// On a disk that folds case the new name is taken by the file itself, and on
	/// one that does not it is free. Both end with the new spelling.
	#[test]
	fn only_the_case_can_change() {
		let dir = tempdir().unwrap();
		let from = write(dir.path(), "readme.md", "x");

		rename_path(&from, "README.md").unwrap();

		assert_eq!(names(dir.path()), ["README.md"]);
	}

	#[test]
	fn the_same_name_is_nothing_to_do() {
		let dir = tempdir().unwrap();
		let from = write(dir.path(), "a.txt", "a");

		assert_eq!(rename_path(&from, "a.txt").unwrap(), from);
	}

	#[test]
	fn a_name_is_not_a_path() {
		let dir = tempdir().unwrap();
		let from = write(dir.path(), "a.txt", "a");
		fs::create_dir(dir.path().join("sub")).unwrap();

		for name in ["sub/a.txt", "../a.txt", "/a.txt", "", "  ", ".", "..", "a\0b"] {
			let err = rename_path(&from, name).unwrap_err();
			assert!(matches!(err, AppError::InvalidInput(_)), "{name:?}: {err}");
		}
		assert_eq!(names(dir.path()), ["a.txt", "sub"]);
	}

	#[test]
	fn a_missing_path_and_a_relative_one_say_so() {
		let dir = tempdir().unwrap();
		let gone = text(&dir.path().join("gone"));

		assert!(matches!(rename_path(&gone, "b").unwrap_err(), AppError::NotFound(_)));
		assert!(matches!(rename_path("a.txt", "b").unwrap_err(), AppError::InvalidInput(_)));
	}

	#[cfg(unix)]
	#[test]
	fn a_symlink_is_renamed_and_its_target_is_not() {
		let dir = tempdir().unwrap();
		let target = write(dir.path(), "target.txt", "t");
		let link = dir.path().join("link");
		std::os::unix::fs::symlink(&target, &link).unwrap();

		let to = rename_path(&text(&link), "alias").unwrap();

		assert_eq!(fs::read_link(to).unwrap(), Path::new(&target));
		assert_eq!(names(dir.path()), ["alias", "target.txt"]);
	}

	/// A link whose target has gone still holds its name.
	#[cfg(unix)]
	#[test]
	fn a_broken_symlink_with_the_name_is_not_replaced() {
		let dir = tempdir().unwrap();
		let from = write(dir.path(), "a.txt", "a");
		std::os::unix::fs::symlink("/nowhere", dir.path().join("b.txt")).unwrap();

		assert!(rename_path(&from, "b.txt").is_err());
		assert_eq!(names(dir.path()), ["a.txt", "b.txt"]);
	}

	/// Stands in for the OS trash, which a test must not fill.
	fn bin(dir: &Path) -> impl Fn(&Path) -> Result<(), trash::Error> {
		let bin = dir.join("bin");
		fs::create_dir(&bin).unwrap();
		move |path| {
			fs::rename(path, bin.join(path.file_name().unwrap())).unwrap();
			Ok(())
		}
	}

	fn refuse(_: &Path) -> Result<(), trash::Error> {
		Err(trash::Error::Unknown { description: "no trash here".into() })
	}

	#[test]
	fn the_reason_is_what_the_system_said() {
		let reason = |said: &str| trash_reason(trash::Error::Unknown { description: said.into() });
		assert_eq!(
			reason(
				"While deleting '\"/p/a.ts\"', `trashItemAtURL` failed: The volume has no trash."
			),
			"The volume has no trash."
		);
		assert_eq!(reason("windows error: Access is denied."), "Access is denied.");
		assert_eq!(reason("Some operations were aborted"), "Some operations were aborted");
	}

	#[test]
	fn what_the_trash_refuses_is_reported_and_stays_and_the_rest_goes() {
		let dir = tempdir().unwrap();
		let kept = write(dir.path(), "kept.txt", "k");
		let sent = write(dir.path(), "sent.txt", "s");
		let to_bin = bin(dir.path());

		let outcome = trash_each(&[kept.clone(), sent.clone()], |path| {
			if path == Path::new(&kept) {
				refuse(path)
			} else {
				to_bin(path)
			}
		})
		.unwrap();

		assert_eq!(outcome.trashed, [sent]);
		assert_eq!(outcome.failed.len(), 1);
		assert_eq!(outcome.failed[0].path, kept);
		assert_eq!(outcome.failed[0].reason, "no trash here");
		assert_eq!(names(dir.path()), ["bin", "kept.txt"]);
	}

	#[test]
	fn a_file_still_there_after_a_success_did_not_go() {
		let dir = tempdir().unwrap();
		let path = write(dir.path(), "big.iso", "b");

		let outcome = trash_each(&[path], |_| Ok(())).unwrap();

		assert!(outcome.trashed.is_empty());
		assert_eq!(outcome.failed[0].reason, "It was not moved to the trash.");
	}

	#[test]
	fn a_file_that_has_gone_already_counts_as_gone() {
		let dir = tempdir().unwrap();
		let gone = text(&dir.path().join("gone.txt"));

		let outcome = trash_each(std::slice::from_ref(&gone), refuse).unwrap();

		assert_eq!(outcome.trashed, [gone]);
		assert!(outcome.failed.is_empty());
	}

	#[test]
	fn one_relative_path_stops_all_of_them_before_any_moves() {
		let dir = tempdir().unwrap();
		let path = write(dir.path(), "a.txt", "a");

		let refused = trash_each(&[path, "b.txt".into()], bin(dir.path())).unwrap_err();

		assert!(matches!(refused, AppError::InvalidInput(_)));
		assert_eq!(names(dir.path()), ["a.txt", "bin"]);
	}

	/// Run by hand, since it leaves two links in the trash of whoever runs it:
	/// `cargo test the_real_trash -- --ignored`.
	#[cfg(unix)]
	#[test]
	#[ignore = "moves two links to the real trash"]
	fn the_real_trash_takes_a_link_and_leaves_its_target() {
		let dir = tempdir().unwrap();
		let target = write(dir.path(), "target.txt", "t");
		let link = dir.path().join("factorai-test-link");
		let broken = dir.path().join("factorai-test-broken-link");
		std::os::unix::fs::symlink(target, &link).unwrap();
		std::os::unix::fs::symlink("/nowhere", &broken).unwrap();

		let outcome = trash_paths(&[text(&link), text(&broken)]).unwrap();

		assert!(outcome.failed.is_empty(), "{outcome:?}");
		assert_eq!(names(dir.path()), ["target.txt"]);
	}

	#[test]
	fn creates_an_empty_file_and_a_folder_and_answers_with_their_paths() {
		let dir = tempdir().unwrap();
		let parent = text(dir.path());

		let file = create_path(&parent, "notes.md", false).unwrap();
		let folder = create_path(&parent, "docs", true).unwrap();

		assert_eq!(fs::read(&file).unwrap(), b"");
		assert!(Path::new(&folder).is_dir());
		assert_eq!(names(dir.path()), ["docs", "notes.md"]);
	}

	#[test]
	fn creating_over_a_taken_name_is_refused_and_leaves_what_has_it() {
		let dir = tempdir().unwrap();
		let parent = text(dir.path());
		let kept = write(dir.path(), "a.txt", "kept");
		fs::create_dir(dir.path().join("docs")).unwrap();

		for (name, is_dir) in [("a.txt", false), ("a.txt", true), ("docs", false), ("docs", true)] {
			let refused = create_path(&parent, name, is_dir).unwrap_err();
			assert!(refused.to_string().contains("already exists"), "{name} {is_dir}: {refused}");
		}
		assert_eq!(fs::read_to_string(kept).unwrap(), "kept");
	}

	#[test]
	fn a_missing_parent_is_an_error_and_is_not_made() {
		let dir = tempdir().unwrap();
		let gone = text(&dir.path().join("gone"));

		assert!(matches!(create_path(&gone, "a", false).unwrap_err(), AppError::NotFound(_)));
		assert!(matches!(create_path(&gone, "a", true).unwrap_err(), AppError::NotFound(_)));
		assert!(create_path(&text(dir.path()), "a/b.ts", false).is_err());
		assert!(names(dir.path()).is_empty());
	}

	#[test]
	fn duplicates_take_the_first_free_name_and_leave_the_others() {
		let dir = tempdir().unwrap();
		let from = write(dir.path(), "notes.md", "new");
		write(dir.path(), "notes copy.md", "older");

		let copy = duplicate_path(&from).unwrap();

		assert_eq!(copy, text(&dir.path().join("notes copy 2.md")));
		assert_eq!(fs::read_to_string(copy).unwrap(), "new");
		assert_eq!(fs::read_to_string(dir.path().join("notes copy.md")).unwrap(), "older");
		assert_eq!(names(dir.path()), ["notes copy 2.md", "notes copy.md", "notes.md"]);
	}

	#[test]
	fn the_copy_mark_goes_before_an_extension_and_only_there() {
		let first = |name: &str, is_dir| {
			copy_names(OsStr::new(name), is_dir).next().unwrap().into_string().unwrap()
		};
		assert_eq!(first("a.test.ts", false), "a.test copy.ts");
		assert_eq!(first("Makefile", false), "Makefile copy");
		assert_eq!(first(".env", false), ".env copy");
		assert_eq!(first("v1.2", true), "v1.2 copy");
	}

	#[cfg(unix)]
	#[test]
	fn a_folder_is_copied_with_its_links_and_permissions() {
		use std::os::unix::fs::{symlink, PermissionsExt};
		let dir = tempdir().unwrap();
		let from = dir.path().join("src");
		let locked = from.join("locked");
		fs::create_dir_all(&locked).unwrap();
		let secret = write(&from, ".env", "k");
		write(&locked, "a.ts", "a");
		symlink("../elsewhere", from.join("link")).unwrap();
		let mode = |path: &Path, mode| fs::set_permissions(path, fs::Permissions::from_mode(mode));
		mode(Path::new(&secret), 0o600).unwrap();
		mode(&locked, 0o555).unwrap();
		mode(&from, 0o555).unwrap();

		let copy = PathBuf::from(duplicate_path(&text(&from)).unwrap());

		let bits = |path: PathBuf| fs::metadata(path).unwrap().permissions().mode() & 0o777;
		assert_eq!(names(&copy), [".env", "link", "locked"]);
		assert_eq!(fs::read_link(copy.join("link")).unwrap(), Path::new("../elsewhere"));
		assert_eq!(fs::read_to_string(copy.join("locked/a.ts")).unwrap(), "a");
		assert_eq!(bits(copy.join(".env")), 0o600);
		assert_eq!(bits(copy.join("locked")), 0o555);
		assert_eq!(bits(copy.clone()), 0o555);
		assert_eq!(names(dir.path()), ["src", "src copy"]);
		// Or the temporary folder of this test could not be removed.
		for folder in [&from, &locked, &copy, &copy.join("locked")] {
			mode(folder, 0o755).unwrap();
		}
	}

	#[cfg(unix)]
	#[test]
	fn a_link_to_a_folder_is_named_like_the_folder_it_looks_like() {
		let dir = tempdir().unwrap();
		fs::create_dir(dir.path().join("releases")).unwrap();
		std::os::unix::fs::symlink("releases", dir.path().join("v1.2")).unwrap();

		let copy = duplicate_path(&text(&dir.path().join("v1.2"))).unwrap();

		assert_eq!(copy, text(&dir.path().join("v1.2 copy")));
		assert_eq!(fs::read_link(copy).unwrap(), Path::new("releases"));
	}

	#[cfg(unix)]
	#[test]
	fn half_a_copy_is_closed_to_others_and_hidden_from_git() {
		use std::os::unix::fs::PermissionsExt;
		let dir = tempdir().unwrap();
		let repo = git2::Repository::init(dir.path()).unwrap();

		let site = building_site(dir.path()).unwrap();
		write(site.path(), "copy", "half");

		assert_eq!(fs::metadata(site.path()).unwrap().permissions().mode() & 0o777, 0o700);
		let half = site.path().join("copy");
		assert!(repo.status_should_ignore(half.strip_prefix(dir.path()).unwrap()).unwrap());
	}

	#[cfg(target_os = "macos")]
	#[test]
	fn a_file_locked_in_the_finder_is_copied_unlocked() {
		let dir = tempdir().unwrap();
		let from = write(dir.path(), "notes.md", "a");
		let lock = |flag: &str| {
			let done = std::process::Command::new("chflags").args([flag, &from]).status().unwrap();
			assert!(done.success());
		};
		lock("uchg");

		let copy = duplicate_path(&from);
		// Or the temporary folder of this test could not be removed.
		lock("nouchg");

		fs::write(copy.unwrap(), "b").unwrap();
		assert_eq!(names(dir.path()), ["notes copy.md", "notes.md"]);
	}

	#[cfg(unix)]
	#[test]
	fn what_cannot_be_copied_is_named_and_nothing_is_left_behind() {
		let dir = tempdir().unwrap();
		let from = dir.path().join("run");
		fs::create_dir(&from).unwrap();
		write(&from, "a.ts", "a");
		let _socket = std::os::unix::net::UnixListener::bind(from.join("agent.sock")).unwrap();

		let refused = duplicate_path(&text(&from)).unwrap_err().to_string();

		assert!(refused.contains("agent.sock is not a file"), "{refused}");
		assert_eq!(names(dir.path()), ["run"]);
	}

	#[test]
	fn pasted_files_keep_their_name_or_take_the_next_one() {
		let (from, into) = (tempdir().unwrap(), tempdir().unwrap());
		let notes = write(from.path(), "notes.md", "new");
		fs::create_dir(from.path().join("src")).unwrap();
		write(&from.path().join("src"), "a.ts", "a");
		write(into.path(), "notes.md", "here first");
		let paths = [notes, text(&from.path().join("gone.md")), text(&from.path().join("src"))];

		let outcome = paste_files(&paths, &text(into.path())).unwrap();

		let copies = [into.path().join("notes copy.md"), into.path().join("src")];
		assert_eq!(outcome.pasted, copies.map(|path| text(&path)));
		assert_eq!(outcome.failed.len(), 1);
		assert_eq!(outcome.failed[0].path, paths[1]);
		assert_eq!(fs::read_to_string(into.path().join("notes.md")).unwrap(), "here first");
		assert_eq!(names(into.path()), ["notes copy.md", "notes.md", "src"]);
		assert_eq!(names(from.path()), ["notes.md", "src"]);
	}

	#[test]
	fn a_folder_is_not_pasted_into_itself_or_under_itself() {
		let dir = tempdir().unwrap();
		let src = dir.path().join("src");
		let deep = src.join("lib/deep");
		fs::create_dir_all(&deep).unwrap();
		fs::create_dir(dir.path().join("src-old")).unwrap();

		for into in [&src, &deep] {
			let outcome = paste_files(&[text(&src)], &text(into)).unwrap();
			assert_eq!(outcome.failed[0].reason, "A folder cannot be pasted into itself.");
		}
		let beside = paste_files(&[text(&src)], &text(&dir.path().join("src-old"))).unwrap();

		assert_eq!(beside.pasted, [text(&dir.path().join("src-old").join("src"))]);
		assert_eq!(names(&src), ["lib"]);
		assert_eq!(names(&deep), [""; 0]);
	}
}
