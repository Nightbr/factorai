//! Pull requests through the forge's own CLI (F33, ADR-0082).
//!
//! Each spawns `gh` or `glab`, and most reach the network, so each runs on the
//! blocking pool (ADR-0035). None of them returns `Err` for a missing binary,
//! a signed-out `gh` or an offline network: those are states in the payload.

use std::path::Path;

use crate::commands::off_main;
use crate::error::AppResult;
use crate::models::{ForgeCliStatus, PullRequests};
use crate::runtime::State;
use crate::services::agent_cli::ClaudeCliStatus;
use crate::services::{forge, glab, settings};
use crate::state::AppState;

/// Where `gh` is, its version, and the hosts it is signed in to — **honouring
/// the override**, so this and the PR tab always name the same binary.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn check_gh_cli(state: State<'_, AppState>) -> AppResult<ForgeCliStatus> {
	let db = state.db.clone();
	off_main(move || Ok(forge::check(settings::gh_binary_override(&db).as_deref()))).await
}

/// Probe one path as if it were the override, without saving it: what the
/// Integrations section's field validates with on blur. No fallback to the
/// probe, and no network.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn validate_gh_binary(path: String) -> AppResult<ClaudeCliStatus> {
	off_main(move || Ok(forge::probe_binary(Path::new(&path)))).await
}

/// Where `glab` is, its version, and the hosts it is signed in to, honouring
/// the `gitlab.binary` override (F11, F33).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn check_glab_cli(state: State<'_, AppState>) -> AppResult<ForgeCliStatus> {
	let db = state.db.clone();
	off_main(move || Ok(glab::check(settings::glab_binary_override(&db).as_deref()))).await
}

/// Probe one path as if it were the `glab` override, without saving it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn validate_glab_binary(path: String) -> AppResult<ClaudeCliStatus> {
	off_main(move || Ok(glab::probe_binary(Path::new(&path)))).await
}

/// Every PR (or GitLab MR) whose head is the branch checked out at
/// `checkout_path` (F33), from whichever forge the remote is on.
/// The caller passes the checkout the panel shows (F21), not the project root.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn forge_pull_requests(
	state: State<'_, AppState>,
	checkout_path: String,
) -> AppResult<PullRequests> {
	let db = state.db.clone();
	off_main(move || {
		Ok(forge::pull_requests(
			&checkout_path,
			settings::gh_binary_override(&db).as_deref(),
			settings::glab_binary_override(&db).as_deref(),
		))
	})
	.await
}
