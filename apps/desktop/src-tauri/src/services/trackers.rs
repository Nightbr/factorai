//! Which issue tracker a project uses, and where its issues are (F34, ADR-0096).
//!
//! A choice is stored, for a project or for the app; what it comes to is worked
//! out each time, because a forge's repository is the project's remote and a
//! remote can change.

use rusqlite::{Connection, OptionalExtension as _};

use crate::db::Db;
use crate::error::AppResult;
use crate::models::{ProjectTracker, SettingKey, Tracker, TrackerChoice};
use crate::services::forge::{self, ForgeRemote};
use crate::services::forge_issues::{self, Repository};
use crate::services::{glab, linear, settings};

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
	/// project is one of the many it does not fit. `unknown` is the host of a
	/// remote that is on no forge we know: it may be this one, not signed in to.
	NoRepository {
		tracker: Tracker,
		unknown: Option<String>,
	},
}

impl Source {
	pub fn tracker(&self) -> Option<Tracker> {
		match self {
			Source::Nowhere => None,
			Source::Linear => Some(Tracker::Linear),
			Source::Forge(repository) => Some(repository.tracker),
			Source::NoRepository { tracker, .. } => Some(*tracker),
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
	/// It spawns `gh auth status` or `glab`'s, each at most every ten minutes, so
	/// this is for the blocking pool.
	Ask,
	/// What was learned before. Never waits, so an Enterprise or self-managed
	/// host nobody has asked about yet is on no forge.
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
	let on: &[Tracker] = match choice {
		TrackerChoice::None => return Ok(Source::Nowhere),
		TrackerChoice::Linear => return Ok(Source::Linear),
		TrackerChoice::GitHub => &[Tracker::GitHub],
		TrackerChoice::GitLab => &[Tracker::GitLab],
		TrackerChoice::ByRemote => &[Tracker::GitHub, Tracker::GitLab],
	};
	let remotes = folder.map(|folder| forge::issue_remotes(&folder)).unwrap_or_default();
	Ok(match (repository(db, &remotes, on, hosts), on) {
		(Some(repository), _) => Source::Forge(forge_issues::present(repository)),
		(None, [tracker]) if own.is_some() => {
			let unknown =
				remotes.into_iter().map(|remote| remote.host).find(|host| is_unknown(host));
			Source::NoRepository { tracker: *tracker, unknown }
		}
		(None, _) => Source::Nowhere,
	})
}

fn is_unknown(host: &str) -> bool {
	!forge::is_github_host(host) && !glab::is_gitlab_host(host)
}

/// The likeliest of the remotes that is on one of these forges.
fn repository(
	db: &Db,
	remotes: &[ForgeRemote],
	on: &[Tracker],
	hosts: Hosts,
) -> Option<Repository> {
	let is_on = |remote: &ForgeRemote, tracker: Tracker| match tracker {
		Tracker::GitHub => forge::is_github_host(&remote.host),
		Tracker::GitLab => glab::is_gitlab_host(&remote.host),
		Tracker::Linear => false,
	};
	let of = |remote: &ForgeRemote| on.iter().copied().find(|tracker| is_on(remote, *tracker));
	if hosts == Hosts::Ask {
		for tracker in on {
			// A likelier remote on a host nobody knows may be the one, so a match
			// further down does not settle it.
			let first =
				remotes.iter().find(|remote| of(remote).is_some() || is_unknown(&remote.host));
			if first.is_none_or(|remote| of(remote).is_some()) {
				break;
			}
			match tracker {
				Tracker::GitHub => forge::refresh_hosts(
					settings::gh_binary_override(db).as_deref(),
					forge::HOST_RECHECK,
				),
				Tracker::GitLab => glab::refresh_hosts(
					settings::glab_binary_override(db).as_deref(),
					forge::HOST_RECHECK,
				),
				Tracker::Linear => false,
			};
		}
	}
	remotes.iter().find_map(|remote| {
		let tracker = of(remote)?;
		// `ssh.github.com` and `altssh.gitlab.com` are SSH over 443, and their
		// issues are on the forge's own host.
		let own = ["github.com", "gitlab.com"]
			.into_iter()
			.find(|own| remote.host.strip_suffix(own).is_some_and(|sub| sub.ends_with('.')));
		let host = own.unwrap_or(&remote.host).to_owned();
		Some(Repository { tracker, host, path: remote.path.clone() })
	})
}
