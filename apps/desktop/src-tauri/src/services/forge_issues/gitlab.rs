//! GitLab's issues, through `glab api graphql` (F34, ADR-0096).
//!
//! **A query has a price here.** GitLab refuses one over 200 points without a
//! login and 250 with one, and an issue asked for by id costs about 13, so ids
//! are asked for a few at a time.
//!
//! **What this login cannot see is a `null`, with no error beside it.** Without a
//! login that is every private issue, so an answer to nobody never says that an
//! issue is gone.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tracing::warn;

use super::{Described, Repository, Trouble, RESULTS};
use crate::models::{Issue, IssueStateKind, PullRequestsStatus, Tracker, TrackerState};
use crate::services::{forge, glab, issues};

const TIMEOUT: Duration = Duration::from_secs(20);

/// How many ids go beside the numbers, and how many in a query of their own.
const IDS_BESIDE_NUMBERS: usize = 5;
const IDS_A_QUERY: usize = 10;

/// What is read of an issue, wherever it comes from.
const FIELDS: &str = "id reference(full: true) title webUrl state description \
	labels(first: 10) { nodes { title } } assignees(first: 10) { nodes { username } }";

#[derive(Deserialize)]
struct Answer {
	data: Option<Value>,
	#[serde(default)]
	errors: Vec<ApiError>,
}

#[derive(Deserialize)]
struct ApiError {
	#[serde(default)]
	message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiIssue {
	id: String,
	/// `team/billing#93`.
	reference: String,
	title: String,
	web_url: String,
	state: String,
	description: Option<String>,
	labels: Option<Nodes<ApiLabel>>,
	assignees: Option<Nodes<ApiUser>>,
}

#[derive(Deserialize)]
struct Nodes<T> {
	nodes: Vec<T>,
}

#[derive(Deserialize)]
struct ApiLabel {
	title: String,
}

#[derive(Deserialize)]
struct ApiUser {
	username: String,
}

/// Whose issues they are, for all that one answer describes.
struct Reader<'a> {
	host: &'a str,
	login: Option<&'a str>,
	now: i64,
}

impl<'a> Reader<'a> {
	fn new(repository: &'a Repository, data: &'a Value, now: i64) -> Self {
		let login = data["currentUser"]["username"].as_str();
		Self { host: &repository.host, login, now }
	}

	fn issue(&self, value: &Value) -> Option<Issue> {
		let issue: ApiIssue = serde_json::from_value(value.clone()).ok()?;
		let (state_name, state_kind) = match issue.state.as_str() {
			"closed" => ("Closed", IssueStateKind::Completed),
			_ => ("Open", IssueStateKind::Unstarted),
		};
		let assignees = issue.assignees.map_or_else(Vec::new, |a| a.nodes);
		let mine = |user: &ApiUser| self.login == Some(user.username.as_str());
		Some(Issue {
			tracker: Tracker::GitLab,
			workspace_id: self.host.to_owned(),
			id: issue.id,
			key: issue.reference,
			title: issue.title,
			url: issue.web_url,
			state_name: state_name.to_owned(),
			state_kind,
			priority: None,
			labels: issue.labels.into_iter().flat_map(|l| l.nodes).map(|l| l.title).collect(),
			assigned_to_me: assignees.iter().any(mine),
			assignee: assignees.into_iter().next().map(|user| user.username),
			excerpt: issues::excerpt(&issue.description.unwrap_or_default()),
			fetched_at: self.now,
			missing: false,
		})
	}

	fn issues(&self, nodes: &Value) -> Vec<Issue> {
		nodes.as_array().into_iter().flatten().filter_map(|node| self.issue(node)).collect()
	}

	/// Who is not signed in is told so, whatever else came back.
	fn signed_out(&self) -> Option<Trouble> {
		self.login.is_none().then(|| signed_out(self.host))
	}
}

/// Issues by number, in the project at `path`, and by id, in any.
pub(super) fn describe(
	bin: &Path,
	repository: &Repository,
	path: &str,
	numbers: &[u32],
	ids: &[String],
	now: i64,
) -> Result<Described, Trouble> {
	let (beside, others) = ids.split_at(ids.len().min(IDS_BESIDE_NUMBERS));
	// The project even with no number to ask about: an id that is gone and a
	// project this login cannot see look the same from the id alone.
	let asked = if numbers.is_empty() {
		String::new()
	} else {
		let iids: Vec<String> = numbers.iter().map(u32::to_string).collect();
		format!(" issues(iids: {}, first: 100) {{ nodes {{ iid {FIELDS} }} }}", json!(iids))
	};
	let project = format!(" project(fullPath: {}) {{ fullPath{asked} }}", json!(path));
	let data = ask(bin, repository, &(project + &by_id(beside)))?;
	let reader = Reader::new(repository, &data, now);
	let project = &data["project"];
	let numbered =
		|node: &Value| Some((super::number(node["iid"].as_str()?)?, reader.issue(node)?));
	let by_number = project.is_object().then(|| {
		let nodes = project["issues"]["nodes"].as_array().into_iter().flatten();
		nodes.filter_map(numbered).collect::<HashMap<_, _>>()
	});
	let unread = by_number.is_none();
	let mut found = Described {
		name: project["fullPath"].as_str().map(str::to_owned),
		numbers: by_number,
		ids: read_ids(&reader, &data, beside),
		trouble: reader.signed_out().or_else(|| unread.then(|| no_such(path, &repository.host))),
	};
	for ids in others.chunks(IDS_A_QUERY) {
		let data = match ask(bin, repository, &by_id(ids)) {
			Ok(data) => data,
			// What came before is still an answer.
			Err(trouble) => {
				found.trouble = Some(trouble);
				break;
			}
		};
		let reader = Reader::new(repository, &data, now);
		found.ids.extend(read_ids(&reader, &data, ids));
		found.trouble = found.trouble.or_else(|| reader.signed_out());
	}
	Ok(found)
}

fn by_id(ids: &[String]) -> String {
	ids.iter().enumerate().fold(String::new(), |mut query, (at, id)| {
		let _ = write!(query, " i{at}: issue(id: {}) {{ {FIELDS} }}", json!(id));
		query
	})
}

fn read_ids(reader: &Reader<'_>, data: &Value, ids: &[String]) -> Vec<Issue> {
	(0..ids.len()).filter_map(|at| reader.issue(&data[format!("i{at}")])).collect()
}

/// What a search finds in the project, or with no text its open issues, the ones
/// assigned to the human first.
pub(super) fn find(
	bin: &Path,
	repository: &Repository,
	text: &str,
	now: i64,
) -> Result<Vec<Issue>, Trouble> {
	let search = |which: &str| {
		let project = format!(
			" project(fullPath: {}) {{ issuesEnabled issues({which}, first: {RESULTS}, \
			 sort: UPDATED_DESC) {{ nodes {{ {FIELDS} }} }} }}",
			json!(repository.path)
		);
		ask(bin, repository, &project)
	};
	let data = if text.is_empty() {
		search("state: opened")?
	} else {
		search(&format!("search: {}", json!(text)))?
	};
	let reader = Reader::new(repository, &data, now);
	if let Some(trouble) = reader.signed_out() {
		return Err(trouble);
	}
	let project = &data["project"];
	if !project.is_object() {
		return Err(no_such(&repository.path, &repository.host));
	}
	if project["issuesEnabled"] == false {
		let message = format!("{} has its issues turned off.", repository.path);
		return Err(Trouble::new(TrackerState::Failed, message));
	}
	let found = reader.issues(&project["issues"]["nodes"]);
	let Some(login) = reader.login.filter(|_| text.is_empty()) else {
		return Ok(found);
	};
	// GitLab has no word for "me" here, so it is asked once it has said who that is.
	let mine = search(&format!("state: opened, assigneeUsernames: {}", json!([login])));
	// Without that answer the others are still open issues.
	let mut issues =
		mine.map_or_else(|_| Vec::new(), |m| reader.issues(&m["project"]["issues"]["nodes"]));
	for issue in found {
		if !issues.iter().any(|i| i.id == issue.id) {
			issues.push(issue);
		}
	}
	issues.truncate(RESULTS);
	Ok(issues)
}

fn no_such(path: &str, host: &str) -> Trouble {
	let message = format!("glab can see no project {path} on {host}.");
	Trouble::new(TrackerState::Failed, message)
}

fn signed_out(host: &str) -> Trouble {
	Trouble::new(TrackerState::SignedOut, format!("glab is not signed in to {host}."))
}

/// Run a query. GitLab answers all of it or, for one it does not accept, nothing.
fn ask(bin: &Path, repository: &Repository, query: &str) -> Result<Value, Trouble> {
	let query = format!("query=query {{ currentUser {{ username }}{query} }}");
	let host = glab::api_host(&repository.host);
	let args = ["api", "graphql", "--hostname", host.as_str(), "-f", query.as_str()];
	let out = forge::run(bin, &args, None, TIMEOUT).map_err(|e| {
		warn!(error = %e, "glab api did not start");
		Trouble::new(TrackerState::Failed, e.to_string())
	})?;
	if out.timed_out {
		return Err(silent());
	}
	let answer: Option<Answer> = serde_json::from_str(out.stdout.trim()).ok();
	let (data, errors) = answer.map_or((None, Vec::new()), |a| (a.data, a.errors));
	if let Some(e) = errors.first() {
		// A token that expired or was revoked: `Invalid token`.
		if glab::classify_failure(&e.message) == PullRequestsStatus::SignedOut {
			return Err(signed_out(&repository.host));
		}
		let message = format!("GitLab answered: {}", e.message);
		return Err(Trouble::new(TrackerState::Failed, message));
	}
	if let Some(data) = data.filter(Value::is_object) {
		return Ok(data);
	}
	Err(match glab::classify_failure(&format!("{}\n{}", out.stderr, out.stdout)) {
		PullRequestsStatus::SignedOut => signed_out(&repository.host),
		PullRequestsStatus::Unreachable => silent(),
		_ => Trouble::new(
			TrackerState::Failed,
			forge::failure_message(&out)
				.unwrap_or_else(|| "glab failed without saying why.".into()),
		),
	})
}

fn silent() -> Trouble {
	Trouble::new(TrackerState::Unreachable, "GitLab did not answer. Check your connection.")
}
