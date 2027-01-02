pub mod agents;
pub mod commands;
pub mod db;
pub mod error;
pub mod models;
pub mod services;
pub mod state;
#[cfg(feature = "terminal-bench")]
mod terminal_bench;
#[cfg(all(test, unix))]
mod test_support;

use std::path::PathBuf;
use std::sync::Arc;

#[cfg(feature = "desktop")]
use serde_json::json;
#[cfg(feature = "desktop")]
use tauri::{Emitter, Manager, WindowEvent};
use tracing::{info, warn};

use crate::db::Db;
use crate::services::indexer::{spawn_initial_scan, Indexer};
use crate::services::terminal::TerminalManager;
use crate::services::watcher;
use crate::state::AppState;

/// The Claude config directory this machine uses when nothing has been
/// configured here — the *ambient* one.
///
/// Two things read it, and both want the same answer: `ensure_default` seeds the
/// default profile from it (F25), and `TerminalManager` compares against it to
/// decide whether a spawn needs `CLAUDE_CONFIG_DIR` set at all.
///
/// **`CLAUDE_CONFIG_DIR` first, because it is the CLI's own variable.** If it is
/// exported in the environment factorai was launched from, that *is* this
/// machine's config directory, and reading `~/.claude` instead would have us
/// index one store while every session used another. `CLAUDE_HOME` stays honoured
/// after it — see specs/07-open-questions.md Q3, which this refines.
fn claude_dir() -> PathBuf {
	agents::ambient_dir(agents::descriptor(agents::CLAUDE).expect("Claude is registered"))
}

#[cfg(all(feature = "desktop", any(windows, debug_assertions)))]
mod host;
mod runtime;
#[cfg(not(feature = "desktop"))]
mod server;
#[cfg(any(not(feature = "desktop"), windows, debug_assertions))]
mod wire;
#[cfg(not(feature = "desktop"))]
pub use server::run;

/// A host owns its own database, watchers, scheduler and agent processes (ADR-0098).
fn start_host(app: runtime::AppHandle, data_dir: PathBuf, identifier: &str) -> AppState {
	let db = Db::open(&data_dir).expect("failed to open db");

	let cd = claude_dir();
	info!(?cd, ?data_dir, "factorai booting");

	// **The default profile has to exist before anything resolves one**
	// (F25, ADR-0036). `CLAUDE_HOME` — or `$HOME/.claude` — *seeds* it the
	// first time and is not consulted again: the row is authoritative from
	// then on, so a stale export in a shell profile can never outrank what
	// Settings shows (specs/07-open-questions.md Q3).
	let default_profile = services::profiles::ensure_default(&db, &cd)
		.expect("failed to ensure the default claude profile");
	info!(
		id = %default_profile.id,
		config_dir = %default_profile.config_dir,
		"default claude profile"
	);

	// Ask the user's login shell what their PATH is, on its own thread.
	// A GUI process has never run an rc file, so ours has no Homebrew and
	// no version-manager shims in it, and a session handed that PATH
	// cannot run a hook, an stdio MCP server or a statusline command. Off
	// the main thread because the answer costs a shell startup and the
	// window must not wait on `~/.zshrc`. See `services::shell_path`.
	services::shell_path::warm();

	let pasted = data_dir.join(services::chat::PASTED_IMAGES);
	let sweep_db = db.clone();
	std::thread::spawn(move || match services::chat_queue::referenced_paths(&sweep_db) {
		Ok(queued) => services::chat::sweep_pasted_images(&pasted, &queued),
		// Not knowing what is queued, delete nothing.
		Err(error) => tracing::warn!(%error, "pasted images were not swept"),
	});

	// Anything we left behind last time. A SIGKILL leaves an IDE lockfile
	// pointing at a port nothing is listening on, which is ADR-0005's
	// orphan problem on a surface where it is inert rather than dangerous
	// — the CLI probes before it trusts one. It still matters: the CLI
	// auto-connects only when exactly one candidate matches, and our own
	// litter is the easiest way to stop being that one. Only our entries,
	// and only those whose process is gone (ADR-0017).
	// Every profile, not just the boot directory: a session's lockfile is
	// written into the config directory *that session* runs under (F25), so
	// our litter is spread across as many directories as there are profiles.
	let swept: usize = services::profiles::config_dirs(&db)
		.iter()
		.map(|dir| services::ide::lockfile::sweep(dir, services::ide::lockfile::pid_is_alive))
		.sum();
	if swept > 0 {
		info!(swept, "removed stale ide lockfiles from a previous run");
	}

	// What the renderer has on screen, for the IDE bridge's answers. Held
	// by the manager (each session's bridge reads it) and by AppState (the
	// command that writes it), so it is one shared cell rather than two
	// that can disagree.
	let ui = Arc::new(services::ide::ui_state::UiState::default());

	// Terminals first: the indexer's reap pass asks them what is live
	// before it deletes the row of a session whose transcript is gone.
	// The binary override is read per spawn, out of the `settings` table
	// (F11) — so editing it changes the next session without touching the
	// ones already running, and `agent_cli` keeps no database of its own.
	let settings_db = db.clone();
	// The recorded cwd is read per spawn for the same reason and out of the
	// same database: a session's transcript lives under the folder Claude
	// ran in, and spawning it anywhere else turns a resume into a new
	// conversation. See `TerminalManager::resume_cwd`.
	let session_db = db.clone();
	let secrets = Arc::new(services::secrets::SecretStore::for_system(identifier, &data_dir));
	let linear = Arc::new(services::linear::Client::for_app());
	let queues = Arc::new(services::chat_queue::ChatQueues::new(db.clone(), {
		let app = app.clone();
		Arc::new(move |queue| {
			// Named in full, as `lib.rs` has the trait in the desktop build only.
			let _ = crate::runtime::Emitter::emit(&app, "chat:queue", queue);
		})
	}));
	let terminals =
		TerminalManager::for_app(app.clone(), cd.clone(), ui.clone(), db.clone(), queues.clone())
			.with_user_binary(Arc::new(move |agent| {
				services::settings::binary_override(&settings_db, agent)
			}))
			// Which agent a project's next session runs (F30). Read per spawn
			// for the same reason as the profile below.
			.with_agent_of({
				let db = db.clone();
				Arc::new(move |project_id, session_id| {
					services::profiles::agent_for_spawn(&db, project_id, session_id)
				})
			})
			.with_session_cwd(Arc::new(move |session_id| {
				services::sessions::recorded_cwds(&session_db, session_id)
			}))
			.with_session_key({
				let db = db.clone();
				Arc::new(move |session_id| services::sessions::recorded_key(&db, session_id))
			})
			// Which identity a project's next session runs as (F25, ADR-0036).
			// Read per spawn out of the same database and for the same reason as
			// the two above: changing the default profile changes the next
			// session without touching the ones already running.
			.with_profile_dir({
				let db = db.clone();
				Arc::new(move |agent, project_id, session_id| {
					services::profiles::config_dir_for_spawn(&db, agent, project_id, session_id)
				})
			})
			// Which checkout each session is working in (F21). Written by the
			// bridge's signal path only — the agent calling `setWorktree`, or an
			// `openFile` landing in another worktree — and read back so a resumed
			// session comes up in the tree it was working in.
			.with_worktree_store(services::terminal::WorktreeStore {
				get: {
					let db = db.clone();
					Arc::new(move |session_id| {
						services::sessions::worktree(&db, session_id).map(PathBuf::from)
					})
				},
				set: {
					let db = db.clone();
					Arc::new(move |session_id, path| {
						// Logged rather than propagated: the caller is a socket handler
						// answering an agent, and a failed write must not become a
						// failed tool call the agent then retries.
						if let Err(e) = services::sessions::set_worktree(
							&db,
							session_id,
							&path.to_string_lossy(),
							epoch_ms(),
						) {
							warn!(error = %e, session_id, "could not record a session's worktree");
						}
					})
				},
			})
			// A project's routines, for the bridge's tool group (F22 slice 3,
			// ADR-0028). Both writes go through the announcing layer the editor's
			// own commands use, so a schedule an agent changed reaches an open
			// Routines tab — the one case the renderer cannot fix for itself,
			// since it never hears about that write.
			//
			// **Which project and which session are not decided here.** They are
			// bound per bridge in `start_bridge`, where they are known; this layer
			// only knows how to reach the table.
			.with_routine_store(services::terminal::RoutineStore {
				list: {
					let db = db.clone();
					Arc::new(move |project_id| {
						db.with(|conn| services::routines::list(conn, project_id, epoch_ms()))
					})
				},
				create: {
					let db = db.clone();
					let app = app.clone();
					Arc::new(move |input, author| {
						services::routines::create_and_announce(
							&db,
							&app,
							input,
							Some(author),
							epoch_ms(),
						)
					})
				},
				update: {
					let db = db.clone();
					let app = app.clone();
					Arc::new(move |id, patch, author| {
						services::routines::update_and_announce(
							&db,
							&app,
							id,
							patch,
							Some(author),
							epoch_ms(),
						)
					})
				},
			})
			// Resolve the project tracker on the host for each linkIssue call (F34).
			.with_issue_linker(services::terminal::IssueLinker {
				offered: {
					let db = db.clone();
					Arc::new(move |project_id| {
						// Called as a session starts, so it does not wait for a CLI.
						let known = services::trackers::Hosts::Known;
						services::trackers::source(&db, project_id, known).ok()?.tracker()
					})
				},
				link: {
					let app = app.clone();
					let db = db.clone();
					let secrets = secrets.clone();
					let linear = linear.clone();
					Arc::new(move |project_id, named, session| {
						Box::pin(commands::issues::link_for_agent(
							app.clone(),
							db.clone(),
							secrets.clone(),
							linear.clone(),
							project_id,
							named,
							session,
						))
					})
				},
			})
			.with_pull_request_link({
				let (app, db) = (app.clone(), db.clone());
				Arc::new(move |project_id, url, session| {
					let (app, db) = (app.clone(), db.clone());
					Box::pin(commands::forge::link_for_agent(app, db, project_id, url, session))
				})
			});
	let live = terminals.clone();
	let reap = terminals.clone();
	let indexer = Arc::new(
		Indexer::for_app(db.clone(), app.clone())
			.with_live_ids(Arc::new(move || live.live_session_ids()))
			// A footer shell whose own directory has gone (ADR-0032). The
			// scan is the trigger because it is already the pass that stats
			// the filesystem — see `ReapShellsCb`.
			.with_shell_reap(Arc::new(move || reap.reap_shells_with_missing_cwd())),
	);

	// The routine scheduler (F22, ADR-0026). It decides *when*; the
	// renderer performs the spawn, so this only ever writes rows and
	// emits `routine:fire`. `live` is asked for rather than held — the
	// cap and the overlap skip need the live set, and owning the
	// terminal manager would make the runner the wrong kind of object.
	let routine_live = terminals.clone();
	let routines = Arc::new(services::routines::Runner::new(
		db.clone(),
		app.clone(),
		Arc::new(move || routine_live.live_session_ids()),
	));

	// The watcher's roots are one per profile and the set changes while the
	// app runs, so the control handle lives in `AppState`: a profile write
	// asks for a reconcile rather than the watcher polling the table (F25).
	let watch = Arc::new(watcher::Control::default());

	// The renderer runs in a process of its own and can die without taking
	// ours with it, which leaves a window that is on screen, accepting
	// clicks and completely dead (ADR-0059). The handler that reloads it
	// is installed here, and what it records is drained by the renderer on
	// its next boot — so both ends need the same handle.
	let webview_health = Arc::new(services::webview_health::Health::default());
	let state = AppState {
		db,
		indexer: indexer.clone(),
		terminals,
		queues,
		claude_dir: cd,
		data_dir,
		ui,
		routines: routines.clone(),
		watch: watch.clone(),
		file_watch: Arc::new(services::file_watch::FileWatch::new()),
		media: Arc::new(std::sync::OnceLock::new()),
		secrets,
		linear,
		#[cfg(not(feature = "desktop"))]
		published_media: Default::default(),
		webview_health,
	};

	spawn_initial_scan(indexer.clone());
	watcher::spawn(indexer, watch.clone());
	// Ticking starts with the window, because a routine is scheduled work
	// in a project you can see — and the first tick is what catches up
	// what was missed while the app was closed.
	routines.start();

	state
}

#[cfg(feature = "desktop")]
pub fn run() {
	// Speech recognition is this binary started again (ADR-0105). Before
	// anything else: that process has no window, database or log.
	if services::dictation::ran_as_child() {
		return;
	}
	tracing_subscriber::fmt()
		.with_env_filter(
			tracing_subscriber::EnvFilter::try_from_default_env()
				.unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info,factorai_lib=debug")),
		)
		.init();

	let builder = tauri::Builder::default();
	let handler: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![
		#[cfg(feature = "terminal-bench")]
		terminal_bench::bench_subscribe,
		commands::profiles::list_profiles,
		commands::profiles::profile_usage,
		commands::profiles::usage_history,
		commands::profiles::create_profile,
		commands::profiles::rename_profile,
		commands::profiles::set_default_profile,
		commands::profiles::set_app_default_profile,
		commands::profiles::delete_profile,
		commands::profiles::set_project_profile,
		commands::profiles::suggest_profile_dir,
		commands::projects::list_projects,
		commands::projects::add_project,
		commands::projects::remove_project,
		commands::projects::list_import_candidates,
		commands::projects::resolve_project_path,
		commands::sidebar::list_sidebar,
		commands::sidebar::reorder_sidebar,
		commands::sidebar::create_group,
		commands::sidebar::rename_group,
		commands::sidebar::remove_group,
		commands::palette::list_palette_items,
		commands::routines::list_routines,
		commands::routines::create_routine,
		commands::routines::update_routine,
		commands::routines::delete_routine,
		commands::routines::set_routine_enabled,
		commands::routines::run_routine_now,
		commands::routines::routine_pending_fires,
		commands::sessions::list_unread_sessions,
		commands::sessions::get_unread_reply,
		commands::sessions::mark_session_viewed,
		commands::sessions::list_sessions,
		commands::sessions::list_routine_runs,
		commands::sessions::get_session_tail,
		commands::sessions::read_chat,
		commands::sessions::read_chat_image,
		commands::sessions::save_pasted_image,
		commands::sessions::session_transcript_path,
		commands::sessions::search_sessions,
		commands::sessions::set_session_pinned,
		commands::sessions::delete_session,
		commands::files::list_dir,
		commands::files::read_file,
		commands::files::write_file,
		commands::files::rename_path,
		commands::files::create_path,
		commands::files::duplicate_path,
		commands::files::trash_paths,
		commands::files::read_image,
		commands::files::probe_media,
		commands::files::read_pdf,
		commands::files::path_kinds,
		commands::files::reveal_in_file_manager,
		commands::files::copy_files,
		commands::files::clipboard_offer,
		commands::files::clipboard_files,
		commands::files::paste_files,
		commands::files::watch_file,
		commands::files::unwatch_file,
		commands::sops::sops_status,
		commands::sops::sops_decrypt,
		commands::sops::sops_encrypt,
		commands::sops::sops_aws_context,
		commands::ide::ide_report_ui,
		commands::ide::ide_resync,
		commands::ide::ide_mention,
		commands::git::git_status,
		commands::git::git_blob,
		commands::git::git_graph,
		commands::git::git_commit,
		commands::git::git_blob_at,
		commands::git::git_worktrees,
		commands::forge::check_gh_cli,
		commands::forge::validate_gh_binary,
		commands::forge::check_glab_cli,
		commands::forge::validate_glab_binary,
		commands::forge::forge_pull_requests,
		commands::forge::linked_pull_requests,
		commands::forge::link_pull_request,
		commands::forge::unlink_pull_request,
		commands::forge::undo_unlink_pull_request,
		commands::forge::pull_request_sessions,
		commands::linear::linear_status,
		commands::linear::linear_connect,
		commands::linear::linear_disconnect,
		commands::issues::linked_issues,
		commands::issues::refresh_issues,
		commands::issues::search_issues,
		commands::issues::link_issue,
		commands::issues::unlink_issue,
		commands::issues::default_tracker,
		commands::issues::project_tracker,
		commands::issues::set_project_tracker,
		commands::sessions::clear_session_worktree,
		commands::sessions::set_session_worktree,
		commands::settings::get_setting,
		commands::updates::check_update,
		commands::updates::ensure_single_instance_for_update,
		commands::settings::set_setting,
		commands::settings::check_claude_cli,
		commands::settings::validate_claude_binary,
		commands::settings::check_agent_cli,
		commands::settings::check_agent_update,
		commands::settings::agent_installer,
		commands::settings::validate_agent_binary,
		commands::terminal::start_session,
		commands::terminal::terminal_spawn,
		commands::terminal::terminal_output_ack,
		commands::terminal::terminal_output_resume,
		commands::terminal::terminal_output_focus,
		commands::terminal::terminal_write,
		commands::terminal::send_chat,
		commands::chat_queue::chat_queues,
		commands::chat_queue::queue_chat,
		commands::chat_queue::claim_queued_chat,
		commands::chat_queue::settle_queued_chat,
		commands::chat_queue::resume_chat_queue,
		commands::chat_queue::delete_queued_chat,
		commands::chat_queue::clear_chat_queue,
		commands::terminal::list_skills,
		commands::terminal::chat_image_input,
		commands::sessions::chat_question_input,
		commands::terminal::terminal_resize,
		commands::terminal::terminal_kill,
		commands::terminal::terminal_list,
		commands::terminal::shell_spawn,
		commands::terminal::install_agent,
		commands::terminal::update_agent,
		commands::terminal::shell_kill_for_project,
		commands::terminal::shell_name,
		commands::terminal::app_quit_confirmed,
		commands::dictation::dictation_status,
		commands::dictation::dictation_microphones,
		commands::dictation::dictation_download_model,
		commands::dictation::dictation_cancel_download,
		commands::dictation::dictation_delete_model,
		commands::dictation::dictation_start,
		commands::dictation::dictation_stop,
		commands::dictation::dictation_cancel,
		commands::webview::webview_crash_notice,
		commands::webview::focus_window,
	];
	#[cfg(any(windows, debug_assertions))]
	let (builder, handler) = (host::configure(builder), host::route(handler));

	// The app menu, macOS only and for one reason: Tauri's default menu binds
	// `Cmd+W` to Close Window, and AppKit consumes that before the webview sees
	// it — so F28's tab close could not exist. Ours moves Close Window to
	// `Cmd+Shift+W` and keeps `Cmd+Q` on the same `CloseRequested` path as the
	// close button (ADR-0046).
	#[cfg(target_os = "macos")]
	let builder = builder
		.menu(services::menu::build)
		.on_menu_event(|app, event| services::menu::on_menu_event(app, event.id().as_ref()));

	builder
		.plugin(tauri_plugin_shell::init())
		// Copying needs a route the webview can't provide: WebKitGTK implements
		// neither `ClipboardItem` nor, since 2.52, a `writeText` it will allow, so
		// images hand RGBA to this and text goes through its `write_text` (F7).
		.plugin(tauri_plugin_clipboard_manager::init())
		.plugin(tauri_plugin_dialog::init())
		.plugin(tauri_plugin_fs::init())
		.plugin(tauri_plugin_process::init())
		.plugin(tauri_plugin_updater::Builder::new().build())
		// The banner when a session you are not looking at wants you (F31,
		// ADR-0079). The renderer decides and sends; nothing in Rust fires one.
		.plugin(tauri_plugin_notification::init())
		.setup(|app| {
			let data_dir = app.path().app_data_dir().expect("failed to resolve app_data_dir");
			// Before the host, because a WSL window has no `AppState` and still has
			// the microphone (F35).
			app.manage(Arc::new(services::dictation::Dictation::new(data_dir.clone())));
			#[cfg(any(windows, debug_assertions))]
			if host::setup(app) {
				return Ok(());
			}
			#[cfg(feature = "terminal-bench")]
			terminal_bench::install(app, &data_dir)?;
			let state = start_host(app.handle().clone(), data_dir, &app.config().identifier);
			if let Some(window) = app.get_webview_window("main") {
				services::webview_health::install(&window, state.webview_health.clone());
			}
			app.manage(state);

			// A dev build says so in its title, because that is the only part of
			// it the window switcher, the dock and `wmctrl -l` can see — and the
			// release factorai runs beside it all day with live Claude sessions
			// in it. The header shows the same marker (components/layout/
			// DevBadge.tsx) for when the window itself is in front of you.
			#[cfg(debug_assertions)]
			if let Some(window) = app.get_webview_window("main") {
				let _ = window.set_title("factorai DEV");
			}

			// Devtools is opt-in via FACTORAI_DEVTOOLS=1 so screenshot-driven
			// QA captures aren't cluttered by the inspector pane.
			#[cfg(debug_assertions)]
			if std::env::var("FACTORAI_DEVTOOLS").as_deref() == Ok("1") {
				if let Some(window) = app.get_webview_window("main") {
					window.open_devtools();
				}
			}
			Ok(())
		})
		.on_window_event(|window, event| {
			if let WindowEvent::CloseRequested { api, .. } = event {
				#[cfg(any(windows, debug_assertions))]
				if host::closing(window.app_handle()) {
					api.prevent_close();
					return;
				}
				if let Some(state) = window.try_state::<AppState>() {
					let live = state.terminals.live_count();
					// **What is working decides whether we ask; what is live decides
					// what dies** (ADR-0020). Both go to the renderer so the dialog
					// can say the second thing rather than imply it.
					let working = state.terminals.working_count();
					if working > 0 {
						api.prevent_close();
						// Emit via the AppHandle, NOT `window.emit`: in Tauri v2 the
						// `Window` from `on_window_event` emits to window-level
						// listeners, but the frontend's `listen()` is registered on
						// the webview, so `window.emit` never reaches it. The app
						// handle broadcasts to the webview. Without this the quit
						// confirm dialog never appeared and the close button did
						// nothing while sessions were live.
						let _ = window.app_handle().emit(
							"app:quit-requested",
							json!({ "liveCount": live, "workingCount": working }),
						);
					} else {
						// Nothing is working, so nothing is asked — but kill-on-quit
						// is still non-optional (ADR-0005). The dialog's confirm was
						// the only thing that ever called `kill_all` on a close, so
						// without this branch the sessions we chose not to ask about
						// would be the ones left to `Drop`, which Tauri's exit is not
						// obliged to run.
						//
						// Synchronous on purpose, and the close proceeds when it
						// returns: `kill_all`'s 500ms SIGTERM grace has to finish
						// before the process goes or the grace period is a no-op.
						// With no session live it still ends a usage question that is
						// running (ADR-0112), and returns at once without one.
						state.terminals.kill_all();
					}
				}
			}
		})
		.invoke_handler(handler)
		.run(tauri::generate_context!())
		.expect("error while running factorai");
}

/// Wall-clock milliseconds, for the two writes to `session_worktrees` that do
/// not come from the bridge — the setup callback below, and the human's picker
/// in `commands::sessions`.
///
/// A local copy rather than reaching into `services::terminal`'s private helper:
/// another caller is not a reason to widen that module's surface, and this is
/// three lines.
pub(crate) fn epoch_ms() -> i64 {
	std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.map(|d| d.as_millis() as i64)
		.unwrap_or(0)
}
