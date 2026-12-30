use std::path::Path;

use crate::runtime::{AppHandle, Emitter, State};
use serde::Serialize;

use crate::commands::off_main;
use crate::error::AppResult;
use crate::models::{DirListing, FileContents, ImageContents, MediaProbe, PathKind, PdfContents};
#[cfg(feature = "desktop")]
use crate::services::clipboard::{self, ClipboardOffer};
use crate::services::file_ops::{self, PasteOutcome, TrashOutcome};
use crate::services::media_server::MediaServer;
use crate::services::{files, reveal};
use crate::state::AppState;

/// List one directory for the project file tree. `root` is the project root,
/// used only to decide whether a symlink points out of the project.
///
/// Read-only, like everything else we do on disk (ADR-0004). Capped at
/// `services::files::MAX_ENTRIES` entries per call.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn list_dir(path: String, root: Option<String>) -> AppResult<DirListing> {
	files::list_dir(&path, root.as_deref())
}

/// Read one file for the viewer. `max_bytes` defaults to
/// `services::files::DEFAULT_MAX_BYTES`; the UI passes `None` explicitly when
/// the user asks to see an oversized file anyway.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn read_file(path: String, max_bytes: Option<usize>) -> AppResult<FileContents> {
	files::read_file(&path, max_bytes)
}

/// Write one file from the viewer's editor (F26).
///
/// The only command that writes something a human typed. ADR-0039 draws the line
/// it sits on: project files yes, an agent's own store never (ADR-0004 is
/// unchanged), and this is not offered to agents over the MCP tool server
/// (ADR-0029) — they have `Write` and `Edit`, and a second path through us would
/// route around their own approvals.
///
/// Atomic, symlink-resolving and mode-preserving; see `services::files::write_file`
/// for each and why — including why it answers with the file it wrote rather
/// than with nothing.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn write_file(path: String, contents: String) -> AppResult<FileContents> {
	files::write_file(&path, &contents)
}

/// Rename a file or a folder in place, from the tree (F12, ADR-0126), and answer
/// with its new path. Refuses a name that is taken.
///
/// For the human only, like [`write_file`] and for the same reason.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn rename_path(path: String, new_name: String) -> AppResult<String> {
	off_main(move || file_ops::rename_path(&path, &new_name)).await
}

/// Make an empty file or folder, from the tree (F12, ADR-0126), and answer with
/// its path. Refuses a name that is taken.
///
/// For the human only, like [`write_file`] and for the same reason.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn create_path(parent: String, name: String, is_dir: bool) -> AppResult<String> {
	off_main(move || file_ops::create_path(&parent, &name, is_dir)).await
}

/// Copy a file or folder beside itself, from the tree (F12, ADR-0126), and answer
/// with the copy's path.
///
/// For the human only, like [`write_file`] and for the same reason.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn duplicate_path(path: String) -> AppResult<String> {
	off_main(move || file_ops::duplicate_path(&path)).await
}

/// Move files and folders to the OS trash, from the tree (F12, ADR-0126), and
/// answer with what went and what did not.
///
/// For the human only, like [`write_file`] and for the same reason.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn trash_paths(paths: Vec<String>) -> AppResult<TrashOutcome> {
	off_main(move || file_ops::trash_paths(&paths)).await
}

/// Read one image as base64 for the viewer (F7). Rejects anything whose magic
/// bytes aren't a displayable format, so the caller falls back to the binary
/// card instead of rendering a broken image.
///
/// Off the main thread (PERF-07): up to 16MB is read and base64-encoded, and
/// doing that on the thread that paints is a visible freeze. The encoding
/// itself is PERF-18's, and is still there.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn read_image(path: String, max_bytes: Option<usize>) -> AppResult<ImageContents> {
	off_main(move || files::read_image(&path, max_bytes)).await
}

/// Read one PDF as base64 for the viewer (F7). Rejects anything that doesn't
/// start `%PDF-`, so the caller falls back to the binary card instead of handing
/// pdf.js bytes it will only fail to parse.
///
/// Off the main thread for the same reason as `read_image`, and this one reads
/// up to 32MB.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn read_pdf(path: String, max_bytes: Option<usize>) -> AppResult<PdfContents> {
	off_main(move || files::read_pdf(&path, max_bytes)).await
}

/// Decide whether a file can be played, and publish it for the webview to fetch
/// (F7, ADR-0057).
///
/// **The verdict and the publication are one act.** Nothing else adds a file to
/// the media server's table, so a URL the element can fetch exists only for a
/// file somebody asked about and was told yes. The URL names an opaque id and
/// carries the run's bearer token; it never contains the path.
///
/// **The server starts here, on the first media file of the run**, and not in
/// `setup`: an app that never opens a video never opens a socket. `OnceLock`
/// makes the race harmless — two viewers opening at once still bind once.
///
/// Off the main thread for the `stat`, the short read and the canonicalize:
/// each is a filesystem round trip, and on a cold network mount a freeze
/// (PERF-07).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn probe_media(state: State<'_, AppState>, path: String) -> AppResult<MediaProbe> {
	let mut probe = off_main(move || files::probe_media(&path)).await?;
	let server = match state.media.get() {
		Some(server) => server,
		None => {
			// `set` losing the race means another caller bound first, and its
			// server is as good as this one — so the loser drops its own and reads
			// the winner's rather than failing a probe over it.
			let started = MediaServer::start()?;
			let _ = state.media.set(started);
			state.media.get().expect("media server set")
		}
	};
	probe.url = server.publish(Path::new(&probe.path), &probe.mime);
	Ok(probe)
}

/// Classify a batch of paths for the terminal's link provider (F19): file,
/// directory, or missing, in the order asked.
///
/// One call per hovered terminal line rather than one per candidate, and it
/// never errors — see `services::files::path_kinds` for why "missing" is the
/// only failure this question has.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn path_kinds(paths: Vec<String>) -> Vec<PathKind> {
	files::path_kinds(&paths)
}

/// Show `path` in the desktop's file manager, with the file selected (F7).
///
/// Not the same question as "Open in default app", which hands the file to
/// whatever application owns its type: this one answers *where does this live*,
/// and the answer is only useful if the file itself is highlighted. See
/// `services::reveal` for the per-platform calls and ADR-0033 for why they are
/// ours rather than a plugin's.
///
/// Off the main thread (PERF-07): the Linux path is a `dbus-send` with a
/// three-second reply timeout, and a desktop that does not answer would
/// otherwise freeze the window for all three of them.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn reveal_in_file_manager(path: String) -> AppResult<()> {
	off_main(move || reveal::reveal(&path)).await
}

/// Put files and folders on the system clipboard, for another application to paste
/// (F12).
///
/// The desktop's own, in a WSL window too: `host::route` answers it on the Windows
/// side with paths Windows can open (ADR-0098).
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn copy_files(paths: Vec<String>) -> AppResult<()> {
	off_main(move || clipboard::copy_files(&paths)).await
}

/// Whether there is something to paste, for the row that offers it (F12). See
/// `services::clipboard::has_files` for why this is not [`clipboard_files`].
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn clipboard_offer() -> AppResult<ClipboardOffer> {
	off_main(|| {
		Ok(if clipboard::has_files()? { ClipboardOffer::Files } else { ClipboardOffer::Nothing })
	})
	.await
}

/// The files on the system clipboard, once the human has asked to paste them.
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn clipboard_files() -> AppResult<Vec<String>> {
	off_main(clipboard::files).await
}

/// Copy files and folders from anywhere on the disk into a folder of the tree (F12,
/// ADR-0126).
///
/// For the human only, like [`write_file`] and for the same reason.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn paste_files(paths: Vec<String>, into: String) -> AppResult<PasteOutcome> {
	off_main(move || file_ops::paste_files(&paths, &into)).await
}

/// `file:changed` — the file the viewer has open is no longer what the renderer
/// read (F7).
///
/// Carries the path and nothing else. The contents come back through
/// `read_file` / `read_image` / `read_pdf` like any other read, so this event
/// cannot disagree with what a reopen would show, and a 40MB file does not
/// travel over the event channel to be thrown away when the viewer has moved on.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChangedEvent {
	pub path: String,
}

/// Watch the file the viewer just opened, so an edit made while it is on screen
/// shows up without the reader having to close and reopen it (F7).
///
/// Replaces whatever was being watched — there is one viewer and one watch. The
/// renderer is the one that knows when a file stops being open, so it calls
/// `unwatch_file` on close; nothing here expires on its own.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn watch_file(app: AppHandle, state: State<'_, AppState>, path: String) -> AppResult<()> {
	let emit_path = path.clone();
	state.file_watch.watch(std::path::Path::new(&path), move || {
		// `AppHandle::emit`, not `Window::emit` — a window-scoped emit does not
		// reach the JS listeners (see the terminal manager for the same note).
		let _ = app.emit("file:changed", FileChangedEvent { path: emit_path.clone() });
	})
}

/// Release the watch on `path`, if that is the one running.
///
/// Named rather than bare so a late cleanup cannot kill a live watch: the
/// renderer's close and its next open are two calls, and only their order
/// distinguishes "stop watching the file I closed" from "stop watching the file
/// I just opened".
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn unwatch_file(state: State<'_, AppState>, path: String) -> bool {
	state.file_watch.unwatch(std::path::Path::new(&path))
}
