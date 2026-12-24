//! The Issues tab (F34): what is linked, finding more, and which tracker a
//! project uses.
//!
//! Reading what is linked never waits for a tracker. `refresh_issues` is the call
//! that does, and what it learns is read back with `linked_issues`.

use std::sync::Arc;

use crate::commands::off_main;
use crate::db::Db;
use crate::error::AppResult;
use crate::models::{
	Issue, IssueAnswer, IssueScope, IssueSource, LinkedIssue, ProjectTracker, SessionsChanged,
	Tracker, TrackerChoice, TrackerState,
};
use crate::runtime::{AppHandle, Emitter as _, State};
use crate::services::issues::{AgentLink, SessionNow};
use crate::services::secrets::SecretStore;
use crate::services::trackers::{self, Hosts, Source};
use crate::services::{forge_issues, issues, linear};
use crate::state::AppState;

/// The issues linked to a session, or to any session of a project, as `tracker`
/// last described them.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn linked_issues(
	state: State<'_, AppState>,
	tracker: Tracker,
	scope: IssueScope,
) -> AppResult<Vec<LinkedIssue>> {
	state.db.read(|conn| issues::linked(conn, tracker, &scope))
}

/// Where a project's issues are, for a caller that can wait to be told.
async fn source_of(db: &Db, project_id: String) -> AppResult<Source> {
	let db = db.clone();
	off_main(move || trackers::source(&db, &project_id, Hosts::Ask)).await
}

/// No tracker, so nothing to say. The tab that asked is on its way out.
fn nothing() -> IssueAnswer {
	IssueAnswer { state: TrackerState::Connected, message: None, issues: Vec::new() }
}

/// Ask the project's tracker for those issues again.
///
/// `by_hand` is the refresh button. The poll never makes a keychain that said no
/// ask the human again.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn refresh_issues(
	state: State<'_, AppState>,
	project_id: String,
	scope: IssueScope,
	by_hand: bool,
) -> AppResult<IssueAnswer> {
	let (db, now) = (state.db.clone(), crate::epoch_ms());
	match source_of(&db, project_id).await? {
		Source::Nowhere => Ok(nothing()),
		Source::NoRepository { tracker, unknown } => {
			Ok(forge_issues::no_repository(tracker, unknown.as_deref()))
		}
		Source::Linear => {
			let secrets = state.secrets.clone();
			linear::refresh(db, secrets, &state.linear, scope, by_hand, now).await
		}
		Source::Forge(repository) => {
			off_main(move || forge_issues::refresh(&db, &repository, &scope, by_hand, now)).await
		}
	}
}

/// Find issues to link: nothing typed is the open ones most likely meant, a key,
/// a number or a URL is that issue, and anything else is searched for.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn search_issues(
	state: State<'_, AppState>,
	project_id: String,
	text: String,
) -> AppResult<IssueAnswer> {
	let (db, now) = (state.db.clone(), crate::epoch_ms());
	match source_of(&db, project_id).await? {
		Source::Nowhere => Ok(nothing()),
		Source::NoRepository { tracker, unknown } => {
			Ok(forge_issues::no_repository(tracker, unknown.as_deref()))
		}
		Source::Linear => {
			linear::search(db, state.secrets.clone(), &state.linear, &text, now).await
		}
		Source::Forge(repository) => {
			off_main(move || forge_issues::search(&db, &repository, &text, now)).await
		}
	}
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
	let (now, of) = (crate::epoch_ms(), session.clone());
	let link = match source_of(&db, project_id.clone()).await? {
		Source::Nowhere => {
			AgentLink::Refused("This project has no issue tracker in factorai.".into())
		}
		Source::NoRepository { tracker, unknown } => {
			let answer = forge_issues::no_repository(tracker, unknown.as_deref());
			AgentLink::Refused(answer.message.unwrap_or_default())
		}
		Source::Linear => linear::link_for_agent(db, secrets, &client, &named, of, now).await?,
		Source::Forge(repository) => {
			off_main(move || forge_issues::link_for_agent(&db, &repository, &named, &of, now))
				.await?
		}
	};
	if matches!(link, AgentLink::Linked(_)) {
		let session_ids = session().into_iter().collect();
		let changed =
			SessionsChanged { project_id, session_ids, issues: false, pull_requests: false };
		let _ = app.emit("sessions:changed", changed);
	}
	Ok(link)
}

/// Unlink an issue by hand. It holds: nothing but a hand links it again.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn unlink_issue(
	state: State<'_, AppState>,
	session_id: String,
	tracker: Tracker,
	workspace_id: String,
	issue_id: String,
) -> AppResult<()> {
	let now = crate::epoch_ms();
	state.db.with(|conn| issues::unlink(conn, &session_id, tracker, &workspace_id, &issue_id, now))
}

/// The choice a project that does not make its own gets.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn default_tracker(state: State<'_, AppState>) -> AppResult<TrackerChoice> {
	state.db.read(trackers::default_choice)
}

/// What a project's choice, or the default, comes to: its tracker, and on a forge
/// the repository.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn project_tracker(
	state: State<'_, AppState>,
	project_id: String,
) -> AppResult<ProjectTracker> {
	Ok(source_of(&state.db, project_id).await?.into())
}

/// A project's own tracker, or `null` for the app's default.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_tracker(
	state: State<'_, AppState>,
	project_id: String,
	tracker: Option<TrackerChoice>,
) -> AppResult<()> {
	state.db.with(|conn| trackers::set_choice(conn, &project_id, tracker))
}
