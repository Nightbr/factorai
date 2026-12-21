//! The shared commands need a state reference, an event sink and a task runtime.
//! Only the desktop needs the rest of Tauri (ADR-0089).
#[cfg(feature = "desktop")]
pub use tauri::{async_runtime, AppHandle, Emitter, State};

#[cfg(not(feature = "desktop"))]
pub use crate::server::{AppHandle, Emitter};
#[cfg(not(feature = "desktop"))]
pub use tokio::task as async_runtime;
#[cfg(not(feature = "desktop"))]
pub type State<'a, T> = &'a T;
