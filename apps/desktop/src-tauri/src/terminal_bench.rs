//! Local counters for specs/10-performance.md P9. Only built by the QA runner.
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

use tauri::Listener;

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

pub fn delivered(len: usize) {
	BYTES.fetch_add(len, Relaxed);
	EVENTS.fetch_add(1, Relaxed);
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
	app.listen("qa:terminal-sample", |event| {
		let Ok(mut payload) = serde_json::from_str::<serde_json::Value>(event.payload()) else {
			return;
		};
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
