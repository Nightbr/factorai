use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use crate::db::Db;
use crate::services::chat_queue::ChatQueues;
use crate::services::file_watch::FileWatch;
use crate::services::ide::ui_state::UiState;
use crate::services::indexer::Indexer;
use crate::services::linear;
use crate::services::media_server::MediaServer;
use crate::services::routines::Runner as RoutineRunner;
use crate::services::secrets::SecretStore;
use crate::services::terminal::TerminalManager;
use crate::services::webview_health::Health;

/// Application state shared across Tauri commands. Constructed in
/// `setup()`.
pub struct AppState {
	pub db: Db,
	pub indexer: Arc<Indexer>,
	pub terminals: TerminalManager,
	/// Messages waiting in Chat (F3, ADR-0112). The terminal manager holds it
	/// too: it is what sees a turn end badly and a session change its id.
	pub queues: Arc<ChatQueues>,
	pub claude_dir: PathBuf,
	pub data_dir: PathBuf,
	/// What the renderer has on screen, reported by it so each session's IDE
	/// bridge can answer honestly instead of guessing (F20).
	pub ui: Arc<UiState>,
	/// The routine scheduler (F22). Held so `run_routine_now` fires through the
	/// same path the tick does, rather than growing a second one.
	pub routines: Arc<RoutineRunner>,
	/// The filesystem watcher's roots, one per profile (F25). Held so a profile
	/// write can ask for a reconcile — a new profile's transcripts are noticed by
	/// something watching its directory, and nothing else can arrange that.
	pub watch: Arc<crate::services::watcher::Control>,
	/// The watch on whatever file the viewer has open (F7). One at a time, and
	/// the renderer owns its lifetime — it watches on open and releases on
	/// close, so an app with no viewer open holds no watch at all.
	pub file_watch: Arc<FileWatch>,
	/// The loopback server the viewer's media files are fetched from (F7,
	/// ADR-0057). Started on the first `probe_media` and not before: an app that
	/// never opens a video never opens a socket.
	pub media: Arc<OnceLock<MediaServer>>,
	/// The credentials factorai holds itself (ADR-0094). Opens the keychain when
	/// something asks for one, never at launch.
	pub secrets: Arc<SecretStore>,
	/// Linear's API (F34). Opens no connection until the first request.
	pub linear: Arc<linear::Client>,
	/// Opaque media handles for the Windows shell's Range requests (ADR-0098).
	#[cfg(not(feature = "desktop"))]
	pub published_media: dashmap::DashMap<String, String>,
	/// What the window's own web process has done to us (F7, ADR-0059). Filled
	/// by the crash handler installed in `setup()` and drained by the renderer on
	/// boot, which is the only pair of things that ever touch it.
	pub webview_health: Arc<Health>,
}
