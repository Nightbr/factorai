//! The profiles command surface (F25, ADR-0036).
//!
//! Thin over `services::profiles`, and every write goes through that module's
//! announcing layer — the same shape `commands::routines` uses, for the same
//! reason: the indexer has to hear about a new profile to scan it, and no
//! renderer can do that on its behalf.
//!
//! **There is no command that writes a credential or reads one.** Creating a
//! profile makes an empty directory; the CLI fills it and asks the user to log
//! in on first run.

use tracing::warn;

use crate::runtime::State;

use crate::commands::off_main;
use crate::error::{AppError, AppResult};
use crate::models::{Profile, ProfileInput};
use crate::services::profiles;
use crate::services::usage::AgentUsage;
use crate::services::usage_history::{self, UsagePeriod};
use crate::state::AppState;

/// Every profile, default first.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn list_profiles(state: State<'_, AppState>) -> AppResult<Vec<Profile>> {
	state.db.with(profiles::list)
}

/// Create a profile, making its config directory if it is missing.
///
/// Two things happen after the row lands, and neither is something a renderer
/// could arrange for itself: the watcher takes on the new store's directory, and
/// a scan reads whatever is already in it. A profile pointed at an existing
/// `~/.claude-work` has history from the first moment, and waiting for a restart
/// to see it would look like the import silently failed.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn create_profile(
	state: State<'_, AppState>,
	app: crate::runtime::AppHandle,
	input: ProfileInput,
) -> AppResult<Profile> {
	let profile = profiles::create_and_announce(&state.db, &app, &input, crate::epoch_ms())?;
	state.watch.profile_added();
	Ok(profile)
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn rename_profile(
	state: State<'_, AppState>,
	app: crate::runtime::AppHandle,
	id: String,
	name: String,
) -> AppResult<Profile> {
	profiles::rename_and_announce(&state.db, &app, &id, &name)
}

/// Promote a profile to its agent's default, demoting the previous one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_default_profile(
	state: State<'_, AppState>,
	app: crate::runtime::AppHandle,
	id: String,
) -> AppResult<Profile> {
	profiles::set_default_and_announce(&state.db, &app, &id)
}

/// Make a profile the app default (F30): its agent's default, and its agent
/// the one a project with no profile runs. The star in the Profiles section.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_app_default_profile(
	state: State<'_, AppState>,
	app: crate::runtime::AppHandle,
	id: String,
) -> AppResult<Profile> {
	profiles::set_app_default_and_announce(&state.db, &app, &id)
}

/// Delete a profile. Removes the row and nothing on disk, and refuses while
/// the profile is its agent's default.
///
/// The watcher is told so it lets go of a directory nothing indexes any more.
/// No scan: the profile's discoveries and their sessions went with the row, and
/// there is nothing left to read.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn delete_profile(
	state: State<'_, AppState>,
	app: crate::runtime::AppHandle,
	id: String,
) -> AppResult<()> {
	profiles::delete_and_announce(&state.db, &app, &id)?;
	state.watch.rearm();
	Ok(())
}

/// Point a project at a profile, or clear the assignment with `null` so it
/// falls back to the agent's default.
///
/// **Applies to new sessions.** The config directory is read at spawn, so a
/// session already running keeps the identity it started under — and a session
/// that has already written a transcript keeps resuming under the profile that
/// holds it, whatever this says.
///
/// Announces on `projects` rather than `profiles:changed`: what changed is a
/// project's setting, and the sidebar is what draws it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_profile(
	state: State<'_, AppState>,
	project_id: String,
	profile_id: Option<String>,
) -> AppResult<()> {
	state.db.with(|conn| profiles::assign(conn, &project_id, profile_id.as_deref()))
}

/// Where to put a profile called `name`, for the create form to pre-fill.
///
/// A command rather than a string built in the renderer, because the answer
/// starts at `$HOME` and the renderer has no honest way to know it — under
/// Tauri it would have to ask a plugin for the same thing.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn suggest_profile_dir(name: String) -> String {
	profiles::suggested_dir(&name).to_string_lossy().into_owned()
}

/// How much of its plan a profile has used (F36, ADR-0112). Starts the agent's
/// CLI in a folder of our own that nothing is ever written to, and waits for
/// its answer, which it saves for the history (ADR-0113).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn profile_usage(state: State<'_, AppState>, id: String) -> AppResult<AgentUsage> {
	let profile = state.db.with(|c| profiles::get(c, &id))?;
	let terminals = state.terminals.clone();
	let db = state.db.clone();
	let cwd = state.data_dir.join("usage");
	off_main(move || {
		std::fs::create_dir_all(&cwd)
			.map_err(|e| AppError::Process(format!("could not create {}: {e}", cwd.display())))?;
		let usage = terminals.usage(&profile, &cwd)?;
		if let AgentUsage::Limits { limits } = &usage {
			let now = chrono::Utc::now().timestamp_millis();
			// The answer is good without it. The profile may be gone by now.
			if let Err(error) = db.with_mut(|c| usage_history::record(c, &id, limits, now)) {
				warn!(%error, "could not save usage");
			}
		}
		Ok(usage)
	})
	.await
}

/// One limit's current period and up to four past ones, oldest first (F36,
/// ADR-0113). Asks no CLI.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn usage_history(
	state: State<'_, AppState>,
	id: String,
	window_minutes: u32,
	scope: Option<String>,
) -> AppResult<Vec<UsagePeriod>> {
	let db = state.db.clone();
	off_main(move || db.read(|c| usage_history::periods(c, &id, window_minutes, scope.as_deref())))
		.await
}
