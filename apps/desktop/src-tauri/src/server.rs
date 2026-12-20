//! Linux side of ADR-0082. Stdin EOF is the lifetime of the workspace.
//! Never write logs to stdout, including during startup.
use std::io::{self, BufRead, Read, Write};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::{json, to_value, Value};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use crate::commands::*;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::wire::{Frame, Request, MAX_FRAME, PROTOCOL};

fn send(frame: &Frame) -> io::Result<()> {
	let mut bytes = serde_json::to_vec(frame)?;
	bytes.push(b'\n');
	let mut out = io::stdout().lock();
	out.write_all(&bytes)?;
	out.flush()
}

#[derive(Clone)]
pub struct AppHandle;

pub trait Emitter {
	fn emit(&self, name: &str, payload: impl Serialize) -> io::Result<()>;
}

impl Emitter for AppHandle {
	fn emit(&self, name: &str, payload: impl Serialize) -> io::Result<()> {
		send(&Frame::Event { name: name.into(), payload: to_value(payload)? })
	}
}

#[tokio::main]
pub async fn run() {
	tracing_subscriber::fmt().with_max_level(tracing::Level::WARN).with_writer(io::stderr).init();
	if let Err(error) = serve().await {
		tracing::error!(%error, "workspace server stopped");
	}
}

async fn serve() -> anyhow::Result<()> {
	let identifier = if std::env::args().nth(1).as_deref() == Some("--dev") {
		"dev.factorai-dev"
	} else {
		"dev.factorai"
	};
	let dir =
		dirs::data_dir().ok_or_else(|| anyhow::anyhow!("no data directory"))?.join(identifier);
	std::fs::create_dir_all(&dir)?;
	// Two schedulers must not run against one workspace (ADR-0026).
	let lock = std::fs::File::create(dir.join("host.lock"))?;
	lock.try_lock().map_err(|_| anyhow::anyhow!("workspace already open"))?;
	send(&Frame::Hello { protocol: PROTOCOL, version: env!("CARGO_PKG_VERSION").into() })?;
	let state = Arc::new(crate::start_host(AppHandle, dir, identifier));
	let mut tasks = tokio::task::JoinSet::new();
	let result = async {
		let mut input = io::stdin().lock();
		loop {
			let mut line = Vec::new();
			if input.by_ref().take(MAX_FRAME).read_until(b'\n', &mut line)? == 0 {
				break;
			}
			anyhow::ensure!(line.last() == Some(&b'\n'), "truncated or oversized frame");
			let request: Request = serde_json::from_slice(&line)?;
			while tasks.try_join_next().is_some() {}
			let state = state.clone();
			// A user's keystrokes, resizes and watch replacements must arrive
			// in order. A long graph query must not stall any of them.
			match request.command.as_str() {
				"terminal_write" | "terminal_resize" | "watch_file" | "unwatch_file"
				| "ide_report_ui" => {
					reply(state, request).await?;
				}
				_ => {
					tasks.spawn(reply(state, request));
				}
			}
		}
		Ok(())
	}
	.await;
	// Let in-flight spawns register before killing. Dropping their futures
	// cannot cancel the blocking portion of a PTY launch.
	while tasks.join_next().await.is_some() {}
	state.terminals.kill_all();
	result
}

async fn reply(state: Arc<AppState>, request: Request) -> io::Result<()> {
	let result = dispatch(&state, &request).await.map_err(|e| json!(e));
	send(&Frame::Reply { id: request.id, result })
}

/// Hand-mirror the desktop command surface. Every operation calls the original
/// typed handler, including its scope checks and event emission.
async fn dispatch(s: &AppState, request: &Request) -> AppResult<Value> {
	macro_rules! arg {
		($name:literal) => {
			serde_json::from_value(request.args[$name].clone())
				.map_err(|e| AppError::InvalidInput(format!("{}: {e}", $name)))?
		};
	}
	let app = AppHandle;
	Ok(match request.command.as_str() {
		"host_home" => to_value(dirs::home_dir())?,
		"quit_counts" => {
			json!({"liveCount": s.terminals.live_count(), "workingCount": s.terminals.working_count()})
		}
		"list_profiles" => to_value(profiles::list_profiles(s)?)?,
		"create_profile" => to_value(profiles::create_profile(s, app, arg!("input"))?)?,
		"rename_profile" => to_value(profiles::rename_profile(s, app, arg!("id"), arg!("name"))?)?,
		"set_default_profile" => to_value(profiles::set_default_profile(s, app, arg!("id"))?)?,
		"set_app_default_profile" => {
			to_value(profiles::set_app_default_profile(s, app, arg!("id"))?)?
		}
		"delete_profile" => to_value(profiles::delete_profile(s, app, arg!("id"))?)?,
		"set_project_profile" => {
			to_value(profiles::set_project_profile(s, arg!("projectId"), arg!("profileId"))?)?
		}
		"suggest_profile_dir" => to_value(profiles::suggest_profile_dir(arg!("name")))?,
		"list_projects" => to_value(projects::list_projects(s)?)?,
		"add_project" => to_value(projects::add_project(s, arg!("path"))?)?,
		"remove_project" => to_value(projects::remove_project(s, arg!("id"))?)?,
		"list_import_candidates" => {
			to_value(projects::list_import_candidates(s, arg!("agent")).await?)?
		}
		"resolve_project_path" => to_value(projects::resolve_project_path(s, arg!("id"))?)?,
		"list_sidebar" => to_value(sidebar::list_sidebar(s)?)?,
		"reorder_sidebar" => to_value(sidebar::reorder_sidebar(s, arg!("rows"))?)?,
		"create_group" => to_value(sidebar::create_group(s, arg!("name"))?)?,
		"rename_group" => to_value(sidebar::rename_group(s, arg!("rowId"), arg!("name"))?)?,
		"remove_group" => to_value(sidebar::remove_group(s, arg!("rowId"))?)?,
		"list_palette_items" => to_value(palette::list_palette_items(s).await?)?,
		"list_routines" => to_value(routines::list_routines(s, arg!("projectId"))?)?,
		"create_routine" => to_value(routines::create_routine(s, app, arg!("input"))?)?,
		"update_routine" => to_value(routines::update_routine(s, app, arg!("id"), arg!("input"))?)?,
		"delete_routine" => to_value(routines::delete_routine(s, app, arg!("id"))?)?,
		"set_routine_enabled" => {
			to_value(routines::set_routine_enabled(s, app, arg!("id"), arg!("enabled"))?)?
		}
		"run_routine_now" => to_value(routines::run_routine_now(s, arg!("id"))?)?,
		"routine_pending_fires" => to_value(routines::routine_pending_fires(s))?,
		"list_sessions" => to_value(sessions::list_sessions(s, arg!("projectId"))?)?,
		"list_routine_runs" => to_value(sessions::list_routine_runs(s, arg!("filter"))?)?,
		"get_session_tail" => {
			to_value(sessions::get_session_tail(s, arg!("sessionId"), arg!("limit")).await?)?
		}
		"session_transcript_path" => {
			to_value(sessions::session_transcript_path(s, arg!("sessionId"))?)?
		}
		"search_sessions" => to_value(sessions::search_sessions(
			s,
			arg!("query"),
			arg!("projectId"),
			arg!("limit"),
		)?)?,
		"set_session_pinned" => {
			to_value(sessions::set_session_pinned(app, s, arg!("sessionId"), arg!("pinned"))?)?
		}
		"delete_session" => to_value(sessions::delete_session(app, s, arg!("sessionId")).await?)?,
		"clear_session_worktree" => {
			to_value(sessions::clear_session_worktree(s, arg!("sessionId"))?)?
		}
		"set_session_worktree" => to_value(
			sessions::set_session_worktree(s, arg!("sessionId"), arg!("projectPath"), arg!("path"))
				.await?,
		)?,
		"list_dir" => to_value(files::list_dir(arg!("path"), arg!("root"))?)?,
		"read_file" => to_value(files::read_file(arg!("path"), arg!("maxBytes"))?)?,
		"write_file" => to_value(files::write_file(arg!("path"), arg!("contents"))?)?,
		"read_image" => to_value(files::read_image(arg!("path"), arg!("maxBytes")).await?)?,
		"probe_media" => {
			let path: String = arg!("path");
			let mut probe = off_main(move || crate::services::files::probe_media(&path)).await?;
			let id = s
				.published_media
				.iter()
				.find(|f| f.value() == &probe.path)
				.map(|f| f.key().clone())
				.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
			s.published_media.insert(id.clone(), probe.path.clone());
			probe.url = id;
			to_value(probe)?
		}
		"media_read" => {
			let id: String = arg!("id");
			let size: usize = arg!("size");
			let path = s
				.published_media
				.get(&id)
				.ok_or_else(|| AppError::NotFound("unpublished media".into()))?
				.clone();
			if size > 65536 {
				return Err(AppError::InvalidInput("oversized media request".into()));
			}
			let mut file = tokio::fs::File::open(path).await?;
			file.seek(std::io::SeekFrom::Start(arg!("offset"))).await?;
			let mut buf = vec![0; size];
			file.read_exact(&mut buf).await?;
			Value::String(STANDARD.encode(buf))
		}
		"read_pdf" => to_value(files::read_pdf(arg!("path"), arg!("maxBytes")).await?)?,
		"path_kinds" => to_value(files::path_kinds(arg!("paths")))?,
		"watch_file" => to_value(files::watch_file(app, s, arg!("path"))?)?,
		"unwatch_file" => to_value(files::unwatch_file(s, arg!("path")))?,
		"sops_status" => to_value(sops::sops_status())?,
		"sops_decrypt" => to_value(sops::sops_decrypt(arg!("path"), arg!("awsProfile")).await?)?,
		"sops_encrypt" => to_value(
			sops::sops_encrypt(arg!("path"), arg!("plaintext"), arg!("awsProfile")).await?,
		)?,
		"sops_aws_context" => to_value(sops::sops_aws_context(arg!("path")).await?)?,
		"ide_report_ui" => to_value(ide::ide_report_ui(s, arg!("snapshot"))?)?,
		"ide_resync" => to_value(ide::ide_resync(s)?)?,
		"ide_mention" => to_value(ide::ide_mention(s, arg!("sessionId"), arg!("mentions")).await?)?,
		"git_status" => to_value(git::git_status(arg!("projectPath")).await?)?,
		"git_blob" => to_value(git::git_blob(arg!("path"), arg!("rev"), arg!("maxBytes")).await?)?,
		"git_graph" => {
			to_value(git::git_graph(arg!("projectPath"), arg!("offset"), arg!("limit")).await?)?
		}
		"git_commit" => to_value(git::git_commit(arg!("projectPath"), arg!("sha")).await?)?,
		"git_blob_at" => {
			to_value(git::git_blob_at(arg!("path"), arg!("commit"), arg!("maxBytes")).await?)?
		}
		"git_worktrees" => to_value(git::git_worktrees(arg!("projectPath")).await?)?,
		"get_setting" => to_value(settings::get_setting(s, arg!("key"))?)?,
		"set_setting" => to_value(settings::set_setting(s, arg!("key"), arg!("value"))?)?,
		"check_claude_cli" => to_value(settings::check_claude_cli(s, app).await?)?,
		"validate_claude_binary" => {
			to_value(settings::validate_claude_binary(arg!("path")).await?)?
		}
		"check_agent_cli" => to_value(settings::check_agent_cli(s, app, arg!("agent")).await?)?,
		"validate_agent_binary" => {
			to_value(settings::validate_agent_binary(arg!("agent"), arg!("path")).await?)?
		}
		"start_session" => to_value(terminal::start_session(s, arg!("projectId"), arg!("agent"))?)?,
		"terminal_spawn" => to_value(terminal::terminal_spawn(s, arg!("opts")).await?)?,
		"terminal_write" => to_value(terminal::terminal_write(s, arg!("id"), arg!("data"))?)?,
		"terminal_resize" => {
			to_value(terminal::terminal_resize(s, arg!("id"), arg!("cols"), arg!("rows"))?)?
		}
		"terminal_kill" => to_value(terminal::terminal_kill(s, arg!("id"))?)?,
		"terminal_list" => to_value(terminal::terminal_list(s))?,
		"shell_spawn" => to_value(terminal::shell_spawn(s, arg!("opts")).await?)?,
		"shell_kill_for_project" => {
			to_value(terminal::shell_kill_for_project(s, arg!("projectId"))?)?
		}
		"shell_name" => to_value(terminal::shell_name())?,
		command => return Err(AppError::InvalidInput(format!("unknown host command {command}"))),
	})
}
