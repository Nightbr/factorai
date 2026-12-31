//! Changing what a project holds rather than what a file says
//! (specs/05-features.md F12, ADR-0126).
//!
//! `services::files` reads, and writes the contents of one file. This is the
//! other half: the name a file has. Only the renderer calls it, only from a row
//! the human acted on, and none of it is offered to an agent over the MCP tool
//! server (ADR-0029, ADR-0039).
//!
//! **Nothing here overwrites.** A name that is taken is refused by the kernel
//! rather than by a check before the call, because an agent is writing in the
//! same folders and the gap between the two is where its file would go.

use std::ffi::OsStr;
#[cfg(unix)]
use std::fs;
use std::io;
use std::path::Path;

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
	renamed.map_err(|e| match e.kind() {
		io::ErrorKind::AlreadyExists => taken(name),
		io::ErrorKind::NotFound => AppError::NotFound(format!("path {path}")),
		io::ErrorKind::PermissionDenied => {
			AppError::Io(format!("permission denied renaming {path}"))
		}
		_ => AppError::Io(format!("{path}: {e}")),
	})?;
	Ok(text(&to))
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
	use std::fs;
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
}
