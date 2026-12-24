//! Pull requests through the forge's own CLI (F33, ADR-0082), and the ones linked
//! to a session (ADR-0101).
//!
//! Each spawns `gh` or `glab`, and most reach the network, so each runs on the
//! blocking pool (ADR-0035). None of them returns `Err` for a missing binary,
//! a signed-out `gh` or an offline network: those are states in the payload.

use std::path::Path;

use crate::commands::off_main;
use crate::db::Db;
use crate::error::AppResult;
use crate::models::{
	ForgeCliStatus, LinkedPullRequest, PullRequestSession, PullRequests, SessionsChanged,
};
use crate::runtime::{AppHandle, Emitter as _, State};
use crate::services::agent_cli::ClaudeCliStatus;
use crate::services::issues::{AgentLink, SessionNow};
use crate::services::{forge, glab, pull_request_links, settings};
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

/// The pull requests linked to a session, each as its forge describes it now.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn linked_pull_requests(
	state: State<'_, AppState>,
	session_id: String,
) -> AppResult<Vec<LinkedPullRequest>> {
	let db = state.db.clone();
	off_main(move || pull_request_links::linked(&db, &session_id)).await
}

/// Link the pull request a URL names, by hand, which is also what undoes an unlink.
/// Returns why it was not linked, or `null`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn link_pull_request(
	state: State<'_, AppState>,
	session_id: String,
	url: String,
) -> AppResult<Option<String>> {
	let (db, now) = (state.db.clone(), crate::epoch_ms());
	let terminals = state.terminals.clone();
	let session = move || terminals.id_now(&session_id);
	off_main(move || pull_request_links::link_by_hand(&db, session, &url, now)).await
}

/// Unlink a pull request by hand, by the URL of its link. It holds: nothing but a
/// hand links it again.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn unlink_pull_request(
	state: State<'_, AppState>,
	session_id: String,
	url: String,
) -> AppResult<()> {
	state.db.with(|conn| pull_request_links::unlink(conn, &session_id, &url, crate::epoch_ms()))
}

/// Take back an unlink, by the URL of its link: the PR tab's Undo.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn undo_unlink_pull_request(
	state: State<'_, AppState>,
	session_id: String,
	url: String,
) -> AppResult<()> {
	state.db.with(|conn| pull_request_links::undo_unlink(conn, &session_id, &url))
}

/// The sessions a pull request is linked to, in any project.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn pull_request_sessions(
	state: State<'_, AppState>,
	url: String,
) -> AppResult<Vec<PullRequestSession>> {
	state.db.read(|conn| pull_request_links::sessions_of(conn, &url))
}

/// The agent's `linkPullRequest`. The renderer hears of a link it did not make
/// through `sessions:changed`.
pub async fn link_for_agent(
	app: AppHandle,
	db: Db,
	project_id: String,
	url: String,
	session: SessionNow,
) -> AppResult<AgentLink<String>> {
	let (now, of) = (crate::epoch_ms(), session.clone());
	let link = off_main(move || pull_request_links::link_for_agent(&db, &url, &of, now)).await?;
	if let Some(changed) = news(&link, project_id, &session) {
		let _ = app.emit("sessions:changed", changed);
	}
	Ok(link)
}

/// What the renderer is told of an agent's link: nothing, when there is no new one.
fn news(
	link: &AgentLink<String>,
	project_id: String,
	session: &SessionNow,
) -> Option<SessionsChanged> {
	matches!(link, AgentLink::Linked(_)).then(|| SessionsChanged {
		project_id,
		session_ids: session().into_iter().collect(),
		issues: false,
		pull_requests: true,
	})
}

#[cfg(test)]
mod tests {
	use std::sync::Arc;

	use super::*;

	#[test]
	fn the_renderer_hears_of_a_link_the_agent_made() {
		let session: SessionNow = Arc::new(|| Some("s1".into()));
		let told = |link| news(&link, "p1".into(), &session);
		let changed = told(AgentLink::Linked("octo/billing#42".into())).expect("news");
		assert!(changed.pull_requests && !changed.issues);
		assert_eq!((changed.project_id.as_str(), changed.session_ids), ("p1", vec!["s1".into()]));
		assert!(told(AgentLink::Already("octo/billing#42".into())).is_none());
	}
}
