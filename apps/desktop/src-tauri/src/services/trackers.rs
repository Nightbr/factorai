//! Which issue tracker a project uses, and where its issues are (F34, ADR-0095).
//!
//! A choice is stored, for a project or for the app; what it comes to is worked
//! out each time, because a forge's repository is the project's remote and a
//! remote can change.

use std::path::PathBuf;

use rusqlite::{Connection, OptionalExtension as _};

use crate::db::Db;
use crate::error::AppResult;
use crate::models::{ProjectTracker, SettingKey, Tracker, TrackerChoice};
use crate::services::forge_issues::{self, Repository};
use crate::services::{forge, linear, settings};

/// The tracker of a project that chose none: the setting, or Linear once it is
/// connected. Derived rather than written on connecting, so that disconnecting
/// undoes it and an explicit choice is never overwritten.
pub fn default_choice(conn: &Connection) -> AppResult<TrackerChoice> {
	let chosen = settings::get(conn, SettingKey::IssuesDefaultTracker)?;
	if let Some(choice) = chosen.as_deref().and_then(TrackerChoice::parse) {
		return Ok(choice);
	}
	Ok(match linear::stored(conn)? {
		Some(_) => TrackerChoice::Linear,
		None => TrackerChoice::None,
	})
}

fn own_choice(conn: &Connection, project_id: &str) -> AppResult<Option<TrackerChoice>> {
	let sql = "SELECT tracker FROM project_trackers WHERE project_id = ?1";
	let own: Option<String> = conn.query_row(sql, [project_id], |row| row.get(0)).optional()?;
	Ok(own.as_deref().and_then(TrackerChoice::parse))
}

/// A project's own choice, or `None` for the app's default.
pub fn set_choice(
	conn: &Connection,
	project_id: &str,
	tracker: Option<TrackerChoice>,
) -> AppResult<()> {
	match tracker {
		Some(tracker) => conn.execute(
			"INSERT INTO project_trackers(project_id, tracker) VALUES (?1, ?2)
			 ON CONFLICT(project_id) DO UPDATE SET tracker = excluded.tracker",
			[project_id, tracker.as_str()],
		)?,
		None => conn.execute("DELETE FROM project_trackers WHERE project_id = ?1", [project_id])?,
	};
	Ok(())
}

/// Where a project's issues are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
	/// Nowhere: no Issues tab.
	Nowhere,
	Linear,
	Forge(Repository),
	/// This forge was chosen **for this project**, which has no remote there. The
	/// tab stays, to say so. The app's default asks for no explanation: the
	/// project is one of the many it does not fit.
	NoRepository(Tracker),
}

impl Source {
	pub fn tracker(&self) -> Option<Tracker> {
		match self {
			Source::Nowhere => None,
			Source::Linear => Some(Tracker::Linear),
			Source::Forge(repository) => Some(repository.tracker),
			Source::NoRepository(tracker) => Some(*tracker),
		}
	}
}

impl From<Source> for ProjectTracker {
	fn from(source: Source) -> Self {
		let tracker = source.tracker();
		let repository = match source {
			Source::Forge(repository) => Some(repository.path),
			_ => None,
		};
		ProjectTracker { tracker, repository }
	}
}

/// Whether [`source`] may run a CLI to learn whose host an unknown one is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hosts {
	/// It spawns `gh auth status`, at most every ten minutes, so this is for the
	/// blocking pool.
	Ask,
	/// What was learned before. Never waits, so an Enterprise host nobody has
	/// asked about yet is on no forge.
	Known,
}

pub fn source(db: &Db, project_id: &str, hosts: Hosts) -> AppResult<Source> {
	let (own, choice, folder) = db.read(|conn| {
		let own = own_choice(conn, project_id)?;
		let choice = match own {
			Some(own) => own,
			None => default_choice(conn)?,
		};
		let sql = "SELECT real_path FROM projects WHERE id = ?1";
		let folder: Option<String> =
			conn.query_row(sql, [project_id], |row| row.get(0)).optional()?;
		Ok((own, choice, folder))
	})?;
	let tracker = match choice {
		TrackerChoice::None => return Ok(Source::Nowhere),
		TrackerChoice::Linear => return Ok(Source::Linear),
		TrackerChoice::GitHub => Tracker::GitHub,
	};
	let gh = || settings::gh_binary_override(db);
	Ok(match folder.and_then(|folder| repository_on_github(&folder, hosts, gh)) {
		Some(repository) => Source::Forge(forge_issues::present(repository)),
		None if own.is_some() => Source::NoRepository(tracker),
		None => Source::Nowhere,
	})
}

fn repository_on_github(
	folder: &str,
	hosts: Hosts,
	gh: impl Fn() -> Option<PathBuf>,
) -> Option<Repository> {
	let remotes = forge::issue_remotes(folder);
	let known = || {
		let remote = remotes.iter().find(|remote| forge::is_github_host(&remote.host))?;
		// `ssh.github.com` is SSH over 443, and its issues are on `github.com`.
		let host = if remote.host.ends_with(".github.com") { "github.com" } else { &remote.host };
		let path = remote.path.clone();
		Some(Repository { tracker: Tracker::GitHub, host: host.to_owned(), path })
	};
	known().or_else(|| {
		let may_ask = hosts == Hosts::Ask && !remotes.is_empty();
		(may_ask && forge::refresh_hosts(gh().as_deref())).then(known).flatten()
	})
}
