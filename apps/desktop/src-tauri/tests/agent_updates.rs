//! An agent's update check, from the binary on disk to the feed's answer (F30,
//! ADR-0128). The feeds are a server on loopback.

#![cfg(unix)]

use std::io::{BufRead as _, BufReader, Write as _};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};

use factorai_lib::agents;
use factorai_lib::services::agent_cli::check_agent_cli;
use factorai_lib::services::agent_updates::{
	inspect, AgentUpdateCheck, Feeds, Owner, Places, UpdateState,
};
use tempfile::TempDir;

/// Gives every request the same answer. Returns what each one sent, line by line.
fn feeds(status: u16, body: &'static str) -> (Feeds, Receiver<Vec<String>>) {
	let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
	let port = listener.local_addr().expect("addr").port();
	let (seen, requests) = channel();
	std::thread::spawn(move || {
		for stream in listener.incoming() {
			let mut stream = stream.expect("accept");
			let reader = BufReader::new(stream.try_clone().expect("clone"));
			let lines =
				reader.lines().map(|line| line.expect("line")).take_while(|line| !line.is_empty());
			let _ = seen.send(lines.collect());
			write!(
				stream,
				"HTTP/1.1 {status} Stub\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
				body.len()
			)
			.expect("answer");
		}
	});
	(Feeds::on(&format!("http://127.0.0.1:{port}")), requests)
}

/// Nobody listens here: the port was free a moment ago.
fn offline() -> Feeds {
	let port = TcpListener::bind("127.0.0.1:0").expect("bind").local_addr().expect("addr").port();
	Feeds::on(&format!("http://127.0.0.1:{port}"))
}

struct Machine {
	tmp: TempDir,
	bin: PathBuf,
}

/// `link` leads to a program at `program`, which prints `prints` for its version.
fn machine(link: &str, program: &str, prints: &str) -> Machine {
	let tmp = TempDir::new().expect("tempdir");
	let (bin, program) = (tmp.path().join(link), tmp.path().join(program));
	for path in [&bin, &program] {
		std::fs::create_dir_all(path.parent().expect("parent")).expect("folder");
	}
	write_program(&program, prints);
	std::os::unix::fs::symlink(&program, &bin).expect("link");
	Machine { tmp, bin }
}

fn write_program(path: &Path, prints: &str) {
	use std::os::unix::fs::PermissionsExt as _;
	std::fs::write(path, format!("#!/bin/sh\necho '{prints}'\n")).expect("write");
	std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).expect("mode");
}

fn native_claude(version: &str) -> Machine {
	machine("bin/claude", "share/claude/versions/2.1.0", &format!("{version} (Claude Code)"))
}

impl Machine {
	fn settings(&self, json: &str) -> &Self {
		std::fs::write(self.tmp.path().join("settings.json"), json).expect("settings");
		self
	}

	fn check(&self, agent: &str, feeds: &Feeds) -> AgentUpdateCheck {
		let agent = agents::descriptor(agent).expect("agent");
		let places = Places {
			config_dir: self.tmp.path().to_owned(),
			managed_settings: self.tmp.path().join("managed-settings.json"),
			home: self.tmp.path().to_owned(),
			root: self.tmp.path().to_owned(),
		};
		let status = check_agent_cli(agent, Some(&self.bin));
		let runtime = tokio::runtime::Runtime::new().expect("runtime");
		runtime.block_on(inspect(agent, status, &places).ask(feeds))
	}
}

#[test]
fn a_newer_release_is_found_on_the_channel_an_update_would_follow() {
	let (feeds, requests) = feeds(200, "2.3.0\n");
	let claude = native_claude("2.1.0");
	let found = claude.settings(r#"{"autoUpdatesChannel":"stable"}"#).check("claude", &feeds);

	assert_eq!(found.state, UpdateState::Available);
	assert_eq!(found.latest.as_deref(), Some("2.3.0"));
	assert_eq!(found.status.version.as_deref(), Some("2.1.0"));
	assert_eq!(found.owner, Some(Owner::Native));
	assert_eq!(found.command.as_deref(), Some("claude update"));
	assert!(requests.recv().expect("request")[0].starts_with("GET /claude/stable "));
}

#[test]
fn a_request_says_nothing_about_this_machine() {
	let (feeds, requests) = feeds(200, r#"{"tag_name":"rust-v0.181.0"}"#);
	let codex = machine(
		"bin/codex",
		"codex/packages/standalone/releases/0.180.0-x/bin/codex",
		"codex-cli 0.180.0",
	);
	let found = codex.check("codex", &feeds);

	assert_eq!(found.latest.as_deref(), Some("0.181.0"));
	let mut request = requests.recv().expect("request");
	assert!(request.remove(0).starts_with("GET /codex/latest "));
	let mut names: Vec<_> = request
		.iter()
		.map(|line| line.split_once(':').expect("header").0.to_ascii_lowercase())
		.collect();
	names.sort();
	assert_eq!(names, ["accept", "host", "user-agent"]);
	assert!(request.iter().any(|line| line.eq_ignore_ascii_case("user-agent: factorai")));
}

#[test]
fn the_same_version_is_no_update_and_an_older_one_has_no_command() {
	let (feeds, _requests) = feeds(200, "2.3.0");
	let same = native_claude("2.3.0").check("claude", &feeds);
	assert_eq!((same.state, same.latest), (UpdateState::Current, None));
	assert_eq!(same.command.as_deref(), Some("claude update"));

	// A move from the latest channel to stable. The command would go back to 2.3.0.
	let newer = native_claude("2.4.0").check("claude", &feeds);
	assert_eq!((newer.state, newer.latest, newer.command), (UpdateState::Ahead, None, None));
}

/// Claude Code does not update past it, and does not start above it.
#[test]
fn a_version_the_organization_does_not_allow_is_not_announced() {
	let (feeds, _requests) = feeds(200, "2.3.0");
	let claude = native_claude("2.1.0");
	let policy = |version: &str| {
		let json = format!(r#"{{"requiredMaximumVersion":"{version}"}}"#);
		std::fs::write(claude.tmp.path().join("managed-settings.json"), json).expect("policy");
	};
	policy("2.2.0");
	let held = claude.check("claude", &feeds);
	assert_eq!((held.state, held.latest, held.command), (UpdateState::Held, None, None));
	// Nor is a command that may lead above it.
	assert_eq!(claude.check("claude", &offline()).command, None);

	policy("2.3.0");
	let allowed = claude.check("claude", &feeds);
	assert_eq!(allowed.state, UpdateState::Available);
	assert_eq!(allowed.command.as_deref(), Some("claude update"));
}

#[test]
fn no_answer_is_a_state_and_keeps_what_the_disk_says() {
	let (refusing, _requests) = feeds(403, "rate limit");
	let (elsewhere, _others) = feeds(200, "<html>Sign in to this network</html>");
	for feeds in [refusing, elsewhere, offline()] {
		let found = native_claude("2.1.0").check("claude", &feeds);
		assert_eq!((found.state, found.latest), (UpdateState::Unanswered, None));
		assert_eq!(found.command.as_deref(), Some("claude update"));
	}
}

#[test]
fn nothing_is_asked_when_updates_are_off_or_have_no_feed() {
	let (feeds, requests) = feeds(200, "9.9.9");
	let claude = native_claude("2.1.0");
	let off = claude.settings(r#"{"env":{"DISABLE_UPDATES":"1"}}"#).check("claude", &feeds);
	assert_eq!((off.state, off.command), (UpdateState::Off, None));

	let mise = machine("bin/codex", "mise/installs/codex/0.180.0/codex", "codex-cli 0.180.0");
	let found = mise.check("codex", &feeds);
	assert_eq!((found.state, found.owner), (UpdateState::Unchecked, Some(Owner::Mise)));
	assert_eq!(found.command.as_deref(), Some("mise upgrade codex"));

	// Nothing to compare with.
	let mute = native_claude("");
	assert_eq!(mute.check("claude", &feeds).state, UpdateState::Unchecked);

	let gone = Machine { bin: PathBuf::from("/nowhere/claude"), ..native_claude("2.1.0") };
	let found = gone.check("claude", &feeds);
	assert_eq!((found.state, found.owner), (UpdateState::Unchecked, None));

	assert!(requests.try_recv().is_err(), "a feed was asked");
}
