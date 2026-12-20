//! What the command palette can reach (F32, ADR-0080): every session and
//! routine in the workspace, newest session first, with sub-agent transcripts
//! and folders that were never added left out.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use factorai_lib::commands::palette::list_palette_items_in;
use factorai_lib::commands::projects::add_project_in;
use factorai_lib::db::Db;
use factorai_lib::services::indexer::Indexer;
use rusqlite::params;
use tempfile::TempDir;

fn make_indexer(db: Db, claude_dir: PathBuf) -> Indexer {
	factorai_lib::services::profiles::ensure_default(&db, &claude_dir).expect("seed profile");
	Indexer::with_callbacks(db, Arc::new(|_| {}), Arc::new(|_| {}))
}

fn encoded(cwd: &Path) -> String {
	format!("-{}", cwd.to_string_lossy().trim_start_matches('/').replace('/', "-"))
}

fn line(cwd: &Path, stamp: &str) -> String {
	let cwd = cwd.to_string_lossy();
	format!(
		r#"{{"type":"user","uuid":"u1","timestamp":"{stamp}","cwd":"{cwd}","message":{{"role":"user","content":"hello"}}}}"#
	)
}

fn write_session(claude: &Path, cwd: &Path, id: &str, stamp: &str) {
	let dir = claude.join("projects").join(encoded(cwd));
	std::fs::create_dir_all(&dir).expect("mkdir project");
	std::fs::write(dir.join(format!("{id}.jsonl")), line(cwd, stamp)).expect("write session");
}

fn write_subagent(claude: &Path, cwd: &Path, parent: &str, id: &str, stamp: &str) {
	let dir = claude.join("projects").join(encoded(cwd)).join(parent).join("subagents");
	std::fs::create_dir_all(&dir).expect("mkdir subagents");
	std::fs::write(dir.join(format!("{id}.jsonl")), line(cwd, stamp)).expect("write subagent");
}

fn repo(tmp: &Path, name: &str) -> PathBuf {
	let cwd = tmp.join(name);
	std::fs::create_dir_all(&cwd).expect("mkdir repo");
	// Canonicalised so the transcript's encoded path and the added project
	// agree behind macOS's `/var -> /private/var` symlink.
	cwd.canonicalize().expect("canonicalize repo")
}

const A_OLD: &str = "11111111-1111-4111-8111-111111111111";
const B_NEW: &str = "22222222-2222-4222-8222-222222222222";
const ELSEWHERE: &str = "44444444-4444-4444-8444-444444444444";
const AGENT: &str = "agent-33333333-3333-4333-8333-333333333333";

#[test]
fn lists_workspace_sessions_newest_first_without_subagents_or_unadded_folders() {
	let tmp = TempDir::new().expect("tmp");
	let claude = tmp.path().join("claude");
	let a = repo(tmp.path(), "a");
	let b = repo(tmp.path(), "b");
	let never_added = repo(tmp.path(), "c");
	write_session(&claude, &a, A_OLD, "2026-01-01T00:00:00Z");
	write_subagent(&claude, &a, A_OLD, AGENT, "2026-03-01T00:00:00Z");
	write_session(&claude, &b, B_NEW, "2026-02-01T00:00:00Z");
	write_session(&claude, &never_added, ELSEWHERE, "2026-04-01T00:00:00Z");

	let db = Db::open(&tmp.path().join("data")).expect("open db");
	let pa = add_project_in(&db, a.to_str().unwrap()).expect("add a");
	let pb = add_project_in(&db, b.to_str().unwrap()).expect("add b");
	make_indexer(db.clone(), claude).full_scan().expect("scan");

	let items = db.read(list_palette_items_in).expect("palette items");
	let got: Vec<(&str, &str)> =
		items.sessions.iter().map(|s| (s.id.as_str(), s.project_id.as_str())).collect();
	assert_eq!(got, vec![(B_NEW, pb.id.as_str()), (A_OLD, pa.id.as_str())]);
}

#[test]
fn lists_every_projects_routines_by_name() {
	let tmp = TempDir::new().expect("tmp");
	let a = repo(tmp.path(), "a");
	let b = repo(tmp.path(), "b");
	let db = Db::open(&tmp.path().join("data")).expect("open db");
	let pa = add_project_in(&db, a.to_str().unwrap()).expect("add a");
	let pb = add_project_in(&db, b.to_str().unwrap()).expect("add b");

	db.with(|conn| {
		for (id, project, name, enabled) in
			[("r1", &pa.id, "nightly triage", 1), ("r2", &pb.id, "Dependency bump", 0)]
		{
			conn.execute(
				"INSERT INTO routines (id, project_id, name, cron, prompt, enabled, created_at)
				 VALUES (?1, ?2, ?3, '0 2 * * *', 'go', ?4, 0)",
				params![id, project, name, enabled],
			)?;
		}
		Ok(())
	})
	.expect("insert routines");

	let items = db.read(list_palette_items_in).expect("palette items");
	let got: Vec<(&str, &str, bool)> = items
		.routines
		.iter()
		.map(|r| (r.name.as_str(), r.project_id.as_str(), r.enabled))
		.collect();
	assert_eq!(
		got,
		vec![("Dependency bump", pb.id.as_str(), false), ("nightly triage", pa.id.as_str(), true)]
	);
}
