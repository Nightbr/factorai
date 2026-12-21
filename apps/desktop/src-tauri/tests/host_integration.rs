//! Exercise the real distribution binary with neither a display nor Tauri (ADR-0086).
#![cfg(all(target_os = "linux", not(feature = "desktop")))]

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

struct Host {
	child: Child,
	reader: Receiver<Value>,
	id: usize,
	events: Vec<Value>,
}

impl Host {
	fn start(home: &std::path::Path) -> Self {
		let mut child = Command::new(env!("CARGO_BIN_EXE_factorai"))
			.env_clear()
			.env("HOME", home)
			.env("SHELL", "/bin/sh")
			.env("PATH", "/usr/bin:/bin")
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.spawn()
			.expect("server");
		let stdout = child.stdout.take().expect("stdout");
		let (tx, reader) = channel();
		std::thread::spawn(move || {
			for line in BufReader::new(stdout).lines() {
				let frame = serde_json::from_str(&line.expect("line")).expect("JSON frame");
				if tx.send(frame).is_err() {
					break;
				}
			}
		});
		let host = Self { child, reader, id: 0, events: vec![] };
		assert_eq!(
			host.next(),
			json!({"type":"hello","version":env!("CARGO_PKG_VERSION"),"protocol":1})
		);
		host
	}

	fn next(&self) -> Value {
		self.reader.recv_timeout(Duration::from_secs(10)).expect("timely frame")
	}

	fn send(&mut self, command: &str, args: Value) -> Value {
		self.id += 1;
		writeln!(
			self.child.stdin.as_mut().expect("stdin"),
			"{}",
			json!({"id":self.id,"command":command,"args":args})
		)
		.expect("send command");
		loop {
			let frame = self.next();
			if frame["type"] == "event" {
				self.events.push(frame);
			} else {
				assert_eq!(frame["id"], self.id);
				return frame["result"].clone();
			}
		}
	}

	fn call(&mut self, command: &str, args: Value) -> Value {
		let result = self.send(command, args);
		result.get("Ok").unwrap_or_else(|| panic!("{command}: {result}")).clone()
	}

	fn event(&mut self, name: &str) -> Value {
		loop {
			if let Some(i) = self.events.iter().position(|e| e["name"] == name) {
				return self.events.remove(i)["payload"].take();
			}
			self.events.push(self.next());
		}
	}

	fn quit(&mut self) {
		drop(self.child.stdin.take());
		for _ in 0..100 {
			if let Some(status) = self.child.try_wait().expect("status") {
				assert!(status.success());
				return;
			}
			std::thread::sleep(Duration::from_millis(50));
		}
		panic!("server did not stop on EOF");
	}
}

impl Drop for Host {
	fn drop(&mut self) {
		let _ = self.child.kill();
		let _ = self.child.wait();
	}
}

#[test]
fn projects_git_watch_and_edits_stay_in_the_host_database() {
	let home = tempfile::tempdir().expect("home");
	let repo = home.path().join("repo with spaces");
	git2::Repository::init(&repo).expect("repo");
	let file = repo.join("notes.txt");
	std::fs::write(&file, "first").expect("write fixture");
	let mut host = Host::start(home.path());
	assert_eq!(host.call("host_home", Value::Null), json!(home.path()));
	let project = host.call("add_project", json!({"path":repo}));
	assert_eq!(project["realPath"], json!(repo));
	host.call("git_status", json!({"projectPath":repo}));
	host.call("watch_file", json!({"path":file}));
	host.call("write_file", json!({"path":file,"contents":"hello\nworld"}));
	assert_eq!(host.event("file:changed")["path"], json!(file));
	assert_eq!(host.call("read_file", json!({"path":file,"maxBytes":5}))["contents"], "hello");
	assert_eq!(host.send("no_such_command", Value::Null)["Err"]["kind"], "InvalidInput");
	host.quit();
	let mut reopened = Host::start(home.path());
	assert_eq!(reopened.call("list_projects", Value::Null)[0]["id"], project["id"]);
	reopened.quit();
}

#[test]
fn shell_streams_bytes_and_quit_reaps_the_child() {
	let home = tempfile::tempdir().expect("home");
	let mut host = Host::start(home.path());
	let id = host.call(
		"shell_spawn",
		json!({"opts":{
			"clientKey":"shell:1","projectId":"project","cwd":home.path(),"cols":80,"rows":24
		}}),
	);
	host.call("terminal_resize", json!({"id":id,"cols":100,"rows":40}));
	host.call("terminal_write", json!({"id":id,"data":"echo $$ > pid; printf 'host%s' alive\r"}));
	let mut bytes = vec![];
	for _ in 0..30 {
		let data = host.event("terminal:data");
		assert_eq!(data["id"], id);
		bytes.extend(STANDARD.decode(data["bytesB64"].as_str().expect("bytes")).expect("base64"));
		if String::from_utf8_lossy(&bytes).contains("hostalive") {
			break;
		}
	}
	assert!(String::from_utf8_lossy(&bytes).contains("hostalive"));
	let pid = std::fs::read_to_string(home.path().join("pid")).expect("pid");
	host.quit();
	assert!(!std::path::Path::new("/proc").join(pid.trim()).exists());
}

#[test]
fn media_reads_require_a_published_handle_and_enforce_the_range_limit() {
	let home = tempfile::tempdir().expect("home");
	let clip = home.path().join("clip.mp4");
	std::fs::write(&clip, b"\0\0\0\x10ftypisom1234").expect("write fixture");
	let mut host = Host::start(home.path());
	let body = |id: &Value, size: usize| json!({"id": id, "size": size, "offset": 4});
	assert_eq!(host.send("media_read", body(&json!(clip), 4))["Err"]["kind"], "NotFound");
	let probe = host.call("probe_media", json!({"path":clip}));
	let id = &probe["url"];
	assert_eq!(host.send("media_read", body(id, 65537))["Err"]["kind"], "InvalidInput");
	assert_eq!(host.call("media_read", body(id, 4)), STANDARD.encode(b"ftyp"));
	host.quit();
}

#[test]
fn a_blocked_paste_does_not_prevent_quitting_the_host() {
	let home = tempfile::tempdir().expect("home");
	let mut host = Host::start(home.path());
	let id = host.call(
		"shell_spawn",
		json!({"opts":{
			"clientKey":"shell:2","projectId":"project","cwd":home.path(),"cols":80,"rows":24
		}}),
	);
	host.call(
		"terminal_write",
		json!({"id":id,"data":"stty raw -echo; echo $$ > pid; exec sleep 15\r"}),
	);
	let path = home.path().join("pid");
	for _ in 0..100 {
		if path.exists() {
			break;
		}
		std::thread::sleep(Duration::from_millis(20));
	}
	let pid = std::fs::read_to_string(path).expect("shell ready");
	let paste =
		json!({"id":100,"command":"terminal_write","args":{"id":id,"data":"a".repeat(512*1024)}});
	writeln!(host.child.stdin.as_mut().expect("stdin"), "{paste}").expect("paste");
	// The large write is still pending when this request overtakes it.
	assert_eq!(host.call("quit_counts", Value::Null)["liveCount"], 1);
	host.quit();
	assert!(!std::path::Path::new("/proc").join(pid.trim()).exists());
}

#[test]
fn quitting_reaps_a_background_process_that_ignores_hangup() {
	let home = tempfile::tempdir().expect("home");
	let mut host = Host::start(home.path());
	let id = host.call(
		"shell_spawn",
		json!({"opts":{
			"clientKey":"shell:3","projectId":"project","cwd":home.path(),"cols":80,"rows":24
		}}),
	);
	host.call(
		"terminal_write",
		json!({"id":id,"data":"trap '' HUP TERM; sleep 12 & echo $$ $! > pids; wait\r"}),
	);
	let path = home.path().join("pids");
	for _ in 0..100 {
		if path.exists() {
			break;
		}
		std::thread::sleep(Duration::from_millis(20));
	}
	let pids = std::fs::read_to_string(path).expect("shell ready");
	assert_eq!(pids.split_whitespace().count(), 2);
	host.quit();
	for pid in pids.split_whitespace() {
		assert!(!std::path::Path::new("/proc").join(pid).exists(), "left pid {pid} behind");
	}
}
