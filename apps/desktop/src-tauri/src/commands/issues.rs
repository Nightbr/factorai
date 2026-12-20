//! The Issues tab (F34): what is linked, finding more, and which tracker a
//! project uses.
//!
//! Reading what is linked never waits for Linear. `refresh_issues` is the call
//! that does, and what it learns is read back with `linked_issues`.

use std::sync::Arc;

use crate::db::Db;
use crate::error::AppResult;
use crate::models::{
	Issue, IssueAnswer, IssueScope, IssueSource, LinkedIssue, SessionsChanged, TrackerChoice,
};
use crate::runtime::{AppHandle, Emitter as _, State};
use crate::services::linear::{AgentLink, SessionNow};
use crate::services::secrets::SecretStore;
use crate::services::{issues, linear};
use crate::state::AppState;

/// The issues linked to a session, or to any session of a project, as Linear
/// last described them.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn linked_issues(state: State<'_, AppState>, scope: IssueScope) -> AppResult<Vec<LinkedIssue>> {
	state.db.read(|conn| issues::linked(conn, &scope))
}

/// Ask Linear for those issues again, in one request.
///
/// `by_hand` is the refresh button. The poll never makes a keychain that said no
/// ask the human again.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn refresh_issues(
	state: State<'_, AppState>,
	scope: IssueScope,
	by_hand: bool,
) -> AppResult<IssueAnswer> {
	let (db, secrets) = (state.db.clone(), state.secrets.clone());
	linear::refresh(db, secrets, &state.linear, scope, by_hand, crate::epoch_ms()).await
}

/// Find issues to link: nothing typed is the open ones assigned to the human, a
/// key or a Linear URL is that issue, and anything else is searched for.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn search_issues(state: State<'_, AppState>, text: String) -> AppResult<IssueAnswer> {
	let (db, secrets) = (state.db.clone(), state.secrets.clone());
	linear::search(db, secrets, &state.linear, &text, crate::epoch_ms()).await
}

/// Link an issue by hand, which is also what undoes an unlink.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn link_issue(state: State<'_, AppState>, session_id: String, issue: Issue) -> AppResult<()> {
	state.db.with_mut(|conn| {
		issues::link(conn, &session_id, &issue, IssueSource::Hand, crate::epoch_ms())?;
		Ok(())
	})
}

/// The agent's `linkIssue`. The renderer hears of a link it did not make through
/// `sessions:changed`, which reads what is linked again.
pub async fn link_for_agent(
	app: AppHandle,
	db: Db,
	secrets: Arc<SecretStore>,
	client: Arc<linear::Client>,
	project_id: String,
	named: String,
	session: SessionNow,
) -> AppResult<AgentLink> {
	let now = crate::epoch_ms();
	let link = linear::link_for_agent(db, secrets, &client, &named, session.clone(), now).await?;
	if matches!(link, AgentLink::Linked(_)) {
		let session_ids = session().into_iter().collect();
		let changed = SessionsChanged { project_id, session_ids, issues: false };
		let _ = app.emit("sessions:changed", changed);
	}
	Ok(link)
}

/// Unlink an issue by hand. It holds: nothing but a hand links it again.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn unlink_issue(
	state: State<'_, AppState>,
	session_id: String,
	workspace_id: String,
	issue_id: String,
) -> AppResult<()> {
	state
		.db
		.with(|conn| issues::unlink(conn, &session_id, &workspace_id, &issue_id, crate::epoch_ms()))
}

/// The tracker of a project that does not choose its own.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn default_tracker(state: State<'_, AppState>) -> AppResult<TrackerChoice> {
	state.db.read(issues::default_tracker)
}

/// A project's own tracker, or `null` for the app's default.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_tracker(
	state: State<'_, AppState>,
	project_id: String,
	tracker: Option<TrackerChoice>,
) -> AppResult<()> {
	state.db.with(|conn| issues::set_project_tracker(conn, &project_id, tracker))
}
