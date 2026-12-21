//! The `settings` table — the half of F11's preferences that Rust reads
//! (ADR-0013).
//!
//! Two operations over one key/value table, keyed by `SettingKey` rather than a
//! free string (see `models::SettingKey`). Preferences only the renderer reads
//! are not here: they live in `prefsStore` on localStorage, because localStorage
//! is synchronous and a width or a switch that arrives a tick after first paint
//! flashes its default.
//!
//! **The value is a `String`, and absent means unset.** Not a JSON value: every
//! key so far is a scalar, and the one thing a JSON column would buy — a
//! structured preference — is exactly what belongs in `prefsStore` instead.
//! `set(key, None)` deletes the row, which is how the settings UI clears the
//! Claude binary override and returns to auto-detection. An empty string is a
//! *set* value that happens to be empty, and would break the probe, so callers
//! that read a text field hand `None` for a blank one.

use std::path::PathBuf;

use rusqlite::{Connection, OptionalExtension};

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::models::SettingKey;

/// One setting's value, or `None` when no row exists.
pub fn get(conn: &Connection, key: SettingKey) -> AppResult<Option<String>> {
	let value = conn
		.query_row("SELECT value FROM settings WHERE key = ?1", [key.column()], |row| row.get(0))
		.optional()?;
	Ok(value)
}

/// Write one setting, or delete it when `value` is `None`.
pub fn set(conn: &Connection, key: SettingKey, value: Option<&str>) -> AppResult<()> {
	match value {
		Some(v) => {
			conn.execute(
				"INSERT INTO settings(key, value) VALUES (?1, ?2)
				 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
				[key.column(), v],
			)?;
		}
		None => {
			conn.execute("DELETE FROM settings WHERE key = ?1", [key.column()])?;
		}
	}
	Ok(())
}

/// The user's binary override for one agent, for the spawn path and the CLI
/// probe (F11, F30).
///
/// **Swallows a read failure into `None`.** This sits in front of
/// `find_agent_binary`, whose whole job is to answer "where is the binary"
/// without a database — so a settings table we cannot read means "nothing
/// overridden", and the three-tier probe still spawns a session. Failing the
/// spawn instead would turn a broken preference into a broken app.
pub fn binary_override(db: &Db, agent: &str) -> Option<PathBuf> {
	db.with(|conn| get(conn, binary_key(agent)?)).ok().flatten().map(PathBuf::from)
}

/// Which `SettingKey` holds an agent's override — one variant per agent (F30).
fn binary_key(agent: &str) -> AppResult<SettingKey> {
	match agent {
		crate::agents::CLAUDE => Ok(SettingKey::ClaudeBinaryPath),
		crate::agents::CODEX => Ok(SettingKey::CodexBinaryPath),
		other => Err(AppError::InvalidInput(format!("unknown agent {other}"))),
	}
}

/// `binary_override` for Claude — the callers that predate F30.
pub fn claude_binary_override(db: &Db) -> Option<PathBuf> {
	binary_override(db, crate::agents::CLAUDE)
}

/// The user's `gh` override (F33, ADR-0082). Swallows a read failure into
/// `None` for the reason `binary_override` does: an unreadable preference
/// means "probe", not "broken".
pub fn gh_binary_override(db: &Db) -> Option<PathBuf> {
	db.with(|conn| get(conn, SettingKey::GhBinaryPath)).ok().flatten().map(PathBuf::from)
}

/// The user's `glab` override, read the same way (F33, ADR-0082).
pub fn glab_binary_override(db: &Db) -> Option<PathBuf> {
	db.with(|conn| get(conn, SettingKey::GlabBinaryPath)).ok().flatten().map(PathBuf::from)
}

/// Which agent a project with no assigned profile runs (F30 § "Which agent a
/// project runs", rule 3). An unset or unknown value is Claude: a value no
/// release ever wrote is not a reason to refuse every new session.
pub fn default_agent(db: &Db) -> &'static str {
	let value = db.with(|conn| get(conn, SettingKey::AgentDefault)).ok().flatten();
	value
		.as_deref()
		.and_then(crate::agents::descriptor)
		.map(|d| d.id)
		.unwrap_or_else(crate::agents::default_id)
}

#[cfg(test)]
mod tests {
	use super::*;
	use tempfile::TempDir;

	fn db() -> (TempDir, Db) {
		let tmp = TempDir::new().unwrap();
		let db = Db::open(&tmp.path().join("data")).expect("open db");
		(tmp, db)
	}

	#[test]
	fn round_trips_a_value() {
		let (_tmp, db) = db();
		db.with(|conn| {
			assert_eq!(get(conn, SettingKey::ClaudeBinaryPath)?, None);
			set(conn, SettingKey::ClaudeBinaryPath, Some("/opt/homebrew/bin/claude"))?;
			assert_eq!(
				get(conn, SettingKey::ClaudeBinaryPath)?.as_deref(),
				Some("/opt/homebrew/bin/claude")
			);
			// Writing again replaces rather than failing the primary key.
			set(conn, SettingKey::ClaudeBinaryPath, Some("/usr/local/bin/claude"))?;
			assert_eq!(
				get(conn, SettingKey::ClaudeBinaryPath)?.as_deref(),
				Some("/usr/local/bin/claude")
			);
			Ok(())
		})
		.unwrap();
	}

	#[test]
	fn none_deletes_the_row() {
		let (_tmp, db) = db();
		db.with(|conn| {
			set(conn, SettingKey::ClaudeBinaryPath, Some("/tmp/claude"))?;
			set(conn, SettingKey::ClaudeBinaryPath, None)?;
			// Not an empty string: unset has to be distinguishable, because it is
			// what sends the spawn path back to the three-tier probe.
			assert_eq!(get(conn, SettingKey::ClaudeBinaryPath)?, None);
			let rows: i64 =
				conn.query_row("SELECT count(*) FROM settings", [], |r| r.get(0)).unwrap();
			assert_eq!(rows, 0);
			Ok(())
		})
		.unwrap();
	}

	#[test]
	fn deleting_something_never_set_is_not_an_error() {
		let (_tmp, db) = db();
		db.with(|conn| set(conn, SettingKey::ClaudeBinaryPath, None)).unwrap();
	}

	#[test]
	fn claude_binary_override_reads_the_setting() {
		let (_tmp, db) = db();
		assert_eq!(claude_binary_override(&db), None);
		db.with(|conn| set(conn, SettingKey::ClaudeBinaryPath, Some("/tmp/claude"))).unwrap();
		assert_eq!(claude_binary_override(&db), Some(PathBuf::from("/tmp/claude")));
	}
}
