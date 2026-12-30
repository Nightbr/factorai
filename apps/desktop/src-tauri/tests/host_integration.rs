//! Exercise the real distribution binary with neither a display nor Tauri (ADR-0098).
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

	fn shell(&mut self, cwd: &std::path::Path) -> String {
		let id = uuid::Uuid::new_v4().to_string();
		let spawned = self.call(
			"shell_spawn",
			json!({"opts":{
				"terminalId":id,"clientKey":format!("shell:{id}"),"projectId":"project",
				"cwd":cwd,"cols":80,"rows":24
			}}),
		);
		assert_eq!(spawned, id);
		id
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
	let renamed = host.call("rename_path", json!({"path":file,"newName":"renamed.txt"}));
	assert_eq!(renamed, json!(repo.join("renamed.txt")));
	assert!(!file.exists());
	let made = host.call("create_path", json!({"parent":repo,"name":"docs","isDir":true}));
	assert_eq!(made, json!(repo.join("docs")));
	assert!(repo.join("docs").is_dir());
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
	let id = host.shell(home.path());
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
fn shell_replays_only_unacknowledged_output_and_exits_after_the_new_receipt() {
	let home = tempfile::tempdir().expect("home");
	let mut host = Host::start(home.path());
	let id = host.shell(home.path());
	host.call("terminal_output_focus", json!({"id":id}));
	// Split the marker so the echoed command cannot match it. The read
	// keeps the last byte separate from the already consumed prefix.
	host.call(
		"terminal_write",
		json!({"id":id,"data":"stty -echo; printf 'host%s' ready; read token; printf x; exit 0\r"}),
	);
	let mut prefix = vec![];
	while !prefix.ends_with(b"hostready") {
		let data = host.event("terminal:data");
		assert_eq!(data["id"], id);
		assert_eq!(data["epoch"], id);
		prefix.extend(STANDARD.decode(data["bytesB64"].as_str().expect("bytes")).expect("base64"));
		assert_eq!(data["through"], prefix.len());
	}
	host.call("terminal_output_ack", json!({"acks":[{"id":id,"epoch":id,"through":prefix.len()}]}));
	host.call("terminal_write", json!({"id":id,"data":"go\r"}));
	let through = prefix.len() + 1;
	let mut last = host.event("terminal:data");
	assert_eq!(
		last,
		json!({"id":id,"epoch":id,"through":through,"bytesB64":STANDARD.encode(b"x")})
	);

	let epoch = uuid::Uuid::new_v4().to_string();
	host.call("terminal_output_resume", json!({"ids":[id],"epoch":epoch}));
	last["epoch"] = json!(epoch);
	assert_eq!(host.event("terminal:data"), last);
	assert!(!host.events.iter().any(|e| e["name"] == "terminal:exit"));
	host.call("terminal_output_ack", json!({"acks":[{"id":id,"epoch":epoch,"through":through}]}));
	assert_eq!(host.event("terminal:exit"), json!({"id":id,"code":0,"killed":false}));
	host.quit();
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

/// The line a shell writes to `path`, once all of it is there. A redirect creates
/// the file before the command writes to it, so one that exists can be empty.
fn line_in(path: &std::path::Path) -> String {
	for _ in 0..100 {
		if let Some(line) = std::fs::read_to_string(path).ok().filter(|text| text.ends_with('\n')) {
			return line;
		}
		std::thread::sleep(Duration::from_millis(20));
	}
	panic!("the shell wrote no line to {}", path.display());
}

#[test]
fn a_blocked_paste_does_not_prevent_quitting_the_host() {
	let home = tempfile::tempdir().expect("home");
	let mut host = Host::start(home.path());
	let id = host.shell(home.path());
	host.call(
		"terminal_write",
		json!({"id":id,"data":"stty raw -echo; echo $$ > pid; exec sleep 15\r"}),
	);
	let pid = line_in(&home.path().join("pid"));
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
	let id = host.shell(home.path());
	host.call(
		"terminal_write",
		json!({"id":id,"data":"trap '' HUP TERM; sleep 12 & echo $$ $! > pids; wait\r"}),
	);
	let pids = line_in(&home.path().join("pids"));
	assert_eq!(pids.split_whitespace().count(), 2);
	host.quit();
	for pid in pids.split_whitespace() {
		assert!(!std::path::Path::new("/proc").join(pid).exists(), "left pid {pid} behind");
	}
}

#[test]
fn unread_replies_are_read_and_acknowledged_on_the_host() {
	let home = tempfile::tempdir().expect("home");
	let repo = home.path().join("repo");
	std::fs::create_dir(&repo).expect("repo");
	let project =
		home.path().join(".claude/projects").join(factorai_lib::agents::claude::encode_path(&repo));
	std::fs::create_dir_all(&project).expect("transcripts");
	let id = uuid::Uuid::new_v4().to_string();
	let reply = json!({
		"type":"assistant", "uuid":"a1", "timestamp":"2099-01-01T10:00:00Z", "cwd":repo,
		"message":{"role":"assistant","content":"host reply"}
	});
	std::fs::write(project.join(format!("{id}.jsonl")), format!("{reply}\n")).expect("reply");
	let mut host = Host::start(home.path());
	let added = host.call("add_project", json!({"path":repo}));
	let mut activity = Value::Null;
	for _ in 0..100 {
		activity =
			host.call("list_unread_sessions", Value::Null).get(0).cloned().unwrap_or_default();
		if !activity.is_null() {
			break;
		}
		std::thread::sleep(Duration::from_millis(20));
	}
	assert_eq!(activity["sessionId"], id);
	assert_eq!(activity["projectId"], added["id"]);
	let args = json!({"activity":activity});
	assert_eq!(host.call("get_unread_reply", args.clone()), "host reply");
	assert_eq!(host.call("mark_session_viewed", args), true);
	assert_eq!(host.call("list_unread_sessions", Value::Null), json!([]));
	host.quit();
}

#[test]
fn forge_queries_use_the_host_checkout_and_cli_settings() {
	let home = tempfile::tempdir().expect("home");
	let mut host = Host::start(home.path());
	for cli in ["gh", "glab"] {
		let missing = home.path().join(cli);
		host.call("set_setting", json!({"key": format!("{cli}BinaryPath"), "value":missing}));
		let validation = host.call(&format!("validate_{cli}_binary"), json!({"path":missing}));
		assert_eq!(validation["installed"], false);
		let check = host.call(&format!("check_{cli}_cli"), Value::Null);
		assert_eq!(check["state"], "notInstalled");
	}
	let result = host.call("forge_pull_requests", json!({"checkoutPath":home.path()}));
	assert_eq!(result["status"], "noRepository");
	host.quit();
}

#[test]
fn linear_and_issue_commands_work_offline_in_the_host() {
	let home = tempfile::tempdir().expect("home");
	let repo = home.path().join("repo");
	std::fs::create_dir(&repo).expect("repo");
	let mut host = Host::start(home.path());
	let project = host.call("add_project", json!({"path":repo}));
	assert_eq!(host.call("default_tracker", Value::Null), "none");
	for tracker in [Value::Null, json!("linear")] {
		host.call("set_project_tracker", json!({"projectId":project["id"], "tracker":tracker}));
		assert_eq!(host.call("list_projects", Value::Null)[0]["tracker"], tracker);
	}

	// An embedded newline fails header validation before any request or keychain access.
	let status = host.call("linear_connect", json!({"key":"dummy-secret\ninvalid"}));
	assert_eq!(status["state"], "keyRejected");
	assert!(!status.to_string().contains("dummy-secret"));
	assert_eq!(host.call("linear_status", Value::Null)["state"], "notConnected");
	let search = host.call("search_issues", json!({"projectId":project["id"], "text":"BIL-1"}));
	assert_eq!(search["state"], "notConnected");
	let scope = json!({"kind":"session","id":"s1"});
	let refresh = host
		.call("refresh_issues", json!({"projectId":project["id"], "scope":scope, "byHand":true}));
	assert_eq!(refresh["state"], "notConnected");
	assert_eq!(host.call("linked_issues", json!({"tracker":"linear", "scope":scope})), json!([]));
	assert_eq!(host.call("linear_disconnect", Value::Null)["state"], "notConnected");
	host.quit();
}

#[test]
fn forge_issues_follow_the_host_remote_and_keep_links_per_tracker() {
	let home = tempfile::tempdir().expect("home");
	let path = home.path().join("repo");
	let repo = git2::Repository::init(&path).expect("repo");
	let mut host = Host::start(home.path());
	let project = host.call("add_project", json!({"path":path}));
	let id = &project["id"];
	let scope = json!({"kind":"session","id":"s1"});
	host.call("set_setting", json!({"key":"issuesDefaultTracker","value":"remote"}));
	assert_eq!(host.call("project_tracker", json!({"projectId":id}))["tracker"], Value::Null);
	for (tracker, cli) in [("github", "gh"), ("gitlab", "glab")] {
		let domain = format!("{tracker}.com");
		repo.remote("origin", &format!("https://{domain}/acme/test.git")).expect("origin");
		assert_eq!(
			host.call("project_tracker", json!({"projectId":id})),
			json!({"tracker":tracker,"repository":"acme/test"})
		);
		// Missing overrides keep both the search and refresh offline (F34).
		host.call(
			"set_setting",
			json!({"key":format!("{cli}BinaryPath"),"value":home.path().join(cli)}),
		);
		let search = host.call("search_issues", json!({"projectId":id,"text":"#1"}));
		assert_eq!(search["state"], "cliMissing");
		let refresh =
			host.call("refresh_issues", json!({"projectId":id,"scope":scope,"byHand":true}));
		assert_eq!(refresh["state"], "cliMissing");

		let args = json!({"tracker":tracker,"scope":scope});
		assert_eq!(host.call("linked_issues", args.clone()), json!([]));
		let issue = json!({
			"tracker":tracker, "workspaceId":domain, "id":"i", "key":"acme/test#1", "title":"Test",
			"url":format!("https://{domain}/acme/test/issues/1"),
			"stateName":"Open", "stateKind":"started", "labels":["bug"], "assignedToMe":false,
			"excerpt":"", "fetchedAt":1, "missing":false
		});
		host.call("link_issue", json!({"sessionId":"s1","issue":issue}));
		let links = host.call("linked_issues", args);
		assert_eq!(links[0]["issue"]["tracker"], tracker);
		assert_eq!(links[0]["issue"]["labels"], json!(["bug"]));
		repo.remote_delete("origin").expect("remove origin");
	}
	for tracker in ["github", "gitlab"] {
		let args = json!({"tracker":tracker,"scope":scope});
		assert_eq!(host.call("linked_issues", args.clone())[0]["issue"]["tracker"], tracker);
		host.call(
			"unlink_issue",
			json!({"sessionId":"s1","tracker":tracker,"workspaceId":format!("{tracker}.com"),"issueId":"i"}),
		);
		assert_eq!(host.call("linked_issues", args), json!([]));
	}
	host.quit();
}
