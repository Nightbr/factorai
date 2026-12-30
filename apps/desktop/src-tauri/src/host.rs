//! Native shell side of ADR-0098. One process per workspace lets all existing
//! commands, events, PTYs and quit guards keep their single-host semantics.
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use crate::models::MediaProbe;
use crate::services::clipboard::ClipboardOffer;
use crate::services::media_server::MediaServer;
use anyhow::{anyhow, ensure, Context};
use base64::{engine::general_purpose::STANDARD, Engine};
use parking_lot::Mutex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::{Arc, OnceLock};
use tauri::ipc::{Invoke, InvokeBody, InvokeError};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdout, Command};
use tokio::sync::{mpsc, oneshot};
use tokio::time::timeout;

use crate::error::{AppError, AppResult};
use crate::wire::{Frame, Request, MAX_FRAME, PROTOCOL};

fn wsl() -> Command {
	#[cfg(windows)]
	{
		let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
		let mut cmd = Command::new(PathBuf::from(root).join(r"System32\wsl.exe"));
		cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
		cmd
	}
	#[cfg(not(windows))]
	// Linux debug builds can exercise the transport with a local stand-in.
	Command::new("wsl.exe")
}

fn distributions(output: &[u8]) -> Vec<String> {
	// wsl.exe redirects UTF-16LE even with a UTF-8 console. Do not rely on
	// the language of either the column headings or the state column.
	let text = if output.contains(&0) {
		let units = output.as_chunks::<2>().0.iter().copied().map(u16::from_le_bytes);
		String::from_utf16_lossy(&units.collect::<Vec<_>>())
	} else {
		String::from_utf8_lossy(output).into_owned()
	};
	text.lines()
		.filter_map(|line| {
			let row = line.trim_start_matches('\u{feff}').trim().trim_start_matches('*').trim();
			let (prefix, version) = row.rsplit_once(char::is_whitespace)?;
			let columns = prefix.trim_end();
			let (name, _) = columns
				.split_once("  ")
				.or_else(|| columns.split_once('\t'))
				.or_else(|| columns.rsplit_once(char::is_whitespace))?;
			let name = name.trim();
			(version == "2" && valid_name(name)).then(|| name.to_owned())
		})
		.collect()
}

fn valid_name(name: &str) -> bool {
	!name.is_empty()
		&& !name.starts_with(['-', '.'])
		&& !name.contains(['/', '\\', ':', '"'])
		&& !name.chars().any(char::is_control)
}

#[tauri::command]
async fn list_wsl_hosts() -> AppResult<Vec<String>> {
	let mut command = wsl();
	command.args(["--list", "--verbose"]).kill_on_drop(true).stdin(Stdio::null());
	match timeout(Duration::from_secs(8), command.output()).await {
		Ok(Ok(result)) if result.status.success() => Ok(distributions(&result.stdout)),
		Ok(Ok(_)) => Ok(vec![]),
		Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
		Ok(Err(e)) => Err(e.into()),
		Err(_) => Err(AppError::Process("WSL did not respond.".into())),
	}
}

#[tauri::command]
async fn open_wsl_host(distro: String, project: Option<String>) -> AppResult<()> {
	let name =
		list_wsl_hosts().await?.into_iter().find(|n| n.eq_ignore_ascii_case(&distro)).ok_or_else(
			|| AppError::InvalidInput(format!("No WSL 2 distribution named {distro}.")),
		)?;
	let mut child = Command::new(std::env::current_exe()?);
	child.args(["--wsl-host", &name]);
	if let Some(path) = project {
		if !path.starts_with('/') {
			return Err(AppError::InvalidInput("Expected a Linux project path.".into()));
		}
		child.arg(path);
	}
	let mut child = child.spawn()?;
	tokio::spawn(async move {
		let _ = child.wait().await;
	});
	Ok(())
}

type Reply = Result<Value, Value>;
struct Call {
	command: String,
	args: Value,
	answer: oneshot::Sender<Reply>,
}
type Sender = mpsc::Sender<Call>;

struct Remote {
	media: OnceLock<MediaServer>,
	distro: String,
	connection: Mutex<Result<Sender, String>>,
	connecting: tokio::sync::Mutex<()>,
}

fn error(message: impl Into<String>) -> Value {
	json!(AppError::Process(message.into()))
}

impl Remote {
	// Never expose a distribution's loopback URL to WebView2. Keep the token
	// and HTTP Range handling on Windows, with only the bytes crossing stdio.
	fn publish(&self, mut probe: MediaProbe) -> AppResult<MediaProbe> {
		if !probe.mime.starts_with("audio/") && !probe.mime.starts_with("video/")
			|| probe.mime.contains(['\n', '\r'])
		{
			return Err(AppError::InvalidInput("invalid media type".into()));
		}
		if self.media.get().is_none() {
			let _ = self.media.set(MediaServer::start()?);
		}
		let server = self.media.get().expect("media server initialized");
		let tx =
			self.connection.lock().as_ref().map_err(|e| AppError::Process(e.clone()))?.downgrade();
		let id = probe.url;
		probe.url = server.publish_remote(
			std::path::Path::new(&probe.path),
			&probe.mime,
			probe.size,
			Arc::new(move |offset, size| {
				let tx = tx.upgrade();
				let args = json!({"id":id, "offset":offset, "size":size});
				Box::pin(async move {
					let (answer, response) = oneshot::channel();
					let tx = tx.ok_or_else(|| std::io::Error::other("WSL disconnected"))?;
					tx.send(Call { command: "media_read".into(), args, answer })
						.await
						.map_err(std::io::Error::other)?;
					let bytes = response
						.await
						.map_err(std::io::Error::other)?
						.map_err(|e| std::io::Error::other(e.to_string()))?;
					STANDARD
						.decode(bytes.as_str().unwrap_or_default())
						.map_err(std::io::Error::other)
				})
			}),
		);
		Ok(probe)
	}

	async fn connect(&self, app: AppHandle) -> AppResult<()> {
		let _guard = self.connecting.lock().await;
		if self.connection.lock().is_ok() {
			return Err(AppError::Process("Already connected.".into()));
		}
		let resource = app.path().resource_dir().map_err(|e| AppError::Io(e.to_string()))?;
		let start = start_server(
			&self.distro,
			resource.join("factorai-server"),
			app.config().identifier.ends_with("-dev"),
		);
		let result = timeout(Duration::from_secs(45), start)
			.await
			.context("WSL did not respond within 45 seconds")
			.and_then(|r| r);
		let (mut child, output) = match result {
			Ok(pair) => pair,
			Err(e) => {
				let message = format!("{}: {e:#}", self.distro);
				*self.connection.lock() = Err(message.clone());
				return Err(AppError::Process(message));
			}
		};
		let (tx, rx) = mpsc::channel(1024);
		*self.connection.lock() = Ok(tx);
		tokio::spawn(async move {
			let result = pump(&app, &mut child, output, rx).await;
			let reason = match result {
				Err(e) => format!("WSL connection lost: {e:#}"),
				Ok(()) => "The WSL server exited.".to_owned(),
			};
			let host = app.state::<Remote>();
			*host.connection.lock() = Err(reason.clone());
			let _ = app.emit("host:disconnected", reason);
			// EOF asks the server to reap its PTYs. Keep the child around to
			// drain that shutdown even when the transport failed mid-frame.
			drop(child.stdin.take());
			let _ = timeout(Duration::from_secs(5), child.wait()).await;
		});
		Ok(())
	}

	/// What the distribution calls these files, if it can open every one of them.
	async fn reachable(&self, files: &[String]) -> Option<Vec<String>> {
		let paths =
			files.iter().map(|f| distro_path(&self.distro, f)).collect::<Option<Vec<_>>>()?;
		let kinds = self.request("path_kinds", json!({ "paths": &paths })).await.ok()?;
		all_there(&kinds).then_some(paths)
	}

	// Enqueue synchronously, before Tauri schedules the reply future. Reversing
	// two terminal_write calls can turn a harmless command into a different one.
	fn request(
		&self,
		command: &str,
		args: Value,
	) -> impl std::future::Future<Output = Reply> + Send + 'static {
		let (answer, response) = oneshot::channel();
		let call = Call { command: command.into(), args, answer };
		let sent = self
			.connection
			.lock()
			.as_ref()
			.map_err(|e| error(e.clone()))
			.and_then(|tx| tx.try_send(call).map_err(|e| error(format!("WSL request: {e}"))));
		async move {
			sent?;
			response.await.map_err(|_| error("WSL disconnected."))?
		}
	}
}

// The executable travels on stdin only on a cache miss. The digest covers
// same-version dev rebuilds as well as upgrades. No shell substitution of
// distro names, user paths or renderer input. Keep the old binary on failure.
const BOOT: &str = r#"
set -eu
umask 077
dir="$HOME/.local/share/factorai-server"
mkdir -p "$dir"
cd "$dir"
if ! [ -x ./server ] || ! printf '%s  server\n' "$1" | sha256sum -c --status; then
    tmp=$(mktemp ./server.XXXXXXXX)
    trap 'rm -f "$tmp"' EXIT
    printf 'install\n'
    head -c "$2" > "$tmp"
    printf '%s  %s\n' "$1" "$tmp" | sha256sum -c --status
    chmod 700 "$tmp"
    mv -f "$tmp" ./server
fi
cd "$HOME"
if ! [ -x "${SHELL:-}" ]; then
    SHELL=$(getent passwd "$(id -u)" | cut -d: -f7) || SHELL=
    export SHELL=${SHELL:-/bin/sh}
fi
exec "$dir/server" "$3"
"#;

type Output = BufReader<ChildStdout>;

async fn start_server(
	distro: &str,
	path: PathBuf,
	dev: bool,
) -> anyhow::Result<(tokio::process::Child, Output)> {
	let bytes = tokio::fs::read(path).await.context("Missing bundled factorai-server")?;
	let hash = format!("{:x}", Sha256::digest(&bytes));
	let mut child = wsl()
		.args([
			"-d",
			distro,
			"--cd",
			"~",
			"--exec",
			"/bin/sh",
			"-c",
			BOOT,
			"factorai",
			&hash,
			&bytes.len().to_string(),
			if dev { "--dev" } else { "--release" },
		])
		.stdin(Stdio::piped())
		.stdout(Stdio::piped())
		.stderr(Stdio::inherit())
		.kill_on_drop(true)
		.spawn()
		.context("Could not start wsl.exe")?;
	let mut output = BufReader::new(child.stdout.take().context("missing WSL stdout")?);
	let mut line = read_line(&mut output).await?;
	if line == b"install\n" {
		child.stdin.as_mut().context("missing WSL stdin")?.write_all(&bytes).await?;
		line = read_line(&mut output).await?;
	}
	let frame = serde_json::from_slice::<Frame>(&line).context("Invalid WSL server greeting")?;
	ensure!(
		matches!(frame, Frame::Hello {protocol: PROTOCOL, version} if version == env!("CARGO_PKG_VERSION")),
		"Incompatible WSL server"
	);
	Ok((child, output))
}

async fn read_line(output: &mut Output) -> anyhow::Result<Vec<u8>> {
	let mut bytes = vec![];
	let count = output.take(MAX_FRAME).read_until(b'\n', &mut bytes).await?;
	ensure!(count > 0, "WSL server stopped. Check that the distribution is supported and the workspace isn't already open.");
	ensure!(bytes.last() == Some(&b'\n'), "truncated or oversized WSL frame");
	Ok(bytes)
}

async fn pump(
	app: &AppHandle,
	child: &mut tokio::process::Child,
	mut output: Output,
	mut calls: mpsc::Receiver<Call>,
) -> anyhow::Result<()> {
	let mut input = child.stdin.take().context("missing WSL stdin")?;
	let pending = Mutex::new(HashMap::new());
	let writes = async {
		let mut id = 0;
		while let Some(call) = calls.recv().await {
			id += 1;
			let mut bytes =
				serde_json::to_vec(&Request { id, command: call.command, args: call.args })?;
			bytes.push(b'\n');
			if bytes.len() as u64 > MAX_FRAME {
				let _ = call.answer.send(Err(error("Command exceeds the WSL frame size limit.")));
				continue;
			}
			pending.lock().insert(id, call.answer);
			input.write_all(&bytes).await?;
		}
		Ok(())
	};
	let reads = async {
		loop {
			let frame = serde_json::from_slice::<Frame>(&read_line(&mut output).await?)?;
			match frame {
				Frame::Reply { id, result } => {
					if let Some(answer) = pending.lock().remove(&id) {
						let _ = answer.send(result);
					}
				}
				Frame::Event { name, payload } => {
					if matches!(
						name.as_str(),
						"indexer:progress"
							| "sessions:changed"
							| "profiles:changed"
							| "routines:changed"
							| "routine:fire"
							| "chat:queue"
							| "session:adopted"
							| "session:worktree"
							| "file:changed"
							| "terminal:data"
							| "terminal:status"
							| "terminal:exit"
							| "ide:open-file"
							| "ide:status"
					) {
						let _ = app.emit(&name, payload);
					}
				}
				Frame::Hello { .. } => return Err(anyhow!("unexpected WSL server greeting")),
			}
		}
	};
	// Race entire loops. Cancelling a partial read or write for an incoming
	// command would corrupt framing under sustained PTY traffic.
	tokio::select! { result = writes => result, result = reads => result }
}

#[tauri::command]
fn host_error(host: tauri::State<'_, Remote>) -> Option<String> {
	host.connection.lock().as_ref().err().cloned()
}

#[tauri::command]
async fn reconnect_host(
	app: AppHandle,
	host: tauri::State<'_, Remote>,
	window: tauri::WebviewWindow,
) -> AppResult<()> {
	host.connect(app).await?;
	window.reload().map_err(|e| AppError::Process(e.to_string()))
}

/// Whether the answer of `path_kinds` has a kind for every path.
fn all_there(kinds: &Value) -> bool {
	let there = |kind: &Value| kind.as_str().is_some_and(|kind| kind != "missing");
	kinds.as_array().is_some_and(|kinds| kinds.iter().all(there))
}

/// The name the distribution has for a path Windows gave: one of its own files, or
/// one on a drive, where WSL mounts drives unless told otherwise.
fn distro_path(distro: &str, path: &str) -> Option<String> {
	let path = path.strip_prefix(r"\\?\").unwrap_or(path);
	let share = path.strip_prefix(r"UNC\").or_else(|| path.strip_prefix(r"\\"));
	let (root, rest) = if let Some(share) = share {
		let (server, share) = share.split_once('\\')?;
		let (name, rest) = share.split_once('\\').unwrap_or((share, ""));
		let ours = ["wsl.localhost", "wsl$"].iter().any(|wsl| server.eq_ignore_ascii_case(wsl))
			&& name.eq_ignore_ascii_case(distro);
		(ours.then(String::new)?, rest)
	} else {
		let (drive, rest) = path.split_once(r":\")?;
		let letter =
			drive.chars().next().filter(|c| drive.len() == 1 && c.is_ascii_alphabetic())?;
		(format!("/mnt/{}", letter.to_ascii_lowercase()), rest)
	};
	Some(format!("{root}/{}", rest.replace('\\', "/")))
}

/// The name Windows has for a path in the distribution.
fn windows_path(distro: &str, path: &Value) -> Option<String> {
	let path = path.as_str().filter(|p| p.starts_with('/'))?;
	Some(format!(r"\\wsl.localhost\{distro}{}", path.replace('/', "\\")))
}

pub fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
	let mut args = std::env::args().skip(1);
	if args.next().as_deref() != Some("--wsl-host") {
		return builder;
	}
	let Some(distro) = args.next().filter(|name| valid_name(name)) else { return builder };
	let project = args.next().filter(|p| p.starts_with('/'));
	let script = format!(
		";window.__FACTORAI_DISTRO__={};window.__FACTORAI_PROJECT__={};",
		json!(distro),
		json!(project)
	);
	builder.append_invoke_initialization_script(script).manage(Remote {
		media: OnceLock::new(),
		distro,
		connection: Mutex::new(Err("Waiting for WSL".into())),
		connecting: tokio::sync::Mutex::new(()),
	})
}

pub fn setup(app: &tauri::App) -> bool {
	let Some(host) = app.try_state::<Remote>() else { return false };
	if let Some(window) = app.get_webview_window("main") {
		let _ = window.set_title(&format!("factorai — WSL · {}", host.distro));
	}
	let _ = tauri::async_runtime::block_on(host.connect(app.handle().clone()));
	true
}

pub fn route(local: impl Fn(Invoke) -> bool) -> impl Fn(Invoke) -> bool {
	let controls: fn(Invoke) -> bool =
		tauri::generate_handler![list_wsl_hosts, open_wsl_host, host_error, reconnect_host];
	move |invoke: Invoke| {
		let command = invoke.message.command();
		if matches!(command, "list_wsl_hosts" | "open_wsl_host" | "host_error" | "reconnect_host") {
			return controls(invoke);
		}
		let webview = invoke.message.webview();
		let Some(host) = webview.try_state::<Remote>() else { return local(invoke) };
		match command {
			"app_quit_confirmed" | "focus_window" => return local(invoke),
			// The microphone and the model are on this side (F35).
			dictation if dictation.starts_with("dictation_") => return local(invoke),
			"webview_crash_notice" => invoke.resolver.resolve(Value::Null),
			"probe_media" => {
				let InvokeBody::Json(args) = invoke.message.payload() else { return false };
				let response = host.request(command, args.clone());
				let app = webview.app_handle().clone();
				invoke.resolver.respond_async(async move {
					let probe = serde_json::from_value(response.await.map_err(InvokeError)?)
						.map_err(AppError::from)?;
					app.state::<Remote>().publish(probe).map_err(Into::into)
				});
			}
			"media_read" | "quit_counts" => return false,
			"reveal_in_file_manager" => {
				let InvokeBody::Json(args) = invoke.message.payload() else { return false };
				let Some(path) = windows_path(&host.distro, &args["path"]) else { return false };
				invoke.resolver.respond_async(async move {
					crate::commands::files::reveal_in_file_manager(path).await.map_err(Into::into)
				});
			}
			"copy_files" => {
				let InvokeBody::Json(args) = invoke.message.payload() else { return false };
				let paths = args["paths"].as_array().and_then(|paths| {
					paths
						.iter()
						.map(|path| windows_path(&host.distro, path))
						.collect::<Option<Vec<_>>>()
				});
				let Some(paths) = paths else { return false };
				invoke.resolver.respond_async(async move {
					crate::commands::files::copy_files(paths).await.map_err(Into::into)
				});
			}
			"clipboard_offer" => {
				let host = webview.app_handle().clone();
				invoke.resolver.respond_async(async move {
					let host = host.state::<Remote>();
					let files = crate::commands::files::clipboard_files().await?;
					Ok(if files.is_empty() {
						ClipboardOffer::Nothing
					} else if host.reachable(&files).await.is_some() {
						ClipboardOffer::Files
					} else {
						ClipboardOffer::Unreachable
					})
				});
			}
			"clipboard_files" => {
				let host = webview.app_handle().clone();
				invoke.resolver.respond_async(async move {
					let host = host.state::<Remote>();
					let files = crate::commands::files::clipboard_files().await?;
					host.reachable(&files).await.ok_or_else(|| {
						AppError::InvalidInput(format!("{} cannot open these files.", host.distro))
							.into()
					})
				});
			}
			_ => {
				let InvokeBody::Json(args) = invoke.message.payload() else { return false };
				let response = host.request(command, args.clone());
				invoke.resolver.respond_async(async move { response.await.map_err(InvokeError) });
			}
		}
		true
	}
}

pub fn closing(app: &AppHandle) -> bool {
	let Some(host) = app.try_state::<Remote>() else { return false };
	if host.connection.lock().is_err() {
		return false;
	}
	let counts = host.request("quit_counts", Value::Null);
	let app = app.clone();
	tauri::async_runtime::spawn(async move {
		match timeout(Duration::from_secs(3), counts).await {
			Ok(Ok(payload)) if payload["workingCount"] == 0 => app.exit(0),
			Ok(Ok(payload)) => {
				let _ = app.emit("app:quit-requested", payload);
			}
			_ => {
				// Do not silently terminate a session if its state is unknown.
				let _ =
					app.emit("app:quit-requested", json!({"workingCount":null, "liveCount":null}));
			}
		}
	});
	true
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn windows_discovery_handles_utf16_localised_headers_and_stopped_distros() {
		let text = "\u{feff}  NAME     ÉTAT  VERSION\r\n* Ubuntu  Arrêté  2\r\n  My Linux  En cours d’exécution 2\r\n  Legacy   Running 1\r\n";
		let utf16: Vec<_> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
		assert_eq!(distributions(&utf16), ["Ubuntu", "My Linux"]);
		assert_eq!(distributions(text.as_bytes()), ["Ubuntu", "My Linux"]);
		assert!(!valid_name("../host"));
		assert!(!valid_name("--exec"));
	}

	#[test]
	fn a_path_in_the_distribution_has_a_name_windows_can_open() {
		assert_eq!(
			windows_path("Ubuntu", &json!("/home/dev/my app/a.ts")).as_deref(),
			Some(r"\\wsl.localhost\Ubuntu\home\dev\my app\a.ts")
		);
		assert_eq!(windows_path("Ubuntu", &json!(r"C:\Users")), None);
		assert_eq!(windows_path("Ubuntu", &json!(null)), None);
	}

	#[test]
	fn files_are_reachable_when_the_distribution_has_every_one() {
		assert!(all_there(&json!(["file", "dir"])));
		assert!(!all_there(&json!(["file", "missing"])));
		assert!(!all_there(&json!(["file", null])));
		assert!(!all_there(&json!(null)));
	}

	#[test]
	fn a_file_copied_in_windows_has_a_name_in_the_distribution() {
		let path = |path| distro_path("Ubuntu", path);
		assert_eq!(path(r"C:\Users\dev\a b.ts").as_deref(), Some("/mnt/c/Users/dev/a b.ts"));
		assert_eq!(path(r"D:\").as_deref(), Some("/mnt/d/"));
		assert_eq!(path(r"\\?\C:\a.ts").as_deref(), Some("/mnt/c/a.ts"));
		for ours in [r"\\wsl.localhost\Ubuntu\home\a.ts", r"\\wsl$\ubuntu\home\a.ts"] {
			assert_eq!(path(ours).as_deref(), Some("/home/a.ts"));
		}
		assert_eq!(path(r"\\?\UNC\wsl.localhost\Ubuntu\home\a.ts").as_deref(), Some("/home/a.ts"));
		assert_eq!(path(r"\\wsl.localhost\Debian\home\a.ts"), None);
		assert_eq!(path(r"\\nas\share\a.ts"), None);
	}
}
