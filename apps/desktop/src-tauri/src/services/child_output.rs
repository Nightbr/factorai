//! What a program we start prints, kept in a temporary file and not read from a
//! pipe (03-backend § `forge`).
//!
//! A pipe ends when the last program that holds it is gone, and that is not always
//! the one we started: macOS makes a pipe and keeps it from other children in two
//! steps, so one spawned in between holds it too, and a whole answer waits for a
//! program that has nothing to do with it. A file has all that was written once the
//! program has exited, and it is never full.
//!
//! The file goes away by itself: it has no name on macOS and Linux, and Windows
//! deletes it with its last handle.

use std::fs::File;
use std::io::{self, Read, Seek};
use std::path::Path;

use tracing::warn;

/// A file for one stream. Give the child a `try_clone` and keep this one.
pub(crate) fn file() -> io::Result<File> {
	file_in(&std::env::temp_dir())
}

/// The error names the file: on its own, "No such file or directory" reads as if the
/// program we start was missing.
fn file_in(dir: &Path) -> io::Result<File> {
	tempfile::tempfile_in(dir).map_err(|e| {
		let what = format!("could not make a temporary file in {}: {e}", dir.display());
		warn!("{what}");
		io::Error::new(e.kind(), what)
	})
}

/// All that was written. For a child that has exited: this moves the position the
/// child writes at, so one that still writes would write over the start.
pub(crate) fn read(mut file: File) -> io::Result<String> {
	let mut bytes = Vec::new();
	file.rewind()?;
	file.read_to_end(&mut bytes)?;
	Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_file_that_cannot_be_made_is_not_read_as_a_missing_program() {
		let tmp = tempfile::tempdir().expect("temp dir");
		let gone = tmp.path().join("gone");

		let error = file_in(&gone).expect_err("no such folder");

		assert_eq!(error.kind(), io::ErrorKind::NotFound);
		assert!(error.to_string().contains("could not make a temporary file in"), "{error}");
		assert!(error.to_string().contains("gone"), "{error}");
	}
}
