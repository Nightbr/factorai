//! GitHub's issues, through `gh api graphql` (F34, ADR-0096).
//!
//! **One query per question**, whatever it is about: a refresh asks for numbers of
//! the repository and for issues by id, from any repository, together.
//!
//! **`gh` exits 1 with an answer.** A number that is a pull request, and an id
//! that is gone, are each a `null` in the data and a `NOT_FOUND` beside it. So
//! what it printed is read whatever it exited with, and only an answer without
//! data is a failure.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tracing::warn;

use super::{Described, Repository, Trouble, RESULTS};
use crate::models::{Issue, IssueStateKind, PullRequestsStatus, Tracker, TrackerState};
use crate::services::{forge, issues};

const TIMEOUT: Duration = Duration::from_secs(20);

/// What is read of an issue, wherever it comes from. `bodyText` is the
/// description without its Markdown.
const FRAGMENT: &str = "fragment Fields on Issue { id number title url state stateReason bodyText \
	repository { nameWithOwner } labels(first: 10) { nodes { name } } \
	assignees(first: 10) { nodes { login } } }";

#[derive(Deserialize)]
struct Answer {
	data: Option<Value>,
	#[serde(default)]
	errors: Vec<ApiError>,
}

#[derive(Deserialize)]
struct ApiError {
	#[serde(default)]
	r#type: String,
	#[serde(default)]
	message: String,
	/// Down to the field it is about. Not a string where it is a place in a list.
	#[serde(default)]
	path: Vec<Value>,
}

/// Why a part of an answer was withheld.
pub(in crate::services) struct Withheld {
	/// The first name of its path in the data, or `None` for all of it.
	pub(in crate::services) of: Option<String>,
	pub(in crate::services) trouble: Trouble,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiIssue {
	id: String,
	number: u32,
	title: String,
	url: String,
	state: String,
	state_reason: Option<String>,
	#[serde(default)]
	body_text: String,
	repository: ApiRepository,
	labels: Option<Nodes<ApiLabel>>,
	assignees: Nodes<ApiUser>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiRepository {
	name_with_owner: String,
}

#[derive(Deserialize)]
struct Nodes<T> {
	nodes: Vec<T>,
}

#[derive(Deserialize)]
struct ApiLabel {
	name: String,
}

#[derive(Deserialize)]
struct ApiUser {
	login: String,
}

/// Whose issues they are, for all that one query describes.
struct Reader<'a> {
	host: &'a str,
	login: Option<&'a str>,
	now: i64,
}

impl Reader<'_> {
	/// `None` for a `null`, and for the `{}` a pull request is in a search.
	fn issue(&self, value: &Value) -> Option<Issue> {
		let issue: ApiIssue = serde_json::from_value(value.clone()).ok()?;
		let (state_name, state_kind) = match (issue.state.as_str(), issue.state_reason.as_deref()) {
			("OPEN", _) => ("Open", IssueStateKind::Unstarted),
			(_, Some("NOT_PLANNED")) => ("Not planned", IssueStateKind::Canceled),
			(_, Some("DUPLICATE")) => ("Duplicate", IssueStateKind::Duplicate),
			_ => ("Closed", IssueStateKind::Completed),
		};
		let mine = |user: &ApiUser| self.login == Some(user.login.as_str());
		let assigned_to_me = issue.assignees.nodes.iter().any(mine);
		let words: Vec<&str> = issue.body_text.split_whitespace().collect();
		Some(Issue {
			tracker: Tracker::GitHub,
			workspace_id: self.host.to_owned(),
			id: issue.id,
			key: format!("{}#{}", issue.repository.name_with_owner, issue.number),
			title: issue.title,
			url: issue.url,
			state_name: state_name.to_owned(),
			state_kind,
			priority: None,
			labels: issue.labels.into_iter().flat_map(|l| l.nodes).map(|l| l.name).collect(),
			assignee: issue.assignees.nodes.into_iter().next().map(|user| user.login),
			assigned_to_me,
			excerpt: issues::shorten(&words.join(" ")),
			fetched_at: self.now,
			missing: false,
		})
	}

	fn issues(&self, nodes: &Value) -> Vec<Issue> {
		nodes.as_array().into_iter().flatten().filter_map(|node| self.issue(node)).collect()
	}
}

/// Issues by number, in the repository at `path`, and by id, in any.
pub(super) fn describe(
	bin: &Path,
	repository: &Repository,
	path: &str,
	numbers: &[u32],
	ids: &[String],
	now: i64,
) -> Result<Described, Trouble> {
	// The repository even with no number to ask about: an id that is gone and a
	// repository this login cannot see look the same from the id alone.
	let mut query = format!("query {{ viewer {{ login }} {} {{ nameWithOwner", in_repository(path));
	for number in numbers {
		let _ = write!(query, " n{number}: issue(number: {number}) {{ ...Fields }}");
	}
	query.push_str(" }");
	if !ids.is_empty() {
		let _ = write!(query, " nodes(ids: {}) {{ ...Fields }}", json!(ids));
	}
	let _ = write!(query, " }} {FRAGMENT}");

	let (data, trouble) = ask(bin, &repository.host, &query)?;
	let reader = Reader { host: &repository.host, login: data["viewer"]["login"].as_str(), now };
	let there = &data["repository"];
	let by_number = there.is_object().then(|| {
		let found = |number: &u32| Some((*number, reader.issue(&there[format!("n{number}")])?));
		numbers.iter().filter_map(found).collect::<HashMap<_, _>>()
	});
	let unread = by_number.is_none();
	Ok(Described {
		name: there["nameWithOwner"].as_str().map(str::to_owned),
		trouble: trouble.or_else(|| unread.then(|| no_such(path, &repository.host))),
		ids: reader.issues(&data["nodes"]),
		numbers: by_number,
	})
}

/// What a search finds in the repository, or with no text its open issues, the
/// ones assigned to the human first.
pub(super) fn find(
	bin: &Path,
	repository: &Repository,
	text: &str,
	now: i64,
) -> Result<Vec<Issue>, Trouble> {
	let mut path = repository.path.clone();
	// Twice at most: `repository` follows a rename and `search` does not, so a
	// remote with the old name finds nothing until it is asked by the new one.
	for _ in 0..2 {
		let search = |name: &str, terms: &str| {
			let terms = json!(format!("repo:{path} is:issue {terms}"));
			format!(
				" {name}: search(type: ISSUE, first: {RESULTS}, query: {terms}) {{ nodes {{ ...Fields }} }}"
			)
		};
		let searches = if text.is_empty() {
			search("mine", "is:open assignee:@me sort:updated-desc")
				+ &search("found", "is:open sort:updated-desc")
		} else {
			search("found", text)
		};
		let query = format!(
			"query {{ viewer {{ login }} {} {{ nameWithOwner hasIssuesEnabled }}{searches} }} {FRAGMENT}",
			in_repository(&path)
		);
		let (data, trouble) = ask(bin, &repository.host, &query)?;
		let Some(name) = data["repository"]["nameWithOwner"].as_str() else {
			return Err(trouble.unwrap_or_else(|| no_such(&path, &repository.host)));
		};
		if data["repository"]["hasIssuesEnabled"] == false {
			let message = format!("{name} has its issues turned off.");
			return Err(Trouble::new(TrackerState::Failed, message));
		}
		if !name.eq_ignore_ascii_case(&path) {
			super::learn(repository, name);
			path = name.to_owned();
			continue;
		}
		if let Some(trouble) = trouble {
			return Err(trouble);
		}
		let reader =
			Reader { host: &repository.host, login: data["viewer"]["login"].as_str(), now };
		let mut found = reader.issues(&data["mine"]["nodes"]);
		for issue in reader.issues(&data["found"]["nodes"]) {
			// A `repo:` that was typed widens the search, and it is this one only.
			let here = issue.key.rsplit_once('#').is_some_and(|(of, _)| of == name);
			if here && !found.iter().any(|f| f.id == issue.id) {
				found.push(issue);
			}
		}
		found.truncate(RESULTS);
		return Ok(found);
	}
	Err(no_such(&path, &repository.host))
}

fn in_repository(path: &str) -> String {
	let (owner, name) = path.split_once('/').unwrap_or((path, ""));
	format!("repository(owner: {}, name: {})", json!(owner), json!(name))
}

fn no_such(path: &str, host: &str) -> Trouble {
	let message = format!("gh can see no repository {path} on {host}.");
	Trouble::new(TrackerState::Failed, message)
}

/// Run a query. The trouble beside the data is the first of what was withheld.
fn ask(bin: &Path, host: &str, query: &str) -> Result<(Value, Option<Trouble>), Trouble> {
	let (data, withheld) = ask_in_parts(bin, host, query)?;
	Ok((data, withheld.into_iter().next().map(|w| w.trouble)))
}

/// Run a query that asks for several things, each of which can be withheld alone.
pub(in crate::services) fn ask_in_parts(
	bin: &Path,
	host: &str,
	query: &str,
) -> Result<(Value, Vec<Withheld>), Trouble> {
	let query = format!("query={query}");
	let args = ["api", "graphql", "--hostname", host, "-f", query.as_str()];
	let out = forge::run(bin, &args, None, TIMEOUT).map_err(|e| {
		warn!(error = %e, "gh api did not start");
		Trouble::new(TrackerState::Failed, e.to_string())
	})?;
	if out.timed_out {
		return Err(silent());
	}
	let answer: Option<Answer> = serde_json::from_str(&out.stdout).ok();
	let (data, errors) = answer.map_or((None, Vec::new()), |a| (a.data, a.errors));
	// What is not there is a `null` in the data already.
	let withheld = errors.into_iter().filter(|e| e.r#type != "NOT_FOUND").map(|e| {
		let trouble = if e.r#type == "RATE_LIMITED" {
			let message = "GitHub is limiting requests from your account. Try again later.";
			Trouble::new(TrackerState::Unreachable, message)
		} else {
			Trouble::new(TrackerState::Failed, format!("GitHub answered: {}", e.message))
		};
		Withheld { of: e.path.first().and_then(Value::as_str).map(str::to_owned), trouble }
	});
	let withheld: Vec<Withheld> = withheld.collect();
	if let Some(data) = data.filter(Value::is_object) {
		return Ok((data, withheld));
	}
	let withheld = withheld.into_iter().next().map(|w| w.trouble);
	Err(withheld.unwrap_or_else(|| match forge::classify_failure(out.code, &out.stderr) {
		PullRequestsStatus::SignedOut => {
			Trouble::new(TrackerState::SignedOut, format!("gh is not signed in to {host}."))
		}
		PullRequestsStatus::Unreachable => silent(),
		_ => Trouble::new(
			TrackerState::Failed,
			forge::failure_message(&out).unwrap_or_else(|| "gh failed without saying why.".into()),
		),
	}))
}

fn silent() -> Trouble {
	Trouble::new(TrackerState::Unreachable, "GitHub did not answer. Check your connection.")
}
