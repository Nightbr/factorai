use crate::runtime::State;
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Manager};

use crate::commands::off_main;
use crate::commands::projects::project_path;
#[cfg(feature = "desktop")]
use crate::error::AppError;
use crate::error::AppResult;
use crate::services::profiles;
#[cfg(feature = "desktop")]
use crate::services::terminal::InstallOpts;
use crate::services::terminal::{ShellSpawnOpts, SpawnOpts, TerminalOutputAck, TerminalStatusDto};
use crate::state::AppState;

/// The session id to open for a "new session" in this project.
///
/// factorai names its own sessions (ADR-0008) so the id exists before any
/// process does — the route, the xterm pool and the status store are all keyed
/// by it. Reuses a live, never-messaged session rather than starting a second
/// `claude` in the same project; see `TerminalManager::next_session_id`.
///
/// Takes the project's folder as well as its id, because "has this session been
/// messaged" is answered by probing the transcript, and a uuid says nothing
/// about where that is.
///
/// `agent` is the launch override (F30): the `+` menu naming an agent other
/// than the project's. `None` resolves the project's agent.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn start_session(
	state: State<'_, AppState>,
	project_id: String,
	agent: Option<String>,
) -> AppResult<String> {
	let folder = state.db.with(|conn| project_path(conn, &project_id))?;
	state.terminals.next_session_id(&project_id, &folder, agent.as_deref())
}

/// Spawn the PTY for a session.
///
/// **Also where a routine's fire becomes a run** (F22, ADR-0030). This is the
/// one place in the app a PTY comes into existence, so it is the only honest
/// answer to *did the session start* — and ADR-0026 § 7 asks for the fire to be
/// recorded exactly then. `mark_started` finds no claim for every session a
/// human started, which is all of them but a routine's.
///
/// **Off the main thread** (PERF-07). A spawn is not one syscall: unless the
/// F11 override is set it runs `which claude` and may ask a login shell for a
/// `PATH`, it binds two loopback sockets and writes a lockfile, and then it
/// forks. The first spawn of a run can also wait on the login shell's `PATH`
/// resolution, which has a five-second timeout — five seconds of a window that
/// does not repaint.
///
/// **Returns the agent beside the id** (F30). Which agent a session runs is
/// resolved here, from the profile and the settings, and the renderer's
/// header mark should not re-derive that from a second copy of the rules.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn terminal_spawn(state: State<'_, AppState>, opts: SpawnOpts) -> AppResult<Spawned> {
	let terminals = state.terminals.clone();
	let routines = state.routines.clone();
	off_main(move || {
		let session_id = opts.session_id.clone();
		let terminal_id = terminals.spawn(opts)?;
		let agent = terminals.agent_of_terminal(&terminal_id);
		routines.mark_started(&session_id, crate::epoch_ms());
		Ok(Spawned { id: terminal_id, agent })
	})
	.await
}

/// What `terminal_spawn` hands back. Mirrored as `Spawned` in `@factorai/types`.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Spawned {
	pub id: String,
	/// `claude` or `codex`; `None` only for a PTY that is not an agent's, which
	/// this command never spawns.
	pub agent: Option<String>,
}

/// Open a shell in the project's footer (F23).
///
/// Separate from `terminal_spawn` rather than a flag on it, because the two
/// share only the PTY: this one runs no transcript probe, stands up no IDE
/// bridge and no agent tool server, never marks a routine started, and has no
/// session at all. See `TerminalManager::spawn_shell`, ADR-0031 and ADR-0032.
///
/// Off the main thread for the same reasons as `terminal_spawn`, minus the
/// binary lookup and the two servers.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn shell_spawn(state: State<'_, AppState>, opts: ShellSpawnOpts) -> AppResult<String> {
	let terminals = state.terminals.clone();
	let profile = match opts.profile_id.as_deref() {
		Some(id) => Some(state.db.with(|c| profiles::get(c, id))?),
		None => None,
	};
	off_main(move || terminals.spawn_shell(opts, profile.as_ref())).await
}

/// Run the vendor's installer for an agent that is not found (ADR-0127).
///
/// **Only after the human confirmed the command `agent_installer` gave.** It
/// streams, exits and is killed like any other PTY: `terminal:data`,
/// `terminal:exit` and `terminal_kill`, which is the dialog's Cancel.
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn install_agent(state: State<'_, AppState>, opts: InstallOpts) -> AppResult<String> {
	let terminals = state.terminals.clone();
	off_main(move || terminals.spawn_installer(opts)).await
}

/// Run the updater of an agent that its vendor's installer put here (ADR-0129).
///
/// What runs is decided here, from the disk as it is now and not from the check the
/// human clicked on. It is a PTY like `install_agent`'s, with a key of its own.
///
/// `None` starts nothing: the update would restart the agent's background server, and
/// the caller did not say that it may. The server can be newer than the last check, so
/// only the disk at this moment says whether there is something to ask.
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn update_agent(
	state: State<'_, AppState>,
	app: AppHandle,
	opts: InstallOpts,
	may_restart_server: bool,
) -> AppResult<Option<String>> {
	let terminals = state.terminals.clone();
	let inspected = super::settings::inspect_agent(state, app, opts.agent.clone()).await?;
	let update = inspected.update().ok_or_else(|| {
		AppError::InvalidInput(
			"factorai cannot update this install. Upgrade it as its card in Settings says.".into(),
		)
	})?;
	if update.restarts_server && !may_restart_server {
		return Ok(None);
	}
	off_main(move || terminals.spawn_updater(opts, update).map(Some)).await
}

/// Kill every shell in one project's footer (ADR-0032).
///
/// **The renderer calls this from `Remove project` and from nowhere else.**
/// Closing, deleting or navigating away from a session says nothing about the
/// shells under it — that was F23's rule and the rescope removed it. Killing a
/// session's agent is still the caller's own `terminal_kill`, on the id it
/// already holds.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn shell_kill_for_project(state: State<'_, AppState>, project_id: String) -> AppResult<()> {
	state.terminals.kill_shells_for_project(&project_id);
	Ok(())
}

/// The basename of the shell `shell_spawn` runs — `zsh`, `bash`, `fish` — so a
/// chip can be labelled before its process exists and after it is gone (F23 as
/// amended by F24). One value per app: `$SHELL`, else `/bin/zsh`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn shell_name() -> String {
	crate::services::shell_path::shell_name()
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn terminal_output_ack(state: State<'_, AppState>, acks: Vec<TerminalOutputAck>) {
	state.terminals.output.acknowledge(&acks);
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn terminal_output_resume(state: State<'_, AppState>, ids: Vec<String>, epoch: String) {
	state.terminals.output.resume(&ids, &epoch);
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn terminal_output_focus(state: State<'_, AppState>, id: String) {
	state.terminals.output.focus(id);
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn send_chat(
	state: State<'_, AppState>,
	id: String,
	session_id: String,
	text: String,
	mentions: Vec<crate::services::chat::ChatMention>,
) -> AppResult<()> {
	let terminals = state.terminals.clone();
	off_main(move || terminals.send_chat(&id, &session_id, &text, &mentions)).await
}

/// Starts a process and waits for its answer (F3, ADR-0107).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_skills(
	state: State<'_, AppState>,
	session_id: String,
) -> AppResult<Vec<crate::services::skills::Skill>> {
	let terminals = state.terminals.clone();
	off_main(move || terminals.list_skills(&session_id)).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn chat_image_input(
	state: State<'_, AppState>,
	session_id: String,
	observed: TerminalOutputAck,
	batch: crate::services::chat::ChatImageBatch,
) -> AppResult<()> {
	let terminals = state.terminals.clone();
	off_main(move || terminals.image_input(&session_id, &observed, &batch)).await
}

/// A large paste into a blocked child must never block the UI thread
/// responsible for returning that child's output credit (ADR-0086).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn terminal_write(state: State<'_, AppState>, id: String, data: String) -> AppResult<()> {
	let terminals = state.terminals.clone();
	off_main(move || terminals.write(&id, data.as_bytes())).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn terminal_resize(
	state: State<'_, AppState>,
	id: String,
	cols: u16,
	rows: u16,
) -> AppResult<()> {
	// Resizing a ConPTY can block on output while the renderer owes
	// receipts. Keep the event loop free to deliver them (ADR-0086).
	let terminals = state.terminals.clone();
	off_main(move || terminals.resize(&id, cols, rows)).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn terminal_kill(state: State<'_, AppState>, id: String) -> AppResult<()> {
	state.terminals.kill(&id)
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn terminal_list(state: State<'_, AppState>) -> Vec<TerminalStatusDto> {
	state.terminals.list()
}

/// User confirmed the quit dialog after the close-requested intercept.
/// Kill every live PTY and tell Tauri to exit. See ADR-0005.
#[cfg(feature = "desktop")]
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn app_quit_confirmed(app: AppHandle) -> AppResult<()> {
	if let Some(state) = app.try_state::<AppState>() {
		state.terminals.kill_all();
	}
	app.exit(0);
	Ok(())
}
