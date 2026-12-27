//! GitLab merge requests, read through `glab` (F33, ADR-0082).
//!
//! The same decision as GitHub's, one tool over: factorai stores no credential,
//! runs `glab`, and parses what it prints. Running it, the branch and push
//! remote, and the checks roll-up are [`super::forge`]'s; what is GitLab's is
//! here.
//!
//! **One query per poll.** `glab api graphql` returns a branch's merge requests
//! with their diff stats, merge status and head pipeline's jobs together, so a
//! card's checks cost no call of their own. The query is GitLab's GraphQL
//! schema, which `glab api` passes through untouched; `glab mr list` has no
//! pipeline jobs and no diff stats.
//!
//! **Failure is a state, never an error**, as for GitHub.

use std::path::Path;
use std::time::{Duration, Instant};

use git2::Repository;
use parking_lot::RwLock;
use serde::Deserialize;
use tracing::warn;

use crate::models::{
	CheckStatus, ForgeCliState, ForgeCliStatus, ForgeHost, MergeStatus, PullRequest,
	PullRequestCheck, PullRequestState, PullRequests, PullRequestsStatus,
};
use crate::services::agent_cli::{self, ClaudeCliStatus};
use crate::services::forge::{self, remote_path, HeadBranch};

const GLAB: &str = "glab";

/// `glab auth status --all` calls every configured instance's API; the query is
/// one GraphQL round trip. Bounded for the same reason as `gh`'s.
const AUTH_TIMEOUT: Duration = Duration::from_secs(15);
const LIST_TIMEOUT: Duration = Duration::from_secs(20);

/// How long the host list is trusted before an unknown host asks `glab` again,
/// as for `gh` (`03-backend-rust.md` § forge).
const HOST_RECHECK: Duration = Duration::from_secs(10 * 60);

/// Every merge request whose source branch is `$branch`, in the project at
/// `$path`, with what a card shows. Fifty, newest first, as for GitHub.
const QUERY: &str = "query($path: ID!, $branch: String!) { project(fullPath: $path) { \
mergeRequests(sourceBranches: [$branch], state: all, first: 50, sort: UPDATED_DESC) { nodes { \
iid title webUrl state draft sourceBranch targetBranch updatedAt detailedMergeStatus \
diffStatsSummary { additions deletions } sourceProject { fullPath } \
headPipeline { status jobs(first: 100, retried: false) { nodes { \
name status webPath startedAt finishedAt allowFailure } } } } } } }";

/// Every host `glab` was configured for at its last auth check, and whether its
/// login was good. Read by [`is_gitlab_host`] on every status poll, so reading
/// never spawns; only [`check`] and [`refresh_hosts`] fill it.
static GLAB_HOSTS: RwLock<Option<HostCache>> = parking_lot::const_rwlock(None);

struct HostCache {
	hosts: Vec<ForgeHost>,
	/// When `glab` was last asked, answer or not.
	asked: Instant,
}

/// Whether a remote host is GitLab: `gitlab.com` (and its subdomains), or any
/// host `glab` was configured for at its last auth check — which is how a
/// self-managed instance is recognised with no setting.
pub fn is_gitlab_host(host: &str) -> bool {
	let host = host.to_ascii_lowercase();
	if host == "gitlab.com" || host.ends_with(".gitlab.com") {
		return true;
	}
	GLAB_HOSTS.read().as_ref().is_some_and(|c| c.hosts.iter().any(|h| bare(&h.host) == host))
}

/// A configured host without its port: a remote's URL names `gitlab.corp`
/// where `glab` may have been signed in to `gitlab.corp:8443`.
fn bare(host: &str) -> &str {
	host.split(':').next().unwrap_or(host)
}

/// The host `glab api --hostname` is given for a remote on `host`. Every
/// subdomain of `gitlab.com` (`altssh.gitlab.com` is SSH over 443) has its API
/// on `gitlab.com`; a self-managed host keeps the port it was signed in with.
pub(crate) fn api_host(host: &str) -> String {
	let host = host.to_ascii_lowercase();
	if host.ends_with(".gitlab.com") {
		return "gitlab.com".to_string();
	}
	GLAB_HOSTS
		.read()
		.as_ref()
		.and_then(|c| c.hosts.iter().find(|h| bare(&h.host) == host).map(|h| h.host.clone()))
		.unwrap_or(host)
}

/// Whether `glab`'s last check found a good login for `host`. `None` when the
/// host was not in its answer, or it has not been asked.
fn host_signed_in(host: &str) -> Option<bool> {
	let host = host.to_ascii_lowercase();
	GLAB_HOSTS.read().as_ref()?.hosts.iter().find(|h| h.host == host).map(|h| h.ok)
}

/// Ask `glab` for its hosts when the cache is missing or older than `recheck`.
/// `true` when it was asked, so the caller looks again.
pub fn refresh_hosts(override_path: Option<&Path>, recheck: Duration) -> bool {
	let stale = GLAB_HOSTS.read().as_ref().is_none_or(|c| c.asked.elapsed() >= recheck);
	if !stale {
		return false;
	}
	// No `glab` counts as asked too: the probe's login-shell tier is not run
	// again for every checkout on no forge (F33).
	let Ok(bin) = agent_cli::find_binary(GLAB, override_path) else {
		mark_hosts_asked();
		return false;
	};
	// The hosts come from `glab`'s config, not the network, so an answer is
	// remembered even when a host could not be reached: a VPN that is down
	// must not make a self-managed instance stop being GitLab.
	match auth_status(&bin) {
		Some(auth) => remember_hosts(&auth.hosts),
		None => mark_hosts_asked(),
	}
	true
}

fn remember_hosts(hosts: &[ForgeHost]) {
	let hosts = hosts
		.iter()
		.map(|h| ForgeHost { host: h.host.to_ascii_lowercase(), ..h.clone() })
		.collect();
	*GLAB_HOSTS.write() = Some(HostCache { hosts, asked: Instant::now() });
}

fn mark_hosts_asked() {
	let mut cache = GLAB_HOSTS.write();
	match cache.as_mut() {
		Some(c) => c.asked = Instant::now(),
		None => *cache = Some(HostCache { hosts: vec![], asked: Instant::now() }),
	}
}

/// Where `glab` is, what version, and who it is signed in as (F11, F33).
pub fn check(override_path: Option<&Path>) -> ForgeCliStatus {
	let Ok(bin) = agent_cli::find_binary(GLAB, override_path) else {
		return ForgeCliStatus {
			state: ForgeCliState::NotInstalled,
			binary_path: None,
			version: None,
			hosts: vec![],
		};
	};
	let version = agent_cli::version_for(&bin);
	let (state, hosts) = match auth_status(&bin) {
		Some(auth) => {
			remember_hosts(&auth.hosts);
			(auth.state(), auth.hosts)
		}
		// No answer in time: what was known stays known.
		None => {
			mark_hosts_asked();
			(ForgeCliState::Unreachable, vec![])
		}
	};
	ForgeCliStatus { state, binary_path: Some(bin.to_string_lossy().into_owned()), version, hosts }
}

/// Probe one path as if it were the override, without saving it. No network.
pub fn probe_binary(path: &Path) -> ClaudeCliStatus {
	match agent_cli::find_binary(GLAB, Some(path)) {
		Ok(p) => ClaudeCliStatus {
			installed: true,
			version: agent_cli::version_for(&p),
			binary_path: Some(p.to_string_lossy().into_owned()),
		},
		Err(_) => ClaudeCliStatus { installed: false, binary_path: None, version: None },
	}
}

// ── glab auth status ────────────────────────────────────────────────────────

struct AuthStatus {
	hosts: Vec<ForgeHost>,
	timed_out: bool,
}

impl AuthStatus {
	fn state(&self) -> ForgeCliState {
		if self.hosts.iter().any(|h| h.ok) {
			ForgeCliState::Connected
		} else if self.timed_out {
			ForgeCliState::Unreachable
		} else {
			ForgeCliState::SignedOut
		}
	}
}

/// `glab auth status --all --output json`. It exits 1 when any host failed,
/// with the JSON still on stdout, so the exit code is not read. A `glab` older
/// than that flag (Ubuntu ships 1.36) is read from its text form instead,
/// which it prints on stderr. `None` when it did not answer in time.
fn auth_status(bin: &Path) -> Option<AuthStatus> {
	let out = forge::run(bin, &["auth", "status", "--all", "--output", "json"], None, AUTH_TIMEOUT)
		.ok()?;
	if out.timed_out {
		return None;
	}
	if let Some(parsed) = parse_auth_json(&out.stdout) {
		return Some(parsed);
	}
	let out = forge::run(bin, &["auth", "status"], None, AUTH_TIMEOUT).ok()?;
	if out.timed_out {
		return None;
	}
	Some(parse_auth_text(&format!("{}\n{}", out.stdout, out.stderr)))
}

/// The text form of an older `glab auth status`: a line naming each host, then
/// `✓ Logged in to <host> as <login> (…)` for a good token, or
/// `x <host>: api call failed: …` for a bad or unreachable one.
fn parse_auth_text(text: &str) -> AuthStatus {
	fn entry(hosts: &mut Vec<ForgeHost>, host: &str) -> usize {
		if let Some(i) = hosts.iter().position(|h| h.host == host) {
			return i;
		}
		hosts.push(ForgeHost { host: host.to_string(), login: None, active: true, ok: false });
		hosts.len() - 1
	}
	let mut hosts: Vec<ForgeHost> = Vec::new();
	let mut timed_out = false;
	for line in text.lines() {
		let trimmed = line.trim();
		if let Some(i) = trimmed.find("Logged in to ") {
			let mut words = trimmed[i + "Logged in to ".len()..].split_whitespace();
			let host = words.next().unwrap_or_default();
			let login = match (words.next(), words.next()) {
				(Some("as"), Some(login)) => Some(login.to_string()),
				_ => None,
			};
			if !host.is_empty() {
				let i = entry(&mut hosts, host);
				hosts[i].ok = true;
				hosts[i].login = login;
			}
		} else if let Some((host, why)) =
			trimmed.strip_prefix("x ").and_then(|r| r.split_once(": "))
		{
			if !host.contains(' ') {
				entry(&mut hosts, host);
				timed_out |= is_network_error(why);
			}
		} else if !line.starts_with(char::is_whitespace)
			&& !trimmed.is_empty()
			&& !trimmed.contains(' ')
			&& trimmed.contains('.')
			&& !trimmed.contains('/')
		{
			// A host's heading line.
			entry(&mut hosts, trimmed);
		}
	}
	AuthStatus { hosts, timed_out }
}

#[derive(Deserialize)]
struct AuthJson {
	#[serde(default)]
	hosts: Vec<AuthEntry>,
}

#[derive(Deserialize)]
struct AuthEntry {
	#[serde(default)]
	host: String,
	/// `success` for a good login, `error` otherwise.
	#[serde(default)]
	state: String,
	#[serde(default)]
	error: Option<String>,
	#[serde(default)]
	user: Option<String>,
	#[serde(default)]
	username: Option<String>,
}

fn parse_auth_json(stdout: &str) -> Option<AuthStatus> {
	let parsed: AuthJson = serde_json::from_str(stdout.trim()).ok()?;
	let mut timed_out = false;
	let hosts = parsed
		.hosts
		.into_iter()
		.filter(|e| !e.host.is_empty())
		.map(|e| {
			let error = e.error.as_deref().unwrap_or_default();
			let ok = e.state.eq_ignore_ascii_case("success") && error.is_empty();
			if !ok && is_network_error(error) {
				timed_out = true;
			}
			ForgeHost {
				host: e.host,
				login: e.user.or(e.username).filter(|l| !l.is_empty()),
				// One account per instance in glab.
				active: true,
				ok,
			}
		})
		.collect();
	Some(AuthStatus { hosts, timed_out })
}

/// `glab`'s words for "the network, not the token".
fn is_network_error(text: &str) -> bool {
	let t = text.to_ascii_lowercase();
	[
		"timeout",
		"timed out",
		"deadline exceeded",
		"dial tcp",
		"no such host",
		"connection refused",
		"network is unreachable",
		"tls handshake",
		"could not resolve",
	]
	.iter()
	.any(|m| t.contains(m))
}

// ── Merge requests ──────────────────────────────────────────────────────────

/// Every merge request whose source branch is the checkout's (F33): the
/// GitLab half of [`forge::pull_requests`], which has already decided that
/// `host` is GitLab's.
///
/// **Which project is asked**: the remote named `upstream` when it is on the
/// same host — a fork's merge requests live in the parent — and otherwise the
/// project the branch is pushed to. **Which MRs are this branch's**: those
/// whose source project is the one the branch is pushed to, so the parent's
/// branch of the same name, or another fork's, is not.
pub(crate) fn merge_requests(
	repo: &Repository,
	head: &HeadBranch,
	host: &str,
	override_path: Option<&Path>,
) -> PullRequests {
	let branch = Some(head.branch.clone());
	let Ok(bin) = agent_cli::find_binary(GLAB, override_path) else {
		return forge::status_only(PullRequestsStatus::CliMissing, branch);
	};
	let Some(source) = head.remote_url.as_deref().and_then(remote_path) else {
		return failed(branch, "the remote's URL names no GitLab project".to_string());
	};
	let target = parent_project(repo, host, &source).unwrap_or_else(|| source.clone());
	let api = api_host(host);

	let query = format!("query={QUERY}");
	let path = format!("path={target}");
	let branch_field = format!("branch={}", head.branch);
	let args = [
		"api",
		"graphql",
		"--hostname",
		api.as_str(),
		"-f",
		query.as_str(),
		"-f",
		path.as_str(),
		"-f",
		branch_field.as_str(),
	];
	let out = match forge::run(&bin, &args, repo.workdir(), LIST_TIMEOUT) {
		Ok(out) => out,
		Err(e) => {
			warn!(error = %e, "glab api did not start");
			return failed(branch, e.to_string());
		}
	};
	if out.timed_out {
		return forge::status_only(PullRequestsStatus::Unreachable, branch);
	}
	if out.code != Some(0) {
		let status = classify_failure(&format!("{}\n{}", out.stderr, out.stdout));
		let message = (status == PullRequestsStatus::Failed).then(|| forge::failure_message(&out));
		return PullRequests {
			status,
			forge: None,
			branch,
			repositories: vec![],
			pull_requests: vec![],
			stacks: vec![],
			message: message.flatten(),
		};
	}
	match parse_mr_list(&out.stdout, &source) {
		Ok(Some(pull_requests)) => PullRequests {
			status: PullRequestsStatus::Ready,
			forge: None,
			branch,
			repositories: vec![],
			pull_requests,
			stacks: vec![],
			message: None,
		},
		// No project at that path that this login can see. A private project
		// asked anonymously looks exactly like this, so `glab`'s hosts are read
		// (when stale) to tell the two apart: `gitlab.com` is known as GitLab
		// without ever asking.
		Ok(None) => {
			refresh_hosts(override_path, HOST_RECHECK);
			if host_signed_in(&api) == Some(false) {
				forge::status_only(PullRequestsStatus::SignedOut, branch)
			} else {
				failed(branch, format!("glab can see no project {target} on {api}"))
			}
		}
		Err(e) => failed(branch, format!("could not read glab's answer: {e}")),
	}
}

fn failed(branch: Option<String>, message: String) -> PullRequests {
	PullRequests {
		status: PullRequestsStatus::Failed,
		forge: None,
		branch,
		repositories: vec![],
		pull_requests: vec![],
		stacks: vec![],
		message: Some(message),
	}
}

/// What a failed `glab api` means, from its words: it has no exit codes of its
/// own for these.
pub(crate) fn classify_failure(text: &str) -> PullRequestsStatus {
	let t = text.to_ascii_lowercase();
	if ["401", "unauthorized", "no token", "not logged in", "invalid token", "token is expired"]
		.iter()
		.any(|m| t.contains(m))
	{
		PullRequestsStatus::SignedOut
	} else if is_network_error(&t) {
		PullRequestsStatus::Unreachable
	} else {
		PullRequestsStatus::Failed
	}
}

/// The project a fork's merge requests live in: the remote named `upstream`,
/// otherwise `origin` when the branch is pushed somewhere else — both only on
/// the same host. `None` when neither is another project (F33 § GitLab).
fn parent_project(repo: &Repository, host: &str, source: &str) -> Option<String> {
	let host = host.to_ascii_lowercase();
	["upstream", "origin"].into_iter().find_map(|name| {
		let remote = repo.find_remote(name).ok()?;
		let url = remote.url().ok()?;
		if forge::url_host(url).as_deref() != Some(host.as_str()) {
			return None;
		}
		remote_path(url).filter(|p| p != source)
	})
}

#[derive(Deserialize)]
struct Answer {
	data: Option<Data>,
	#[serde(default)]
	errors: Vec<GqlError>,
}

#[derive(Deserialize)]
struct GqlError {
	#[serde(default)]
	message: String,
}

#[derive(Deserialize)]
struct Data {
	project: Option<Project>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Project {
	merge_requests: Connection<RawMr>,
}

#[derive(Deserialize)]
struct Connection<T> {
	#[serde(default = "Vec::new")]
	nodes: Vec<T>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMr {
	iid: String,
	#[serde(default)]
	title: String,
	#[serde(default)]
	web_url: String,
	#[serde(default)]
	state: String,
	#[serde(default)]
	draft: bool,
	#[serde(default)]
	source_branch: String,
	#[serde(default)]
	target_branch: String,
	#[serde(default)]
	updated_at: String,
	#[serde(default)]
	detailed_merge_status: Option<String>,
	#[serde(default)]
	diff_stats_summary: Option<DiffStats>,
	#[serde(default)]
	source_project: Option<ProjectRef>,
	#[serde(default)]
	head_pipeline: Option<Pipeline>,
}

#[derive(Deserialize)]
struct DiffStats {
	#[serde(default)]
	additions: u64,
	#[serde(default)]
	deletions: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectRef {
	full_path: String,
}

#[derive(Deserialize)]
struct Pipeline {
	jobs: Option<Connection<RawJob>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawJob {
	#[serde(default)]
	name: String,
	#[serde(default)]
	status: String,
	#[serde(default)]
	web_path: Option<String>,
	#[serde(default)]
	started_at: Option<String>,
	#[serde(default)]
	finished_at: Option<String>,
	#[serde(default)]
	allow_failure: bool,
}

/// The branch's merge requests from `glab api graphql`'s answer, open first
/// then newest. `Ok(None)` when the project is not there (or not visible);
/// `Err` when the answer is not what was asked for.
fn parse_mr_list(stdout: &str, source: &str) -> Result<Option<Vec<PullRequest>>, String> {
	let answer: Answer = serde_json::from_str(stdout.trim()).map_err(|e| e.to_string())?;
	if let Some(e) = answer.errors.first() {
		return Err(e.message.clone());
	}
	let Some(project) = answer.data.and_then(|d| d.project) else {
		return Ok(None);
	};
	let mut mrs: Vec<PullRequest> = project
		.merge_requests
		.nodes
		.into_iter()
		// A hidden fork's source project reads as null: not this branch either.
		.filter(|mr| {
			mr.source_project.as_ref().is_some_and(|p| p.full_path.eq_ignore_ascii_case(source))
		})
		.filter_map(merge_request)
		.collect();
	mrs.sort_by(|a, b| {
		(a.state != PullRequestState::Open)
			.cmp(&(b.state != PullRequestState::Open))
			.then_with(|| b.updated_at.cmp(&a.updated_at))
	});
	Ok(Some(mrs))
}

/// What is asked of one merge request that is not looked up by its branch (F33).
/// Read with [`from_api`].
pub(crate) const API_FIELDS: &str = "iid title webUrl state draft sourceBranch targetBranch \
	updatedAt detailedMergeStatus diffStatsSummary { additions deletions } \
	headPipeline { jobs(first: 100, retried: false) { nodes { \
	name status webPath startedAt finishedAt allowFailure } } }";

/// One merge request as the API gives it. `None` for a `null`.
pub(crate) fn from_api(node: serde_json::Value) -> Option<PullRequest> {
	serde_json::from_value(node).ok().and_then(merge_request)
}

fn merge_request(raw: RawMr) -> Option<PullRequest> {
	let number = raw.iid.parse().ok()?;
	let state = match raw.state.as_str() {
		"merged" => PullRequestState::Merged,
		"closed" => PullRequestState::Closed,
		// `opened`, and `locked`, which is an open MR mid-merge.
		_ => PullRequestState::Open,
	};
	// Job pages are paths on the instance the MR's own URL names.
	let origin = web_origin(&raw.web_url);
	let checks: Vec<PullRequestCheck> = raw
		.head_pipeline
		.and_then(|p| p.jobs)
		.map(|j| j.nodes)
		.unwrap_or_default()
		.into_iter()
		.map(|job| check_of(job, origin))
		.collect();
	Some(PullRequest {
		number,
		title: raw.title,
		url: raw.web_url.clone(),
		state,
		is_draft: raw.draft,
		head_ref: raw.source_branch,
		base_ref: raw.target_branch,
		additions: raw.diff_stats_summary.as_ref().map_or(0, |d| d.additions),
		deletions: raw.diff_stats_summary.as_ref().map_or(0, |d| d.deletions),
		updated_at: raw.updated_at,
		review_decision: None,
		merge_status: (state == PullRequestState::Open)
			.then(|| raw.detailed_merge_status.as_deref().map(merge_status))
			.flatten(),
		rollup: forge::rollup_of(&checks),
		checks,
	})
}

/// `https://host` out of a web URL, or `None` when it has no scheme.
fn web_origin(url: &str) -> Option<&str> {
	let (scheme, rest) = url.split_once("://")?;
	let host_len = rest.find('/').unwrap_or(rest.len());
	Some(&url[..scheme.len() + 3 + host_len])
}

fn check_of(job: RawJob, origin: Option<&str>) -> PullRequestCheck {
	let status = match job.status.as_str() {
		"SUCCESS" => CheckStatus::Success,
		// A job allowed to fail does not fail the pipeline, so it is not a
		// failure to act on.
		"FAILED" if job.allow_failure => CheckStatus::Neutral,
		"FAILED" => CheckStatus::Failure,
		"CANCELED" | "CANCELING" | "SKIPPED" | "MANUAL" => CheckStatus::Neutral,
		// CREATED, PENDING, RUNNING, PREPARING, SCHEDULED, WAITING_*.
		_ => CheckStatus::Pending,
	};
	PullRequestCheck {
		name: job.name,
		status,
		url: origin.zip(job.web_path).map(|(o, p)| format!("{o}{p}")),
		started_at: job.started_at,
		completed_at: job.finished_at,
	}
}

/// GitLab's `detailedMergeStatus`, folded into what a sentence can say.
fn merge_status(raw: &str) -> MergeStatus {
	match raw {
		"MERGEABLE" => MergeStatus::Mergeable,
		"NOT_APPROVED" | "APPROVALS_SYNCING" => MergeStatus::NeedsApproval,
		"REQUESTED_CHANGES" => MergeStatus::ChangesRequested,
		"CONFLICT" => MergeStatus::Conflict,
		"NEED_REBASE" => MergeStatus::NeedsRebase,
		"CI_STILL_RUNNING" => MergeStatus::PipelineRunning,
		"CI_MUST_PASS" => MergeStatus::PipelineMustPass,
		"DISCUSSIONS_NOT_RESOLVED" => MergeStatus::DiscussionsOpen,
		"DRAFT_STATUS" => MergeStatus::Draft,
		"CHECKING" | "UNCHECKED" | "PREPARING" => MergeStatus::Checking,
		_ => MergeStatus::Blocked,
	}
}

#[cfg(test)]
mod tests {
	#[cfg(unix)]
	use std::os::unix::fs::PermissionsExt;
	use std::path::PathBuf;

	use super::*;
	use crate::models::{CheckRollup, Forge};

	fn fixture(name: &str) -> PathBuf {
		Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures/forge").join(name)
	}

	fn read_fixture(name: &str) -> String {
		std::fs::read_to_string(fixture(name)).unwrap()
	}

	#[test]
	fn auth_json_reports_each_host_and_the_overall_state() {
		let auth = parse_auth_json(&read_fixture("glab-auth-status.json")).unwrap();
		assert_eq!(auth.state(), ForgeCliState::Connected);
		let com = auth.hosts.iter().find(|h| h.host == "gitlab.com").unwrap();
		assert!(com.ok);
		assert_eq!(com.login.as_deref(), Some("ada-lovelace"));
		let corp = auth.hosts.iter().find(|h| h.host == "gitlab.corp.example").unwrap();
		assert!(!corp.ok, "a 401 is a bad login, not a good one");
		assert!(!auth.timed_out);
	}

	#[test]
	fn auth_json_tells_signed_out_from_offline() {
		let signed_out =
			parse_auth_json(&read_fixture("glab-auth-status-signed-out.json")).unwrap();
		assert_eq!(signed_out.state(), ForgeCliState::SignedOut);
		let offline = r#"{"hosts":[{"host":"gitlab.com","state":"error","error":"Get \"https://gitlab.com/api/v4/user\": dial tcp: lookup gitlab.com: no such host"}]}"#;
		assert_eq!(parse_auth_json(offline).unwrap().state(), ForgeCliState::Unreachable);
	}

	#[test]
	fn auth_text_from_an_older_glab_is_read_too() {
		let signed_out = "gitlab.com\n  x gitlab.com: api call failed: GET https://gitlab.com/api/v4/user: 401 {message: 401 Unauthorized}\n  \u{2713} Git operations for gitlab.com configured to use ssh protocol.\n  x No token provided\nA new version of glab has been released: v1.36.0 -> v1.140.0\nhttps://gitlab.com/gitlab-org/cli/-/releases/v1.140.0\n";
		let auth = parse_auth_text(signed_out);
		assert_eq!(auth.state(), ForgeCliState::SignedOut);
		assert_eq!(auth.hosts.len(), 1, "{:?}", auth.hosts);

		let signed_in = "gitlab.com\n  \u{2713} Logged in to gitlab.com as ada-lovelace (/home/a/.config/glab-cli/config.yml)\n  \u{2713} Git operations for gitlab.com configured to use ssh protocol.\n";
		let auth = parse_auth_text(signed_in);
		assert_eq!(auth.state(), ForgeCliState::Connected);
		assert_eq!(auth.hosts[0].login.as_deref(), Some("ada-lovelace"));
	}

	#[test]
	fn the_list_keeps_this_branchs_mrs_open_first_and_reads_the_pipeline() {
		let mrs =
			parse_mr_list(&read_fixture("glab-mr-list.json"), "octo/billing").unwrap().unwrap();
		let order: Vec<u64> = mrs.iter().map(|m| m.number).collect();
		// 42 open, 37 merged, 31 closed. 44 is open and newest, but from a fork.
		assert_eq!(order, vec![42, 37, 31]);

		let open = &mrs[0];
		assert_eq!(open.state, PullRequestState::Open);
		assert_eq!(open.merge_status, Some(MergeStatus::NeedsApproval));
		assert_eq!((open.additions, open.deletions), (53, 3));
		assert_eq!(open.rollup, CheckRollup::Failure);
		let lint = open.checks.iter().find(|c| c.name == "lint").unwrap();
		assert_eq!(lint.status, CheckStatus::Failure);
		assert_eq!(lint.url.as_deref(), Some("https://gitlab.com/octo/billing/-/jobs/9001"));
		let flaky = open.checks.iter().find(|c| c.name == "e2e: flaky").unwrap();
		assert_eq!(flaky.status, CheckStatus::Neutral, "allowed to fail");
		let deploy = open.checks.iter().find(|c| c.name == "deploy").unwrap();
		assert_eq!(deploy.status, CheckStatus::Neutral, "manual");
		let unit = open.checks.iter().find(|c| c.name == "unit").unwrap();
		assert_eq!(unit.status, CheckStatus::Pending);

		let merged = mrs.iter().find(|m| m.number == 37).unwrap();
		assert_eq!(merged.state, PullRequestState::Merged);
		assert_eq!(merged.merge_status, None, "only an open MR has one");
		assert_eq!(merged.rollup, CheckRollup::Success);
		let closed = mrs.iter().find(|m| m.number == 31).unwrap();
		assert_eq!(closed.rollup, CheckRollup::None, "no pipeline");
	}

	#[test]
	fn a_fork_sees_its_own_mrs_and_a_missing_project_is_none() {
		let list = read_fixture("glab-mr-list.json");
		let fork = parse_mr_list(&list, "someone-else/billing").unwrap().unwrap();
		assert_eq!(fork.iter().map(|m| m.number).collect::<Vec<_>>(), vec![44]);
		assert!(parse_mr_list(r#"{"data":{"project":null}}"#, "octo/billing").unwrap().is_none());
		assert!(parse_mr_list(r#"{"errors":[{"message":"boom"}]}"#, "octo/billing").is_err());
	}

	#[test]
	fn project_path_keeps_nested_groups() {
		assert_eq!(remote_path("git@gitlab.com:octo/billing.git").as_deref(), Some("octo/billing"));
		assert_eq!(
			remote_path("https://gitlab.corp.example/team/sub/svc.git/").as_deref(),
			Some("team/sub/svc")
		);
		assert_eq!(
			remote_path("ssh://git@gitlab.com:2222/octo/billing").as_deref(),
			Some("octo/billing")
		);
		assert_eq!(remote_path("https://gitlab.com/octo"), None);
	}

	#[test]
	fn merge_status_names_what_blocks_the_merge() {
		assert_eq!(merge_status("MERGEABLE"), MergeStatus::Mergeable);
		assert_eq!(merge_status("CI_STILL_RUNNING"), MergeStatus::PipelineRunning);
		assert_eq!(merge_status("CONFLICT"), MergeStatus::Conflict);
		assert_eq!(merge_status("SECURITY_POLICY_VIOLATIONS"), MergeStatus::Blocked);
	}

	#[test]
	fn a_failed_query_is_classified_by_what_glab_said() {
		assert_eq!(classify_failure("ERROR: 401 Unauthorized"), PullRequestsStatus::SignedOut);
		assert_eq!(
			classify_failure("dial tcp: lookup gitlab.com: no such host"),
			PullRequestsStatus::Unreachable
		);
		assert_eq!(classify_failure("something else"), PullRequestsStatus::Failed);
	}

	// ── Against a fake glab and a real repository ──────────────────────────

	/// A `glab` that answers from the fixtures, and records the arguments of
	/// its last `api` call.
	#[cfg(unix)]
	fn fake_glab(dir: &Path, api: &str) -> PathBuf {
		let p = dir.join("glab");
		let log = dir.join("glab-args.log");
		let script = format!(
			"#!/bin/sh\n\
			 case \"$1 $2\" in\n\
			   '--version ') echo 'glab 1.140.0 (abc1234)' ;;\n\
			   'auth status') cat '{auth}' ;;\n\
			   'api graphql') printf '%s\\n' \"$@\" > '{log}'; {api} ;;\n\
			 esac\n",
			auth = fixture("glab-auth-status.json").display(),
			log = log.display(),
		);
		std::fs::write(&p, script).unwrap();
		std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
		p
	}

	fn repo_on_branch(dir: &Path, origin: &str, branch: &str) -> Repository {
		let repo = Repository::init(dir).unwrap();
		{
			let sig = git2::Signature::now("t", "t@example.com").unwrap();
			let tree = repo.treebuilder(None).unwrap().write().unwrap();
			let tree = repo.find_tree(tree).unwrap();
			let commit = repo.commit(None, &sig, &sig, "init", &tree, &[]).unwrap();
			let commit = repo.find_commit(commit).unwrap();
			repo.branch(branch, &commit, true).unwrap();
		}
		repo.set_head(&format!("refs/heads/{branch}")).unwrap();
		repo.remote("origin", origin).unwrap();
		repo
	}

	#[cfg(unix)]
	#[test]
	fn a_gitlab_checkout_lists_its_merge_requests_through_glab() {
		let tmp = tempfile::TempDir::new().unwrap();
		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		repo_on_branch(&repo_dir, "git@gitlab.com:octo/billing.git", "fix/duplicate-invoices");
		let glab =
			fake_glab(tmp.path(), &format!("cat '{}'", fixture("glab-mr-list.json").display()));
		let no_gh = tmp.path().join("no-such-gh");

		let out = forge::pull_requests(repo_dir.to_str().unwrap(), Some(&no_gh), Some(&glab));
		assert_eq!(out.status, PullRequestsStatus::Ready);
		assert_eq!(out.forge, Some(Forge::GitLab));
		assert_eq!(out.pull_requests.len(), 3);
		let args = std::fs::read_to_string(tmp.path().join("glab-args.log")).unwrap();
		let args: Vec<&str> = args.lines().collect();
		assert!(args.windows(2).any(|w| w == ["--hostname", "gitlab.com"]), "{args:?}");
		assert!(args.contains(&"path=octo/billing"), "{args:?}");
		assert!(args.contains(&"branch=fix/duplicate-invoices"), "{args:?}");
	}

	#[cfg(unix)]
	#[test]
	fn a_fork_asks_the_upstream_project_for_its_own_mrs() {
		let tmp = tempfile::TempDir::new().unwrap();
		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		let repo = repo_on_branch(&repo_dir, "git@gitlab.com:someone-else/billing.git", "main");
		repo.remote("upstream", "https://gitlab.com/octo/billing.git").unwrap();
		let glab =
			fake_glab(tmp.path(), &format!("cat '{}'", fixture("glab-mr-list.json").display()));

		let out = forge::pull_requests(repo_dir.to_str().unwrap(), None, Some(&glab));
		let args = std::fs::read_to_string(tmp.path().join("glab-args.log")).unwrap();
		assert!(args.lines().any(|l| l == "path=octo/billing"), "{args}");
		assert_eq!(out.pull_requests.iter().map(|m| m.number).collect::<Vec<_>>(), vec![44]);
	}

	#[cfg(unix)]
	#[test]
	fn a_fork_pushed_to_another_remote_asks_origin() {
		// `origin` is the parent, the branch is pushed to the fork, and there
		// is no `upstream`: the MRs live in `origin`'s project.
		let tmp = tempfile::TempDir::new().unwrap();
		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		let repo = repo_on_branch(&repo_dir, "git@gitlab.com:octo/billing.git", "main");
		repo.remote("fork", "git@gitlab.com:someone-else/billing.git").unwrap();
		repo.config().unwrap().set_str("branch.main.pushRemote", "fork").unwrap();
		let glab =
			fake_glab(tmp.path(), &format!("cat '{}'", fixture("glab-mr-list.json").display()));

		let out = forge::pull_requests(repo_dir.to_str().unwrap(), None, Some(&glab));
		let args = std::fs::read_to_string(tmp.path().join("glab-args.log")).unwrap();
		assert!(args.lines().any(|l| l == "path=octo/billing"), "{args}");
		assert_eq!(out.pull_requests.iter().map(|m| m.number).collect::<Vec<_>>(), vec![44]);
	}

	#[test]
	fn a_gitlab_com_subdomain_is_asked_through_gitlab_com() {
		assert_eq!(api_host("altssh.gitlab.com"), "gitlab.com");
		assert_eq!(api_host("gitlab.com"), "gitlab.com");
		assert_eq!(bare("gitlab.corp:8443"), "gitlab.corp");
	}

	#[test]
	fn a_missing_glab_on_a_gitlab_remote_says_so() {
		let tmp = tempfile::TempDir::new().unwrap();
		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		repo_on_branch(&repo_dir, "https://gitlab.com/octo/billing.git", "main");

		let out = forge::pull_requests(
			repo_dir.to_str().unwrap(),
			None,
			Some(&tmp.path().join("no-such-glab")),
		);
		assert_eq!(out.status, PullRequestsStatus::CliMissing);
		assert_eq!(out.forge, Some(Forge::GitLab));
	}

	#[cfg(unix)]
	#[test]
	fn check_reports_binary_version_and_hosts() {
		let tmp = tempfile::TempDir::new().unwrap();
		let glab = fake_glab(tmp.path(), "exit 1");
		let status = check(Some(&glab));
		assert_eq!(status.state, ForgeCliState::Connected);
		assert_eq!(status.version.as_deref(), Some("1.140.0"));
		assert_eq!(status.hosts.len(), 2);
		assert!(is_gitlab_host("gitlab.corp.example"), "a configured host counts as GitLab");
	}
}
