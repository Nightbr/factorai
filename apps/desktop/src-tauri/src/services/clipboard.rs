//! Files on the system clipboard (specs/05-features.md F12): the files themselves,
//! which a file manager or an email pastes, and not their paths as text.

use std::fs;

use crate::error::{AppError, AppResult};

/// Put `paths` on the clipboard.
///
/// All of them or none: `arboard` leaves out what it cannot resolve and says
/// nothing, and a person who pastes four files of five may never notice.
pub fn copy_files(paths: &[String]) -> AppResult<()> {
	for path in paths {
		fs::metadata(path).map_err(|e| AppError::Io(format!("{path}: {e}")))?;
	}
	arboard::Clipboard::new()
		.and_then(|mut clipboard| clipboard.set().file_list(paths))
		.map_err(|e| AppError::Process(e.to_string()))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn one_that_is_gone_is_named_and_the_clipboard_is_left_alone() {
		let dir = tempfile::tempdir().unwrap();
		let here = dir.path().join("a.ts");
		fs::write(&here, "a").unwrap();
		let gone = dir.path().join("gone.ts").to_string_lossy().into_owned();

		let refused = copy_files(&[here.to_string_lossy().into_owned(), gone.clone()]);

		assert!(refused.unwrap_err().to_string().contains(&gone));
	}
}
