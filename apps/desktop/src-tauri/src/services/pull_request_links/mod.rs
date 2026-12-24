//! The pull requests linked to a session (F33, ADR-0101): what a URL names, and
//! the rows. Which ones a transcript links is [`transcript`]'s, and what their
//! forges say of them is [`ask`]'s.
//!
//! **A link is factorai's own fact, and the pull request is not stored.** Like
//! the ones on a branch, it is read from its forge each time.

mod ask;
mod transcript;

use rusqlite::{params, Connection, OptionalExtension as _, Transaction};

use crate::error::AppResult;
use crate::models::{Forge, PullRequestSession, PullRequestSource};

pub use ask::{link_by_hand, link_for_agent, linked};
pub use transcript::{Finder, Found};

/// What the URL of a pull request, or of a GitLab merge request, names.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Reference {
	/// Read from the URL's shape, so that nobody has to be asked what a host is.
	pub forge: Forge,
	/// In lower case and without its port, as [`super::forge::url_host`] gives it.
	pub host: String,
	/// `octo/billing`. On GitLab a path can be longer.
	pub path: String,
	pub number: u64,
	/// The pull request's own page, whichever of its tabs the URL was of.
	pub url: String,
}

impl Reference {
	/// `None` for anything else, a URL that holds a password included.
	pub fn parse(url: &str) -> Option<Self> {
		let url = url.trim();
		let (scheme, rest) = match url.split_once("://") {
			Some((scheme, rest)) => (scheme.to_ascii_lowercase(), rest),
			None => ("https".to_owned(), url),
		};
		if !matches!(scheme.as_str(), "https" | "http") {
			return None;
		}
		let mut parts = rest.split(['?', '#']).next()?.split('/');
		let authority = parts.next()?.to_ascii_lowercase();
		let authority = authority.strip_prefix("www.").unwrap_or(&authority);
		let host = authority.split(':').next()?;
		let is_host = host.contains('.')
			&& authority.chars().all(|c| c.is_ascii_alphanumeric() || ".-:".contains(c));
		let parts: Vec<&str> = parts.collect();
		// The first one that a number follows: a repository can be named `pull`.
		let (at, number) = parts.iter().enumerate().find_map(|(at, part)| {
			let is_kind = matches!(*part, "pull" | "merge_requests");
			(is_kind && at >= 2).then_some((at, number(parts.get(at + 1)?)?))
		})?;
		let (forge, path) = match parts[at] {
			// Nothing on GitHub is deeper than its owner.
			"pull" => (Forge::GitHub, (at == 2).then_some(&parts[..at])?),
			_ => (Forge::GitLab, parts[..at].strip_suffix(&["-"]).unwrap_or(&parts[..at])),
		};
		let named = |part: &&str| {
			!part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
		};
		if !is_host || path.len() < 2 || !path.iter().all(named) {
			return None;
		}
		let path = path.join("/");
		let kind = match forge {
			Forge::GitHub => "pull",
			Forge::GitLab => "-/merge_requests",
		};
		Some(Self {
			forge,
			host: host.to_owned(),
			url: format!("{scheme}://{authority}/{path}/{kind}/{number}"),
			path,
			number,
		})
	}

	/// As its forge writes it from another repository: `octo/billing#42`, and
	/// `team/billing!42` on GitLab.
	pub fn name(&self) -> String {
		let mark = if self.forge == Forge::GitLab { '!' } else { '#' };
		format!("{}{mark}{}", self.path, self.number)
	}
}

fn number(digits: &str) -> Option<u64> {
	let shaped = (1..=9).contains(&digits.len())
		&& digits.bytes().all(|b| b.is_ascii_digit())
		&& !digits.starts_with('0');
	digits.parse().ok().filter(|_| shaped)
}

/// A link that holds, as it is stored.
pub(crate) struct Link {
	pub reference: Reference,
	pub source: PullRequestSource,
	pub linked_at: i64,
}

/// Link a pull request to a session. Returns whether that changed anything.
///
/// **By hand is the only way back from an unlink by hand**, as for issues (F34):
/// this one or [`undo_unlink`].
/// The others leave a row that is there alone, dismissed or not.
pub fn link(
	conn: &Connection,
	session_id: &str,
	reference: &Reference,
	source: PullRequestSource,
	now: i64,
) -> AppResult<bool> {
	let on_conflict = match source {
		PullRequestSource::Hand => {
			"DO UPDATE SET source = excluded.source, linked_at = excluded.linked_at,
			   dismissed_at = NULL WHERE dismissed_at IS NOT NULL"
		}
		_ => "DO NOTHING",
	};
	let changed = conn
		.prepare_cached(&format!(
			"INSERT INTO session_pull_requests (session_id, url, source, linked_at)
			 VALUES (?1, ?2, ?3, ?4) ON CONFLICT(session_id, url) {on_conflict}"
		))?
		.execute(params![session_id, reference.url, source.as_str(), now])?;
	Ok(changed > 0)
}

/// Unlink by hand. The row stays, dismissed.
pub fn unlink(conn: &Connection, session_id: &str, url: &str, now: i64) -> AppResult<()> {
	conn.execute(
		"UPDATE session_pull_requests SET dismissed_at = ?3
		 WHERE session_id = ?1 AND url = ?2 AND dismissed_at IS NULL",
		params![session_id, url, now],
	)?;
	Ok(())
}

/// Take back an unlink, by hand: the link is as it was, and no forge is asked.
pub fn undo_unlink(conn: &Connection, session_id: &str, url: &str) -> AppResult<()> {
	conn.execute(
		"UPDATE session_pull_requests SET dismissed_at = NULL WHERE session_id = ?1 AND url = ?2",
		[session_id, url],
	)?;
	Ok(())
}

/// Whether the human unlinked this one from this session.
fn is_dismissed(conn: &Connection, session_id: &str, url: &str) -> AppResult<bool> {
	let dismissed: Option<bool> = conn
		.query_row(
			"SELECT dismissed_at IS NOT NULL FROM session_pull_requests
			 WHERE session_id = ?1 AND url = ?2",
			[session_id, url],
			|row| row.get(0),
		)
		.optional()?;
	Ok(dismissed.unwrap_or(false))
}

/// A session's links, the latest first.
pub(crate) fn of_session(conn: &Connection, session_id: &str, most: usize) -> AppResult<Vec<Link>> {
	let rows: Vec<(String, String, i64)> = conn
		.prepare(
			"SELECT url, source, linked_at FROM session_pull_requests
			 WHERE session_id = ?1 AND dismissed_at IS NULL ORDER BY linked_at DESC, url",
		)?
		.query_map([session_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
		.collect::<rusqlite::Result<_>>()?;
	let link = |(url, source, linked_at): (String, String, i64)| {
		let source = PullRequestSource::parse(&source);
		Some(Link { reference: Reference::parse(&url)?, source, linked_at })
	};
	Ok(rows.into_iter().filter_map(link).take(most).collect())
}

/// The sessions a pull request is linked to, in every project, the latest first.
/// One that has no transcript yet is not listed: it has no title to click.
pub fn sessions_of(conn: &Connection, url: &str) -> AppResult<Vec<PullRequestSession>> {
	let Some(reference) = Reference::parse(url) else { return Ok(Vec::new()) };
	let sessions = conn
		.prepare(
			"SELECT s.id, s.title, d.project_id FROM session_pull_requests l
			 JOIN sessions s ON s.id = l.session_id
			 JOIN discovered_projects d ON d.id = s.discovered_id
			 WHERE l.url = ?1 AND l.dismissed_at IS NULL AND d.project_id IS NOT NULL
			 ORDER BY s.updated_at DESC, s.id",
		)?
		.query_map([reference.url], |row| {
			Ok(PullRequestSession {
				session_id: row.get(0)?,
				session_title: row.get(1)?,
				project_id: row.get(2)?,
			})
		})?
		.collect::<rusqlite::Result<_>>()?;
	Ok(sessions)
}

/// A session took its agent's id (F30, ADR-0062), so its links follow it.
pub fn adopt(conn: &Connection, from: &str, to: &str) -> AppResult<()> {
	conn.execute(
		"UPDATE OR IGNORE session_pull_requests SET session_id = ?2 WHERE session_id = ?1",
		[from, to],
	)?;
	conn.execute("DELETE FROM session_pull_requests WHERE session_id = ?1", [from])?;
	Ok(())
}

/// Forget a deleted session's links, dismissed ones included. Called wherever a
/// session's rows are dropped.
pub fn forget_session(tx: &Transaction<'_>, session_id: &str) -> rusqlite::Result<()> {
	tx.execute("DELETE FROM session_pull_requests WHERE session_id = ?1", [session_id])?;
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_url_names_a_pull_request_whichever_of_its_pages_it_is_of() {
		let billing = "https://github.com/octo/billing/pull/42";
		for url in [
			billing,
			" https://github.com/octo/billing/pull/42/files#diff-1 ",
			"https://github.com/octo/billing/pull/42?w=1",
			"https://www.GitHub.com/octo/billing/pull/42/",
			"github.com/octo/billing/pull/42",
		] {
			let found = Reference::parse(url).unwrap_or_else(|| panic!("{url}"));
			assert_eq!(found.url, billing, "{url}");
			assert_eq!(
				(found.host.as_str(), found.name().as_str()),
				("github.com", "octo/billing#42")
			);
		}
		let deep = "https://GitLab.corp:8443/team/sub/svc/-/merge_requests/7/diffs";
		let deep = Reference::parse(deep).expect("a merge request");
		assert_eq!(deep.url, "https://gitlab.corp:8443/team/sub/svc/-/merge_requests/7");
		assert_eq!((deep.forge, deep.host.as_str()), (Forge::GitLab, "gitlab.corp"));
		assert_eq!(deep.name(), "team/sub/svc!7");
		let old = Reference::parse("https://gitlab.com/octo/billing/merge_requests/7");
		assert_eq!(
			old.expect("the old form").url,
			"https://gitlab.com/octo/billing/-/merge_requests/7"
		);
		let odd = Reference::parse("https://github.com/octo/pull/pull/5").expect("named pull");
		assert_eq!(odd.name(), "octo/pull#5");
	}

	#[test]
	fn anything_else_names_none() {
		for text in [
			"",
			"42",
			"#42",
			"octo/billing#42",
			"https://github.com/octo/billing/issues/42",
			"https://github.com/octo/billing/pulls",
			"https://github.com/octo/billing/pull/new/feat/x",
			"https://github.com/octo/billing/pull/042",
			"https://github.com/octo/pull/42",
			"https://github.com/a/b/c/pull/42",
			"https://ada:secret@github.com/octo/billing/pull/42",
			"https://github.com/oc to/billing/pull/42",
			"https://github.com/octo/bill%22ing/pull/42",
			"https://localhost/octo/billing/pull/42",
			"file://github.com/octo/billing/pull/42",
			"https://gitlab.com/-/merge_requests/7",
			"see https://github.com/octo/billing/pull/42",
		] {
			assert_eq!(Reference::parse(text), None, "{text}");
		}
	}
}
