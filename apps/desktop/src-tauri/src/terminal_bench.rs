//! Local counters for specs/10-performance.md P9. Only built by the QA runner.
pub mod replay;

use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

use crate::services::terminal_output::{OutputWindow, Piece};
use parking_lot::Mutex;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::Listener;

// P9 uses one receiver per window for both transports. A fresh renderer
// replaces the channel before requesting the retained suffix (ADR-0086).
static CHANNEL: Mutex<Option<Channel>> = Mutex::new(None);
static RAW: AtomicUsize = AtomicUsize::new(0);
static SEND_NS: AtomicUsize = AtomicUsize::new(0);

#[tauri::command]
pub fn bench_subscribe(channel: Channel) -> bool {
	let raw = std::env::var("FACTORAI_BENCH_TRANSPORT").as_deref() == Ok("channel");
	*CHANNEL.lock() = raw.then_some(channel);
	raw
}

fn frame(id: &str, piece: &Piece) -> Vec<u8> {
	// Two canonical UUIDs, then the exclusive offset, then untouched PTY bytes.
	let mut body = Vec::with_capacity(80 + piece.bytes.len());
	body.extend_from_slice(id.as_bytes());
	body.extend_from_slice(piece.epoch.as_bytes());
	body.extend_from_slice(&piece.through.to_le_bytes());
	body.extend_from_slice(&piece.bytes);
	body
}

pub fn send_raw(id: &str, piece: &Piece, output: &OutputWindow) -> bool {
	let Some(channel) = CHANNEL.lock().clone() else { return false };
	if let Err(error) = channel.send(InvokeResponseBody::Raw(frame(id, piece))) {
		tracing::warn!(%error, "retrying benchmark channel");
		output.retry(id, &piece.epoch, piece.through);
	} else {
		RAW.fetch_add(1, Relaxed);
	}
	true
}

#[cfg(unix)]
fn thread_ns() -> usize {
	let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
	// SAFETY: ts is writable for the duration of this POSIX clock call.
	let rc = unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut ts) };
	assert_eq!(rc, 0, "flusher CPU clock");
	ts.tv_sec as usize * 1_000_000_000 + ts.tv_nsec as usize
}

#[cfg(windows)]
fn thread_ns() -> usize {
	use windows_sys::Win32::Foundation::FILETIME;
	use windows_sys::Win32::System::Threading::{GetCurrentThread, GetThreadTimes};

	let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
	// SAFETY: the current thread's pseudo-handle is valid throughout the call
	// and each output points to a distinct writable FILETIME.
	let ok = unsafe {
		GetThreadTimes(GetCurrentThread(), &mut created, &mut exited, &mut kernel, &mut user)
	};
	assert_ne!(ok, 0, "flusher CPU clock");
	// P9 measures CPU time in ns. Both durations count 100 ns ticks.
	let ticks = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
	((ticks(kernel) + ticks(user)) * 100) as usize
}

pub struct SendTimer(usize);

impl Drop for SendTimer {
	fn drop(&mut self) {
		SEND_NS.fetch_add(thread_ns() - self.0, Relaxed);
	}
}

// WebKitGTK runs the renderer on its web process's initial thread.
// schedstat field 1 is CPU time in ns, excluding time on the run queue.
#[cfg(target_os = "linux")]
fn renderer_clock() -> Option<std::path::PathBuf> {
	let children = std::process::Command::new("ps")
		.args(["--ppid", &std::process::id().to_string(), "-o", "pid=,comm="])
		.output()
		.ok()?;
	let text = std::str::from_utf8(&children.stdout).ok()?;
	let mut pids = text.lines().filter_map(|line| {
		let mut fields = line.split_whitespace();
		let pid = fields.next()?;
		fields.next()?.starts_with("WebKitWebProces").then_some(pid)
	});
	let pid = pids.next()?;
	if pids.next().is_some() {
		return None;
	}
	Some(format!("/proc/{pid}/schedstat").into())
}

static WAKEUPS: AtomicUsize = AtomicUsize::new(0);
static WINDOW: AtomicUsize = AtomicUsize::new(0);
static CHARGED: AtomicUsize = AtomicUsize::new(0);
static STREAM: AtomicUsize = AtomicUsize::new(0);
static IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);
static ACK_BATCHES: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
static BYTES: AtomicUsize = AtomicUsize::new(0);
static EVENTS: AtomicUsize = AtomicUsize::new(0);

pub fn wakeup() {
	WAKEUPS.fetch_add(1, Relaxed);
}

pub fn charged(window: usize) {
	CHARGED.store(window, Relaxed);
	WINDOW.fetch_max(window, Relaxed);
}

pub fn ack_batch() {
	ACK_BATCHES.fetch_add(1, Relaxed);
}

pub fn in_flight(sent: usize) {
	IN_FLIGHT.fetch_max(sent, Relaxed);
}

pub fn buffered(len: usize, stream: usize) {
	STREAM.fetch_max(stream, Relaxed);
	PEAK.fetch_max(len, Relaxed);
}

pub fn sending(id: &str, bytes: &[u8]) -> SendTimer {
	replay::sending(id, bytes);
	BYTES.fetch_add(bytes.len(), Relaxed);
	EVENTS.fetch_add(1, Relaxed);
	SendTimer(thread_ns())
}

pub fn install(app: &tauri::App, data: &Path) -> anyhow::Result<()> {
	let root = std::path::PathBuf::from(std::env::var("FACTORAI_BENCH_HOME")?);
	anyhow::ensure!(
		app.config().identifier == "dev.factorai.bench"
			&& root.is_absolute()
			&& data.starts_with(&root)
			&& crate::claude_dir().starts_with(&root)
			&& root.join("producer").is_file(),
		"terminal benchmark requires a disposable home"
	);
	// Snapshot only at phase boundaries. Logging individual chunks would measure stdout.
	#[cfg(target_os = "linux")]
	let clock = std::sync::OnceLock::new();
	let diagnose = std::env::var("FACTORAI_BENCH_DIAGNOSE").as_deref() == Ok("1");
	app.listen("qa:terminal-sample", move |event| {
		let Ok(mut payload) = serde_json::from_str::<serde_json::Value>(event.payload()) else {
			return;
		};
		replay::sample(&mut payload, diagnose);
		payload["sendNs"] = SEND_NS.load(Relaxed).into();
		payload["raw"] = RAW.load(Relaxed).into();
		#[cfg(target_os = "linux")]
		if let Some(path) = clock.get_or_init(renderer_clock) {
			let stat = std::fs::read_to_string(path).unwrap_or_default();
			payload["rendererNs"] =
				stat.split_whitespace().next().and_then(|v| v.parse::<u64>().ok()).into();
		}
		payload["windowPeak"] = WINDOW.swap(0, Relaxed).into();
		payload["charged"] = CHARGED.load(Relaxed).into();
		payload["streamPeak"] = STREAM.swap(0, Relaxed).into();
		payload["flightPeak"] = IN_FLIGHT.swap(0, Relaxed).into();
		payload["batches"] = ACK_BATCHES.load(Relaxed).into();
		println!(
			"QA_TERMINAL {} {} {} {} {}",
			WAKEUPS.load(Relaxed),
			PEAK.swap(0, Relaxed),
			BYTES.load(Relaxed),
			EVENTS.load(Relaxed),
			payload
		);
	});
	Ok(())
}
