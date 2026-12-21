//! Pull requests through the forge's own CLI (F33, ADR-0082).
//!
//! All three spawn `gh`, and two reach the network, so each runs on the
//! blocking pool (ADR-0035). None of them returns `Err` for a missing binary,
//! a signed-out `gh` or an offline network: those are states in the payload.

use std::path::Path;

use tauri::State;

use crate::commands::off_main;
use crate::error::AppResult;
use crate::models::{GhStatus, PullRequests};
use crate::services::agent_cli::ClaudeCliStatus;
use crate::services::{forge, settings};
use crate::state::AppState;

/// Where `gh` is, its version, and the hosts it is signed in to — **honouring
/// the override**, so this and the PR tab always name the same binary.
#[tauri::command]
pub async fn check_gh_cli(state: State<'_, AppState>) -> AppResult<GhStatus> {
	let db = state.db.clone();
	off_main(move || Ok(forge::check(settings::gh_binary_override(&db).as_deref()))).await
}

/// Probe one path as if it were the override, without saving it: what the
/// Integrations section's field validates with on blur. No fallback to the
/// probe, and no network.
#[tauri::command]
pub async fn validate_gh_binary(path: String) -> AppResult<ClaudeCliStatus> {
	off_main(move || Ok(forge::probe_binary(Path::new(&path)))).await
}

/// Every PR whose head is the branch checked out at `checkout_path` (F33).
/// The caller passes the checkout the panel shows (F21), not the project root.
#[tauri::command]
pub async fn forge_pull_requests(
	state: State<'_, AppState>,
	checkout_path: String,
) -> AppResult<PullRequests> {
	let db = state.db.clone();
	off_main(move || {
		Ok(forge::pull_requests(&checkout_path, settings::gh_binary_override(&db).as_deref()))
	})
	.await
}
