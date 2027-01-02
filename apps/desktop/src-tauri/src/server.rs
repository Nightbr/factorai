//! Linux side of ADR-0098. Stdin EOF is the lifetime of the workspace.
//! Never write logs to stdout, including during startup.
use std::collections::HashMap;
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
	if bytes.len() as u64 >= MAX_FRAME {
		let Frame::Reply { id, .. } = frame else {
			return Err(io::Error::other("WSL event exceeds the frame size limit"));
		};
		let error = AppError::Process("Reply exceeds the WSL frame size limit.".into());
		bytes = serde_json::to_vec(&Frame::Reply { id: *id, result: Err(json!(error)) })?;
	}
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

pub fn run() {
	tracing_subscriber::fmt().with_max_level(tracing::Level::WARN).with_writer(io::stderr).init();
	let runtime = tokio::runtime::Runtime::new().expect("workspace runtime");
	if let Err(error) = runtime.block_on(serve()) {
		tracing::error!(%error, "workspace server stopped");
	}
	// A kernel write can remain blocked even after the slave PTY is gone.
	// All children have been reaped. Bound the wait for blocking workers on
	// the way out of the server process (ADR-0098).
	runtime.shutdown_timeout(std::time::Duration::from_secs(1));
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
	let mut spawns = tokio::task::JoinSet::new();
	let mut inputs = HashMap::<String, tokio::task::JoinHandle<()>>::new();
	let slots = Arc::new(tokio::sync::Semaphore::new(1024));
	let result = async {
		let mut input = io::stdin().lock();
		loop {
			let mut line = Vec::new();
			if input.by_ref().take(MAX_FRAME).read_until(b'\n', &mut line)? == 0 {
				break;
			}
			anyhow::ensure!(line.last() == Some(&b'\n'), "truncated or oversized frame");
			let request: Request = serde_json::from_slice(&line)?;
			while spawns.try_join_next().is_some() {}
			let state = state.clone();
			match request.command.as_str() {
				// A full PTY can block a paste indefinitely. Queue input in
				// order per terminal, leaving other terminals, Stop and stdin
				// EOF responsive. Reject excess input with a command error.
				"terminal_write"
				| "terminal_resize"
				| "send_chat"
				| "chat_question_input"
				| "chat_image_input" => {
					let Ok(slot) = slots.clone().try_acquire_owned() else {
						let error = AppError::Process("Terminal input queue is full.".into());
						send(&Frame::Reply { id: request.id, result: Err(json!(error)) })?;
						continue;
					};
					let id = request.args["id"]
						.as_str()
						.or_else(|| request.args["observed"]["id"].as_str())
						.unwrap_or_default()
						.to_owned();
					inputs.retain(|_, task| !task.is_finished());
					let previous = inputs.remove(&id);
					let next = tokio::spawn(async move {
						let _slot = slot;
						if let Some(task) = previous {
							let _ = task.await;
						}
						let _ = reply(state, request).await;
					});
					inputs.insert(id, next);
				}
				// Process the renderer's receipts and epoch changes in wire
				// order, independently of a blocked input queue (ADR-0086).
				"terminal_output_ack"
				| "terminal_output_resume"
				| "terminal_output_focus"
				| "watch_file"
				| "unwatch_file"
				| "ide_report_ui" => reply(state, request).await?,
				"terminal_spawn" | "shell_spawn" | "install_agent" | "update_agent" => {
					spawns.spawn(reply(state, request));
				}
				_ => {
					tokio::spawn(reply(state, request));
				}
			}
		}
		Ok(())
	}
	.await;
	#[cfg(target_os = "linux")]
	// SAFETY: this changes only the exiting server process. Adopt orphaned
	// descendants when their parent exits so even a background job in a
	// separate process group can be reaped by its workspace (ADR-0005).
	if unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } != 0 {
		tracing::warn!(error = %io::Error::last_os_error(), "could not adopt exiting PTY descendants");
	}
	// Stop existing children immediately, then catch any in-flight spawn.
	// Dropping its future cannot cancel the blocking portion of a PTY launch.
	state.terminals.kill_all();
	while spawns.join_next().await.is_some() {}
	if state.terminals.live_count() > 0 {
		state.terminals.kill_all();
	}
	#[cfg(target_os = "linux")]
	reap_remaining_children();
	result
}

/// Only on final EOF, after the normal PTY grace period. A shell can
/// ignore hangup, and its children can become ours as it exits (ADR-0098).
#[cfg(target_os = "linux")]
fn reap_remaining_children() {
	use crate::services::proc_tree::{ProcFs, ProcSource};
	use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
	use std::time::{Duration, Instant};

	let proc = ProcFs::system();
	let until = Instant::now() + Duration::from_secs(1);
	while Instant::now() < until {
		let children = proc.children(std::process::id());
		if children.is_empty() {
			return;
		}
		for child in children {
			let pid = child as libc::pid_t;
			// SAFETY: pin the process before verifying it is still our child.
			// Another thread can reap it at any time. Signalling through the
			// owned descriptor can never target a recycled PID.
			unsafe {
				let fd = libc::syscall(libc::SYS_pidfd_open, pid, 0);
				if fd < 0 {
					continue;
				}
				let fd = OwnedFd::from_raw_fd(fd as i32);
				if libc::waitpid(pid, std::ptr::null_mut(), libc::WNOHANG) == 0 {
					libc::syscall(
						libc::SYS_pidfd_send_signal,
						fd.as_raw_fd(),
						libc::SIGKILL,
						std::ptr::null::<libc::siginfo_t>(),
						0,
					);
				}
			}
		}
		std::thread::sleep(Duration::from_millis(10));
	}
	tracing::warn!("timed out reaping workspace children");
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
		"profile_usage" => to_value(profiles::profile_usage(s, arg!("id")).await?)?,
		"usage_history" => to_value(
			profiles::usage_history(s, arg!("id"), arg!("windowMinutes"), arg!("scope")).await?,
		)?,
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
		"linear_status" => to_value(linear::linear_status(s).await?)?,
		"linear_connect" => to_value(linear::linear_connect(s, arg!("key")).await?)?,
		"linear_disconnect" => to_value(linear::linear_disconnect(s).await?)?,
		"linked_issues" => to_value(issues::linked_issues(s, arg!("tracker"), arg!("scope"))?)?,
		"refresh_issues" => to_value(
			issues::refresh_issues(s, arg!("projectId"), arg!("scope"), arg!("byHand")).await?,
		)?,
		"search_issues" => {
			to_value(issues::search_issues(s, arg!("projectId"), arg!("text")).await?)?
		}
		"link_issue" => to_value(issues::link_issue(s, arg!("sessionId"), arg!("issue"))?)?,
		"unlink_issue" => to_value(issues::unlink_issue(
			s,
			arg!("sessionId"),
			arg!("tracker"),
			arg!("workspaceId"),
			arg!("issueId"),
		)?)?,
		"default_tracker" => to_value(issues::default_tracker(s)?)?,
		"project_tracker" => to_value(issues::project_tracker(s, arg!("projectId")).await?)?,
		"set_project_tracker" => {
			to_value(issues::set_project_tracker(s, arg!("projectId"), arg!("tracker"))?)?
		}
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
		"list_unread_sessions" => to_value(sessions::list_unread_sessions(s).await?)?,
		"get_unread_reply" => to_value(sessions::get_unread_reply(s, arg!("activity")).await?)?,
		"mark_session_viewed" => {
			to_value(sessions::mark_session_viewed(s, arg!("activity")).await?)?
		}
		"list_sessions" => to_value(sessions::list_sessions(s, arg!("projectId"))?)?,
		"list_routine_runs" => to_value(sessions::list_routine_runs(s, arg!("filter"))?)?,
		"read_chat" => to_value(sessions::read_chat(s, arg!("sessionId"), arg!("before")).await?)?,
		"read_chat_image" => to_value(
			sessions::read_chat_image(s, arg!("sessionId"), arg!("key"), arg!("index")).await?,
		)?,
		"save_pasted_image" => to_value(sessions::save_pasted_image(s, arg!("base64")).await?)?,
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
		"rename_path" => to_value(files::rename_path(arg!("path"), arg!("newName")).await?)?,
		"create_path" => {
			to_value(files::create_path(arg!("parent"), arg!("name"), arg!("isDir")).await?)?
		}
		"duplicate_path" => to_value(files::duplicate_path(arg!("path")).await?)?,
		"paste_files" => to_value(files::paste_files(arg!("paths"), arg!("into")).await?)?,
		"trash_paths" => to_value(files::trash_paths(arg!("paths")).await?)?,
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
		"check_gh_cli" => to_value(forge::check_gh_cli(s).await?)?,
		"validate_gh_binary" => to_value(forge::validate_gh_binary(arg!("path")).await?)?,
		"check_glab_cli" => to_value(forge::check_glab_cli(s).await?)?,
		"validate_glab_binary" => to_value(forge::validate_glab_binary(arg!("path")).await?)?,
		"forge_pull_requests" => {
			to_value(forge::forge_pull_requests(s, arg!("checkoutPath")).await?)?
		}
		"linked_pull_requests" => {
			to_value(forge::linked_pull_requests(s, arg!("sessionId")).await?)?
		}
		"link_pull_request" => {
			to_value(forge::link_pull_request(s, arg!("sessionId"), arg!("url")).await?)?
		}
		"unlink_pull_request" => {
			to_value(forge::unlink_pull_request(s, arg!("sessionId"), arg!("url"))?)?
		}
		"undo_unlink_pull_request" => {
			to_value(forge::undo_unlink_pull_request(s, arg!("sessionId"), arg!("url"))?)?
		}
		"pull_request_sessions" => to_value(forge::pull_request_sessions(s, arg!("url"))?)?,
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
		"check_agent_update" => {
			to_value(settings::check_agent_update(s, app, arg!("agent")).await?)?
		}
		"agent_installer" => to_value(settings::agent_installer(s, arg!("agent"))?)?,
		"install_agent" => to_value(terminal::install_agent(s, arg!("opts")).await?)?,
		"update_agent" => {
			to_value(terminal::update_agent(s, app, arg!("opts"), arg!("mayRestartServer")).await?)?
		}
		"start_session" => to_value(terminal::start_session(s, arg!("projectId"), arg!("agent"))?)?,
		"terminal_spawn" => to_value(terminal::terminal_spawn(s, arg!("opts")).await?)?,
		"terminal_output_ack" => {
			terminal::terminal_output_ack(s, arg!("acks"));
			Value::Null
		}
		"terminal_output_resume" => {
			terminal::terminal_output_resume(s, arg!("ids"), arg!("epoch"));
			Value::Null
		}
		"terminal_output_focus" => {
			terminal::terminal_output_focus(s, arg!("id"));
			Value::Null
		}
		"chat_image_input" => to_value(
			terminal::chat_image_input(s, arg!("sessionId"), arg!("observed"), arg!("batch"))
				.await?,
		)?,
		"chat_question_input" => to_value(
			sessions::chat_question_input(
				s,
				arg!("sessionId"),
				arg!("observed"),
				arg!("callId"),
				arg!("input"),
			)
			.await?,
		)?,
		"send_chat" => to_value(
			terminal::send_chat(s, arg!("id"), arg!("sessionId"), arg!("text"), arg!("mentions"))
				.await?,
		)?,
		"chat_queues" => to_value(chat_queue::chat_queues(s).await?)?,
		"queue_chat" => {
			to_value(chat_queue::queue_chat(s, arg!("id"), arg!("text"), arg!("mentions")).await?)?
		}
		"claim_queued_chat" => to_value(
			chat_queue::claim_queued_chat(s, arg!("id"), arg!("cardId"), arg!("byHand")).await?,
		)?,
		"settle_queued_chat" => {
			to_value(chat_queue::settle_queued_chat(s, arg!("cardId"), arg!("error")).await?)?
		}
		"resume_chat_queue" => to_value(chat_queue::resume_chat_queue(s, arg!("id")).await?)?,
		"delete_queued_chat" => to_value(chat_queue::delete_queued_chat(s, arg!("cardId")).await?)?,
		"clear_chat_queue" => to_value(chat_queue::clear_chat_queue(s, arg!("sessionId")).await?)?,
		"list_skills" => to_value(terminal::list_skills(s, arg!("sessionId")).await?)?,
		"terminal_write" => to_value(terminal::terminal_write(s, arg!("id"), arg!("data")).await?)?,
		"terminal_resize" => {
			to_value(terminal::terminal_resize(s, arg!("id"), arg!("cols"), arg!("rows")).await?)?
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
