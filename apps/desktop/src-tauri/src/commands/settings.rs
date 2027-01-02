use crate::runtime::State;

use crate::agents;
use crate::commands::off_main;
use crate::error::AppError;
use crate::error::AppResult;
use crate::models::SettingKey;
use crate::services::agent_cli::{self, ClaudeCliStatus};
use crate::services::agent_updates::{self, AgentUpdateCheck, Feeds, Inspected, Places};
use crate::services::{profiles, settings};
use crate::state::AppState;

/// One setting's value, or `null` when it has never been set (F11).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn get_setting(state: State<'_, AppState>, key: SettingKey) -> AppResult<Option<String>> {
	state.db.with(|conn| settings::get(conn, key))
}

/// Write one setting. `null` deletes the row, which is how the Claude section
/// clears an override and goes back to auto-detection — an empty string would
/// be a *set* value that happens to be empty, and would break the probe.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_setting(
	state: State<'_, AppState>,
	key: SettingKey,
	value: Option<String>,
) -> AppResult<()> {
	state.db.with(|conn| settings::set(conn, key, value.as_deref()))
}

/// Where an agent's binary is and what version it reports — **honouring the
/// override** (F11, F30).
///
/// Takes `AppState` for that reason alone: this command and the spawn path have
/// to agree, or the settings page reports "not installed" for a binary sessions
/// are starting from perfectly well.
///
/// Off the main thread (PERF-07): the probe runs `<bin> --version` with a
/// two-second timeout, and may first ask a login shell for a `PATH`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn check_agent_cli(
	state: State<'_, AppState>,
	app: crate::runtime::AppHandle,
	agent: String,
) -> AppResult<ClaudeCliStatus> {
	let desc = descriptor(&agent)?;
	let db = state.db.clone();
	let watch = state.watch.clone();
	off_main(move || {
		let status =
			agent_cli::check_agent_cli(desc, settings::binary_override(&db, desc.id).as_deref());
		// **A found agent gets its default profile** (F30 § "Storage"), seeded at
		// its ambient directory the first time the probe says it is here — so an
		// install without Codex has no Codex row to explain, and one with it has
		// something for the project menu and the picker to name.
		if status.installed && desc.id != agents::CLAUDE {
			let dir = agents::ambient_dir(desc);
			match profiles::ensure_default_for(&db, desc.id, &dir) {
				Ok((_, true)) => {
					watch.profile_added();
					profiles::announce(&app);
				}
				Ok((_, false)) => {}
				Err(e) => {
					tracing::warn!(error = %e, agent = desc.id, "could not seed the default profile");
				}
			}
		}
		Ok(status)
	})
	.await
}

/// Whether an agent has a newer release, and how this install is upgraded (F30,
/// ADR-0128).
///
/// The version is read again rather than remembered: Claude Code updates itself in
/// the background. An update obeys the settings of the profile it runs under, which
/// is the agent's default.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn check_agent_update(
	state: State<'_, AppState>,
	app: crate::runtime::AppHandle,
	agent: String,
) -> AppResult<AgentUpdateCheck> {
	Ok(inspect_agent(state, app, agent).await?.ask(&Feeds::from_env()).await)
}

/// Probe an agent and find what owns its install. Shared by the check and by
/// `update_agent`, so an update runs the binary that the check was about.
pub(super) async fn inspect_agent(
	state: State<'_, AppState>,
	app: crate::runtime::AppHandle,
	agent: String,
) -> AppResult<Inspected> {
	let desc = descriptor(&agent)?;
	let db = state.db.clone();
	let status = check_agent_cli(state, app, agent).await?;
	let profile = db.with(|conn| profiles::default_for(conn, desc.id))?;
	let config_dir = profile.map_or_else(|| agents::ambient_dir(desc), |p| p.config_dir.into());
	let places = Places::on_this_machine(config_dir);
	off_main(move || Ok(agent_updates::inspect(desc, status, &places))).await
}

/// What would install an agent, for the human to read before it runs (ADR-0127).
#[cfg(feature = "desktop")]
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstaller {
	/// Exactly what `install_agent` runs.
	pub command: &'static str,
	/// The site it downloads from: `claude.ai`.
	pub site: &'static str,
}

/// The installer to offer for an agent, or `null` when an install could not make
/// it found: an override is the answer with no fallback (F11), so a path that
/// leads nowhere still would after the install.
#[cfg(feature = "desktop")]
#[tauri::command]
pub fn agent_installer(
	state: State<'_, AppState>,
	agent: String,
) -> AppResult<Option<AgentInstaller>> {
	offered_installer(&state.db, &agent)
}

#[cfg(feature = "desktop")]
fn offered_installer(db: &crate::db::Db, agent: &str) -> AppResult<Option<AgentInstaller>> {
	let desc = descriptor(agent)?;
	if settings::binary_override(db, desc.id).is_some() {
		return Ok(None);
	}
	let installer = desc.installer;
	Ok(Some(AgentInstaller { command: installer.command(), site: installer.site }))
}

/// `check_agent_cli` for Claude — kept one release for the renderer that
/// predates F30.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn check_claude_cli(
	state: State<'_, AppState>,
	app: crate::runtime::AppHandle,
) -> AppResult<ClaudeCliStatus> {
	check_agent_cli(state, app, agents::CLAUDE.into()).await
}

fn descriptor(agent: &str) -> AppResult<&'static agents::AgentDescriptor> {
	agents::descriptor(agent)
		.ok_or_else(|| AppError::InvalidInput(format!("unknown agent {agent}")))
}

/// Probe one path *as if* it were the override, without saving it (F11).
///
/// The settings page's override field validates on blur through this: the point
/// of checking a path before you depend on it is not writing it. Deliberately
/// not a fallback probe — a typo must come back `installed: false` rather than
/// quietly reporting the binary the three tiers would have found anyway, which
/// would show a tick beside a path that does not work.
///
/// Off the main thread for the same reason as `check_claude_cli`: it is the
/// same probe, and it runs on every blur of the override field.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn validate_agent_binary(agent: String, path: String) -> AppResult<ClaudeCliStatus> {
	let desc = descriptor(&agent)?;
	off_main(move || Ok(agent_cli::check_agent_cli(desc, Some(std::path::Path::new(&path))))).await
}

/// `validate_agent_binary` for Claude — kept one release for the renderer that
/// predates F30.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn validate_claude_binary(path: String) -> AppResult<ClaudeCliStatus> {
	validate_agent_binary(agents::CLAUDE.into(), path).await
}

#[cfg(all(test, feature = "desktop"))]
mod tests {
	use super::*;

	#[test]
	fn an_override_rules_out_the_install_of_its_own_agent_only() {
		let tmp = tempfile::tempdir().unwrap();
		let db = crate::db::Db::open(&tmp.path().join("data")).unwrap();
		let offered = |agent| offered_installer(&db, agent).unwrap();
		let codex = offered(agents::CODEX).expect("offered without an override");
		assert!(codex.command.contains(codex.site), "{codex:?}");

		db.with(|conn| settings::set(conn, SettingKey::CodexBinaryPath, Some("/nowhere/codex")))
			.unwrap();
		assert!(offered(agents::CODEX).is_none());
		assert!(offered(agents::CLAUDE).is_some());

		db.with(|conn| settings::set(conn, SettingKey::CodexBinaryPath, None)).unwrap();
		assert!(offered(agents::CODEX).is_some());
		assert!(offered_installer(&db, "gemini").is_err());
	}
}
