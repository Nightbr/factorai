//! What their forges say of linked pull requests (F33, ADR-0101).
//!
//! **Failure is a state, never an error**, as for the ones on a branch
//! ([`forge`]): the card of one that could not be read says why. Every call here
//! spawns a process and waits on the network, so the commands run them on the
//! blocking pool (ADR-0035).
//!
//! **Only a host its CLI already knows is asked.** A transcript can name any host,
//! and `gh` sends the token in `GH_ENTERPRISE_TOKEN` to whichever it is given.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::Path;
use std::thread;

use serde_json::json;

use super::Reference;
use crate::db::Db;
use crate::error::AppResult;
use crate::models::{
	Forge, LinkedPullRequest, PullRequest, PullRequestLinkState, PullRequestSource, TrackerState,
};
use crate::services::forge_issues::{ask_github, ask_gitlab, Trouble};
use crate::services::issues::{AgentLink, SessionNow};
use crate::services::{agent_cli, forge, glab, settings};

/// How many of a session's links are asked about, the latest ones.
const MOST: usize = 20;

/// How many merge requests one query asks for. GitLab prices a query before it
/// runs it and refuses one above 200 points, or 250 signed in. One merge request
/// is 34 of them.
const PER_GITLAB_QUERY: usize = 5;

const NOT_ONE: &str =
	"That is not the URL of a pull request, like https://github.com/octo/billing/pull/42.";

/// Why a pull request could not be described, in words for the human.
#[derive(Debug, Clone)]
struct Why {
	state: PullRequestLinkState,
	message: String,
}

impl From<Trouble> for Why {
	fn from(trouble: Trouble) -> Self {
		let state = match trouble.state {
			TrackerState::SignedOut => PullRequestLinkState::SignedOut,
			TrackerState::Unreachable => PullRequestLinkState::Unreachable,
			_ => PullRequestLinkState::Failed,
		};
		Self { state, message: trouble.message }
	}
}

type Answer = Result<PullRequest, Why>;

/// The pull requests linked to a session, the latest link first, each as its forge
/// describes it now.
pub fn linked(db: &Db, session_id: &str) -> AppResult<Vec<LinkedPullRequest>> {
	let links = db.read(|conn| super::of_session(conn, session_id, MOST))?;
	let references: Vec<Reference> = links.iter().map(|link| link.reference.clone()).collect();
	let described = links.into_iter().zip(describe(db, &references)).map(|(link, answer)| {
		let (state, message, pull_request) = match answer {
			Ok(pr) => (PullRequestLinkState::Ready, None, Some(pr)),
			Err(why) => (why.state, Some(why.message), None),
		};
		LinkedPullRequest {
			url: link.reference.url,
			forge: link.reference.forge,
			repository: link.reference.path,
			number: link.reference.number,
			source: link.source,
			linked_at: link.linked_at,
			state,
			message,
			pull_request,
		}
	});
	Ok(described.collect())
}

/// Link the one a URL names, once its forge has confirmed it. Returns why it was
/// not linked, for the human, or `None`.
pub fn link_by_hand(db: &Db, session_id: &str, url: &str, now: i64) -> AppResult<Option<String>> {
	let reference = match confirm(db, url) {
		Ok(reference) => reference,
		Err(why) => return Ok(Some(why)),
	};
	db.with(|conn| super::link(conn, session_id, &reference, PullRequestSource::Hand, now))?;
	Ok(None)
}

/// The agent's `linkPullRequest`. `session` is asked after the forge has answered:
/// the session's id can change while it waits (ADR-0062).
pub fn link_for_agent(
	db: &Db,
	url: &str,
	session: &SessionNow,
	now: i64,
) -> AppResult<AgentLink<String>> {
	let reference = match confirm(db, url) {
		Ok(reference) => reference,
		Err(why) => return Ok(AgentLink::Refused(why)),
	};
	let Some(id) = session() else {
		return Ok(AgentLink::Refused("This session has ended.".into()));
	};
	let name = reference.name();
	db.with(|conn| {
		if super::link(conn, &id, &reference, PullRequestSource::Agent, now)? {
			return Ok(AgentLink::Linked(name));
		}
		Ok(if super::is_dismissed(conn, &id, &reference.url)? {
			AgentLink::Dismissed(name)
		} else {
			AgentLink::Already(name)
		})
	})
}

/// The pull request a URL names, by the URL its forge gives it now: a repository
/// that was renamed still answers to its old one.
fn confirm(db: &Db, url: &str) -> Result<Reference, String> {
	let named = Reference::parse(url).ok_or(NOT_ONE)?;
	let answer = describe(db, std::slice::from_ref(&named)).pop();
	let pr = answer.ok_or(NOT_ONE)?.map_err(|why| why.message)?;
	Ok(Reference::parse(&pr.url).unwrap_or(named))
}

/// Ask about each, in the order given. One host is asked once, and the hosts at the
/// same time: one behind a VPN that is down does not hold up the others.
fn describe(db: &Db, references: &[Reference]) -> Vec<Answer> {
	let gh = settings::gh_binary_override(db);
	let glab = settings::glab_binary_override(db);
	let mut hosts: HashMap<(Forge, &str), Vec<usize>> = HashMap::new();
	for (at, reference) in references.iter().enumerate() {
		hosts.entry((reference.forge, &reference.host)).or_default().push(at);
	}
	let mut answers: HashMap<usize, Answer> = thread::scope(|scope| {
		let asked: Vec<_> = hosts
			.iter()
			.map(|((forge, host), at)| {
				let of: Vec<&Reference> = at.iter().map(|at| &references[*at]).collect();
				let over = if *forge == Forge::GitHub { &gh } else { &glab };
				let asking = scope.spawn(move || at_host(*forge, host, &of, over.as_deref()));
				(at, asking)
			})
			.collect();
		let answered = |(at, asking): (&Vec<usize>, thread::ScopedJoinHandle<'_, Vec<Answer>>)| {
			at.iter().copied().zip(asking.join().unwrap_or_default()).collect::<Vec<_>>()
		};
		asked.into_iter().flat_map(answered).collect()
	});
	let unanswered = || {
		let message = "factorai could not ask about it.".to_owned();
		Err(Why { state: PullRequestLinkState::Failed, message })
	};
	(0..references.len()).map(|at| answers.remove(&at).unwrap_or_else(unanswered)).collect()
}

/// The answers for one host, in order.
fn at_host(forge: Forge, host: &str, of: &[&Reference], over: Option<&Path>) -> Vec<Answer> {
	let (bin, cli) = match forge {
		Forge::GitHub => ("gh", "GitHub CLI"),
		Forge::GitLab => ("glab", "GitLab CLI"),
	};
	let none = |state, message: String| vec![Err(Why { state, message }); of.len()];
	let Ok(path) = agent_cli::find_binary(bin, over) else {
		let message = format!("It is read through the {cli}, and {bin} is not installed.");
		return none(PullRequestLinkState::CliMissing, message);
	};
	let known = match forge {
		Forge::GitHub => {
			forge::is_github_host(host)
				|| (forge::refresh_hosts(over) && forge::is_github_host(host))
		}
		Forge::GitLab => {
			glab::is_gitlab_host(host) || (glab::refresh_hosts(over) && glab::is_gitlab_host(host))
		}
	};
	if !known {
		let message = format!(
			"{bin} is not signed in to {host}. To sign in: {bin} auth login --hostname {host}"
		);
		return none(PullRequestLinkState::SignedOut, message);
	}
	match forge {
		Forge::GitHub => at_github(&path, host, of),
		Forge::GitLab => {
			of.chunks(PER_GITLAB_QUERY).flat_map(|some| at_gitlab(&path, host, some)).collect()
		}
	}
}

fn at_github(bin: &Path, host: &str, of: &[&Reference]) -> Vec<Answer> {
	let mut query = "query {".to_owned();
	for (at, reference) in of.iter().enumerate() {
		let (owner, name) = reference.path.split_once('/').unwrap_or((&reference.path, ""));
		let _ = write!(
			query,
			" p{at}: repository(owner: {}, name: {}) {{ pullRequest(number: {}) {{ ...Fields }} }}",
			json!(owner),
			json!(name),
			reference.number
		);
	}
	let _ = write!(query, " }} fragment Fields on PullRequest {{ {} }}", forge::API_FIELDS);
	let (mut data, withheld) = match ask_github(bin, host, &query) {
		Ok(answer) => answer,
		Err(trouble) => return vec![Err(trouble.into()); of.len()],
	};
	let answer = |(at, reference): (usize, &&Reference)| {
		let node = data[format!("p{at}")]["pullRequest"].take();
		forge::from_api(node).ok_or_else(|| match &withheld {
			Some(trouble) => trouble.clone().into(),
			None => missing(format!("gh can see no pull request {} on {host}.", reference.name())),
		})
	};
	of.iter().enumerate().map(answer).collect()
}

fn at_gitlab(bin: &Path, host: &str, of: &[&Reference]) -> Vec<Answer> {
	let mut query = String::new();
	for (at, reference) in of.iter().enumerate() {
		let _ = write!(
			query,
			" p{at}: project(fullPath: {}) {{ mergeRequest(iid: \"{}\") {{ {} }} }}",
			json!(reference.path),
			reference.number,
			glab::API_FIELDS
		);
	}
	let mut data = match ask_gitlab(bin, host, &query) {
		Ok(data) => data,
		Err(trouble) => return vec![Err(trouble.into()); of.len()],
	};
	// GitLab says nothing of what it hides, and it hides the most from nobody.
	let signed_out = data["currentUser"].is_null();
	let answer = |(at, reference): (usize, &&Reference)| {
		let node = data[format!("p{at}")]["mergeRequest"].take();
		glab::from_api(node).ok_or_else(|| {
			if signed_out {
				let message = format!("glab is not signed in to {host}.");
				return Why { state: PullRequestLinkState::SignedOut, message };
			}
			missing(format!("glab can see no merge request {} on {host}.", reference.name()))
		})
	};
	of.iter().enumerate().map(answer).collect()
}

fn missing(message: String) -> Why {
	Why { state: PullRequestLinkState::Missing, message }
}
