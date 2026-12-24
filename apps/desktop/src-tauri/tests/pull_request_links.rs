//! Which pull requests are linked to a session, and for how long (F33, ADR-0101):
//! what a scan of real transcripts writes, and what undoes it. What their forges
//! say of them is `linked_pull_requests.rs`.

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use factorai_lib::agents::claude::{transcript_dir, transcript_path};
use factorai_lib::commands::projects::add_project_in;
use factorai_lib::db::Db;
use factorai_lib::models::{PullRequestSource, SessionsChanged};
use factorai_lib::services::indexer::Indexer;
use factorai_lib::services::{profiles, pull_request_links as links};
use serde_json::{json, Value};
use tempfile::TempDir;

const SESSION: &str = "11111111-2222-3333-4444-555555555555";
const OTHER: &str = "22222222-2222-3333-4444-555555555555";

fn pr(number: u32) -> String {
	format!("https://github.com/octo/billing/pull/{number}")
}

/// A Claude store and a Codex one, with one project that both have worked in.
struct World {
	tmp: TempDir,
	db: Db,
	indexer: Indexer,
	changes: Arc<Mutex<Vec<SessionsChanged>>>,
	cwd: PathBuf,
	claude: PathBuf,
	codex: PathBuf,
}

fn world() -> World {
	let tmp = TempDir::new().expect("tempdir");
	let cwd = tmp.path().join("billing");
	std::fs::create_dir_all(&cwd).expect("mkdir");
	let cwd = cwd.canonicalize().expect("canonical");
	let claude = transcript_dir(&tmp.path().join(".claude"), &cwd);
	std::fs::create_dir_all(&claude).expect("mkdir store");
	let codex = tmp.path().join(".codex");
	std::fs::create_dir_all(&codex).expect("mkdir codex");
	let db = Db::open(&tmp.path().join("data")).expect("db");
	profiles::ensure_default(&db, &tmp.path().join(".claude")).expect("claude profile");
	profiles::ensure_default_for(&db, "codex", &codex).expect("codex profile");
	add_project_in(&db, cwd.to_str().expect("utf-8")).expect("project");
	let changes: Arc<Mutex<Vec<SessionsChanged>>> = Arc::default();
	let heard = changes.clone();
	let indexer = Indexer::with_callbacks(
		db.clone(),
		Arc::new(|_| {}),
		Arc::new(move |change| heard.lock().expect("lock").push(change)),
	);
	World { tmp, db, indexer, changes, cwd, claude, codex }
}

impl World {
	fn append(&self, path: &Path, lines: &[Value]) {
		self.append_in(&self.cwd, path, lines);
	}

	/// Claude Code writes the folder on each message, and a scan reads it from
	/// there: the name of a store's directory does not decode one way.
	fn append_in(&self, cwd: &Path, path: &Path, lines: &[Value]) {
		std::fs::create_dir_all(path.parent().expect("parent")).expect("mkdir");
		let file = std::fs::OpenOptions::new().create(true).append(true).open(path);
		let mut file = file.expect("open transcript");
		for line in lines {
			let mut line = line.clone();
			if line.get("message").is_some() {
				line["cwd"] = json!(cwd);
			}
			writeln!(file, "{line}").expect("write");
		}
	}

	fn claude(&self, session: &str) -> PathBuf {
		self.claude.join(format!("{session}.jsonl"))
	}

	fn rollout(&self) -> PathBuf {
		let folder = self.codex.join("sessions/2026/09/22");
		folder.join(format!("rollout-2026-09-22T16-11-31-{OTHER}.jsonl"))
	}

	/// Scan, and whether that announced a new link.
	fn scan(&self) -> bool {
		self.changes.lock().expect("lock").clear();
		self.indexer.full_scan().expect("scan");
		self.changes.lock().expect("lock").iter().any(|change| change.pull_requests)
	}

	/// What holds, as `number source at`.
	fn linked(&self, session: &str) -> Vec<String> {
		let rows = self.db.with(|conn| {
			let mut rows = conn.prepare(
				"SELECT url, source, linked_at FROM session_pull_requests
				 WHERE session_id = ?1 AND dismissed_at IS NULL ORDER BY url",
			)?;
			let row = |row: &rusqlite::Row<'_>| {
				let (url, source, at): (String, String, i64) =
					(row.get(0)?, row.get(1)?, row.get(2)?);
				Ok(format!("{} {source} {at}", url.rsplit('/').next().unwrap_or_default()))
			};
			let rows = rows.query_map([session], row)?.collect::<rusqlite::Result<_>>()?;
			Ok(rows)
		});
		rows.expect("links")
	}

	fn link(&self, session: &str, url: &str, source: PullRequestSource) -> bool {
		let reference = links::Reference::parse(url).expect("a pull request");
		self.db.with(|conn| links::link(conn, session, &reference, source, 50)).expect("link")
	}

	fn unlink(&self, session: &str, url: &str) {
		self.db.with(|conn| links::unlink(conn, session, url, 60)).expect("unlink");
	}
}

/// A line of a Claude transcript, `second` seconds into 1970.
fn said(second: u32, role: &str, content: &Value) -> Value {
	json!({
		"type": role, "uuid": format!("{role}{second}"),
		"timestamp": format!("1970-01-01T00:00:{second:02}Z"),
		"message": { "role": role, "content": content },
	})
}

fn runs(second: u32, id: &str, command: &str) -> Value {
	let input = json!({ "command": command });
	said(
		second,
		"assistant",
		&json!([{ "type": "tool_use", "id": id, "name": "Bash", "input": input }]),
	)
}

fn prints(second: u32, id: &str, output: &str) -> Value {
	said(second, "user", &json!([{ "type": "tool_result", "tool_use_id": id, "content": output }]))
}

/// A line of a Codex rollout.
fn rollout_line(kind: &str, payload: Value) -> Value {
	json!({ "timestamp": "1970-01-01T00:00:03Z", "type": kind, "payload": payload })
}

/// Codex's record of a finished command.
fn codex_ran(command: &str, output: &str) -> Value {
	let item = json!({ "type": "CommandExecution", "id": "c", "status": "completed",
		"command": ["/bin/zsh", "-lc", command], "aggregated_output": output, "exit_code": 0 });
	rollout_line("event_msg", json!({ "type": "item_completed", "item": item }))
}

#[test]
fn a_scan_links_what_a_claude_session_created_and_not_what_it_read() {
	let w = world();
	let path = w.claude(SESSION);
	w.append(
		&path,
		&[
			said(1, "user", &json!(format!("Continue the work of {}", pr(7)))),
			runs(2, "t1", "gh pr list --json url --jq '.[].url'"),
			prints(3, "t1", &pr(8)),
			runs(4, "t2", "git push && gh pr create --fill"),
			prints(5, "t2", &format!("Creating pull request\n\n{}\n", pr(42))),
			json!({ "type": "pr-link", "sessionId": SESSION, "prNumber": 9, "prUrl": pr(9),
				"prRepository": "octo/billing", "timestamp": "1970-01-01T00:00:06Z" }),
		],
	);
	assert!(w.scan());
	assert_eq!(w.linked(SESSION), ["42 transcript 5000", "9 transcript 6000"]);

	// The same one again is no news.
	w.append(
		&path,
		&[
			json!({ "type": "pr-link", "prUrl": pr(9) }),
			said(7, "assistant", &json!("Both are open.")),
		],
	);
	assert!(!w.scan());
	assert_eq!(w.linked(SESSION).len(), 2);
}

#[test]
fn an_answer_read_after_its_call_is_still_the_calls() {
	let w = world();
	let path = w.claude(SESSION);
	w.append(&path, &[runs(1, "t1", "gh pr create --fill"), runs(1, "t2", "gh pr list")]);
	assert!(!w.scan());
	// The rest of the file is what the next scan reads.
	w.append(&path, &[prints(9, "t2", &pr(7)), prints(9, "t1", &pr(42))]);
	assert!(w.scan());
	assert_eq!(w.linked(SESSION), ["42 transcript 9000"]);
}

#[test]
fn a_sub_agents_pull_request_is_its_sessions() {
	let w = world();
	w.append(&w.claude(SESSION), &[said(1, "user", &json!("Split the work"))]);
	assert!(!w.scan());
	let agent = w.claude.join(SESSION).join("subagents/agent-a1.jsonl");
	w.append(&agent, &[runs(2, "t1", "gh pr create --fill"), prints(3, "t1", &pr(42))]);
	assert!(w.scan(), "and it is announced");
	assert_eq!(w.linked(SESSION), ["42 transcript 3000"]);
	assert!(w.linked("agent-a1").is_empty());
}

#[test]
fn a_scan_links_what_a_codex_session_created() {
	let w = world();
	let mr = "https://gitlab.com/octo/billing/-/merge_requests/7";
	w.append(
		&w.rollout(),
		&[
			rollout_line("session_meta", json!({ "id": OTHER, "cwd": w.cwd })),
			rollout_line("event_msg", json!({ "type": "task_started" })),
			codex_ran("gh pr view 8 --json url --jq .url", &format!("{}\n", pr(8))),
			codex_ran("glab mr create --fill", &format!("!7 Retry (feat/retry)\n {mr}\n")),
		],
	);
	assert!(w.scan());
	assert_eq!(w.linked(OTHER), ["7 transcript 3000"]);
	let turns = "SELECT turn_count FROM sessions WHERE id = ?1";
	let turns: i64 =
		w.db.with(|conn| Ok(conn.query_row(turns, [OTHER], |row| row.get(0))?)).expect("turns");
	assert_eq!(turns, 2, "a command is not an event, which are counted (ADR-0083)");
}

/// A running Codex session is read with no file event to say so (F30 § "Discovery").
#[test]
fn a_running_codex_sessions_pull_request_is_announced() {
	let mut w = world();
	w.indexer = w.indexer.with_live_ids(Arc::new(|| [OTHER.to_owned()].into()));
	w.append(&w.rollout(), &[rollout_line("session_meta", json!({ "id": OTHER, "cwd": w.cwd }))]);
	assert!(!w.scan());
	w.append(&w.rollout(), &[codex_ran("gh pr create --fill", &format!("{}\n", pr(42)))]);
	w.indexer.scan_live_codex().expect("live scan");
	assert_eq!(w.linked(OTHER), ["42 transcript 3000"]);
	assert!(w.changes.lock().expect("lock").iter().any(|change| change.pull_requests));
}

/// Version 11 read the same transcripts and linked nothing.
#[test]
fn a_transcript_read_before_there_were_links_is_read_again() {
	let w = world();
	w.append(&w.claude(SESSION), &[runs(1, "t1", "gh pr create"), prints(2, "t1", &pr(42))]);
	w.scan();
	w.db.with(|conn| {
		conn.execute("DELETE FROM session_pull_requests", [])?;
		conn.execute("UPDATE sessions SET parse_version = 11", [])?;
		Ok(())
	})
	.expect("age the row");
	assert!(w.scan());
	assert_eq!(w.linked(SESSION), ["42 transcript 2000"]);
}

#[test]
fn an_unlink_holds_until_a_hand_links_it_again() {
	let w = world();
	let path = w.claude(SESSION);
	let creates = [runs(1, "t1", "gh pr create"), prints(2, "t1", &pr(42))];
	w.append(&path, &creates);
	w.scan();
	w.unlink(SESSION, &pr(42));
	assert!(w.linked(SESSION).is_empty());
	// Undo gives it back as it was.
	w.db.with(|conn| links::undo_unlink(conn, SESSION, &pr(42))).expect("undo");
	assert_eq!(w.linked(SESSION), ["42 transcript 2000"]);
	w.unlink(SESSION, &pr(42));

	// Neither a second mention nor reading the whole file again brings it back.
	w.append(&path, &[json!({ "type": "pr-link", "prUrl": pr(42) })]);
	assert!(!w.scan());
	std::fs::remove_file(&path).expect("remove");
	w.append(&path, &creates);
	assert!(!w.scan());
	assert!(!w.link(SESSION, &pr(42), PullRequestSource::Agent));
	assert!(w.linked(SESSION).is_empty());

	assert!(w.link(SESSION, &pr(42), PullRequestSource::Hand));
	assert_eq!(w.linked(SESSION), ["42 hand 50"]);
	// One that holds keeps how it was linked.
	assert!(!w.link(SESSION, &pr(42), PullRequestSource::Hand));
	assert!(!w.link(SESSION, "https://github.com/Octo/Billing/pull/42", PullRequestSource::Agent));
	assert_eq!(w.linked(SESSION), ["42 hand 50"]);
}

#[test]
fn links_follow_a_session_to_its_agents_id_and_go_with_it() {
	let w = world();
	for (session, number) in [("provisional", 1), ("provisional", 2), (SESSION, 2)] {
		w.link(session, &pr(number), PullRequestSource::Agent);
	}
	w.unlink("provisional", &pr(1));
	w.db.with(|conn| links::adopt(conn, "provisional", SESSION)).expect("adopt");
	assert!(w.linked("provisional").is_empty());
	assert_eq!(w.linked(SESSION), ["2 agent 50"]);
	assert!(!w.link(SESSION, &pr(1), PullRequestSource::Agent), "the unlink came along");

	let rows = || -> i64 {
		let sql = "SELECT COUNT(*) FROM session_pull_requests";
		w.db.with(|conn| Ok(conn.query_row(sql, [], |row| row.get(0))?)).expect("count")
	};
	// The transcript is deleted outside the app, and the scan drops its session.
	let path = w.claude(SESSION);
	w.append(&path, &[said(1, "user", &json!("Hello"))]);
	w.scan();
	assert_eq!(rows(), 2);
	std::fs::remove_file(&path).expect("remove");
	w.scan();
	assert_eq!(rows(), 0);
}

#[test]
fn a_pull_request_knows_its_sessions_in_every_project() {
	let w = world();
	let other = w.cwd.parent().expect("parent").join("web");
	std::fs::create_dir_all(&other).expect("mkdir");
	add_project_in(&w.db, other.to_str().expect("utf-8")).expect("project");
	let there = transcript_path(&w.tmp.path().join(".claude"), &other, OTHER);
	w.append(&w.claude(SESSION), &[said(1, "user", &json!("Bill once"))]);
	w.append_in(&other, &there, &[said(2, "user", &json!("Show the bill"))]);
	w.scan();
	for session in [SESSION, OTHER, "not-indexed-yet"] {
		w.link(session, &pr(42), PullRequestSource::Hand);
	}
	let titles = |url: &str| -> Vec<String> {
		let sessions = w.db.with(|conn| links::sessions_of(conn, url)).expect("sessions");
		assert!(sessions.iter().all(|s| !s.project_id.is_empty()));
		sessions.into_iter().map(|s| s.session_title).collect()
	};
	assert_eq!(titles(&pr(42)), ["Show the bill", "Bill once"]);
	assert_eq!(titles("https://github.com/Octo/billing/pull/42/files").len(), 2);
	w.unlink(OTHER, &pr(42));
	assert_eq!(titles(&pr(42)), ["Bill once"]);
	assert!(titles(&pr(43)).is_empty() && titles("not a url").is_empty());
}
