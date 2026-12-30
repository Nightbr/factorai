//! Files on the system clipboard (specs/05-features.md F12): the files themselves,
//! which a file manager or an email pastes, and not their paths as text.

use std::path::{Path, PathBuf};
use std::{fs, io};

use crate::error::{AppError, AppResult};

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
}
