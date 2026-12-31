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
use std::time::Duration;

use serde_json::json;

use super::Reference;
use crate::db::Db;
use crate::error::AppResult;
use crate::models::{
	Forge, LinkedPullRequest, PullRequest, PullRequestLinkState, PullRequestSource,
	PullRequestStack, TrackerState,
};
use crate::services::forge_issues::{ask_gitlab, Trouble};
use crate::services::issues::{AgentLink, SessionNow};
use crate::services::{agent_cli, forge, glab, pull_request_stacks, settings};

/// How many of a session's links are asked about, the latest ones.
const MOST: usize = 20;

/// How many merge requests one query asks for. GitLab prices a query before it
/// runs it and refuses one above 200 points, or 250 signed in. One merge request
/// is 34 of them.
const PER_GITLAB_QUERY: usize = 5;

/// How old what a CLI said of its hosts may be, for the ones that are shown: half of
/// the minute between two polls, so that signing in shows at the next one, or at the
/// refresh button.
const HOSTS_KEPT: Duration = Duration::from_secs(30);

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

/// A pull request as its forge describes it.
#[derive(Clone)]
struct Described {
	pull_request: PullRequest,
	stack: Option<PullRequestStack>,
}

type Answer = Result<Described, Why>;

/// The pull requests linked to a session, the latest link first, each as its forge
/// describes it now.
pub fn linked(db: &Db, session_id: &str) -> AppResult<Vec<LinkedPullRequest>> {
	let links = db.read(|conn| super::of_session(conn, session_id, MOST))?;
	let references: Vec<Reference> = links.iter().map(|link| link.reference.clone()).collect();
	let described =
		links.into_iter().zip(describe(db, &references, HOSTS_KEPT)).map(|(link, answer)| {
			let (state, message, pull_request, stack) = match answer {
				Ok(it) => (PullRequestLinkState::Ready, None, Some(it.pull_request), it.stack),
				Err(why) => (why.state, Some(why.message), None, None),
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
				stack,
			}
		});
	Ok(described.collect())
}

/// Link the one a URL names, once its forge has confirmed it. Returns why it was
/// not linked, for the human, or `None`. `session` is asked after the forge has
/// answered: the session's id can change while it waits (ADR-0062).
pub fn link_by_hand(
	db: &Db,
	session: impl Fn() -> String,
	url: &str,
	now: i64,
) -> AppResult<Option<String>> {
	let confirmed = match confirm(db, url) {
		Ok(confirmed) => confirmed,
		Err(why) => return Ok(Some(why)),
	};
	let id = session();
	db.with(|conn| super::link(conn, &id, &confirmed.now, PullRequestSource::Hand, now))?;
	Ok(None)
}

/// The agent's `linkPullRequest`. `session` is asked late, as for a link by hand.
pub fn link_for_agent(
	db: &Db,
	url: &str,
	session: &SessionNow,
	now: i64,
) -> AppResult<AgentLink<String>> {
	let Confirmed { named, now: reference } = match confirm(db, url) {
		Ok(confirmed) => confirmed,
		Err(why) => return Ok(AgentLink::Refused(why)),
	};
	let Some(id) = session() else {
		return Ok(AgentLink::Refused("This session has ended.".into()));
	};
	let name = reference.name();
	db.with(|conn| {
		// By either URL: a transcript links the one it has, without asking.
		if super::is_dismissed(conn, &id, &named.url)?
			|| super::is_dismissed(conn, &id, &reference.url)?
		{
			return Ok(AgentLink::Dismissed(name));
		}
		Ok(if super::link(conn, &id, &reference, PullRequestSource::Agent, now)? {
			AgentLink::Linked(name)
		} else {
			AgentLink::Already(name)
		})
	})
}

/// A pull request that its forge knows. A repository that was renamed still answers
/// to its old name.
struct Confirmed {
	/// By the URL that was given.
	named: Reference,
	/// By the URL its forge gives it now, which is the one to link.
	now: Reference,
}

fn confirm(db: &Db, url: &str) -> Result<Confirmed, String> {
	let named = Reference::parse(url).ok_or(NOT_ONE)?;
	// The refusal says how to sign in, so the next try has to see that it was done.
	let answer = describe(db, std::slice::from_ref(&named), Duration::ZERO).pop();
	let pr = answer.ok_or(NOT_ONE)?.map_err(|why| why.message)?.pull_request;
	let now = Reference::parse(&pr.url).unwrap_or_else(|| named.clone());
	Ok(Confirmed { named, now })
}

/// Ask about each, in the order given. One host is asked once, and the hosts at the
/// same time, so the answer takes as long as the slowest of them. A host that its CLI
/// does not know is looked for again when the CLI was last asked `recheck` ago.
fn describe(db: &Db, references: &[Reference], recheck: Duration) -> Vec<Answer> {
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
				let asking =
					scope.spawn(move || at_host(*forge, host, &of, over.as_deref(), recheck));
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
fn at_host(
	forge: Forge,
	host: &str,
	of: &[&Reference],
	over: Option<&Path>,
	recheck: Duration,
) -> Vec<Answer> {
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
				|| (forge::refresh_hosts(over, recheck) && forge::is_github_host(host))
		}
		Forge::GitLab => {
			glab::is_gitlab_host(host)
				|| (glab::refresh_hosts(over, recheck) && glab::is_gitlab_host(host))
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
			let mut answers: Vec<Answer> = Vec::with_capacity(of.len());
			for some in of.chunks(PER_GITLAB_QUERY) {
				match answers.last() {
					// Each query waits for as long as the one before it did.
					Some(Err(why)) if why.state == PullRequestLinkState::Unreachable => {
						answers.extend(vec![Err(why.clone()); some.len()]);
					}
					_ => answers.extend(at_gitlab(&path, host, some)),
				}
			}
			answers
		}
	}
}

fn at_github(bin: &Path, host: &str, of: &[&Reference]) -> Vec<Answer> {
	let asked = match pull_request_stacks::describe(bin, host, of) {
		Ok(asked) => asked,
		Err(trouble) => return vec![Err(trouble.into()); of.len()],
	};
	let pull_request_stacks::Described { mut data, withheld, stacks } = asked;
	let answer = |((at, reference), stack): ((usize, &&Reference), Option<PullRequestStack>)| {
		let name = format!("p{at}");
		let node = data[&name]["pullRequest"].take();
		let its = |of: &Option<String>| of.as_ref().is_none_or(|of| *of == name);
		let described = forge::from_api(node);
		described.map(|pull_request| Described { pull_request, stack }).ok_or_else(
			|| match withheld.iter().find(|w| its(&w.of)) {
				Some(withheld) => withheld.trouble.clone().into(),
				None => {
					missing(format!("gh can see no pull request {} on {host}.", reference.name()))
				}
			},
		)
	};
	of.iter().enumerate().zip(stacks).map(answer).collect()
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
		let described = glab::from_api(node);
		described.map(|pull_request| Described { pull_request, stack: None }).ok_or_else(|| {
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
