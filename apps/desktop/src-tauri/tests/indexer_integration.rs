//! Integration tests for the indexer. Each test builds a synthetic Claude
//! home directory in a tempdir, runs a scan, and asserts the SQLite state.
//!
//! Since ADR-0011 the scan only parses folders that are **in the workspace**,
//! so every fixture here adds the folder first. That is not ceremony — it is
//! the behaviour under test in `a_scan_never_adds_a_project_you_did_not_ask_for`
//! over in `add_project_integration.rs`. The folders are real directories under
//! the tempdir rather than invented paths like `/Users/alice/…`, because adding
//! one now canonicalizes it.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use factorai_lib::commands::projects::{add_project_in, list_projects_in};
use factorai_lib::commands::sidebar::{list_sidebar_in, reorder_sidebar_in, SidebarOrder};
use factorai_lib::db::Db;
use factorai_lib::models::{SessionsChanged, SidebarRow};
use factorai_lib::services::indexer::Indexer;
use rusqlite::params;
use tempfile::TempDir;

/// Write a synthetic .jsonl session file with the given event JSON strings,
/// one per line. Returns the file path.
fn write_session(project_dir: &Path, session_id: &str, lines: &[&str]) -> PathBuf {
	let path = project_dir.join(format!("{session_id}.jsonl"));
	std::fs::write(&path, lines.join("\n")).expect("write session");
	path
}

/// A real folder under the tempdir, canonicalized the way `add_project` will.
fn make_folder(tmp: &Path, name: &str) -> PathBuf {
	let dir = tmp.join("code").join(name);
	std::fs::create_dir_all(&dir).expect("mkdir folder");
	dunce::canonicalize(dir).expect("canonicalize")
}

/// Claude's store directory for a folder.
fn store_dir(claude_dir: &Path, cwd: &Path) -> PathBuf {
	let encoded = format!("-{}", cwd.to_string_lossy().trim_start_matches('/').replace('/', "-"));
	let dir = claude_dir.join("projects").join(encoded);
	std::fs::create_dir_all(&dir).expect("mkdir store");
	dir
}

/// Construct a fake Claude home with one project and one session, and put the
/// folder in the workspace. Returns (claude_dir, cwd, store_dir, session_id).
fn fixture_one_session(tmp: &Path, db: &Db) -> (PathBuf, PathBuf, PathBuf, String) {
	let claude_dir = tmp.join(".claude");
	let cwd = make_folder(tmp, "foo");
	let project_dir = store_dir(&claude_dir, &cwd);

	let session_id = "11111111-2222-3333-4444-555555555555";
	let cwd_str = cwd.to_string_lossy();
	let user_msg = format!(
		r#"{{"type":"user","uuid":"u1","timestamp":"2026-01-01T00:00:00Z","cwd":"{cwd_str}","message":{{"role":"user","content":"Help me with React hooks"}}}}"#
	);
	let assistant_msg = format!(
		r#"{{"type":"assistant","uuid":"a1","parentUuid":"u1","timestamp":"2026-01-01T00:00:05Z","cwd":"{cwd_str}","message":{{"role":"assistant","content":[{{"type":"text","text":"Sure, here's a useEffect example"}}]}}}}"#
	);
	write_session(&project_dir, session_id, &[&user_msg, &assistant_msg]);
	add_project_in(db, cwd.to_str().unwrap()).expect("add project");
	(claude_dir, cwd, project_dir, session_id.to_string())
}

/// The indexer no longer holds a config directory: it reads `profiles` (F25), so
/// a test's store has to be *the default profile's* store. `ensure_default`
/// seeds exactly one row for it, which is what boot does.
fn make_indexer(db: Db, claude_dir: PathBuf) -> (Indexer, Arc<Mutex<Vec<SessionsChanged>>>) {
	let changes: Arc<Mutex<Vec<SessionsChanged>>> = Arc::new(Mutex::new(Vec::new()));
	let changes_clone = changes.clone();
	factorai_lib::services::profiles::ensure_default(&db, &claude_dir).expect("seed profile");
	let idx = Indexer::with_callbacks(
		db,
		Arc::new(|_| {}),
		Arc::new(move |s| changes_clone.lock().unwrap().push(s)),
	);
	(idx, changes)
}

/// The default profile's id, for the tests that call `scan_dir_path` — which
/// now names the store it is scanning rather than guessing from a directory
/// name two profiles can share (F25).
fn default_profile(db: &Db) -> String {
	db.with(|conn| factorai_lib::services::profiles::default_for(conn, "claude"))
		.expect("read profiles")
		.expect("a default profile")
		.id
}

fn open_db(tmp: &Path) -> Db {
	Db::open(&tmp.join("data")).expect("open db")
}

/// Rows and FTS entries for one session id, as the reap tests read them back.
fn counts(db: &Db, session_id: &str) -> (i64, i64) {
	db.with(|conn| {
		let rows: i64 = conn.query_row(
			"SELECT COUNT(*) FROM sessions WHERE id = ?1",
			params![session_id],
			|r| r.get(0),
		)?;
		// `messages`, not the index: since ADR-0053 the index is external content
		// over this table and has no `session_id` column of its own.
		let fts: i64 = conn.query_row(
			"SELECT COUNT(*) FROM messages WHERE session_id = ?1",
			params![session_id],
			|r| r.get(0),
		)?;
		Ok((rows, fts))
	})
	.expect("counts")
}

/// The one project row, as `list_projects` would return it.
fn only_project(db: &Db) -> factorai_lib::models::Project {
	let mut all = db.with(factorai_lib::commands::projects::list_projects_in).expect("list");
	assert_eq!(all.len(), 1, "expected exactly one project");
	all.remove(0)
}

#[test]
fn scan_indexes_the_sessions_of_a_folder_in_the_workspace() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, _store, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _changes) = make_indexer(db.clone(), claude_dir);

	indexer.full_scan().expect("scan");

	let project = only_project(&db);
	assert_eq!(project.real_path, cwd.to_str().unwrap());
	assert_eq!(project.display_name, "foo");
	assert_eq!(project.session_count, 1);

	db.with(|conn| {
		let (title, turn_count, session_cwd): (String, i64, Option<String>) = conn
			.query_row(
				"SELECT title, turn_count, cwd FROM sessions WHERE id = ?1",
				params![&session_id],
				|row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
			)
			.expect("session row");
		assert_eq!(title, "Help me with React hooks");
		assert_eq!(turn_count, 2);
		assert_eq!(session_cwd.as_deref(), cwd.to_str());
		Ok(())
	})
	.unwrap();
}

#[test]
fn fts_rows_inserted_for_indexed_messages() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, _store, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _) = make_indexer(db.clone(), claude_dir);

	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let count: i64 = conn
			.query_row(
				"SELECT COUNT(*) FROM messages WHERE session_id = ?1",
				params![&session_id],
				|row| row.get(0),
			)
			.unwrap();
		assert_eq!(count, 2, "expected 2 fts rows (user + assistant)");

		// Search by content.
		let hits: i64 = conn
			.query_row(
				"SELECT COUNT(*) FROM messages_fts WHERE messages_fts MATCH 'React'",
				[],
				|row| row.get(0),
			)
			.unwrap();
		assert_eq!(hits, 1);
		Ok(())
	})
	.unwrap();
}

#[test]
fn unchanged_session_is_skipped_on_rescan() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, _store, _sid) = fixture_one_session(tmp.path(), &db);
	let (indexer, changes) = make_indexer(db.clone(), claude_dir);

	indexer.full_scan().expect("first scan");
	let after_first = changes.lock().unwrap().len();
	assert_eq!(after_first, 1, "first scan reports one changed session");

	indexer.full_scan().expect("second scan");
	let after_second = changes.lock().unwrap().len();
	assert_eq!(
		after_second, after_first,
		"rescan with unchanged files should emit no further sessions:changed"
	);

	assert_eq!(only_project(&db).session_count, 1);
}

/// The `sessions:changed` payload carries the **workspace** project id, since
/// that is what the renderer keys its caches by. A store directory name would
/// invalidate nothing.
#[test]
fn sessions_changed_names_the_workspace_project() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, _store, _sid) = fixture_one_session(tmp.path(), &db);
	let (indexer, changes) = make_indexer(db.clone(), claude_dir);

	indexer.full_scan().expect("scan");

	let expected = only_project(&db).id;
	let seen = changes.lock().unwrap();
	assert_eq!(seen.len(), 1);
	assert_eq!(seen[0].project_id, expected);
}

#[test]
fn appending_to_session_triggers_reindex() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, store, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _) = make_indexer(db.clone(), claude_dir);

	indexer.full_scan().expect("first scan");

	// Append another assistant turn.
	let path = store.join(format!("{session_id}.jsonl"));
	let current = std::fs::read_to_string(&path).unwrap();
	let next = format!(
		"{current}\n{}",
		r#"{"type":"assistant","uuid":"a2","parentUuid":"a1","timestamp":"2026-01-01T00:00:10Z","message":{"role":"assistant","content":"second reply"}}"#
	);
	std::fs::write(&path, next).unwrap();
	// Sleep briefly so mtime differs from the prior scan on coarse filesystems.
	std::thread::sleep(std::time::Duration::from_millis(20));
	let again = std::fs::read_to_string(&path).unwrap();
	std::fs::write(&path, again).unwrap();

	indexer.full_scan().expect("second scan");

	db.with(|conn| {
		let n: i64 = conn
			.query_row(
				"SELECT turn_count FROM sessions WHERE id = ?1",
				params![&session_id],
				|row| row.get(0),
			)
			.unwrap();
		assert_eq!(n, 3, "reindex should reflect appended event");
		Ok(())
	})
	.unwrap();
}

#[test]
fn missing_claude_projects_dir_is_handled() {
	let tmp = TempDir::new().unwrap();
	// No projects dir created.
	let db = open_db(tmp.path());
	let (indexer, _) = make_indexer(db, tmp.path().join("nonexistent_claude_home"));
	// Should return Ok(()), not panic.
	indexer.full_scan().expect("scan handles missing dir");
}

#[test]
fn malformed_jsonl_line_is_skipped_not_fatal() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let claude_dir = tmp.path().join(".claude");
	let cwd = make_folder(tmp.path(), "malformed");
	let project_dir = store_dir(&claude_dir, &cwd);

	let session_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
	let cwd_str = cwd.to_string_lossy();
	let good = format!(
		r#"{{"type":"user","uuid":"u1","timestamp":"2026-01-01T00:00:00Z","cwd":"{cwd_str}","message":{{"role":"user","content":"hi"}}}}"#
	);
	let bad = r#"{this is not valid json"#;
	let good2 = r#"{"type":"assistant","uuid":"a1","timestamp":"2026-01-01T00:00:01Z","message":{"role":"assistant","content":"reply"}}"#;
	write_session(&project_dir, session_id, &[&good, bad, good2]);
	add_project_in(&db, cwd.to_str().unwrap()).expect("add");

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let n: i64 = conn
			.query_row(
				"SELECT turn_count FROM sessions WHERE id = ?1",
				params![&session_id],
				|row| row.get(0),
			)
			.unwrap();
		assert_eq!(n, 2, "two valid events, malformed line skipped");
		Ok(())
	})
	.unwrap();
}

/// Where a project sits is a workspace decision, and the scan has no business
/// touching it.
///
/// Under the old model this was a live risk: the indexer upserted the very row
/// that held the ordering decision — a pin, then — so one careless column in
/// that `ON CONFLICT` reshuffled the whole sidebar. It now writes a different
/// table entirely, and this test is what keeps that true (specs/05-features.md
/// F1). The flag it used to guard is gone; the column it guards now is
/// `sort_order`, which is strictly more to lose.
#[test]
fn a_hand_ordered_project_keeps_its_place_across_a_rescan() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, _store, _sid) = fixture_one_session(tmp.path(), &db);
	let (indexer, _changes) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("first scan");

	let id = only_project(&db).id;
	db.with(|conn| {
		conn.execute(
			"UPDATE sidebar_rows SET sort_order = 42 WHERE project_id = ?1",
			params![&id],
		)?;
		Ok(())
	})
	.expect("place it");

	indexer.full_scan().expect("second scan");

	let ordinal: i64 = db
		.with(|conn| {
			Ok(conn.query_row(
				"SELECT sort_order FROM sidebar_rows WHERE project_id = ?1",
				params![&id],
				|r| r.get(0),
			)?)
		})
		.expect("ordinal");
	assert_eq!(ordinal, 42, "re-scanning must not reorder the sidebar");
}

/// `list_sidebar` returns the hand order, and recency does not enter into it.
///
/// This test used to assert the opposite half of the same query — that a pin beat
/// a fresher session. Both facts are about the same thing: what the sidebar's
/// default order is allowed to depend on. It is now one stored column, and the
/// derived orders (`Name`, `Recent`) are the renderer's, computed from the fields
/// this command already returns.
#[test]
fn list_sidebar_returns_the_hand_order_not_recency() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let old = make_folder(tmp.path(), "old");
	let new = make_folder(tmp.path(), "new");

	let old_id = add_project_in(&db, old.to_str().unwrap()).expect("add old").id;
	add_project_in(&db, new.to_str().unwrap()).expect("add new");

	// Give each a session, so recency is a real signal that could compete, then
	// put the staler one first by hand.
	db.with_mut(|conn| {
		conn.execute(
			"INSERT INTO sessions(id, discovered_id, title, created_at, updated_at, file_mtime, file_size)
			 SELECT 's-' || d.id, d.id, 't', 0, CASE WHEN d.project_id = ?1 THEN 100 ELSE 900 END, 0, 0
			 FROM discovered_projects d",
			params![&old_id],
		)?;
		Ok(())
	})
	.expect("seed");
	// Row ids, in the order the user wants them: the stale one first.
	let rows: Vec<SidebarOrder> = ["old", "new"]
		.iter()
		.map(|name| SidebarOrder::Project { row_id: row_id_for(&db, name) })
		.collect();
	reorder_sidebar_in(&db, &rows).expect("reorder");

	let ordered: Vec<String> = db
		.with(list_sidebar_in)
		.expect("list")
		.into_iter()
		.map(|row| match row {
			SidebarRow::Project { project, .. } => project.display_name,
			SidebarRow::Group { name, .. } => name,
		})
		.collect();

	// The stale project the user put first wins over the freshly-used one.
	assert_eq!(ordered, vec!["old".to_string(), "new".to_string()]);
}

/// `/rename` writes a `custom-title` line; that name is the user's own choice
/// and outranks Claude's generated `ai-title`, whatever order they appear in
/// (specs/05-features.md F2).
///
/// Record shapes taken from real session files, not invented:
///   {"type":"ai-title","aiTitle":"…","sessionId":"…"}
///   {"type":"custom-title","customTitle":"…","sessionId":"…"}
#[test]
fn a_renamed_session_keeps_the_name_the_user_chose() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let claude_dir = tmp.path().join(".claude");
	let cwd = make_folder(tmp.path(), "renamed");
	let project_dir = store_dir(&claude_dir, &cwd);
	let session_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
	let cwd_str = cwd.to_string_lossy();

	write_session(
		&project_dir,
		session_id,
		&[
			&format!(
				r#"{{"type":"user","uuid":"u1","timestamp":"2026-01-01T00:00:00Z","cwd":"{cwd_str}","message":{{"role":"user","content":"first thing I said"}}}}"#
			),
			// Claude names it, then the user renames it, then Claude renames it
			// again — which happens, and must not win.
			&format!(
				r#"{{"type":"ai-title","aiTitle":"Some generated name","sessionId":"{session_id}"}}"#
			),
			&format!(
				r#"{{"type":"custom-title","customTitle":"Deploy storybook in staging","sessionId":"{session_id}"}}"#
			),
			&format!(
				r#"{{"type":"ai-title","aiTitle":"A later generated name","sessionId":"{session_id}"}}"#
			),
		],
	);
	add_project_in(&db, cwd.to_str().unwrap()).expect("add");

	let (indexer, _changes) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let title: String = conn
			.query_row("SELECT title FROM sessions WHERE id = ?1", params![session_id], |row| {
				row.get(0)
			})
			.expect("session row");
		assert_eq!(title, "Deploy storybook in staging");
		Ok(())
	})
	.expect("read back");
}

/// The most recent rename wins — renaming twice leaves the second name.
#[test]
fn the_latest_rename_is_the_one_that_shows() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let claude_dir = tmp.path().join(".claude");
	let cwd = make_folder(tmp.path(), "twice");
	let project_dir = store_dir(&claude_dir, &cwd);
	let session_id = "11112222-3333-4444-5555-666677778888";
	let cwd_str = cwd.to_string_lossy();

	write_session(
		&project_dir,
		session_id,
		&[
			&format!(
				r#"{{"type":"user","uuid":"u1","timestamp":"2026-01-01T00:00:00Z","cwd":"{cwd_str}","message":{{"role":"user","content":"hello"}}}}"#
			),
			&format!(
				r#"{{"type":"custom-title","customTitle":"First name","sessionId":"{session_id}"}}"#
			),
			&format!(
				r#"{{"type":"custom-title","customTitle":"Second name","sessionId":"{session_id}"}}"#
			),
		],
	);
	add_project_in(&db, cwd.to_str().unwrap()).expect("add");

	let (indexer, _changes) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let title: String = conn
			.query_row("SELECT title FROM sessions WHERE id = ?1", params![session_id], |row| {
				row.get(0)
			})
			.expect("session row");
		assert_eq!(title, "Second name");
		Ok(())
	})
	.expect("read back");
}

/// An empty rename is not a name: fall through rather than showing a blank row.
#[test]
fn an_empty_custom_title_falls_back_instead_of_blanking_the_row() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let claude_dir = tmp.path().join(".claude");
	let cwd = make_folder(tmp.path(), "blank");
	let project_dir = store_dir(&claude_dir, &cwd);
	let session_id = "99998888-7777-6666-5555-444433332222";
	let cwd_str = cwd.to_string_lossy();

	write_session(
		&project_dir,
		session_id,
		&[
			&format!(
				r#"{{"type":"user","uuid":"u1","timestamp":"2026-01-01T00:00:00Z","cwd":"{cwd_str}","message":{{"role":"user","content":"what I actually asked"}}}}"#
			),
			&format!(r#"{{"type":"custom-title","customTitle":"   ","sessionId":"{session_id}"}}"#),
		],
	);
	add_project_in(&db, cwd.to_str().unwrap()).expect("add");

	let (indexer, _changes) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let title: String = conn
			.query_row("SELECT title FROM sessions WHERE id = ?1", params![session_id], |row| {
				row.get(0)
			})
			.expect("session row");
		assert_eq!(title, "what I actually asked");
		Ok(())
	})
	.expect("read back");
}

// ── Reaping transcripts that are gone ────────────────────────────────────────
//
// The index used to be upsert-only, so a deleted transcript stayed in it
// forever: 147 rows against 80 files on the machine this was found on, and a
// search hit that opened an empty new session wearing a long conversation's
// title (ADR-0008 — no transcript means `--session-id`, not `--resume`).

#[test]
fn a_deleted_transcript_is_reaped_from_the_index() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, store, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _) = make_indexer(db.clone(), claude_dir);

	indexer.full_scan().expect("first scan");
	assert_eq!(counts(&db, &session_id), (1, 2), "indexed before the delete");

	db.with(|conn| {
		conn.execute(
			"INSERT INTO chat_queue_cards(id, session_id, position, text, mentions, state)
			 VALUES ('c', ?1, 1, 'Next', '[]', 'waiting')",
			[&session_id],
		)?;
		Ok(())
	})
	.expect("queue");
	std::fs::remove_file(store.join(format!("{session_id}.jsonl"))).expect("rm transcript");
	indexer.full_scan().expect("second scan");

	assert_eq!(counts(&db, &session_id), (0, 0), "the row and its fts entries both go");
	let count = "SELECT count(*) FROM chat_queue_cards";
	let cards: i64 = db.with(|conn| Ok(conn.query_row(count, [], |r| r.get(0))?)).unwrap();
	assert_eq!(cards, 0, "and its queued messages (F3)");
	assert_eq!(only_project(&db).session_count, 0);
}

#[test]
fn the_reap_and_a_delete_take_a_session_s_linked_issues_with_them() {
	use factorai_lib::models::{Issue, IssueSource};
	use factorai_lib::services::{issues, sessions};
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, store, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _) = make_indexer(db.clone(), claude_dir.clone());
	let issue: Issue = serde_json::from_value(serde_json::json!({
		"tracker": "linear", "workspaceId": "w", "id": "i", "key": "BIL-1", "title": "", "url": "",
		"stateName": "Todo", "stateKind": "unstarted", "priority": null, "labels": [], "assignee": null, "assignedToMe": false,
		"excerpt": "", "fetchedAt": 0, "missing": false,
	}))
	.expect("issue");
	let link = || {
		db.with_mut(|conn| issues::link(conn, &session_id, &issue, IssueSource::Hand, 1)).unwrap();
	};
	let rows = || {
		db.with(|conn| {
			let sql =
				"SELECT (SELECT count(*) FROM session_issues) + (SELECT count(*) FROM issues)";
			Ok(conn.query_row(sql, [], |r| r.get::<_, i64>(0))?)
		})
		.unwrap()
	};

	indexer.full_scan().expect("first scan");
	link();
	std::fs::remove_file(store.join(format!("{session_id}.jsonl"))).expect("rm transcript");
	indexer.full_scan().expect("second scan");
	assert_eq!(rows(), 0, "the reap");

	db.with(|conn| {
		conn.execute(
			"INSERT INTO sessions(id, discovered_id, title, created_at, updated_at, turn_count,
			                      file_mtime, file_size)
			 SELECT ?1, id, '', 0, 0, 0, 0, 0 FROM discovered_projects LIMIT 1",
			[&session_id],
		)?;
		Ok(())
	})
	.unwrap();
	link();
	sessions::delete(&db, &claude_dir, &session_id, false).expect("delete");
	assert_eq!(rows(), 0, "the delete");
}

#[test]
fn the_reap_takes_a_session_s_checkout_record_with_it() {
	// What `ON DELETE CASCADE` used to do, before migration 0007 dropped the
	// foreign key that could not be satisfied by a session with no row yet (F21).
	// The reap is the right home for it: it already exempts live sessions, which
	// is exactly the guard a checkout record needs.
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, store, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("first scan");

	factorai_lib::services::sessions::set_worktree(&db, &session_id, "/wt/feature-x", 10)
		.expect("record a checkout");
	assert_eq!(
		factorai_lib::services::sessions::worktree(&db, &session_id).as_deref(),
		Some("/wt/feature-x")
	);

	std::fs::remove_file(store.join(format!("{session_id}.jsonl"))).expect("rm transcript");
	indexer.full_scan().expect("second scan");

	assert_eq!(counts(&db, &session_id), (0, 0));
	assert_eq!(
		factorai_lib::services::sessions::worktree(&db, &session_id),
		None,
		"a checkout left behind would be handed to whatever next holds this id"
	);
}

/// A sub-agent transcript is reaped on the same terms — and, more importantly,
/// is *not* reaped while it is still there. Agent rows carry their parent's
/// `discovered_id`, so a reap that only knew about top-level transcripts would
/// delete every one of them on the first scan.
#[test]
fn subagent_rows_survive_a_reap_and_go_when_their_file_does() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, project_dir, session_id) = fixture_one_session(tmp.path(), &db);
	let events = subagent_events(cwd.to_str().unwrap());
	let refs: Vec<&str> = events.iter().map(String::as_str).collect();
	let agent_path = write_subagent(&project_dir, &session_id, "agent-1111", &refs);

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("first scan");
	indexer.full_scan().expect("second scan");
	assert_eq!(
		counts(&db, "agent-1111"),
		(1, 2),
		"a live sub-agent transcript must survive every scan"
	);

	std::fs::remove_file(&agent_path).expect("rm agent transcript");
	indexer.full_scan().expect("third scan");
	assert_eq!(counts(&db, "agent-1111"), (0, 0));
	assert_eq!(counts(&db, &session_id).0, 1, "the parent is untouched");
}

/// An unreadable directory and an empty one are different answers, and only one
/// of them may delete. This is the case that turns a reap into data loss: the
/// whole store going away — Claude uninstalled, `CLAUDE_HOME` pointed
/// elsewhere — must leave the index alone rather than empty it.
#[test]
fn a_vanished_store_reaps_nothing() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, store, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _) = make_indexer(db.clone(), claude_dir);

	indexer.full_scan().expect("first scan");
	std::fs::remove_dir_all(&store).expect("rm store dir");
	indexer.full_scan().expect("second scan");

	assert_eq!(
		counts(&db, &session_id),
		(1, 2),
		"a store we could not read is not a store with nothing in it"
	);
}

/// A session with a PTY behind it keeps its row even if the transcript goes,
/// so a tab you are watching does not lose its title. (The ADR-0008 window —
/// spawned but never messaged — needs no exemption: rows only come from
/// transcripts, so there is nothing to reap yet.)
#[test]
fn a_live_session_is_exempt_from_the_reap() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, store, session_id) = fixture_one_session(tmp.path(), &db);
	let live_id = session_id.clone();
	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	let indexer = indexer.with_live_ids(Arc::new(move || HashSet::from([live_id.clone()])));

	indexer.full_scan().expect("first scan");
	std::fs::remove_file(store.join(format!("{session_id}.jsonl"))).expect("rm transcript");
	indexer.full_scan().expect("second scan");

	assert_eq!(counts(&db, &session_id), (1, 2), "a live session keeps its row");
}

/// Claude Code moves a live session's transcript into another store directory
/// when the agent enters one of its own worktrees — same file, same mtime, same
/// size. The row follows it: left on the old directory, every lookup through the
/// recorded key names a directory the file has left, and the live exemption
/// means the reap never clears that up while the session runs.
#[test]
fn a_moved_transcript_moves_its_row_to_the_new_directory() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, store, session_id) = fixture_one_session(tmp.path(), &db);
	let live_id = session_id.clone();
	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	let indexer = indexer.with_live_ids(Arc::new(move || HashSet::from([live_id.clone()])));
	indexer.full_scan().expect("first scan");

	let moved_key =
		format!("{}--claude-worktrees-wt", store.file_name().unwrap().to_string_lossy());
	let moved = store.with_file_name(&moved_key);
	std::fs::create_dir_all(&moved).expect("mkdir moved store");
	let file = format!("{session_id}.jsonl");
	std::fs::rename(store.join(&file), moved.join(&file)).expect("move transcript");
	indexer.full_scan().expect("second scan");

	let key: String = db
		.with(|conn| {
			Ok(conn.query_row(
				"SELECT d.key FROM sessions s JOIN discovered_projects d ON d.id = s.discovered_id
				 WHERE s.id = ?1",
				params![session_id],
				|r| r.get(0),
			)?)
		})
		.expect("session row");
	assert_eq!(key, moved_key, "the row names the directory the transcript is in now");
	assert_eq!(counts(&db, &session_id), (1, 2), "moved, not duplicated or reaped");
}

// ── Sub-agent transcripts ────────────────────────────────────────────────────
//
// Claude Code writes each agent a session spawns to
// <session-id>/subagents/agent-*.jsonl inside the project directory. These
// mirror the shapes observed in a real ~/.claude/projects tree.

/// Write a sub-agent transcript under a parent session, with the shapes a
/// real agent file carries: `isSidechain: true` on every event, an `agentId`
/// matching the filename.
fn write_subagent(
	project_dir: &Path,
	parent_id: &str,
	agent_name: &str,
	lines: &[&str],
) -> PathBuf {
	let dir = project_dir.join(parent_id).join("subagents");
	std::fs::create_dir_all(&dir).expect("mkdir subagents");
	let path = dir.join(format!("{agent_name}.jsonl"));
	std::fs::write(&path, lines.join("\n")).expect("write subagent");
	path
}

/// The events a sub-agent transcript opens with, taken from a real file.
fn subagent_events(cwd: &str) -> Vec<String> {
	vec![
		format!(
			r#"{{"parentUuid":null,"isSidechain":true,"promptId":"p1","agentId":"agent-1111","type":"user","timestamp":"2026-08-15T19:02:00Z","cwd":"{cwd}","message":{{"role":"user","content":"Explore the repo"}}}}"#
		),
		format!(
			r#"{{"parentUuid":"u1","isSidechain":true,"agentId":"agent-1111","type":"assistant","timestamp":"2026-08-15T19:03:00Z","cwd":"{cwd}","message":{{"role":"assistant","content":[{{"type":"text","text":"Found it"}}]}}}}"#
		),
	]
}

/// The path an agent's own tools name is recorded, so the panel can follow an
/// agent that never moves its cwd at all (F21, migration 0009).
///
/// **The shape that reached a user**: `git worktree add`, then `git -C <wt>` and
/// absolute paths for everything after it. The session's cwd stays where it
/// started — correctly — and says nothing about where the work is.
#[test]
fn the_last_absolute_path_an_agent_touched_is_recorded() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, project_dir, session_id) = fixture_one_session(tmp.path(), &db);

	let cwd_str = cwd.to_string_lossy();
	let touched = format!(
		r#"{{"type":"assistant","uuid":"a2","parentUuid":"a1","timestamp":"2026-01-01T00:00:09Z","cwd":"{cwd_str}","message":{{"role":"assistant","content":[{{"type":"tool_use","name":"Edit","input":{{"file_path":"/wt/feature-x/switcher.ts"}}}}]}}}}"#
	);
	std::fs::write(
		project_dir.join(format!("{session_id}.jsonl")),
		format!(
			"{}
{}",
			std::fs::read_to_string(project_dir.join(format!("{session_id}.jsonl")))
				.expect("read session"),
			touched
		),
	)
	.expect("append");

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let (touched_paths, last_cwd): (Option<String>, Option<String>) = conn.query_row(
			"SELECT touched_paths, last_cwd FROM sessions WHERE id = ?1",
			params![session_id],
			|r| Ok((r.get(0)?, r.get(1)?)),
		)?;
		assert_eq!(touched_paths.as_deref(), Some(r#"["/wt/feature-x/switcher.ts"]"#));
		// The two are independent facts and both are kept: the cwd is still where
		// the session runs, which is what resume needs.
		assert_eq!(last_cwd.as_deref(), Some(cwd.to_str().unwrap()));
		Ok(())
	})
	.expect("read row");
}

/// A session that only ever ran shell commands still records where it worked
/// (F21, migration 0010).
///
/// **The shape that reached the same user hours after 0009 shipped**: 44 `Bash`
/// calls, and not one `Read`, `Write` or `Edit`, so a harvest of file-tool keys
/// found nothing at all. The list is what makes reading command lines viable —
/// the scan is loose, so most of what it collects is noise that belongs to no
/// checkout, and the renderer keeps the most recent candidate that does.
#[test]
fn the_paths_a_shell_command_names_are_recorded() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, project_dir, session_id) = fixture_one_session(tmp.path(), &db);

	let cwd_str = cwd.to_string_lossy();
	// Three real command shapes: the `cd` into the worktree, a `sed` whose own
	// slashes must contribute nothing, and a redirect whose `/dev/null` is noise
	// the renderer will skip past.
	let commands = [
		"cd /wt/feature-x/frontend && pnpm lint",
		"sed -n '68,90p' apps/web/src/field-mapping-form.tsx",
		"git -C /wt/feature-x status 2>/dev/null",
	];
	let blocks = commands
		.iter()
		.enumerate()
		.map(|(i, c)| {
			format!(
				r#"{{"type":"tool_use","name":"Bash","id":"t{i}","input":{{"command":"{c}"}}}}"#
			)
		})
		.collect::<Vec<_>>()
		.join(",");
	let event = format!(
		r#"{{"type":"assistant","uuid":"a2","parentUuid":"a1","timestamp":"2026-01-01T00:00:09Z","cwd":"{cwd_str}","message":{{"role":"assistant","content":[{blocks}]}}}}"#
	);
	let path = project_dir.join(format!("{session_id}.jsonl"));
	let existing = std::fs::read_to_string(&path).expect("read session");
	std::fs::write(&path, format!("{existing}\n{event}")).expect("append");

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let stored: String = conn.query_row(
			"SELECT touched_paths FROM sessions WHERE id = ?1",
			params![session_id],
			|r| r.get(0),
		)?;
		let paths: Vec<String> = serde_json::from_str(&stored).expect("a json list");
		// Order is the order the agent named them, so "most recent" means last.
		assert_eq!(paths, vec!["/wt/feature-x/frontend", "/wt/feature-x"]);
		Ok(())
	})
	.expect("read row");
}

/// A worktree named only from home is recorded where it really is, and a session
/// indexed before that was read is recovered by the next scan (F21).
///
/// **The shape that reached a user**: `git worktree add ~/…`, then `cd ~/… && …`
/// for the rest of the session, with a cwd that never moved. A folder whose name
/// has a space comes back whole, after the part before the space (#215).
#[test]
fn a_worktree_named_from_home_is_recovered_by_the_next_scan() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, project_dir, session_id) = fixture_one_session(tmp.path(), &db);

	let commands = [
		"git worktree add -b feat/x ~/factorai-214/made origin/main",
		"cd $HOME/factorai-214/entered && git status",
		"cd \"$HOME/factorai-214/two words\" && git status",
		"echo '~/factorai-214/quoted'",
	];
	let content = commands
		.map(|c| serde_json::json!({"type": "tool_use", "name": "Bash", "input": {"command": c}}));
	let event = serde_json::json!({
		"type": "assistant", "uuid": "a2", "parentUuid": "a1",
		"timestamp": "2026-01-01T00:00:09Z", "cwd": cwd,
		"message": {"role": "assistant", "content": content},
	});
	let path = project_dir.join(format!("{session_id}.jsonl"));
	let existing = std::fs::read_to_string(&path).expect("read session");
	std::fs::write(&path, format!("{existing}\n{event}")).expect("append");

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("first scan");
	// As the parser before this one left it: nothing found, and stamped as done.
	db.with_mut(|conn| {
		let sql = "UPDATE sessions SET parse_version = 9, touched_paths = NULL WHERE id = ?1";
		conn.execute(sql, params![session_id])?;
		Ok(())
	})
	.expect("age the row");
	indexer.full_scan().expect("second scan");

	let project_id = only_project(&db).id;
	let sessions = db
		.with(|conn| factorai_lib::commands::sessions::list_sessions_in(conn, &project_id))
		.expect("list sessions");
	let session = sessions.iter().find(|s| s.id == session_id).expect("the session");
	let home = dirs::home_dir().expect("a home").to_string_lossy().into_owned();
	assert_eq!(
		session.touched_paths,
		["made", "entered", "two", "two words"].map(|name| format!("{home}/factorai-214/{name}"))
	);
}

/// The folders a reply's image may be in come from the index alone: the session's,
/// the checkout it works in and its profile's (F3, ADR-0125).
#[test]
fn a_sessions_image_folders_come_from_the_index() {
	use factorai_lib::commands::sessions::image_places;
	use factorai_lib::services::{reply_images::Places, sessions::set_worktree};

	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, _, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _) = make_indexer(db.clone(), claude_dir.clone());
	indexer.full_scan().expect("scan");

	let places = || db.read(|conn| image_places(conn, &session_id)).expect("places");
	let mut expected = Places {
		cwd: Some(cwd.to_string_lossy().into_owned()),
		checkout: None,
		store: claude_dir.to_string_lossy().into_owned(),
	};
	assert_eq!(places(), expected);
	set_worktree(&db, &session_id, "/work/foo-fix", 1).expect("signal a checkout");
	expected.checkout = Some("/work/foo-fix".into());
	assert_eq!(places(), expected);
}

/// A path that reaches a checkout by another name resolves to the checkout's own
/// name before the renderer ever sees it (F21).
///
/// Every path in `git_worktrees` has been through `fs::canonicalize`, and the
/// renderer decides which checkout a session is in by comparing these against
/// those. A `..` in a tool's absolute path — or a shell's logical idea of its own
/// directory, which keeps whatever symlink you walked through — matches none of
/// them, and the panel then sits silently on the project while the agent works
/// elsewhere.
#[test]
fn a_path_reached_by_another_name_is_resolved_for_the_renderer() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, project_dir, session_id) = fixture_one_session(tmp.path(), &db);

	// A real file the agent edits, named through a `..` hop the way a path built
	// by string concatenation is.
	let nested = cwd.join("src");
	std::fs::create_dir_all(&nested).expect("mkdir src");
	std::fs::write(nested.join("switcher.ts"), "export {}\n").expect("write file");
	let indirect = format!("{}/src/../src/switcher.ts", cwd.to_string_lossy());

	let cwd_str = cwd.to_string_lossy();
	let touched = format!(
		r#"{{"type":"assistant","uuid":"a2","parentUuid":"a1","timestamp":"2026-01-01T00:00:09Z","cwd":"{cwd_str}","message":{{"role":"assistant","content":[{{"type":"tool_use","name":"Edit","input":{{"file_path":"{indirect}"}}}}]}}}}"#
	);
	let path = project_dir.join(format!("{session_id}.jsonl"));
	let existing = std::fs::read_to_string(&path).expect("read session");
	std::fs::write(&path, format!("{existing}\n{touched}")).expect("append");

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	let project_id = only_project(&db).id;
	let sessions = db
		.with(|conn| factorai_lib::commands::sessions::list_sessions_in(conn, &project_id))
		.expect("list sessions");
	let session = sessions.iter().find(|s| s.id == session_id).expect("the session");
	assert_eq!(
		session.touched_paths,
		vec![nested.join("switcher.ts").to_string_lossy().to_string()]
	);

	// **The table keeps the raw value.** `resume_cwd` probes for a transcript at
	// `encode_path(cwd)`, and `claude` encoded the path it was given — resolving
	// it on the way in would make that probe miss for exactly the moved sessions
	// it exists for.
	db.with(|conn| {
		let stored: String = conn.query_row(
			"SELECT touched_paths FROM sessions WHERE id = ?1",
			params![session_id],
			|r| r.get(0),
		)?;
		assert_eq!(stored, serde_json::to_string(&vec![&indirect]).unwrap());
		Ok(())
	})
	.expect("read row");
}

/// A row written by an older parser is reparsed once, even though the transcript
/// has not changed — and a session with nothing to find does not reparse for
/// ever, which is what the version stamp buys over 0008's `IS NULL` test.
#[test]
fn a_row_from_an_older_parser_is_reparsed_exactly_once() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, _store, session_id) = fixture_one_session(tmp.path(), &db);

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("first scan");

	// Pretend this row predates the column, as every row on an existing install
	// does the first time the migration runs.
	db.with_mut(|conn| {
		conn.execute(
			"UPDATE sessions SET parse_version = 0, touched_paths = NULL WHERE id = ?1",
			params![session_id],
		)?;
		Ok(())
	})
	.expect("age the row");

	indexer.full_scan().expect("second scan");
	db.with(|conn| {
		let version: i64 = conn.query_row(
			"SELECT parse_version FROM sessions WHERE id = ?1",
			params![session_id],
			|r| r.get(0),
		)?;
		// Stamped even though this transcript names no file at all — the row is
		// current, so the next scan skips it and the backfill terminates. The
		// literal tracks `indexer::PARSE_VERSION`, which is private: a test crate
		// asserting on it by name would make the constant part of the API.
		assert_eq!(version, 12);
		Ok(())
	})
	.expect("read version");
}

/// A sub-agent transcript is indexed as a session row under the real project,
/// marked `subagent_of` — and never manufactures a project named after its
/// containing folder.
#[test]
fn subagent_transcripts_are_indexed_under_their_real_project() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, project_dir, session_id) = fixture_one_session(tmp.path(), &db);

	let events = subagent_events(cwd.to_str().unwrap());
	let refs: Vec<&str> = events.iter().map(String::as_str).collect();
	write_subagent(&project_dir, &session_id, "agent-1111", &refs);

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	db.with(|conn| {
		// The agent row exists, under the discovery its parent belongs to, and
		// marked. Same directory, not one of its own: that a `subagents/` folder
		// is part of a session rather than a store directory is the whole point.
		let (discovered_id, subagent_of): (i64, Option<String>) = conn
			.query_row(
				"SELECT discovered_id, subagent_of FROM sessions WHERE id = 'agent-1111'",
				[],
				|row| Ok((row.get(0)?, row.get(1)?)),
			)
			.expect("subagent row");
		let parent_discovered: i64 = conn
			.query_row(
				"SELECT discovered_id FROM sessions WHERE id = ?1",
				params![&session_id],
				|row| row.get(0),
			)
			.unwrap();
		assert_eq!(discovered_id, parent_discovered);
		assert_eq!(subagent_of.as_deref(), Some(session_id.as_str()));

		// No discovery — and so no project — was manufactured for the folder the
		// agent transcript sits in.
		let discovered: i64 = conn
			.query_row("SELECT COUNT(*) FROM discovered_projects", [], |row| row.get(0))
			.unwrap();
		assert_eq!(discovered, 1, "the subagent dir must not become a store directory");

		// The project's own count excludes the agent, read through the query the
		// sidebar actually uses.
		let projects = list_projects_in(conn).expect("list projects");
		assert_eq!(projects.len(), 1);
		assert_eq!(projects[0].session_count, 1, "sub-agents do not count as project sessions");
		Ok(())
	})
	.unwrap();
}

/// The FTS index covers sub-agent transcripts too — search hits inside an
/// agent run land on the agent's row, which the UI can open read-only.
#[test]
fn subagent_messages_are_searchable() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, project_dir, session_id) = fixture_one_session(tmp.path(), &db);

	let events = subagent_events(cwd.to_str().unwrap());
	let refs: Vec<&str> = events.iter().map(String::as_str).collect();
	write_subagent(&project_dir, &session_id, "agent-1111", &refs);

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let hits: i64 = conn
			.query_row(
				"SELECT COUNT(*) FROM messages_fts \
				 JOIN messages ON messages.id = messages_fts.rowid \
				 WHERE messages.session_id = 'agent-1111' AND messages_fts MATCH 'Explore'",
				[],
				|row| row.get(0),
			)
			.unwrap();
		assert_eq!(hits, 1);
		Ok(())
	})
	.unwrap();
}

/// A stray `.jsonl` in the session's own directory (not under `subagents/`)
/// is not a transcript layout Claude writes; the watcher's mapping ignores
/// it rather than manufacturing a project for the session dir.
#[test]
fn a_jsonl_outside_subagents_does_not_become_a_project() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, project_dir, session_id) = fixture_one_session(tmp.path(), &db);
	let session_dir = project_dir.join(&session_id);
	std::fs::create_dir_all(&session_dir).expect("mkdir session dir");
	std::fs::write(session_dir.join("stray.jsonl"), "{}\n").expect("write stray");

	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let discovered: i64 = conn
			.query_row("SELECT COUNT(*) FROM discovered_projects", [], |row| row.get(0))
			.unwrap();
		assert_eq!(discovered, 1, "no new store directory from a stray jsonl");
		let projects = list_projects_in(conn).expect("list projects");
		assert_eq!(projects.len(), 1, "no new project from a stray jsonl");
		Ok(())
	})
	.unwrap();
}

/// The watcher's entry point, on the folder it is hardest for: one added to the
/// workspace before Claude had ever run there, so its store directory does not
/// exist at add time and no `discovered_projects` row can.
///
/// `scan_dir_path` has to `discover()` first or the directory looks like
/// activity outside the workspace and is dropped — which would leave the first
/// session of a freshly added project invisible until the next full scan. This
/// went untested while a UI bug with the same symptom was blamed on it; the
/// renderer was the culprit, and this pins the half that was innocent.
#[test]
fn the_first_session_in_a_freshly_added_folder_indexes_from_the_watcher() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let claude_dir = tmp.path().join(".claude");
	std::fs::create_dir_all(claude_dir.join("projects")).expect("mkdir projects");

	let cwd = make_folder(tmp.path(), "fresh");
	let project = add_project_in(&db, cwd.to_str().unwrap()).expect("add project");
	assert_eq!(project.session_count, 0, "nothing has run here yet");

	let (indexer, changes) = make_indexer(db.clone(), claude_dir.clone());
	// Claude starts, and writes its transcript into a directory that appeared
	// after the project did.
	let project_dir = store_dir(&claude_dir, &cwd);
	let session_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
	let cwd_str = cwd.to_string_lossy();
	let user_msg = format!(
		r#"{{"type":"user","uuid":"u1","timestamp":"2026-01-01T00:00:00Z","cwd":"{cwd_str}","message":{{"role":"user","content":"Start here"}}}}"#
	);
	write_session(&project_dir, session_id, &[&user_msg]);

	indexer.scan_dir_path(&default_profile(&db), &project_dir).expect("scan the changed directory");

	let sessions = db
		.with(|conn| {
			let mut stmt = conn.prepare(
				"SELECT s.id FROM sessions s
				   JOIN discovered_projects d ON d.id = s.discovered_id
				  WHERE d.project_id = ?1",
			)?;
			let ids = stmt
				.query_map(params![project.id], |r| r.get::<_, String>(0))?
				.collect::<rusqlite::Result<Vec<_>>>()?;
			Ok(ids)
		})
		.expect("query sessions");
	assert_eq!(sessions, vec![session_id.to_string()]);

	// And it says so, which is what the renderer refetches on.
	let emitted = changes.lock().unwrap();
	assert_eq!(emitted.len(), 1);
	assert_eq!(emitted[0].project_id, project.id);
	assert_eq!(emitted[0].session_ids, vec![session_id.to_string()]);
}

/// The sidebar row for the project with this display name.
fn row_id_for(db: &Db, display_name: &str) -> String {
	db.with(|conn| {
		Ok(conn.query_row(
			"SELECT r.id FROM sidebar_rows r
			   JOIN projects p ON p.id = r.project_id
			  WHERE p.display_name = ?1",
			params![display_name],
			|r| r.get::<_, String>(0),
		)?)
	})
	.expect("row id")
}

/// **The point of F25 slice 2:** the same repository, worked on under two Claude
/// identities, and both sets of sessions in the one project's list.
///
/// Before migration 0018 this could not be recorded at all — `UNIQUE (agent,
/// key)` rejected the second store's row, because Claude's directory name is
/// derived from the folder and both stores name it identically. The failure was
/// silent: the second profile's transcripts simply never appeared.
#[test]
fn two_profiles_over_one_repository_both_index_into_the_same_project() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let personal = tmp.path().join(".claude");
	let work = tmp.path().join(".claude-work");
	std::fs::create_dir_all(personal.join("projects")).expect("mkdir personal");
	std::fs::create_dir_all(work.join("projects")).expect("mkdir work");

	let cwd = make_folder(tmp.path(), "shared");
	add_project_in(&db, cwd.to_str().unwrap()).expect("add project");

	// One session in each store, for the same folder.
	let cwd_str = cwd.to_string_lossy();
	let line = |text: &str| {
		format!(
			r#"{{"type":"user","uuid":"u1","timestamp":"2026-01-01T00:00:00Z","cwd":"{cwd_str}","message":{{"role":"user","content":"{text}"}}}}"#
		)
	};
	write_session(
		&store_dir(&personal, &cwd),
		"aaaaaaaa-0000-4000-8000-000000000001",
		&[&line("personal")],
	);
	write_session(
		&store_dir(&work, &cwd),
		"aaaaaaaa-0000-4000-8000-000000000002",
		&[&line("work")],
	);

	// `ensure_default` claims the personal store; the second profile is created
	// the way Settings creates one.
	let (indexer, _) = make_indexer(db.clone(), personal.clone());
	db.with(|conn| {
		factorai_lib::services::profiles::create(
			conn,
			&factorai_lib::models::ProfileInput {
				name: "Work".into(),
				config_dir: work.to_string_lossy().into_owned(),
				agent: None,
			},
			0,
		)?;
		Ok(())
	})
	.expect("create the second profile");

	indexer.full_scan().expect("scan");

	db.with(|conn| {
		let discovered: i64 =
			conn.query_row("SELECT COUNT(*) FROM discovered_projects", [], |r| r.get(0)).unwrap();
		assert_eq!(discovered, 2, "one row per profile, same key in both");
		let project = list_projects_in(conn).expect("list")[0].clone();
		assert_eq!(project.session_count, 2, "both identities' sessions are in the project");
		Ok(())
	})
	.unwrap();
}

/// A profile whose config directory is gone — an unmounted volume, a rename —
/// **is skipped, and its sessions are not reaped**.
///
/// `reap_deleted` removes the row of any transcript it cannot find, so the
/// natural reading of "the directory is empty" would delete that profile's
/// entire index and its FTS rows on the next scan. A remount has to cost
/// nothing, which means an unreadable store and an empty one are different
/// answers.
#[test]
fn a_profile_whose_store_is_gone_keeps_its_sessions() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, _cwd, _project_dir, session_id) = fixture_one_session(tmp.path(), &db);

	let (indexer, _) = make_indexer(db.clone(), claude_dir.clone());
	indexer.full_scan().expect("scan");
	assert_eq!(counts(&db, &session_id), (1, 2), "indexed to begin with");

	// The whole store goes, as it does when an external volume is unplugged.
	std::fs::remove_dir_all(&claude_dir).expect("remove the store");
	indexer.full_scan().expect("scan with the store gone");

	assert_eq!(
		counts(&db, &session_id),
		(1, 2),
		"the row and its FTS entries survive a store that is merely unreachable"
	);
}

// ---------------------------------------------------------------------------
// Codex (F30): the second agent's store, read through the same indexer.
// ---------------------------------------------------------------------------

/// A Codex store built from `tests/fixtures/codex`, with the rollout's folder
/// rewritten to a real directory under the tempdir — `add_project` needs one —
/// and a Codex profile pointing at it. Returns (codex_dir, cwd, session_id).
fn fixture_codex_store(tmp: &Path, db: &Db) -> (PathBuf, PathBuf, String) {
	let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures/codex");
	let codex_dir = tmp.join(".codex");
	let cwd = make_folder(tmp, "pong");
	// The rollout contains the path both as a field and inside messages.
	// Keep Windows backslashes escaped in both places (F30).
	let escaped = serde_json::to_string(&cwd).expect("encode cwd");
	let day = codex_dir.join("sessions/2026/09/22");
	std::fs::create_dir_all(&day).expect("mkdir sessions");
	let mut session_id = String::new();
	for entry in std::fs::read_dir(fixture.join("sessions/2026/09/22")).expect("fixture day") {
		let src = entry.expect("entry").path();
		let body = std::fs::read_to_string(&src).expect("read rollout");
		std::fs::write(
			day.join(src.file_name().unwrap()),
			body.replace("/home/alice/code/pong", escaped.trim_matches('"')),
		)
		.expect("write rollout");
		session_id = factorai_lib::agents::codex::session_id_of(&src).expect("rollout id");
	}
	std::fs::copy(fixture.join("session_index.jsonl"), codex_dir.join("session_index.jsonl"))
		.expect("copy index");
	factorai_lib::services::profiles::ensure_default_for(db, "codex", &codex_dir)
		.expect("seed codex profile");
	add_project_in(db, cwd.to_str().unwrap()).expect("add project");
	(codex_dir, cwd, session_id)
}

#[test]
fn a_codex_store_is_discovered_and_its_thread_indexed_with_codexs_own_name() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let claude_dir = tmp.path().join(".claude");
	let (idx, changes) = make_indexer(db.clone(), claude_dir);
	let (codex_dir, cwd, session_id) = fixture_codex_store(tmp.path(), &db);

	idx.full_scan().expect("scan");

	// One folder, keyed by itself (F30 § "Discovery"), linked to the project.
	let (key, project_id): (String, Option<String>) = db
		.with(|conn| {
			Ok(conn.query_row(
				"SELECT d.key, d.project_id FROM discovered_projects d
				 JOIN profiles p ON p.id = d.profile_id WHERE p.agent = 'codex'",
				[],
				|r| Ok((r.get(0)?, r.get(1)?)),
			)?)
		})
		.expect("discovered");
	assert_eq!(Path::new(&key), cwd.as_path());
	assert_eq!(project_id.as_deref(), Some(only_project(&db).id.as_str()));

	// The row: Codex's auto-title as `ai`, the rollout's path recorded, the
	// prompt and the answer in search, the injected context in neither.
	let (title, kind, path, row_cwd): (String, String, Option<String>, Option<String>) = db
		.with(|conn| {
			Ok(conn.query_row(
				"SELECT title, title_kind, transcript_path, cwd FROM sessions WHERE id = ?1",
				params![session_id],
				|r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
			)?)
		})
		.expect("session row");
	assert_eq!(title, "Reply with pong");
	assert_eq!(kind, "ai");
	assert!(
		path.as_deref().is_some_and(|p| p.starts_with(codex_dir.to_str().unwrap())),
		"{path:?}"
	);
	assert_eq!(row_cwd.as_deref(), cwd.to_str());
	let bodies: Vec<(String, String)> = db
		.with(|conn| {
			let mut st = conn.prepare("SELECT role, body FROM messages WHERE session_id = ?1")?;
			let rows = st
				.query_map(params![session_id], |r| Ok((r.get(0)?, r.get(1)?)))?
				.collect::<Result<Vec<_>, _>>()?;
			Ok(rows)
		})
		.expect("messages");
	assert!(bodies.iter().any(|(r, b)| r == "user" && b == "Reply with exactly the word: pong"));
	assert!(bodies.iter().any(|(r, b)| r == "assistant" && b.contains("pong")));
	assert!(bodies.iter().all(|(_, b)| !b.contains("AGENTS.md instructions")));
	assert!(bodies.iter().all(|(_, b)| !b.contains("<environment_context>")));
	assert!(changes.lock().unwrap().iter().any(|c| c.session_ids.contains(&session_id)));

	// The summary names the agent, for the header mark of a session not live.
	// (Resolved outside `with`: a nested `with` waits on the writer forever.)
	let pid = only_project(&db).id;
	let summaries = db
		.with(|conn| factorai_lib::commands::sessions::list_sessions_in(conn, &pid))
		.expect("summaries");
	assert_eq!(summaries.len(), 1);
	assert_eq!(summaries[0].agent, "codex");

	// A second scan is a no-op, and a deleted rollout is reaped like any other.
	idx.full_scan().expect("rescan");
	assert_eq!(counts(&db, &session_id).0, 1);
	for p in factorai_lib::agents::codex::rollouts(&codex_dir) {
		std::fs::remove_file(p).expect("delete rollout");
	}
	idx.full_scan().expect("scan after delete");
	assert_eq!(counts(&db, &session_id), (0, 0));
}

#[test]
fn a_codex_image_title_uses_the_users_words_and_tracks_index_only_renames() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (idx, changes) = make_indexer(db.clone(), tmp.path().join(".claude"));
	let (codex_dir, _, session_id) = fixture_codex_store(tmp.path(), &db);
	let profile_id = db
		.with(|conn| factorai_lib::services::profiles::default_for(conn, "codex"))
		.expect("read profiles")
		.expect("Codex profile")
		.id;
	let index_path = codex_dir.join("session_index.jsonl");
	let title = || -> (String, String) {
		db.with(|conn| {
			Ok(conn.query_row(
				"SELECT title, title_kind FROM sessions WHERE id = ?1",
				params![session_id],
				|row| Ok((row.get(0)?, row.get(1)?)),
			)?)
		})
		.expect("session title")
	};
	let set_name = |name: &str| {
		let entry = serde_json::json!({"id": session_id, "thread_name": name});
		std::fs::write(&index_path, format!("{entry}\n")).expect("write thread index");
	};

	idx.full_scan().expect("initial scan");
	assert_eq!(title(), ("Reply with pong".into(), "ai".into()));
	changes.lock().expect("change events").clear();

	set_name(
		"<image name=[Image #1] path=\"/tmp/codex-clipboard-VU2vYq.png\"> </image> [Image #1] Fix the session title",
	);
	idx.scan_codex_names(&profile_id).expect("refresh after image title");
	assert_eq!(title(), ("Fix the session title".into(), "ai".into()));
	assert!(changes
		.lock()
		.expect("change events")
		.iter()
		.any(|c| c.session_ids.contains(&session_id)));

	set_name(
		"<image name=[Image #1] path=\"/tmp/codex-clipboard-VU2vYq.png\"> </image> [Image #1]",
	);
	idx.scan_codex_names(&profile_id).expect("refresh after marker-only title");
	assert_eq!(title(), ("Reply with exactly the word: pong".into(), "derived".into()));
}

/// F21. A Codex session that worked in a linked worktree says so, and one indexed
/// before that was read is recovered by the next scan, with nothing else about it
/// changed: the reply that was read stays read.
#[test]
fn a_codex_worktree_is_recovered_by_the_next_scan() {
	use factorai_lib::services::activity;

	let tmp = TempDir::new().expect("tempdir");
	let db = open_db(tmp.path());
	let (idx, _) = make_indexer(db.clone(), tmp.path().join(".claude"));
	let store = tmp.path().join(".codex");
	let day = store.join("sessions/2026/12/24");
	std::fs::create_dir_all(&day).expect("mkdir sessions");
	let cwd = make_folder(tmp.path(), "trees");
	let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
		.join("../../../tests/fixtures/codex/0.179.0/worktrees");
	for entry in std::fs::read_dir(fixture).expect("recordings") {
		let src = entry.expect("entry").path();
		let body = std::fs::read_to_string(&src).expect("read rollout");
		let body = body
			.replace("/home/alice/code/trees", cwd.to_str().expect("path"))
			// Later than the moment this database started to count replies (F10).
			.replace("\"timestamp\":\"2026-", "\"timestamp\":\"2099-");
		std::fs::write(day.join(src.file_name().expect("name")), body).expect("write rollout");
	}
	factorai_lib::services::profiles::ensure_default_for(&db, "codex", &store).expect("profile");
	add_project_in(&db, cwd.to_str().expect("path")).expect("add project");
	idx.full_scan().expect("first scan");
	for reply in db.read(activity::list).expect("unread") {
		assert!(db.with(|conn| activity::mark_viewed(conn, &reply)).expect("view"));
	}

	let rows = || {
		db.with(|conn| {
			let mut stmt = conn.prepare(
				"SELECT s.id, s.title, s.turn_count, s.touched_paths,
				        (SELECT group_concat(body, '|') FROM messages WHERE session_id = s.id)
				   FROM sessions s ORDER BY s.id",
			)?;
			let rows = stmt.query_map([], |r| {
				Ok((
					(r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?),
					r.get::<_, Option<String>>(3)?.unwrap_or_default(),
					r.get::<_, String>(4)?,
				))
			})?;
			Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
		})
		.expect("rows")
	};
	let first = rows();
	assert_eq!(first.len(), 2);
	for ((_, title, events), touched, messages) in &first {
		let touched: Vec<String> = serde_json::from_str(touched).expect("a json list");
		assert!(touched.last().is_some_and(|p| p.ends_with("maple/README.md")), "{touched:?}");
		// What the reader counted before it kept tool calls: two for the folder, one
		// for the turn, the prompt and the reply.
		assert_eq!(*events, 5);
		assert_eq!(title, "Make a worktree called maple and edit the readme there.");
		assert_eq!(messages, &format!("{title}|Maple is ready."));
	}

	// As the parser before this one left it: nothing found, and stamped as done.
	db.with_mut(|conn| {
		conn.execute("UPDATE sessions SET parse_version = 10, touched_paths = NULL", [])?;
		Ok(())
	})
	.expect("age the rows");
	idx.full_scan().expect("second scan");
	assert_eq!(rows(), first);
	assert!(db.read(activity::list).expect("list").is_empty(), "read stays read");

	// A resume appends to the same file, and only the tail is read.
	let id = &first[0].0 .0;
	let path = factorai_lib::agents::codex::transcript_path(&store, id).expect("rollout");
	let line = serde_json::json!({
		"timestamp": "2099-12-25T09:00:00Z", "type": "event_msg",
		"payload": { "type": "item_completed", "item": {
			"type": "CommandExecution", "command": ["/bin/zsh", "-lc", "git status"],
			"cwd": "file:///home/alice/worktrees/oak",
		}},
	});
	let body = std::fs::read_to_string(&path).expect("read");
	std::fs::write(&path, format!("{body}{line}\n")).expect("append");
	idx.full_scan().expect("tail scan");
	let after: Vec<String> = serde_json::from_str(&rows()[0].1).expect("a json list");
	assert!(after.iter().any(|p| p.ends_with("maple/README.md")), "{after:?}");
	assert_eq!(after.last().map(String::as_str), Some("/home/alice/worktrees/oak"));
}

/// macOS says nothing about a write to a file that stays open, and Codex keeps
/// its rollout open while it runs (F30 § "Discovery").
#[test]
fn a_live_codex_session_is_read_without_a_file_event() {
	use std::io::Write;

	let tmp = TempDir::new().expect("tempdir");
	let db = open_db(tmp.path());
	let (_, cwd, id) = fixture_codex_store(tmp.path(), &db);
	let live = Arc::new(Mutex::new(HashSet::new()));
	let (idx, changed) = make_indexer(db.clone(), tmp.path().join(".claude"));
	let ids = live.clone();
	let idx = idx.with_live_ids(Arc::new(move || ids.lock().unwrap().clone()));
	idx.full_scan().expect("scan");
	let scanned = changed.lock().unwrap().len();
	let touched = || touched_by(&db, &id);

	let path = factorai_lib::agents::codex::transcript_path(&tmp.path().join(".codex"), &id)
		.expect("rollout");
	let mut open = std::fs::OpenOptions::new().append(true).open(path).expect("open");
	open.write_all(codex_command_in("/home/alice/worktrees/oak").as_bytes()).expect("append");

	idx.scan_live_codex().expect("nothing is live");
	assert!(!touched().contains("oak"), "a session that is not running waits for its event");

	live.lock().unwrap().insert(id.clone());
	idx.scan_live_codex().expect("live scan");
	assert!(touched().contains("/home/alice/worktrees/oak"), "{}", touched());
	assert_eq!(changed.lock().unwrap().len(), scanned + 1);

	idx.scan_live_codex().expect("live scan");
	assert_eq!(changed.lock().unwrap().len(), scanned + 1, "an unchanged rollout is left alone");

	// It names no directory, and neither does the part of the file read with it.
	let line = serde_json::json!({
		"timestamp": "2099-12-25T09:00:01Z", "type": "response_item",
		"payload": { "type": "function_call", "name": "exec_command",
			"arguments": "{\"cmd\":\"cat /home/alice/worktrees/elm/README.md\"}" },
	});
	writeln!(open, "{line}").expect("append");
	idx.scan_live_codex().expect("live scan");
	let touched: Vec<String> = serde_json::from_str(&touched()).expect("a json list");
	assert!(touched[touched.len() - 2].ends_with("elm/README.md"), "{touched:?}");
	assert_eq!(touched.last().map(String::as_str), cwd.to_str());
}

/// A command Codex finished in a directory, as a line of its rollout.
fn codex_command_in(directory: &str) -> String {
	let line = serde_json::json!({
		"timestamp": "2099-12-25T09:00:00Z", "type": "event_msg",
		"payload": { "type": "item_completed", "item": {
			"type": "CommandExecution", "command": ["/bin/zsh", "-lc", "git status"],
			"cwd": format!("file://{directory}"),
		}},
	});
	format!("{line}\n")
}

fn touched_by(db: &Db, id: &str) -> String {
	db.with(|conn| {
		Ok(conn
			.query_row("SELECT touched_paths FROM sessions WHERE id = ?1", [id], |r| {
				r.get::<_, Option<String>>(0)
			})
			.unwrap_or_default())
	})
	.expect("read the row")
	.unwrap_or_default()
}

fn wait_for_touched(db: &Db, id: &str, path: &str) {
	let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
	while !touched_by(db, id).contains(path) {
		assert!(std::time::Instant::now() < deadline, "{path} was never read");
		std::thread::sleep(std::time::Duration::from_millis(100));
	}
}

/// The watcher itself asks (F30 § "Discovery"). The rollout is outside every watched
/// root, so on no platform does an event help.
#[test]
fn the_watcher_polls_a_live_codex_session() {
	use std::io::Write;

	let tmp = TempDir::new().expect("tempdir");
	let db = open_db(tmp.path());
	let (codex, _, id) = fixture_codex_store(tmp.path(), &db);
	let live = id.clone();
	let (idx, _) = make_indexer(db.clone(), tmp.path().join(".claude"));
	let idx = idx.with_live_ids(Arc::new(move || HashSet::from([live.clone()])));
	idx.full_scan().expect("scan");

	let path = factorai_lib::agents::codex::transcript_path(&codex, &id).expect("rollout");
	let unwatched = tmp.path().join(path.file_name().expect("name"));
	std::fs::rename(&path, &unwatched).expect("move the rollout");
	db.with(|conn| {
		let to = unwatched.to_str().expect("path");
		Ok(conn.execute("UPDATE sessions SET transcript_path = ?1 WHERE id = ?2", [to, &id])?)
	})
	.expect("follow the move");

	factorai_lib::services::watcher::spawn(Arc::new(idx), Default::default());
	let mut open = std::fs::OpenOptions::new().append(true).open(&unwatched).expect("open");
	open.write_all(codex_command_in("/home/alice/worktrees/oak").as_bytes()).expect("append");
	wait_for_touched(&db, &id, "/home/alice/worktrees/oak");
}

/// Codex creates the file, asks git about the folder and only then writes the first
/// line. On macOS the one event is for the empty file.
#[test]
fn a_codex_session_whose_first_line_comes_late_is_still_read() {
	use std::io::Write;

	let tmp = TempDir::new().expect("tempdir");
	// As macOS names it in an event.
	let root = tmp.path().canonicalize().expect("canonical tempdir");
	let db = open_db(&root);
	let (codex, _, id) = fixture_codex_store(&root, &db);
	let path = factorai_lib::agents::codex::transcript_path(&codex, &id).expect("rollout");
	let body = std::fs::read_to_string(&path).expect("read");
	std::fs::remove_file(&path).expect("not written yet");
	let (idx, _) = make_indexer(db.clone(), root.join(".claude"));
	factorai_lib::services::watcher::spawn(Arc::new(idx), Default::default());
	std::thread::sleep(std::time::Duration::from_millis(500));

	let mut open = std::fs::File::create(&path).expect("create");
	std::thread::sleep(std::time::Duration::from_millis(2500));
	open.write_all(body.as_bytes()).expect("write");
	open.write_all(codex_command_in("/home/alice/worktrees/oak").as_bytes()).expect("append");
	wait_for_touched(&db, &id, "/home/alice/worktrees/oak");
}

/// The poll and a scan are on two threads and can reach one rollout together.
#[test]
fn two_scans_at_once_read_the_new_part_once() {
	use std::io::Write;

	let tmp = TempDir::new().expect("tempdir");
	let db = open_db(tmp.path());
	let (codex, _, id) = fixture_codex_store(tmp.path(), &db);
	let live = id.clone();
	let (idx, _) = make_indexer(db.clone(), tmp.path().join(".claude"));
	let idx = idx.with_live_ids(Arc::new(move || HashSet::from([live.clone()])));
	idx.full_scan().expect("scan");
	let messages = || counts(&db, &id).1;
	let before = messages();

	let path = factorai_lib::agents::codex::transcript_path(&codex, &id).expect("rollout");
	let line = serde_json::json!({
		"timestamp": "2099-12-25T09:00:00Z", "type": "response_item",
		"payload": { "type": "message", "role": "assistant",
			"content": [{ "type": "output_text", "text": "Another oak." }] },
	});
	let mut open = std::fs::OpenOptions::new().append(true).open(path).expect("open");
	open.write_all(format!("{line}\n").repeat(2000).as_bytes()).expect("append");
	let start = std::sync::Barrier::new(4);
	std::thread::scope(|scope| {
		for _ in 0..4 {
			scope.spawn(|| {
				start.wait();
				idx.scan_live_codex().expect("scan");
			});
		}
	});
	assert_eq!(messages(), before + 2000);
}

#[test]
fn unread_codex_replies_use_the_rollout_id_and_follow_its_lifetime() {
	use factorai_lib::services::activity;
	use std::io::Write;

	let tmp = TempDir::new().expect("tempdir");
	let db = open_db(tmp.path());
	let (idx, _) = make_indexer(db.clone(), tmp.path().join(".claude"));
	let (codex, _, id) = fixture_codex_store(tmp.path(), &db);
	idx.full_scan().expect("scan");
	let path = factorai_lib::agents::codex::rollouts(&codex).pop().expect("rollout");
	let mut file = std::fs::OpenOptions::new().append(true).open(&path).expect("open");
	file.write_all(br#"
{"type":"response_item","timestamp":"2099-01-01T12:00:00Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"finished the review"}]}}
"#).expect("append");
	idx.full_scan().expect("rescan");
	let a = db.read(activity::list).expect("list").pop().expect("unread");
	assert_eq!(a.session_id, id);
	assert_eq!(a.project_id, only_project(&db).id);
	assert_eq!(
		db.read(|c| activity::reply(c, &a)).expect("reply").as_deref(),
		Some("finished the review")
	);
	std::fs::remove_file(path).expect("delete");
	idx.full_scan().expect("reap");
	assert!(db.read(activity::list).expect("list").is_empty());
	assert!(!db.with(|c| activity::mark_viewed(c, &a)).expect("gone"));
}

#[test]
fn codex_children_stay_read_only_even_when_cached_as_independent_sessions() -> anyhow::Result<()> {
	use factorai_lib::{agents::codex, commands::sessions::list_sessions_in, services::activity};
	use serde_json::json;
	let tmp = TempDir::new()?;
	let db = open_db(tmp.path());
	let (idx, _) = make_indexer(db.clone(), tmp.path().join(".claude"));
	let (store, cwd, parent) = fixture_codex_store(tmp.path(), &db);
	let child = "aaaa0000-0000-4000-8000-000000000001";
	let legacy = "bbbb0000-0000-4000-8000-000000000002";
	let fork = "cccc0000-0000-4000-8000-000000000003";
	let orphan = "dddd0000-0000-4000-8000-000000000004";
	for (id, mut payload) in [
		(child, json!({"parent_thread_id":parent})),
		(
			legacy,
			json!({"source":{"subagent":{"thread_spawn":{"parent_thread_id":parent,"depth":1}}}}),
		),
		(fork, json!({"source":"cli","forked_from_id":parent})),
		(orphan, json!({"thread_source":"subagent","session_id":orphan})),
	] {
		payload["id"] = json!(id);
		payload["cwd"] = json!(cwd);
		let meta = json!({"type":"session_meta","payload":payload});
		let question = json!({"type":"response_item","timestamp":"2099-01-01T12:00:00Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Review the same change"}]}});
		let reply = json!({"type":"response_item","timestamp":"2099-01-01T12:01:00Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Review complete"}]}});
		let path = store
			.join("sessions/2026/09/22")
			.join(format!("rollout-2026-09-22T16-11-31-{id}.jsonl"));
		std::fs::write(path, format!("{meta}\n{question}\n{reply}\n"))?;
	}
	idx.full_scan()?;
	let project = only_project(&db);
	let check = || -> anyhow::Result<()> {
		let rows = db.read(|c| list_sessions_in(c, &project.id))?;
		let row = |id: &str| rows.iter().find(|r| r.id == id).expect("indexed");
		assert_eq!(row(child).subagent_of.as_deref(), Some(parent.as_str()));
		assert_eq!(row(legacy).subagent_of.as_deref(), Some(parent.as_str()));
		assert!(row(orphan).subagent_of.is_some());
		assert!(row(fork).subagent_of.is_none());
		assert_eq!(row(fork).title, row(child).title);
		assert_eq!(only_project(&db).session_count, 2);
		assert_eq!(codex::folder_stats(&store)[cwd.to_str().expect("path")].0, 2);
		assert!(codex::find_by_prefix(&store, "aaaa0000", &cwd).is_none());
		let unread = db.read(activity::list)?;
		assert_eq!(unread.iter().map(|r| r.session_id.as_str()).collect::<Vec<_>>(), [fork]);
		Ok(())
	};
	check()?;
	// Reproduce a previous release's rows without touching the file or
	// invalidating the parse cache. Even the saved reply must be repaired.
	db.with(|c| {
		c.execute("UPDATE sessions SET subagent_of=NULL WHERE id=?1", [child])?;
		c.execute(
			"INSERT INTO session_activity(session_id,activity_at,activity_turn,message_id)
			 SELECT session_id,1,1,id FROM messages WHERE session_id=?1 AND role='assistant'",
			[child],
		)?;
		Ok(())
	})?;
	assert_eq!(db.read(activity::list)?.len(), 2);
	idx.full_scan()?;
	check()?;
	idx.full_scan()?;
	check()
}

/// `session key source workspace`, in order.
fn issue_keys(db: &Db) -> Vec<String> {
	db.with(|conn| {
		let sql = "SELECT session_id || ' ' || key || ' ' || source || ' ' || workspace_key
			FROM session_issue_keys ORDER BY 1";
		let rows = conn.prepare(sql)?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
		Ok(rows)
	})
	.expect("keys")
}

#[test]
fn the_keys_a_session_names_are_noted_and_announced_once() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, store, _) = fixture_one_session(tmp.path(), &db);
	let (indexer, changes) = make_indexer(db.clone(), claude_dir);
	let cwd = cwd.to_string_lossy();
	let line = |kind: &str, branch: &str, text: &str| {
		format!(
			r#"{{"type":"{kind}","timestamp":"2026-01-01T00:00:00Z","cwd":"{cwd}","gitBranch":"{branch}","message":{{"role":"{kind}","content":"{text}"}}}}"#
		)
	};
	let url = "https://linear.app/acme/issue";
	let mut lines = vec![
		line("user", "main", &format!("Do {url}/BIL-1/title and BIL-2")),
		line("assistant", "feat/bil-3-x", &format!("See {url}/BIL-4")),
	];
	let write = |lines: &[String]| {
		write_session(&store, "s", &lines.iter().map(String::as_str).collect::<Vec<_>>());
	};
	write(&lines);
	// Its own prompt is the agent's, and names nothing.
	let agents = store.join("s/subagents");
	std::fs::create_dir_all(&agents).expect("mkdir");
	write_session(&agents, "agent-1", &[&line("user", "main", &format!("Do {url}/BIL-5"))]);
	let announced = || changes.lock().unwrap().drain(..).any(|c| c.issues);

	indexer.full_scan().expect("scan");
	assert_eq!(issue_keys(&db), ["s BIL-1 prompt acme", "s BIL-3 branch "]);
	assert!(announced());

	lines.push(line("user", "feat/bil-3-x", &format!("Again {url}/BIL-1")));
	write(&lines);
	indexer.full_scan().expect("scan");
	assert_eq!(issue_keys(&db).len(), 2);
	assert!(!announced(), "nothing new to ask Linear");

	lines.push(line("user", "feat/bil-3-x", &format!("Now {url}/BIL-6.")));
	write(&lines);
	indexer.full_scan().expect("scan");
	assert_eq!(issue_keys(&db).len(), 3);
	assert!(announced(), "a new key in the tail");
}

#[test]
fn a_codex_thread_names_the_branch_it_started_on() {
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (indexer, _) = make_indexer(db.clone(), tmp.path().join(".claude"));
	let (codex_dir, _cwd, session_id) = fixture_codex_store(tmp.path(), &db);
	let day = codex_dir.join("sessions/2026/09/22");
	let rollout = std::fs::read_dir(day).expect("day").next().expect("one").expect("entry").path();
	let body = std::fs::read_to_string(&rollout).expect("read");
	let (first, rest) = body.split_once('\n').expect("lines");
	let mut meta: serde_json::Value = serde_json::from_str(first).expect("meta");
	meta["payload"]["git"] = serde_json::json!({ "branch": "ada/bil-7-codex" });
	std::fs::write(&rollout, format!("{meta}\n{rest}")).expect("write");

	indexer.full_scan().expect("scan");
	assert_eq!(issue_keys(&db), [format!("{session_id} BIL-7 branch ")]);
}

/// Make `main` a repository on `bil-1-main`, with a linked worktree on
/// `feat/bil-9-x` at `tree`.
fn add_worktree(main: &Path, tree: &Path) {
	let git = |args: &[&str]| {
		let status = std::process::Command::new("git").arg("-C").arg(main).args(args).output();
		assert!(status.expect("git").status.success(), "{args:?}");
	};
	git(&["init", "-q", "-b", "bil-1-main"]);
	let who = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
	git(&[&who[..], &["commit", "-q", "--allow-empty", "-m", "x"]].concat());
	git(&["worktree", "add", "-q", "-b", "feat/bil-9-x", tree.to_str().expect("utf-8")]);
}

/// An agent that works on a worktree by absolute path has another branch in its
/// transcript than the one its work is on.
#[test]
fn the_branch_of_the_worktree_a_session_works_in_is_noted() {
	use factorai_lib::services::{issue_keys::remember_worktree, sessions};
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, _store, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	let tree = tmp.path().canonicalize().expect("tmp").join("trees/x");
	add_worktree(&cwd, &tree);
	indexer.full_scan().expect("scan");
	let note = || remember_worktree(&db, &session_id, 5).expect("note");

	note();
	assert!(issue_keys(&db).is_empty(), "the main checkout's branch now is not the session's");
	// An edit in the worktree, by absolute path. The human's pick of the main
	// checkout outranks it, as it does in the panel.
	let edited = serde_json::json!([tree.join("src/lib.rs"), "/dev/null"]).to_string();
	db.with(|conn| {
		let sql = "UPDATE sessions SET touched_paths = ?2 WHERE id = ?1";
		conn.execute(sql, [&session_id, &edited])?;
		Ok(())
	})
	.expect("touch");
	let pick = |path: &Path| {
		sessions::set_worktree(&db, &session_id, path.to_str().expect("utf-8"), 1).expect("pick")
	};
	pick(&cwd);
	note();
	assert!(issue_keys(&db).is_empty(), "the main checkout was chosen");
	sessions::clear_worktree(&db, &session_id).expect("clear");
	note();
	assert_eq!(issue_keys(&db), [format!("{session_id} BIL-9 branch ")]);
}

/// Git names a checkout by its resolved path, and an agent by the path it was
/// given: with `/home/me` a link to `/var/home/me`, the two never share a prefix
/// (F21, #217).
#[cfg(unix)]
#[test]
fn a_worktree_reached_through_a_symlink_gives_its_branch_too() {
	use factorai_lib::services::issue_keys::remember_worktree;
	let tmp = TempDir::new().unwrap();
	let db = open_db(tmp.path());
	let (claude_dir, cwd, _store, session_id) = fixture_one_session(tmp.path(), &db);
	let (indexer, _) = make_indexer(db.clone(), claude_dir);
	let base = tmp.path().canonicalize().expect("tmp");
	add_worktree(&cwd, &base.join("trees/x"));
	std::os::unix::fs::symlink(base.join("trees"), base.join("link")).expect("link");
	std::fs::create_dir(base.join("trees/x/src")).expect("src");
	// Inside the worktree, and leading out of it.
	std::os::unix::fs::symlink(&cwd, base.join("trees/x/out")).expect("link out");
	indexer.full_scan().expect("scan");

	let linked = |path: &str| base.join("link/x").join(path).to_string_lossy().into_owned();
	let noted = |touched: &[String], last_cwd: &str| {
		let touched = serde_json::to_string(touched).expect("json");
		db.with(|conn| {
			conn.execute("DELETE FROM session_issue_keys", [])?;
			let sql = "UPDATE sessions SET touched_paths = ?2, last_cwd = ?3 WHERE id = ?1";
			conn.execute(sql, params![session_id, touched, last_cwd])?;
			Ok(())
		})
		.expect("signals");
		remember_worktree(&db, &session_id, 5).expect("note");
		issue_keys(&db)
	};
	let cwd = cwd.to_string_lossy();
	let found = [format!("{session_id} BIL-9 branch ")];
	assert_eq!(noted(&[linked("src")], &cwd), found, "a path its tools named");
	assert_eq!(noted(&[], &linked("src")), found, "its last directory");
	let out = base.join("trees/x/out").to_string_lossy().into_owned();
	assert!(noted(&[out], &cwd).is_empty(), "a link that leaves the worktree");
	// Nothing there to resolve, so both compare as written.
	let gone = base.join("trees/x/gone.rs").to_string_lossy().into_owned();
	assert_eq!(noted(std::slice::from_ref(&gone), &cwd), found, "a file that is gone");
	assert_eq!(noted(&[], &gone), found, "a directory that is gone");
}
