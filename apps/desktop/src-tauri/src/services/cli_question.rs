//! One question to an agent's own CLI, over its input and output.
//!
//! Claude Code answers on the control channel of its stream-json mode, Codex
//! over `app-server`. Neither needs a prompt. `services::skills` (ADR-0107) and
//! `services::usage` (ADR-0112) each start one short-lived process per question
//! and share what is here: how it starts, how long it may take, and how it ends.
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// Both answer in under two seconds here. A cold start on a loaded machine is
/// what the rest is for.
pub const TIMEOUT: Duration = Duration::from_secs(15);
/// How often a wait asks whether anybody still wants the answer.
const POLL: Duration = Duration::from_millis(20);
/// What a CLI gets to leave by itself once its input closes.
const GRACE: Duration = Duration::from_secs(1);

/// Hooks and MCP servers stay off, and no transcript is saved: a question must
/// not run what a session start runs, nor leave a session behind.
pub const CLAUDE_ARGS: &[&str] = &[
	"-p",
	"--input-format",
	"stream-json",
	"--output-format",
	"stream-json",
	"--verbose",
	"--no-session-persistence",
	"--strict-mcp-config",
	"--settings",
	r#"{"disableAllHooks":true}"#,
];
pub const CODEX_ARGS: &[&str] = &["app-server"];

pub fn claude_request(id: &str, request: Value) -> Value {
	json!({ "type": "control_request", "request_id": id, "request": request })
}

/// What `app-server` wants to hear before any question. Only the first of the
/// two gets an answer, under `id`.
pub fn codex_greeting(id: &str) -> [Value; 2] {
	[
		json!({ "id": id, "method": "initialize", "params": { "clientInfo": {
			"name": "factorai", "title": "factorai", "version": env!("CARGO_PKG_VERSION"),
		} } }),
		json!({ "method": "initialized" }),
	]
}

/// The questions asked for no terminal, so that quitting ends them too
/// (ADR-0005, ADR-0112). One asked for a live session ends with its session.
#[derive(Default)]
pub struct Questions {
	ending: AtomicBool,
	running: AtomicUsize,
}

/// One of them, for as long as its process can run.
pub struct Question<'a>(&'a Questions);

impl Questions {
	/// `None` once the app is ending.
	pub fn begin(&self) -> Option<Question<'_>> {
		// Counted before the look, so that `end` waits for this one or this one
		// sees that it must not start.
		self.running.fetch_add(1, Ordering::SeqCst);
		let question = Question(self);
		(!question.gone()).then_some(question)
	}

	/// Tell every question to stop, start no other, and wait until `deadline`
	/// for their processes to be gone.
	pub fn end(&self, deadline: Instant) {
		self.ending.store(true, Ordering::SeqCst);
		while self.running.load(Ordering::SeqCst) > 0 && Instant::now() < deadline {
			std::thread::sleep(POLL);
		}
	}
}

impl Question<'_> {
	pub fn gone(&self) -> bool {
		self.0.ending.load(Ordering::SeqCst)
	}
}

impl Drop for Question<'_> {
	fn drop(&mut self) {
		self.0.running.fetch_sub(1, Ordering::SeqCst);
	}
}

/// Why a CLI gave no answer at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Silence {
	DidNotStart,
	/// It ended first.
	Left,
	/// Nobody wants the answer any more.
	Gone,
	TimedOut,
}

/// Start `cmd`, send it `requests`, and hand each message it prints to `read`
/// until that returns the answer. Stops early when `gone` says nobody wants it.
/// The process has ended when this returns (ADR-0005).
pub fn ask<T>(
	mut cmd: Command,
	requests: &[Value],
	mut read: impl FnMut(&Value) -> Option<T>,
	timeout: Duration,
	gone: &impl Fn() -> bool,
) -> Result<T, Silence> {
	cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
	let mut child = cmd.spawn().map_err(|_| Silence::DidNotStart)?;
	let answer = listen(&mut child, requests, &mut read, timeout, gone);
	finish(child, gone);
	answer
}

fn listen<T>(
	child: &mut Child,
	requests: &[Value],
	read: &mut impl FnMut(&Value) -> Option<T>,
	timeout: Duration,
	gone: &impl Fn() -> bool,
) -> Result<T, Silence> {
	let deadline = Instant::now() + timeout;
	let (tx, lines) = mpsc::channel();
	let stdout = child.stdout.take().ok_or(Silence::Left)?;
	std::thread::spawn(move || {
		for line in BufReader::new(stdout).lines().map_while(Result::ok) {
			if tx.send(line).is_err() {
				break;
			}
		}
	});
	// Kept open until the answer is in: both CLIs leave when it closes.
	let stdin = child.stdin.as_mut().ok_or(Silence::Left)?;
	for request in requests {
		writeln!(stdin, "{request}").map_err(|_| Silence::Left)?;
	}
	stdin.flush().map_err(|_| Silence::Left)?;
	loop {
		match lines.recv_timeout(POLL) {
			Ok(line) => {
				let Ok(message) = serde_json::from_str(&line) else { continue };
				if let Some(answer) = read(&message) {
					return Ok(answer);
				}
			}
			Err(RecvTimeoutError::Disconnected) => return Err(Silence::Left),
			Err(RecvTimeoutError::Timeout) => {}
		}
		if gone() {
			return Err(Silence::Gone);
		}
		if Instant::now() >= deadline {
			return Err(Silence::TimedOut);
		}
	}
}

/// Close the input, which both CLIs take as the end, and make sure of it. One
/// that nobody waits for any more goes at once: the app does not wait long for
/// its children when it quits.
fn finish(mut child: Child, gone: &impl Fn() -> bool) {
	drop(child.stdin.take());
	let deadline = Instant::now() + GRACE;
	while !gone() && Instant::now() < deadline {
		if !matches!(child.try_wait(), Ok(None)) {
			return;
		}
		std::thread::sleep(POLL);
	}
	let _ = child.kill();
	let _ = child.wait();
}

#[cfg(all(test, unix))]
mod tests {
	use super::*;

	/// Ask a shell script. Its first line is its own process id.
	fn run(script: &str, timeout: Duration, gone: bool) -> (Result<Value, Silence>, i32) {
		let mut cmd = Command::new("/bin/sh");
		cmd.args(["-c", &format!("echo $$; {script}")]);
		let mut pid = 0;
		let read = |m: &Value| match m.as_i64() {
			Some(id) => {
				pid = id as i32;
				None
			}
			None => Some(m.clone()),
		};
		let answer = ask(cmd, &[json!({ "id": 1 })], read, timeout, &|| gone);
		(answer, pid)
	}

	fn alive(pid: i32) -> bool {
		assert!(pid > 0, "the script said who it is");
		// SAFETY: signal 0 only asks whether the process is there.
		unsafe { libc::kill(pid, 0) == 0 }
	}

	#[test]
	fn the_process_answers_once_and_leaves() {
		let (answer, pid) =
			run(r#"read -r _; echo noise; echo '{"id":"skills"}'; cat"#, TIMEOUT, false);
		assert_eq!(answer, Ok(json!({ "id": "skills" })));
		assert!(!alive(pid));
	}

	#[test]
	fn a_process_that_never_answers_is_killed() {
		// Ignores the end of its input, like a CLI stuck on something else.
		let silent = "exec sleep 30";
		let (answer, pid) = run(silent, Duration::from_millis(400), false);
		assert_eq!(answer, Err(Silence::TimedOut));
		assert!(!alive(pid));
		// The app waits half a second for its children when it quits (ADR-0005).
		let started = Instant::now();
		let (answer, _) = run(silent, TIMEOUT, true);
		assert!(started.elapsed() < Duration::from_millis(400), "{:?}", started.elapsed());
		assert_eq!(answer, Err(Silence::Gone));
	}

	#[test]
	fn a_process_that_ends_or_never_starts_says_so() {
		assert_eq!(run("exit 0", TIMEOUT, false).0, Err(Silence::Left));
		let nothing = Command::new("/nonexistent/factorai-test");
		let answer = ask(nothing, &[], |m| Some(m.clone()), TIMEOUT, &|| false);
		assert_eq!(answer, Err(Silence::DidNotStart));
	}
}
