//! A `gh` or `glab` that answers from a script, and a project with real remotes.

use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;
use std::sync::Arc;

use factorai_lib::db::Db;
use factorai_lib::models::{IssueScope, LinkedIssue, SettingKey, TrackerChoice, TrackerState};
use factorai_lib::services::forge_issues::{self, Repository};
use factorai_lib::services::issues::{self, AgentLink, SessionNow};
use factorai_lib::services::settings;
use factorai_lib::services::trackers::{self, Hosts, Source};
use serde_json::{json, Value};
use tempfile::TempDir;

pub struct World {
	pub tmp: TempDir,
	pub db: Db,
	repository: Repository,
}

impl World {
	/// One whose refreshes, searches and links are about this repository.
	pub fn new(repository: Repository) -> Self {
		let tmp = TempDir::new().expect("tempdir");
		let db = Db::open(&tmp.path().join("data")).expect("db");
		let cli = tmp.path().join("cli");
		// Each `api` prints the next answer and exits as it says.
		let script = format!(
			"#!/bin/sh\ncd '{}'\ncase \"$1\" in\n\
			 auth) cat auth.json ;;\n\
			 api) printf '%s\\n' \"$*\" >> asked; n=$(wc -l < asked | tr -d ' ')\n\
			 cat \"answer.$n\"; cat \"stderr.$n\" >&2; exit \"$(cat \"code.$n\")\" ;;\n\
			 esac\n",
			tmp.path().display()
		);
		std::fs::write(&cli, script).expect("script");
		std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).expect("chmod");
		let world = Self { tmp, db, repository };
		for key in [SettingKey::GhBinaryPath, SettingKey::GlabBinaryPath] {
			world.set(key, Some(&cli.to_string_lossy()));
		}
		world
	}

	pub fn set(&self, key: SettingKey, value: Option<&str>) {
		self.db.with(|conn| settings::set(conn, key, value)).expect("set");
	}

	/// What the nth `api` answers, from 1.
	pub fn answers(&self, n: usize, code: i32, stdout: &str, stderr: &str) {
		let write = |name: &str, text: &str| {
			std::fs::write(self.tmp.path().join(format!("{name}.{n}")), text).expect("write");
		};
		write("answer", stdout);
		write("stderr", stderr);
		write("code", &code.to_string());
	}

	pub fn data(&self, n: usize, data: &Value) {
		self.answers(n, 0, &json!({ "data": data }).to_string(), "");
	}

	pub fn asked(&self) -> Vec<String> {
		let asked = std::fs::read_to_string(self.tmp.path().join("asked")).unwrap_or_default();
		asked.lines().map(str::to_owned).collect()
	}

	/// A folder with these remotes, indexed as project `p`.
	pub fn project(&self, remotes: &[(&str, &str)]) -> PathBuf {
		let folder = self.tmp.path().join("checkout");
		let repo = git2::Repository::init(&folder).expect("init");
		for (name, url) in remotes {
			repo.remote(name, url).expect("remote");
		}
		self.db
			.with(|conn| {
				conn.execute(
					"INSERT INTO projects (id, real_path, display_name, opened_at)
					 VALUES ('p', ?1, 'p', 0)",
					[folder.to_string_lossy()],
				)?;
				Ok(())
			})
			.expect("project");
		folder
	}

	pub fn source(&self, hosts: Hosts) -> Source {
		trackers::source(&self.db, "p", hosts).expect("source")
	}

	pub fn choose(&self, choice: Option<TrackerChoice>) {
		self.db.with(|conn| trackers::set_choice(conn, "p", choice)).expect("choose");
	}

	pub fn linked(&self, scope: &IssueScope) -> Vec<LinkedIssue> {
		self.db.read(|conn| issues::linked(conn, self.repository.tracker, scope)).expect("linked")
	}

	pub fn keys(&self, id: &str) -> Vec<String> {
		let linked = self.linked(&IssueScope::Session(id.into()));
		linked.into_iter().map(|l| l.issue.key).collect()
	}

	pub fn refresh(&self, id: &str, by_hand: bool, now: i64) -> (TrackerState, Option<String>) {
		let scope = IssueScope::Session(id.into());
		let answer = forge_issues::refresh(&self.db, &self.repository, &scope, by_hand, now);
		let answer = answer.expect("refresh");
		(answer.state, answer.message)
	}

	pub fn search(&self, text: &str) -> (TrackerState, Option<String>, Vec<String>) {
		let answer = forge_issues::search(&self.db, &self.repository, text, 100).expect("search");
		(answer.state, answer.message, answer.issues.into_iter().map(|i| i.key).collect())
	}

	pub fn agent_links(&self, named: &str) -> AgentLink {
		let session: SessionNow = Arc::new(|| Some("s1".into()));
		forge_issues::link_for_agent(&self.db, &self.repository, named, &session, 100)
			.expect("link")
	}
}
