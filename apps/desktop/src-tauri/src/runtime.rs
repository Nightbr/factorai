//! The shared commands need a state reference, an event sink and a task runtime.
//! Only the desktop needs the rest of Tauri (ADR-0095).
#[cfg(feature = "desktop")]
pub use tauri::{async_runtime, AppHandle, Emitter, State};

#[cfg(not(feature = "desktop"))]
pub use crate::server::{AppHandle, Emitter};
#[cfg(not(feature = "desktop"))]
pub mod async_runtime {
	pub use tokio::task::{spawn, spawn_blocking, JoinHandle};

	// The Linux Secret Service connects on a blocking worker, within the host runtime.
	pub fn block_on<F: std::future::Future>(future: F) -> F::Output {
		tokio::runtime::Handle::current().block_on(future)
	}
}
#[cfg(not(feature = "desktop"))]
pub type State<'a, T> = &'a T;
