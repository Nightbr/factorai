//! The Runs tab's list: the sessions routines started, across every project
//! (F22, the global Routines page).
//!
//! What it must get right is what it leaves out. `session_routines` has no
//! foreign key to `sessions`, so a run whose session was deleted is still a row
//! there, and a removed project's runs still point at its sessions. Neither has
//! anything left to open.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use factorai_lib::commands::projects::{add_project_in, remove_project_in};
use factorai_lib::commands::sessions::{list_routine_runs_in, RoutineRunsFilter};
use factorai_lib::db::Db;
use factorai_lib::services::indexer::Indexer;
use rusqlite::params;
use tempfile::TempDir;

fn make_indexer(db: Db, claude_dir: PathBuf) -> Indexer {
	factorai_lib::services::profiles::ensure_default(&db, &claude_dir).expect("seed profile");
	Indexer::with_callbacks(db, Arc::new(|_| {}), Arc::new(|_| {}))
}

fn write_session(claude_dir: &Path, cwd: &Path, session_id: &str, stamp: &str) {
	let encoded = format!("-{}", cwd.to_string_lossy().trim_start_matches('/').replace('/', "-"));
	let dir = claude_dir.join("projects").join(&encoded);
	std::fs::create_dir_all(&dir).expect("mkdir project");
	let cwd = cwd.to_string_lossy();
	std::fs::write(
		dir.join(format!("{session_id}.jsonl")),
		format!(
			r#"{{"type":"user","uuid":"u1","timestamp":"{stamp}","cwd":"{cwd}","message":{{"role":"user","content":"hello"}}}}"#
		),
	)
	.expect("write session");
}

const A1: &str = "11111111-1111-4111-8111-111111111111";
const A2: &str = "22222222-2222-4222-8222-222222222222";
const A_HUMAN: &str = "33333333-3333-4333-8333-333333333333";
const B1: &str = "44444444-4444-4444-8444-444444444444";
const GONE: &str = "55555555-5555-4555-8555-555555555555";

struct World {
	db: Db,
	project_a: String,
	project_b: String,
}

fn repo(tmp: &Path, name: &str) -> PathBuf {
	let cwd = tmp.join(name);
	std::fs::create_dir_all(&cwd).expect("mkdir repo");
	cwd.canonicalize().expect("canonicalize repo")
}

fn add_routine(db: &Db, id: &str, project_id: &str) {
	db.with(|conn| {
		conn.execute(
			"INSERT INTO routines (id, project_id, name, cron, prompt, created_at)
			 VALUES (?1, ?2, ?1, '0 9 * * *', 'go', 0)",
			params![id, project_id],
		)?;
		Ok(())
	})
	.expect("insert routine");
}

fn link(db: &Db, session_id: &str, routine_id: &str, at: i64) {
	db.with(|conn| {
		conn.execute(
			"INSERT INTO session_routines (session_id, routine_id, created_at) VALUES (?1, ?2, ?3)",
			params![session_id, routine_id, at],
		)?;
		Ok(())
	})
	.expect("link run");
}

/// Two projects. `nightly` in A ran twice, `digest` in B once, A also has a
/// session a human started, and one run's session no longer exists.
fn world(tmp: &Path) -> World {
	let claude = tmp.join("claude");
	let a = repo(tmp, "a");
	let b = repo(tmp, "b");
	write_session(&claude, &a, A1, "2026-01-01T00:00:00Z");
	write_session(&claude, &a, A2, "2026-01-02T00:00:00Z");
	write_session(&claude, &a, A_HUMAN, "2026-01-03T00:00:00Z");
	write_session(&claude, &b, B1, "2026-01-04T00:00:00Z");

	let db = Db::open(&tmp.join("data")).expect("open db");
	let project_a = add_project_in(&db, a.to_str().unwrap()).expect("add a").id;
	let project_b = add_project_in(&db, b.to_str().unwrap()).expect("add b").id;
	make_indexer(db.clone(), claude).full_scan().expect("scan");

	add_routine(&db, "nightly", &project_a);
	add_routine(&db, "digest", &project_b);
	link(&db, A1, "nightly", 100);
	link(&db, A2, "nightly", 200);
	link(&db, B1, "digest", 300);
	// A run whose session was deleted since: the link outlives it.
	link(&db, GONE, "nightly", 400);
	World { db, project_a, project_b }
}

fn runs(db: &Db, filter: RoutineRunsFilter) -> Vec<String> {
	db.read(|conn| list_routine_runs_in(conn, &filter))
		.expect("list runs")
		.into_iter()
		.map(|s| s.id)
		.collect()
}

fn all(limit: u32) -> RoutineRunsFilter {
	RoutineRunsFilter { limit, ..Default::default() }
}

#[test]
fn every_project_newest_start_first_without_human_sessions_or_deleted_ones() {
	let tmp = TempDir::new().unwrap();
	let w = world(tmp.path());
	assert_eq!(runs(&w.db, all(100)), vec![B1, A2, A1]);
}

#[test]
fn a_run_carries_its_routine_and_its_start() {
	let tmp = TempDir::new().unwrap();
	let w = world(tmp.path());
	let rows = w.db.read(|conn| list_routine_runs_in(conn, &all(1))).expect("list");
	assert_eq!(rows[0].routine_id.as_deref(), Some("digest"));
	assert_eq!(rows[0].routine_name.as_deref(), Some("digest"));
	assert_eq!(rows[0].routine_started_at, Some(300));
	assert_eq!(rows[0].project_id, w.project_b);
}

#[test]
fn filters_by_project_and_by_routine() {
	let tmp = TempDir::new().unwrap();
	let w = world(tmp.path());
	let by_project = RoutineRunsFilter {
		project_id: Some(w.project_a.clone()),
		limit: 100,
		..Default::default()
	};
	assert_eq!(runs(&w.db, by_project), vec![A2, A1]);
	let by_routine =
		RoutineRunsFilter { routine_id: Some("digest".into()), limit: 100, ..Default::default() };
	assert_eq!(runs(&w.db, by_routine), vec![B1]);
}

#[test]
fn pages_by_limit_and_offset() {
	let tmp = TempDir::new().unwrap();
	let w = world(tmp.path());
	assert_eq!(runs(&w.db, all(2)), vec![B1, A2]);
	assert_eq!(runs(&w.db, RoutineRunsFilter { offset: 2, ..all(2) }), vec![A1]);
}

#[test]
fn a_deleted_routine_keeps_its_runs_without_a_name() {
	let tmp = TempDir::new().unwrap();
	let w = world(tmp.path());
	w.db.with(|conn| {
		conn.execute("DELETE FROM routines WHERE id = 'nightly'", [])?;
		Ok(())
	})
	.expect("delete routine");

	assert_eq!(runs(&w.db, all(100)), vec![B1, A2, A1], "the runs outlive the schedule");
	let deleted = RoutineRunsFilter { deleted_routines: true, ..all(100) };
	let rows = w.db.read(|conn| list_routine_runs_in(conn, &deleted)).expect("list");
	let ids: Vec<&str> = rows.iter().map(|s| s.id.as_str()).collect();
	assert_eq!(ids, vec![A2, A1]);
	assert!(rows.iter().all(|s| s.routine_id.is_none() && s.routine_name.is_none()));
	assert!(rows.iter().all(|s| s.routine_started_at.is_some()), "when it ran is kept");
}

#[test]
fn a_removed_project_takes_its_runs_off_the_list() {
	let tmp = TempDir::new().unwrap();
	let w = world(tmp.path());
	remove_project_in(&w.db, &w.project_b).expect("remove b");
	assert_eq!(runs(&w.db, all(100)), vec![A2, A1]);
}
