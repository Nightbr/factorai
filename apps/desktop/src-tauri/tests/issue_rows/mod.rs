//! The rows the issue tests start from, whichever tracker they are about.

use factorai_lib::db::Db;
use factorai_lib::models::IssueSource;
use factorai_lib::services::{issue_keys, profiles};

/// A project with one session, the least that `sessions` needs.
pub fn index_session(db: &Db, project: &str, id: &str, title: &str) {
	let store = std::path::Path::new("/nonexistent-store");
	let profile = profiles::ensure_default(db, store).expect("default profile");
	db.with(|conn| {
		conn.execute(
			"INSERT OR IGNORE INTO projects(id, real_path, display_name, opened_at)
			 VALUES (?1, '/code/' || ?1, ?1, 0)",
			[project],
		)?;
		conn.execute(
			"INSERT INTO discovered_projects(profile_id, key, real_path, project_id)
			 VALUES (?1, ?2, '/code/' || ?3, ?3)",
			[&profile.id, id, project],
		)?;
		conn.execute(
			"INSERT INTO sessions(id, discovered_id, title, created_at, updated_at, turn_count,
			                      file_mtime, file_size)
			 VALUES (?1, (SELECT id FROM discovered_projects WHERE key = ?1), ?2, 0, 0, 0, 0, 0)",
			[id, title],
		)?;
		Ok(())
	})
	.expect("index a session");
}

/// What the indexer would have noted for a session.
pub fn named(db: &Db, id: &str, of: &[(&str, IssueSource, &str)]) {
	let named = of.iter().zip(1..).map(|((key, source, workspace), at)| {
		let (key, workspace_key) = ((*key).to_owned(), (*workspace).to_owned());
		(issue_keys::Named { key, source: *source, workspace_key }, at)
	});
	db.with_mut(|conn| {
		let tx = conn.transaction()?;
		issue_keys::remember(&tx, id, &named.collect())?;
		tx.commit()?;
		Ok(())
	})
	.expect("remember");
}
