//! Files on the system clipboard (specs/05-features.md F12): the files themselves,
//! which a file manager or an email pastes, and not their paths as text.

use std::path::{Path, PathBuf};
use std::{fs, io};

use serde::Serialize;

use crate::error::{AppError, AppResult};

/// What the clipboard has for a folder of the tree.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClipboardOffer {
	Files,
	Nothing,
	/// Files that the distribution of this window cannot open (ADR-0098).
	Unreachable,
}

/// Put `paths` on the clipboard, all of them or none.
pub fn copy_files(paths: &[String]) -> AppResult<()> {
	put(&all_there(paths)?)
}

/// A person who pastes four files of five may never notice, and `arboard` leaves
/// out what it cannot resolve and says nothing.
fn all_there(paths: &[String]) -> AppResult<Vec<PathBuf>> {
	paths
		.iter()
		.map(|path| {
			if !Path::new(path).is_absolute() {
				return Err(AppError::InvalidInput(format!("not an absolute path: {path}")));
			}
			fs::metadata(path).map_err(|e| match e.kind() {
				io::ErrorKind::NotFound => AppError::NotFound(format!("path {path}")),
				_ => AppError::Io(format!("{path}: {e}")),
			})?;
			Ok(PathBuf::from(path))
		})
		.collect()
}

#[cfg(not(target_os = "linux"))]
fn put(paths: &[PathBuf]) -> AppResult<()> {
	let set = || {
		let mut clipboard = arboard::Clipboard::new()?;
		// `arboard` 3.6 adds files to what is there on Windows, so the text copied
		// before them would still be what a text field pastes.
		#[cfg(windows)]
		clipboard.clear()?;
		clipboard.set().file_list(paths)
	};
	set().map_err(|e: arboard::Error| AppError::Process(e.to_string()))
}

/// GTK here, because `arboard` 3.6 offers only `text/uri-list`. Thunar and Nemo
/// paste nothing that is not also there as [`GNOME_FILES`].
#[cfg(target_os = "linux")]
fn put(paths: &[PathBuf]) -> AppResult<()> {
	use gtk::glib;

	let failed = |e: String| AppError::Process(e);
	let mut uris = Vec::new();
	for path in paths {
		// What a link points to, as `arboard` gives it on the other platforms: a
		// relative link is broken wherever else it is pasted.
		let real = fs::canonicalize(path).map_err(|e| failed(e.to_string()))?;
		let uri = glib::filename_to_uri(real, None).map_err(|e| failed(e.to_string()))?;
		uris.push(uri.to_string());
	}
	// GTK is the main thread's, and this is not on it (`off_main`).
	let (tell, told) = std::sync::mpsc::channel();
	glib::MainContext::default().invoke(move || {
		// Nobody left to tell is an app that is closing.
		let _ = tell.send(offer(uris));
	});
	match told.recv() {
		Ok(true) => Ok(()),
		_ => Err(failed("the desktop did not take the files".into())),
	}
}

#[cfg(target_os = "linux")]
const GNOME_FILES: &str = "x-special/gnome-copied-files";

#[cfg(target_os = "linux")]
fn offer(uris: Vec<String>) -> bool {
	use gtk::{gdk, TargetEntry, TargetFlags};

	const URI_LIST: u32 = 0;
	const GNOME: u32 = 1;
	let targets = [
		TargetEntry::new("text/uri-list", TargetFlags::empty(), URI_LIST),
		TargetEntry::new(GNOME_FILES, TargetFlags::empty(), GNOME),
	];
	gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD).set_with_data(&targets, move |_, data, asked| {
		if asked == GNOME {
			let text = format!("copy\n{}", uris.join("\n"));
			data.set(&data.target(), 8, text.as_bytes());
		} else {
			let uris: Vec<&str> = uris.iter().map(String::as_str).collect();
			data.set_uris(&uris);
		}
	})
}

/// Whether the clipboard has files.
///
/// Asked each time a row's menu opens, so on macOS it looks at what kinds of thing
/// are there and not at the things: reading those without a paste is what the
/// system asks the person about. The others ask nobody.
#[cfg(target_os = "macos")]
pub fn has_files() -> AppResult<bool> {
	use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL};
	let kinds = NSPasteboard::generalPasteboard().types();
	// SAFETY: a constant of AppKit's, set before anything of ours runs.
	let files = unsafe { NSPasteboardTypeFileURL };
	Ok(kinds.is_some_and(|kinds| kinds.iter().any(|kind| &*kind == files)))
}

#[cfg(not(target_os = "macos"))]
pub fn has_files() -> AppResult<bool> {
	files().map(|files| !files.is_empty())
}

/// The files on the clipboard, and none if it has something else.
pub fn files() -> AppResult<Vec<String>> {
	let read = arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get().file_list());
	match read {
		Ok(paths) => {
			Ok(paths.into_iter().map(|p| line(&as_on_disk(p).to_string_lossy())).collect())
		}
		Err(arboard::Error::ContentNotAvailable) => Ok(Vec::new()),
		Err(e) => Err(AppError::Process(e.to_string())),
	}
}

/// AppKit spells an accent as a letter and a mark, whatever the file's name has.
/// The disk opens either, but a copy would be given the other spelling, which git
/// and Linux take for another name. So the name is read from the folder.
#[cfg(target_os = "macos")]
fn as_on_disk(path: PathBuf) -> PathBuf {
	use std::os::unix::fs::{DirEntryExt, MetadataExt};
	if path.file_name().is_none_or(|name| name.is_ascii()) {
		return path;
	}
	let spelled = || {
		let inode = fs::symlink_metadata(&path).ok()?.ino();
		let entries = fs::read_dir(path.parent()?).ok()?;
		// Two names of one file, two hard links, are one inode.
		let mut names = entries
			.flatten()
			.filter(|entry| entry.ino() == inode && !entry.file_name().is_ascii())
			.map(|entry| entry.path());
		names.next().filter(|_| names.next().is_none())
	};
	spelled().unwrap_or(path)
}

#[cfg(not(target_os = "macos"))]
fn as_on_disk(path: PathBuf) -> PathBuf {
	path
}

/// Linux sends one URI a line and ends each with CRLF (RFC 2483), of which `arboard`
/// takes the LF.
fn line(path: &str) -> String {
	path.strip_suffix('\r').unwrap_or(path).to_owned()
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn one_that_is_gone_or_relative_stops_all_of_them() {
		let dir = tempfile::tempdir().unwrap();
		let text = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
		fs::write(text("a.ts"), "a").unwrap();

		assert_eq!(all_there(&[text("a.ts")]).unwrap(), [dir.path().join("a.ts")]);
		let gone = all_there(&[text("a.ts"), text("gone.ts")]).unwrap_err();
		assert!(matches!(gone, AppError::NotFound(why) if why.contains("gone.ts")));
		let relative = all_there(&[text("a.ts"), "a.ts".into()]).unwrap_err();
		assert!(matches!(relative, AppError::InvalidInput(_)));
	}

	#[test]
	fn a_uri_list_leaves_no_carriage_return_in_a_path() {
		assert_eq!(line("/home/dev/a.ts\r"), "/home/dev/a.ts");
		assert_eq!(line("/home/dev/a.ts"), "/home/dev/a.ts");
	}

	#[cfg(target_os = "macos")]
	#[test]
	fn an_accent_keeps_the_spelling_the_disk_has() {
		let dir = tempfile::tempdir().unwrap();
		let composed = dir.path().join("caf\u{e9}.ts");
		fs::write(&composed, "a").unwrap();
		assert_eq!(as_on_disk(dir.path().join("cafe\u{301}.ts")), composed);
		fs::hard_link(&composed, dir.path().join("a-backup.ts")).unwrap();
		assert_eq!(as_on_disk(dir.path().join("cafe\u{301}.ts")), composed);
		let gone = dir.path().join("the\u{301}.ts");
		assert_eq!(as_on_disk(gone.clone()), gone);
	}

	/// Takes the clipboard of whoever runs it:
	/// `cargo test --lib clipboard -- --ignored`.
	#[test]
	#[ignore = "replaces what is on the clipboard"]
	fn the_real_clipboard_gives_back_the_files_it_was_given() {
		let dir = tempfile::tempdir().unwrap();
		let dir = fs::canonicalize(dir.path()).unwrap();
		let file = dir.join("été #1.ts");
		fs::write(&file, "a").unwrap();
		let paths = [file, dir].map(|path| path.to_string_lossy().into_owned());

		copy_files(&paths).unwrap();

		assert!(has_files().unwrap());
		assert_eq!(files().unwrap(), paths);
	}
}
