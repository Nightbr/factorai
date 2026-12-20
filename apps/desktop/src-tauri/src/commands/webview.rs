//! What the window has to say about itself (F7, ADR-0059), and bringing it
//! forward when a notification is clicked (F31).

use tauri::{State, WebviewWindow};

use crate::state::AppState;

/// Bring the window to the front: out of the taskbar if it was minimised,
/// raised, and holding the keyboard (F31). What a click on a desktop
/// notification does before anything else.
///
/// **A command, because the window API cannot do this on GNOME.** Measured on
/// X11 under mutter with the window minimised: `unminimize` is GTK's
/// `deiconify`, which mutter ignores for a window it only hid, and `set_focus`
/// is skipped by the windowing layer for as long as the window still counts as
/// minimised. The two calls wait on each other and the window stays in the
/// taskbar. `present` is the request a window manager does honour: it asks to
/// be activated, which un-minimises, raises and focuses in one step.
///
/// Every step is its own best effort, in an order that leaves the window as far
/// forward as the desktop allows: a compositor may refuse focus to a window
/// that did not ask through a gesture it recognises, and one that is raised
/// without focus still beats one left minimised.
///
/// Synchronous on purpose: a command without `async` runs on the main thread,
/// which is the only thread GTK may be called from.
#[tauri::command]
pub fn focus_window(window: WebviewWindow) {
	let _ = window.unminimize();
	let _ = window.show();
	#[cfg(target_os = "linux")]
	present(&window);
	let _ = window.set_focus();
}

/// Ask the window manager to activate the window, minimised or not.
#[cfg(target_os = "linux")]
fn present(window: &WebviewWindow) {
	use gtk::prelude::GtkWindowExt;
	if let Ok(gtk_window) = window.gtk_window() {
		gtk_window.present();
	}
}

/// The one sentence owed to a reader whose view was reloaded under them, or
/// `None` — which is the answer almost every boot gets.
///
/// **Asked on every boot, answered once per crash.** The renderer cannot be
/// told at the moment it happens, because at that moment it is the thing that
/// died: an event emitted into a dead web process reaches nobody, and one
/// emitted after the reload races the listener being registered. So the notice
/// waits here until something asks for it, which makes the renderer's side a
/// plain boot-time read with no timing in it at all.
///
/// Synchronous: it takes a lock, reads an `Option` and drops it. There is
/// nothing here to put on the blocking pool (PERF-07).
#[tauri::command]
pub fn webview_crash_notice(state: State<'_, AppState>) -> Option<String> {
	state.webview_health.take_notice()
}
