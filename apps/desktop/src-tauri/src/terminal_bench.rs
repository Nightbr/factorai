//! Local counters for specs/10-performance.md P9. Only built by the QA runner.
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

use tauri::Listener;

static WAKEUPS: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
static BYTES: AtomicUsize = AtomicUsize::new(0);
static EVENTS: AtomicUsize = AtomicUsize::new(0);

pub fn wakeup() {
	WAKEUPS.fetch_add(1, Relaxed);
}

pub fn buffered(len: usize) {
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
		println!(
			"QA_TERMINAL {} {} {} {} {}",
			WAKEUPS.load(Relaxed),
			PEAK.swap(0, Relaxed),
			BYTES.load(Relaxed),
			EVENTS.load(Relaxed),
			event.payload()
		);
	});
	Ok(())
}
