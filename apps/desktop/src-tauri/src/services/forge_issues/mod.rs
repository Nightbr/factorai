//! The issues of a forge's repository, read through its own CLI (F34, ADR-0096).
//!
//! What is the same for any forge is here: what a number or a URL names, and what
//! a refresh, a search and an agent's link do with the answer. What the CLI is
//! asked and what it says is [`github`]'s and [`gitlab`]'s.
//!
//! **Failure is a state, never an error**, as for pull requests ([`super::forge`]).
//! Every call here spawns a process and waits on the network, so the commands run
//! them on the blocking pool (ADR-0035).

mod github;
mod gitlab;

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use parking_lot::RwLock;

use crate::db::Db;
use crate::error::AppResult;
use crate::models::{Issue, IssueAnswer, IssueScope, Tracker, TrackerState};
use crate::services::agent_cli;
use crate::services::issue_keys::{self, Asking};
use crate::services::issues::{self, AgentLink, SessionNow};
use crate::services::settings;

/// Asking a forge's API is the same for its pull requests (F33).
pub(super) use github::{ask_in_parts as ask_github, Withheld};
pub(super) use gitlab::ask as ask_gitlab;

/// How many issues a search shows.
const RESULTS: usize = 20;

/// The most issues one refresh asks for: what GitHub describes in one query.
const MAX_REFRESHED: usize = 100;

/// Where a project's issues are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Repository {
	pub tracker: Tracker,
	/// In lower case, as [`super::forge::url_host`] gives it.
	pub host: String,
	/// `octo/billing`.
	pub path: String,
}

impl Repository {
	fn id(&self) -> String {
		format!("{}/{}", self.host, self.path).to_lowercase()
	}
}

/// What each repository asked about in this run is called now, by [`Repository::id`].
/// A remote keeps the name a repository had before it was renamed, and the forge
/// still answers to it, but its URLs and its issues' keys have the present one.
static NAMES: RwLock<BTreeMap<String, String>> = RwLock::new(BTreeMap::new());

/// The repository under its present name, once the forge has said it.
pub fn present(repository: Repository) -> Repository {
	let path = NAMES.read().get(&repository.id()).cloned();
	Repository { path: path.unwrap_or(repository.path), ..repository }
}

fn is_known(repository: &Repository) -> bool {
	NAMES.read().contains_key(&repository.id())
}

/// Keep what the forge calls it, and give it under that name when that is news.
fn learn(repository: &Repository, name: &str) -> Option<Repository> {
	let renamed = !name.eq_ignore_ascii_case(&repository.path);
	NAMES.write().insert(repository.id(), name.to_owned());
	let now = Repository { path: name.to_owned(), ..repository.clone() };
	(renamed && !is_known(&now)).then_some(now)
}

/// Why there is no answer, or only a part of one, in words for the human.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Trouble {
	pub(super) state: TrackerState,
	pub(super) message: String,
}

impl Trouble {
	fn new(state: TrackerState, message: impl Into<String>) -> Self {
		Self { state, message: message.into() }
	}

	fn answer(self) -> IssueAnswer {
		IssueAnswer { state: self.state, message: Some(self.message), issues: Vec::new() }
	}
}

/// What a forge said about issues asked for by number and by id.
struct Described {
	/// What the repository is called now. `None` when it cannot be seen.
	name: Option<String>,
	/// Those of the numbers that are issues. `None` when it did not say.
	numbers: Option<HashMap<u32, Issue>>,
	ids: Vec<Issue>,
	/// Something was withheld, so what is not above is not known to be gone.
	trouble: Option<Trouble>,
}

/// An issue's number, or `None` for text that cannot be one.
pub fn number(digits: &str) -> Option<u32> {
	let shaped = (1..=9).contains(&digits.len())
		&& digits.chars().all(|c| c.is_ascii_digit())
		&& !digits.starts_with('0');
	digits.parse().ok().filter(|_| shaped)
}

/// The host, repository and number in the URL of a forge's issue, given without
/// its scheme: `github.com/octo/billing/issues/93`, and GitLab's
/// `gitlab.com/team/sub/svc/-/issues/7` and `/-/work_items/7`.
pub fn from_url(url: &str) -> Option<(String, String, u32)> {
	let url = url.split(['?', '#']).next()?;
	let mut parts = url.split('/');
	// As a remote's host is read: without the port.
	let host = parts.next()?.split(':').next()?.to_ascii_lowercase();
	let host = host.strip_prefix("www.").map_or(host.clone(), str::to_owned);
	let parts: Vec<&str> = parts.collect();
	// The last one: a repository can be named `issues`.
	let at = parts.iter().rposition(|part| matches!(*part, "issues" | "work_items"))?;
	let number = number(parts.get(at + 1)?)?;
	let path = parts[..at].strip_suffix(&["-"]).unwrap_or(&parts[..at]);
	// GitLab's `groups/team/-/work_items/5` is of no project.
	if path.len() < at && path[0] == "groups" {
		return None;
	}
	let is_repository = path.len() >= 2 && path.iter().all(|part| !part.is_empty());
	(host.contains('.') && is_repository).then(|| (host, path.join("/"), number))
}

/// What names one issue: `93`, `#93`, `octo/billing#93`, or its URL.
#[derive(Debug, PartialEq, Eq)]
struct Reference {
	number: u32,
	/// `None` is the project's own.
	path: Option<String>,
	host: Option<String>,
}

fn reference(text: &str) -> Option<Reference> {
	let url = text.strip_prefix("https://").or_else(|| text.strip_prefix("http://"));
	if let Some((host, path, number)) = from_url(url.unwrap_or(text)) {
		return Some(Reference { number, path: Some(path), host: Some(host) });
	}
	let (path, digits) = text.split_once('#').unwrap_or(("", text));
	let is_path = path.split('/').count() >= 2
		&& path.split('/').all(|part| !part.is_empty() && !part.contains(char::is_whitespace));
	if !(path.is_empty() || is_path) {
		return None;
	}
	let path = (!path.is_empty()).then(|| path.to_owned());
	Some(Reference { number: number(digits)?, path, host: None })
}

/// The CLI that reads this repository's issues.
fn binary(db: &Db, repository: &Repository) -> Result<PathBuf, Trouble> {
	let (bin, name, over) = match repository.tracker {
		Tracker::GitHub => ("gh", "GitHub CLI", settings::gh_binary_override(db)),
		Tracker::GitLab => ("glab", "GitLab CLI", settings::glab_binary_override(db)),
		Tracker::Linear => return Err(Trouble::new(TrackerState::Failed, "Linear has no CLI")),
	};
	agent_cli::find_binary(bin, over.as_deref()).map_err(|_| {
		let message = format!("Issues are read through the {name}, and {bin} is not installed.");
		Trouble::new(TrackerState::CliMissing, message)
	})
}

/// Issues by number, in the repository at `path`, and by id, in any.
fn describe(
	bin: &Path,
	repository: &Repository,
	path: &str,
	numbers: &[u32],
	ids: &[String],
	now: i64,
) -> Result<Described, Trouble> {
	match repository.tracker {
		Tracker::GitLab => gitlab::describe(bin, repository, path, numbers, ids, now),
		_ => github::describe(bin, repository, path, numbers, ids, now),
	}
}

fn find(bin: &Path, repository: &Repository, text: &str, now: i64) -> Result<Vec<Issue>, Trouble> {
	match repository.tracker {
		Tracker::GitLab => gitlab::find(bin, repository, text, now),
		_ => github::find(bin, repository, text, now),
	}
}

fn connected(issues: Vec<Issue>) -> IssueAnswer {
	IssueAnswer { state: TrackerState::Connected, message: None, issues }
}

/// What a project that has no remote on the forge chosen for it is told.
pub fn no_repository(tracker: Tracker, unknown: Option<&str>) -> IssueAnswer {
	let name = tracker.name();
	if let Some(host) = unknown {
		let cli = if tracker == Tracker::GitLab { "glab" } else { "gh" };
		let message = format!(
			"{cli} does not know {host}. If that is a {name}, sign in: \
			 {cli} auth login --hostname {host}"
		);
		return Trouble::new(TrackerState::SignedOut, message).answer();
	}
	let message = format!("This project has no remote on {name}, so it has no {name} issues.");
	Trouble::new(TrackerState::NoRepository, message).answer()
}

/// Link what the sessions in a scope name, then ask again about every issue linked
/// there, and keep the answer. With nothing to ask it asks nothing,
/// but for the repository's present name, once a run: the URLs in a prompt have it.
pub fn refresh(
	db: &Db,
	repository: &Repository,
	scope: &IssueScope,
	by_hand: bool,
	now: i64,
) -> AppResult<IssueAnswer> {
	let bin = match binary(db, repository) {
		Ok(bin) => bin,
		Err(trouble) => return Ok(trouble.answer()),
	};
	if let IssueScope::Session(id) = scope {
		issue_keys::remember_worktree(db, id, now)?;
	}
	let asking = Asking::forge(repository);
	let (tracker, host) = (repository.tracker, &repository.host);
	let (named, ids) = db.read(|conn| {
		let named = issue_keys::pending(conn, scope, &asking, by_hand)?;
		Ok((named, issues::linked_ids(conn, tracker, host, scope, MAX_REFRESHED)?))
	})?;
	if named.is_empty() && ids.is_empty() && is_known(repository) {
		return Ok(connected(Vec::new()));
	}
	let number_of = |key: &str| number(key.rsplit('#').next().unwrap_or_default());
	let mut numbers: Vec<u32> = named.iter().filter_map(|p| number_of(&p.named.key)).collect();
	numbers.sort_unstable();
	numbers.dedup();

	let Described { name, numbers: by_number, ids: by_id, trouble } =
		match describe(&bin, repository, &repository.path, &numbers, &ids, now) {
			Ok(described) => described,
			Err(trouble) => return Ok(trouble.answer()),
		};
	if let Some(renamed) = name.and_then(|name| learn(repository, &name)) {
		return refresh(db, &renamed, scope, by_hand, now);
	}
	// Gone only when nothing was withheld. Otherwise it was not described, and
	// that is all we know.
	let known = |id: &String| trouble.is_none() || by_id.iter().any(|issue| &issue.id == id);
	let ids: Vec<String> = ids.into_iter().filter(known).collect();
	let found: HashMap<String, Issue> = named
		.iter()
		.filter_map(|p| {
			let issue = by_number.as_ref()?.get(&number_of(&p.named.key)?)?;
			Some((p.named.key.clone(), issue.clone()))
		})
		.collect();
	let answered =
		|key: &String| (by_number.is_some() && trouble.is_none()) || found.contains_key(key);
	let named: Vec<_> = named.into_iter().filter(|p| answered(&p.named.key)).collect();
	db.with_mut(|conn| {
		issues::store_refresh(conn, tracker, host, &ids, &by_id)?;
		issue_keys::settle(conn, &asking.asker, &named, &found)
	})?;
	Ok(trouble.map_or_else(|| connected(Vec::new()), Trouble::answer))
}

/// What came of looking for the one issue a [`Reference`] names.
enum Lookup {
	Issue(Box<Issue>),
	Nothing,
	/// It is on another host, which this project's CLI login says nothing about.
	Elsewhere(String),
}

fn look_up(
	db: &Db,
	repository: &Repository,
	named: &Reference,
	now: i64,
) -> Result<Lookup, Trouble> {
	if let Some(other) = named.host.as_ref().filter(|host| **host != repository.host) {
		return Ok(Lookup::Elsewhere(format!(
			"That issue is on {other}. This project's are on {}.",
			repository.host
		)));
	}
	let bin = binary(db, repository)?;
	let path = named.path.as_ref().unwrap_or(&repository.path);
	let described = describe(&bin, repository, path, &[named.number], &[], now)?;
	match (described.numbers.and_then(|mut found| found.remove(&named.number)), described.trouble) {
		(Some(issue), _) => Ok(Lookup::Issue(Box::new(issue))),
		(None, Some(trouble)) => Err(trouble),
		(None, None) => Ok(Lookup::Nothing),
	}
}

/// Find issues to link. Stores nothing.
///
/// Nothing typed is the repository's open issues, yours first: on a forge most
/// issues have no assignee, so yours alone would often be an empty list.
pub fn search(db: &Db, repository: &Repository, text: &str, now: i64) -> AppResult<IssueAnswer> {
	let text = text.trim();
	let found = match reference(text).map(|named| (look_up(db, repository, &named, now), named)) {
		Some((Ok(Lookup::Issue(issue)), _)) => Ok(vec![*issue]),
		Some((Ok(Lookup::Elsewhere(message)), _)) => {
			return Ok(IssueAnswer { message: Some(message), ..connected(Vec::new()) })
		}
		Some((Err(trouble), _)) => Err(trouble),
		// A bare number that is no issue is a word to look for: `500`.
		Some((Ok(Lookup::Nothing), named)) if named.path.is_some() || text.starts_with('#') => {
			Ok(Vec::new())
		}
		Some((Ok(Lookup::Nothing), _)) | None => {
			binary(db, repository).and_then(|bin| find(&bin, repository, text, now))
		}
	};
	Ok(found.map_or_else(Trouble::answer, connected))
}

/// Link the issue an agent names to its session, once the forge has said it is
/// one. `session` is asked after that, for the reason [`super::linear`] gives.
pub fn link_for_agent(
	db: &Db,
	repository: &Repository,
	named: &str,
	session: &SessionNow,
	now: i64,
) -> AppResult<AgentLink> {
	let name = repository.tracker.name();
	let Some(named) = reference(named.trim()) else {
		return Ok(AgentLink::Refused(format!(
			"That is neither an issue number like 93 nor the URL of a {name} issue."
		)));
	};
	let refused = match look_up(db, repository, &named, now) {
		Ok(Lookup::Issue(issue)) => {
			return db.with_mut(|conn| issues::link_named(conn, session(), *issue, now))
		}
		Ok(Lookup::Nothing) => {
			let path = named.path.as_ref().unwrap_or(&repository.path);
			match repository.tracker {
				Tracker::GitHub => {
					format!("{path} has no issue #{}. It may be a pull request.", named.number)
				}
				_ => format!("{path} has no issue #{} that glab can see.", named.number),
			}
		}
		Ok(Lookup::Elsewhere(message)) => message,
		Err(trouble) => trouble.message,
	};
	Ok(AgentLink::Refused(refused))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_repository_can_be_named_issues() {
		assert_eq!(from_url("gitlab.com/groups/team/-/work_items/5"), None);
		let there = ("github.com".to_owned(), "octo/issues".to_owned(), 5);
		assert_eq!(from_url("github.com/octo/issues/issues/5"), Some(there));
	}

	#[test]
	fn one_issue_is_named_by_number_by_repository_or_by_url() {
		let own = |number| Some(Reference { number, path: None, host: None });
		assert_eq!(reference("93"), own(93));
		assert_eq!(reference("#93"), own(93));
		let path = Some("octo/billing".to_owned());
		let there = Reference { number: 93, path: path.clone(), host: None };
		assert_eq!(reference("octo/billing#93"), Some(there));
		for url in [
			"https://github.com/octo/billing/issues/93",
			"github.com/octo/billing/issues/93?x#issuecomment-1",
			"http://GitHub.com/octo/billing/issues/93/",
			"https://github.com:443/octo/billing/-/issues/93",
			"https://www.github.com/octo/billing/issues/93",
		] {
			let there =
				Reference { number: 93, path: path.clone(), host: Some("github.com".into()) };
			assert_eq!(reference(url), Some(there), "{url}");
		}
		for text in [
			"",
			"retries",
			"0",
			"093",
			"12345678901",
			"fix #93",
			"billing#93",
			"a b/c#93",
			"https://github.com/octo/billing/pull/93",
			"https://github.com/octo/issues/93",
			"https://github.com/octo/billing/issues/new",
			"octo/billing/issues/93",
		] {
			assert_eq!(reference(text), None, "{text}");
		}
	}
}
