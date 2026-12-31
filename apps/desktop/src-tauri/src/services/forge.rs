//! Pull requests, read through the forge's own CLI (F33, ADR-0082).
//!
//! factorai stores no credential: it runs `gh`, which is already signed in on
//! the machine of anyone who wants this, and parses its `--json` output. The
//! binary is found by the same three tiers as an agent's
//! ([`agent_cli::find_binary`]), with the user's `github.binary` override first.
//!
//! **Failure is a state, never an error.** Not installed, signed out, offline
//! and "`gh` would not pick a repository" each come back as a value the
//! renderer explains, so nothing here returns `Err` for something the human can
//! fix outside the app.
//!
//! **Every call here spawns a process, and most reach the network**, so the
//! commands run them on the blocking pool (ADR-0035) and the renderer polls only
//! what is on screen.
//!
//! GitHub lives here, with what both forges share: running a CLI with a
//! deadline, the branch a checkout pushes and where, and the checks roll-up.
//! GitLab, through `glab`, is the same decision one tool over, in
//! [`super::glab`]; [`pull_requests`] picks the forge from the remote's host.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Seek};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use git2::Repository;
use parking_lot::RwLock;
use serde::Deserialize;
use tracing::{debug, warn};

use crate::models::{
	CheckRollup, CheckStatus, Forge, ForgeCliState, ForgeCliStatus, ForgeHost, PullRequest,
	PullRequestCheck, PullRequestState, PullRequests, PullRequestsStatus, ReviewDecision,
};
use crate::services::agent_cli::{self, ClaudeCliStatus};
use crate::services::{child_env, glab, pull_request_stacks};

const GH: &str = "gh";

/// `gh auth status` validates each token against its host, so it waits on the
/// network; `gh pr list` is one GraphQL query. Generous, because a slow VPN is
/// not a hung binary, but bounded, because this holds a blocking-pool thread.
const AUTH_TIMEOUT: Duration = Duration::from_secs(15);
const LIST_TIMEOUT: Duration = Duration::from_secs(20);

/// How many PRs one branch lists. A branch reused for twenty PRs is not a case
/// the tab needs to page through.
const LIST_LIMIT: &str = "50";

/// The fields `gh pr list --json` is asked for. Each one is read with a default,
/// so a field an older `gh` does not know reads as absent rather than failing
/// the whole parse.
const PR_FIELDS: &str = "number,title,url,state,isDraft,headRefName,baseRefName,additions,\
deletions,updatedAt,reviewDecision,statusCheckRollup,isCrossRepository,headRepositoryOwner,\
headRepository";

/// Every host `gh` was configured for at the last auth check, signed in or not.
///
/// `None` until the first check. Read by [`is_github_host`] — which `git_status`
/// and `git_graph` reach on every poll through `git::remote_host` — so it must
/// never spawn; only [`check`] and [`refresh_hosts`] fill it.
static GH_HOSTS: RwLock<Option<HostCache>> = parking_lot::const_rwlock(None);

/// How long [`pull_requests`] trusts the host list before asking `gh` again
/// about a host it does not know: long enough that a GitLab checkout polled
/// every minute does not spawn `gh auth status` each time, short enough that a
/// `gh auth login --hostname` for an Enterprise host is noticed without a
/// restart.
pub(crate) const HOST_RECHECK: Duration = Duration::from_secs(10 * 60);

struct HostCache {
	hosts: Vec<String>,
	/// When `gh` was last asked, answer or not: a timeout counts, so an
	/// offline machine is not asked again on the next poll.
	asked: Instant,
}

/// Where `gh` is, what version, and who it is signed in as (F33).
pub fn check(override_path: Option<&Path>) -> ForgeCliStatus {
	let Ok(bin) = agent_cli::find_binary(GH, override_path) else {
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
		// No answer in time: the hosts are unknown, and the likeliest cause is
		// the network `gh auth status` was waiting on. What was known stays.
		None => {
			mark_hosts_asked();
			(ForgeCliState::Unreachable, vec![])
		}
	};
	ForgeCliStatus { state, binary_path: Some(bin.to_string_lossy().into_owned()), version, hosts }
}

/// Probe one path as if it were the override, without saving it — what the
/// Integrations section's override field validates on blur. No network.
pub fn probe_binary(path: &Path) -> ClaudeCliStatus {
	match agent_cli::find_binary(GH, Some(path)) {
		Ok(p) => ClaudeCliStatus {
			installed: true,
			version: agent_cli::version_for(&p),
			binary_path: Some(p.to_string_lossy().into_owned()),
		},
		Err(_) => ClaudeCliStatus { installed: false, binary_path: None, version: None },
	}
}

/// Every pull request whose head is `checkout`'s branch (F33).
///
/// `checkout` is a path inside the checkout the panel shows (F21) — the
/// session's own worktree, or the project's main one — never the repository's
/// `HEAD` in general, which may belong to a checkout nobody is looking at.
pub fn pull_requests(
	checkout: &str,
	gh_override: Option<&Path>,
	glab_override: Option<&Path>,
) -> PullRequests {
	// The panel refreshes in the background. Discovering a repository
	// across a WSL share would start its distribution (ADR-0098).
	#[cfg(windows)]
	if super::windows_files::is_wsl_share(Path::new(checkout)) {
		return status_only(PullRequestsStatus::NoRepository, None);
	}
	let Ok(repo) = Repository::discover(checkout) else {
		return status_only(PullRequestsStatus::NoRepository, None);
	};
	let mut out = on_branch(&repo, checkout, gh_override, glab_override);
	// Whatever the status: a linked one is shown beside any of them (ADR-0101).
	let remotes = issue_remotes(checkout).into_iter();
	out.repositories = remotes.map(|r| format!("{}/{}", web_host(&r.host), r.path)).collect();
	out
}

/// [`pull_requests`], once there is a repository to ask about.
fn on_branch(
	repo: &Repository,
	checkout: &str,
	gh_override: Option<&Path>,
	glab_override: Option<&Path>,
) -> PullRequests {
	let Some(head) = head_branch(repo) else {
		return status_only(PullRequestsStatus::Detached, None);
	};
	let branch = Some(head.branch.clone());
	let Some(host) = head.remote_url.as_deref().and_then(url_host) else {
		return status_only(PullRequestsStatus::NoForge, branch);
	};

	// A host either forge already claims is answered at once. Any other may
	// still be an Enterprise or self-managed instance, which only the CLIs know:
	// ask each that is installed, at most every [`HOST_RECHECK`], then decide.
	let forge = if is_github_host(&host) {
		Some(Forge::GitHub)
	} else if glab::is_gitlab_host(&host) {
		Some(Forge::GitLab)
	} else if refresh_hosts(gh_override, HOST_RECHECK) && is_github_host(&host) {
		Some(Forge::GitHub)
	} else if glab::refresh_hosts(glab_override, HOST_RECHECK) && glab::is_gitlab_host(&host) {
		Some(Forge::GitLab)
	} else {
		None
	};
	let mut out = match forge {
		Some(Forge::GitHub) => github(repo, checkout, &head, gh_override),
		Some(Forge::GitLab) => glab::merge_requests(repo, &head, &host, glab_override),
		None => return status_only(PullRequestsStatus::NoForge, branch),
	};
	out.forge = forge;
	out
}

/// Where a remote's host has its pages: `ssh.github.com` and `altssh.gitlab.com` are
/// SSH over port 443.
fn web_host(host: &str) -> &str {
	let of = |site: &&str| host.strip_suffix(*site).is_some_and(|sub| sub.ends_with('.'));
	["github.com", "gitlab.com"].into_iter().find(of).unwrap_or(host)
}

/// Ask `gh` for its hosts when the cache is missing or older than `recheck`. `true`
/// when it was asked, so the caller looks again; `false` when there is no `gh`, or
/// the cache is fresh and already said no.
pub(crate) fn refresh_hosts(gh_override: Option<&Path>, recheck: Duration) -> bool {
	// The read guard is dropped before the spawn: never hold a lock across a
	// child's wait.
	let stale = GH_HOSTS.read().as_ref().is_none_or(|c| c.asked.elapsed() >= recheck);
	if !stale {
		return false;
	}
	// No `gh` counts as asked too, so the probe's login shells are not run
	// again for every checkout on no forge.
	let Ok(bin) = agent_cli::find_binary(GH, gh_override) else {
		mark_hosts_asked();
		return false;
	};
	match auth_status(&bin) {
		Some(auth) if !auth.timed_out => remember_hosts(&auth.hosts),
		_ => mark_hosts_asked(),
	}
	true
}

/// The GitHub half of [`pull_requests`]: the host is known to be GitHub's.
fn github(
	repo: &Repository,
	checkout: &str,
	head: &HeadBranch,
	override_path: Option<&Path>,
) -> PullRequests {
	let branch = Some(head.branch.clone());
	let Ok(bin) = agent_cli::find_binary(GH, override_path) else {
		return status_only(PullRequestsStatus::CliMissing, branch);
	};

	let cwd = repo.workdir().unwrap_or_else(|| Path::new(checkout));
	let args = [
		"pr",
		"list",
		"--head",
		head.branch.as_str(),
		"--state",
		"all",
		"--limit",
		LIST_LIMIT,
		"--json",
		PR_FIELDS,
	];
	let out = match run(&bin, &args, Some(cwd), LIST_TIMEOUT) {
		Ok(out) => out,
		Err(e) => {
			warn!(error = %e, "gh pr list did not start");
			return PullRequests {
				status: PullRequestsStatus::Failed,
				forge: None,
				branch,
				repositories: vec![],
				pull_requests: vec![],
				stacks: vec![],
				message: Some(e.to_string()),
			};
		}
	};
	if out.timed_out {
		return status_only(PullRequestsStatus::Unreachable, branch);
	}
	if out.code != Some(0) {
		let status = classify_failure(out.code, &out.stderr);
		let message = (status == PullRequestsStatus::Failed).then(|| failure_message(&out));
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
	let head_repo = head.remote_url.as_deref().and_then(repo_slug);
	match parse_pr_list(&out.stdout, head_repo.as_ref()) {
		Ok(pull_requests) => PullRequests {
			status: PullRequestsStatus::Ready,
			forge: None,
			branch,
			repositories: vec![],
			stacks: pull_request_stacks::of_listed(&bin, &pull_requests),
			pull_requests,
			message: None,
		},
		Err(e) => PullRequests {
			status: PullRequestsStatus::Failed,
			forge: None,
			branch,
			repositories: vec![],
			pull_requests: vec![],
			stacks: vec![],
			message: Some(format!("could not read gh's answer: {e}")),
		},
	}
}

pub(crate) fn status_only(status: PullRequestsStatus, branch: Option<String>) -> PullRequests {
	PullRequests {
		status,
		forge: None,
		branch,
		repositories: vec![],
		pull_requests: vec![],
		stacks: vec![],
		message: None,
	}
}

/// Whether a remote host is GitHub: `github.com` (and its subdomains, which
/// `ssh.github.com` is), or any host `gh` was configured for at its last auth
/// check — which is how GitHub Enterprise is recognised with no setting.
///
/// Reads a cache and never spawns: `git::remote_host` calls this on every
/// `git_status` poll.
pub fn is_github_host(host: &str) -> bool {
	let host = host.to_ascii_lowercase();
	if host == "github.com" || host.ends_with(".github.com") {
		return true;
	}
	GH_HOSTS.read().as_ref().is_some_and(|c| c.hosts.contains(&host))
}

fn remember_hosts(hosts: &[ForgeHost]) {
	let hosts = hosts.iter().map(|h| h.host.to_ascii_lowercase()).collect();
	*GH_HOSTS.write() = Some(HostCache { hosts, asked: Instant::now() });
}

/// `gh` was asked and did not answer in time: keep the hosts already known,
/// and wait [`HOST_RECHECK`] before asking again.
fn mark_hosts_asked() {
	let mut cache = GH_HOSTS.write();
	match cache.as_mut() {
		Some(c) => c.asked = Instant::now(),
		None => *cache = Some(HostCache { hosts: vec![], asked: Instant::now() }),
	}
}

/// The host a remote URL names, lower-cased, or `None` for a local path.
///
/// Covers the three grammars git accepts: `scheme://[user@]host[:port]/path`,
/// the scp-like `[user@]host:path`, and a plain path (no host).
pub fn url_host(url: &str) -> Option<String> {
	let url = url.trim();
	// A drive prefix looks like an scp remote and can trigger an auth
	// probe for a local repository (F33).
	#[cfg(windows)]
	if Path::new(url).is_absolute() {
		return None;
	}
	let rest = match url.find("://") {
		Some(i) => &url[i + 3..],
		None => {
			// A path, absolute or relative, has no host. The scp-like form is the
			// only other one, and it always has a colon before the path.
			if url.starts_with('/') || url.starts_with('.') || !url.contains(':') {
				return None;
			}
			url
		}
	};
	let authority = rest.split('/').next()?;
	let host_port = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
	let host = host_port.split(':').next()?;
	(!host.is_empty()).then(|| host.to_ascii_lowercase())
}

/// What a failed CLI said: its stderr, else its stdout (`glab api` prints the
/// error body there), else nothing, so the tab falls back to its own words.
pub(crate) fn failure_message(out: &Output) -> Option<String> {
	[out.stderr.trim(), out.stdout.trim()].into_iter().find(|s| !s.is_empty()).map(str::to_string)
}

/// The branch a PR's head would carry, and the URL of the remote it lives on.
pub(crate) struct HeadBranch {
	pub(crate) branch: String,
	pub(crate) remote_url: Option<String>,
}

/// The checked-out branch, by the name GitHub knows it under.
///
/// That is the name `git push` gives it, which is the local name: a branch
/// made with `git worktree add -b feat/x origin/main` tracks `origin/main`, and
/// its PR's head is still `feat/x`. Only `push.default = upstream` (or its old
/// spelling `tracking`) pushes under the upstream's name, and then that name
/// is asked for. `None` when HEAD is detached or unborn.
///
/// The remote is where the branch is pushed — `branch.<name>.pushRemote`, then
/// `remote.pushDefault`, then the upstream's remote, then `origin` — since its
/// URL names the repository a PR's head lives in, a fork included. `.` (a
/// branch tracking another local branch) is no remote and falls through.
pub(crate) fn head_branch(repo: &Repository) -> Option<HeadBranch> {
	let head = repo.head().ok()?;
	if !head.is_branch() {
		return None;
	}
	let local = head.shorthand().ok()?.to_string();
	let refname = head.name().ok()?.to_string();
	let config = repo.config().ok();
	let setting = |key: &str| {
		config.as_ref().and_then(|c| c.get_string(key).ok()).filter(|v| !v.is_empty() && v != ".")
	};

	let upstream_remote = repo
		.branch_upstream_remote(&refname)
		.ok()
		.and_then(|b| b.as_str().ok().map(str::to_string))
		.filter(|r| r != ".");
	let pushes_upstream =
		matches!(setting("push.default").as_deref(), Some("upstream" | "tracking"));
	let upstream_branch =
		upstream_remote.as_deref().filter(|_| pushes_upstream).and_then(|remote| {
			let full = repo.branch_upstream_name(&refname).ok()?;
			let full = full.as_str().ok()?;
			full.strip_prefix(&format!("refs/remotes/{remote}/")).map(str::to_string)
		});

	let remote_name = setting(&format!("branch.{local}.pushRemote"))
		.or_else(|| setting("remote.pushDefault"))
		.or(upstream_remote)
		.or_else(|| default_remote(repo));
	let remote_url = remote_name.and_then(|name| {
		let remote = repo.find_remote(&name).ok()?;
		remote.url().ok().map(str::to_string)
	});
	Some(HeadBranch { branch: upstream_branch.unwrap_or(local), remote_url })
}

/// A remote that names a repository on some host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ForgeRemote {
	pub(crate) host: String,
	/// `octo/billing`, as the URL spells it. On GitLab a path can be longer.
	pub(crate) path: String,
}

/// The remotes that could hold a checkout's issues, the likeliest first: the one
/// `gh repo set-default` chose, `upstream`, `origin`, then the others. In a fork
/// `upstream` is where the project tracks its work. Reads the configuration only.
pub(crate) fn issue_remotes(checkout: &str) -> Vec<ForgeRemote> {
	// Resolving a tracker in the background must not start a distribution (ADR-0098).
	#[cfg(windows)]
	if super::windows_files::is_wsl_share(Path::new(checkout)) {
		return Vec::new();
	}
	let Ok(repo) = Repository::discover(checkout) else { return Vec::new() };
	let Ok(names) = repo.remotes() else { return Vec::new() };
	let config = repo.config().ok();
	let mut found: Vec<(u8, ForgeRemote)> = Vec::new();
	for name in names.iter().filter_map(|name| name.ok().flatten()) {
		let Some(remote) = repo.find_remote(name).ok() else { continue };
		let Some(url) = remote.url().ok() else { continue };
		let (Some(host), Some(path)) = (url_host(url), remote_path(url)) else { continue };
		let chosen = config
			.as_ref()
			.and_then(|c| c.get_string(&format!("remote.{name}.gh-resolved")).ok())
			.filter(|chosen| !chosen.is_empty());
		let (rank, path) = match (chosen, name) {
			// `base` is this remote's own repository; else it is another's name.
			(Some(chosen), _) if chosen == "base" => (0, path),
			(Some(chosen), _) => (0, chosen),
			(None, "upstream") => (1, path),
			(None, "origin") => (2, path),
			(None, _) => (3, path),
		};
		found.push((rank, ForgeRemote { host, path }));
	}
	found.sort_by_key(|(rank, _)| *rank);
	found.into_iter().map(|(_, remote)| remote).collect()
}

/// The repository a remote URL names: its whole path, without `.git`. `None` for
/// one with fewer than two parts.
pub(crate) fn remote_path(url: &str) -> Option<String> {
	let path = match url.split_once("://") {
		Some((_, rest)) => rest.split_once('/')?.1,
		None => url.split_once(':')?.1,
	};
	let path = path.trim_matches('/');
	let path = path.strip_suffix(".git").unwrap_or(path);
	path.contains('/').then(|| path.to_string())
}

/// `origin`, or the first remote when there is none by that name — the same
/// rule `git::remote_host` uses for the graph's icons.
fn default_remote(repo: &Repository) -> Option<String> {
	if repo.find_remote("origin").is_ok() {
		return Some("origin".to_string());
	}
	let names = repo.remotes().ok()?;
	names.iter().find_map(|n| n.ok().flatten().map(str::to_string))
}

// ── gh auth status ──────────────────────────────────────────────────────────

struct AuthStatus {
	hosts: Vec<ForgeHost>,
	/// A host's check timed out — the network, not the token.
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

/// `gh auth status`, as JSON when this `gh` supports it, otherwise its text.
/// `None` when it did not answer in time.
fn auth_status(bin: &Path) -> Option<AuthStatus> {
	let out = run(bin, &["auth", "status", "--json", "hosts"], None, AUTH_TIMEOUT).ok()?;
	if out.timed_out {
		return None;
	}
	if let Some(parsed) = parse_auth_json(&out.stdout) {
		return Some(parsed);
	}
	// A `gh` older than `auth status --json` says "unknown flag". Its text form
	// went to stderr in some versions and stdout in others, so read both.
	let out = run(bin, &["auth", "status"], None, AUTH_TIMEOUT).ok()?;
	if out.timed_out {
		return None;
	}
	Some(parse_auth_text(&format!("{}\n{}", out.stdout, out.stderr)))
}

#[derive(Deserialize)]
struct AuthJson {
	#[serde(default)]
	hosts: BTreeMap<String, Vec<AuthEntry>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthEntry {
	#[serde(default)]
	state: String,
	#[serde(default)]
	active: bool,
	#[serde(default)]
	host: String,
	#[serde(default)]
	login: Option<String>,
}

fn parse_auth_json(stdout: &str) -> Option<AuthStatus> {
	let parsed: AuthJson = serde_json::from_str(stdout.trim()).ok()?;
	let mut hosts = Vec::new();
	let mut timed_out = false;
	for (key, entries) in parsed.hosts {
		for e in entries {
			timed_out |= e.state == "timeout";
			let host = if e.host.is_empty() { key.clone() } else { e.host };
			hosts.push(ForgeHost {
				host,
				login: e.login.filter(|l| !l.is_empty()),
				active: e.active,
				ok: e.state == "success",
			});
		}
	}
	Some(AuthStatus { hosts, timed_out })
}

/// The text `gh auth status` printed before it had `--json`: one block per
/// host, with `Logged in to <host> account <login>` (or, older still,
/// `Logged in to <host> as <login>`) when the token is good.
fn parse_auth_text(text: &str) -> AuthStatus {
	let mut hosts: Vec<ForgeHost> = Vec::new();
	let mut timed_out = false;
	for line in text.lines() {
		let line = line.trim();
		if let Some(rest) = after(line, "Logged in to ") {
			let mut words = rest.split_whitespace();
			let host = words.next().unwrap_or_default().to_string();
			let login = match (words.next(), words.next()) {
				(Some("account" | "as"), Some(login)) => Some(login.to_string()),
				_ => None,
			};
			let active = !hosts.iter().any(|h| h.host == host);
			hosts.push(ForgeHost { host, login, active, ok: true });
		} else if let Some(rest) = after(line, "Timeout trying to log in to ") {
			// gh between --json and the newer wording: the host did not answer.
			let host = rest.split_whitespace().next().unwrap_or_default().to_string();
			timed_out = true;
			hosts.push(ForgeHost { host, login: None, active: false, ok: false });
		} else if let Some(rest) = after(line, "Failed to log in to ") {
			let host = rest.split_whitespace().next().unwrap_or_default().to_string();
			timed_out |= line.contains("timeout");
			hosts.push(ForgeHost { host, login: None, active: false, ok: false });
		}
	}
	hosts.retain(|h| !h.host.is_empty());
	AuthStatus { hosts, timed_out }
}

/// `line` after the first occurrence of `marker`, which may follow a tick or a
/// cross the text form prints in front of it.
fn after<'a>(line: &'a str, marker: &str) -> Option<&'a str> {
	line.find(marker).map(|i| &line[i + marker.len()..])
}

// ── gh pr list ──────────────────────────────────────────────────────────────

/// What a failed `gh pr list` means, from its exit code and its words. `gh`
/// exits 4 when authentication is needed; the rest it only says in prose.
pub(crate) fn classify_failure(code: Option<i32>, stderr: &str) -> PullRequestsStatus {
	let e = stderr.to_ascii_lowercase();
	if code == Some(4)
		|| ["gh auth login", "not logged in", "http 401"].iter().any(|needle| e.contains(needle))
	{
		PullRequestsStatus::SignedOut
	} else if e.contains("set-default")
		|| e.contains("default repo")
		|| e.contains("none of the git remotes")
	{
		PullRequestsStatus::NoDefaultRepo
	} else if [
		"error connecting",
		"dial tcp",
		"no such host",
		"could not resolve",
		"network is unreachable",
		"timeout",
		"timed out",
		"connection refused",
	]
	.iter()
	.any(|needle| e.contains(needle))
	{
		PullRequestsStatus::Unreachable
	} else {
		PullRequestsStatus::Failed
	}
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPr {
	number: u64,
	#[serde(default)]
	title: String,
	#[serde(default)]
	url: String,
	#[serde(default)]
	state: String,
	#[serde(default)]
	is_draft: bool,
	#[serde(default)]
	head_ref_name: String,
	#[serde(default)]
	base_ref_name: String,
	#[serde(default)]
	additions: u64,
	#[serde(default)]
	deletions: u64,
	#[serde(default)]
	updated_at: String,
	#[serde(default)]
	review_decision: Option<String>,
	#[serde(default)]
	status_check_rollup: Option<Vec<RawCheck>>,
	/// The head is in a fork. `--head` matches by branch name alone, so a
	/// fork's `main` matches a checkout on `main`; it is not this branch.
	#[serde(default)]
	is_cross_repository: bool,
	#[serde(default)]
	head_repository_owner: Option<RawOwner>,
	#[serde(default)]
	head_repository: Option<RawRepository>,
}

#[derive(Deserialize)]
struct RawOwner {
	#[serde(default)]
	login: String,
}

#[derive(Deserialize)]
struct RawRepository {
	#[serde(default)]
	name: String,
}

/// `owner/name` of a GitHub repository, lower-cased, as a remote URL names it.
#[derive(Debug, PartialEq, Eq)]
struct RepoSlug {
	owner: String,
	name: String,
}

/// The repository a remote URL points at: its last two path segments, with
/// `.git` dropped. `None` for a URL with fewer than two.
fn repo_slug(url: &str) -> Option<RepoSlug> {
	let path = if let Some((_, rest)) = url.split_once("://") {
		rest.split_once('/')?.1
	} else {
		url.split_once(':')?.1
	};
	let path = path.trim_end_matches('/');
	let path = path.strip_suffix(".git").unwrap_or(path);
	let mut parts = path.rsplit('/');
	let name = parts.next().filter(|s| !s.is_empty())?;
	let owner = parts.next().filter(|s| !s.is_empty())?;
	Some(RepoSlug { owner: owner.to_ascii_lowercase(), name: name.to_ascii_lowercase() })
}

/// Whether a PR's head is this checkout's branch rather than a namesake.
///
/// With the push remote's repository known, the head must live there: a fork
/// contributor's own PRs are cross-repository and are theirs; the parent's
/// branch of the same name is not. Without it — a remote URL with no owner in
/// it, or an older `gh` that does not name the head repository — only a head
/// in the base repository is taken.
fn is_ours(pr: &RawPr, head_repo: Option<&RepoSlug>) -> bool {
	let named = pr
		.head_repository_owner
		.as_ref()
		.zip(pr.head_repository.as_ref())
		.filter(|(o, r)| !o.login.is_empty() && !r.name.is_empty());
	match (head_repo, named) {
		(Some(want), Some((owner, repo))) => {
			owner.login.eq_ignore_ascii_case(&want.owner)
				&& repo.name.eq_ignore_ascii_case(&want.name)
		}
		_ => !pr.is_cross_repository,
	}
}

/// One entry of `statusCheckRollup`: either a `CheckRun` (name, status,
/// conclusion) or a commit `StatusContext` (context, state). Both are read
/// into one shape; which one it was shows in which fields are set.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCheck {
	#[serde(default)]
	name: Option<String>,
	#[serde(default)]
	context: Option<String>,
	#[serde(default)]
	status: Option<String>,
	#[serde(default)]
	conclusion: Option<String>,
	#[serde(default)]
	state: Option<String>,
	#[serde(default)]
	details_url: Option<String>,
	#[serde(default)]
	target_url: Option<String>,
	#[serde(default)]
	started_at: Option<String>,
	#[serde(default)]
	completed_at: Option<String>,
}

fn parse_pr_list(
	stdout: &str,
	head_repo: Option<&RepoSlug>,
) -> serde_json::Result<Vec<PullRequest>> {
	let raw: Vec<RawPr> = serde_json::from_str(stdout.trim())?;
	let mut prs: Vec<PullRequest> =
		raw.into_iter().filter(|pr| is_ours(pr, head_repo)).map(pull_request).collect();
	// Open first, then the most recently updated. RFC 3339 in UTC sorts as text.
	prs.sort_by(|a, b| {
		(a.state != PullRequestState::Open)
			.cmp(&(b.state != PullRequestState::Open))
			.then_with(|| b.updated_at.cmp(&a.updated_at))
	});
	Ok(prs)
}

/// What is asked of a pull request through the API (F33), in place of
/// [`PR_FIELDS`]. Read with [`from_api`].
pub(crate) const API_FIELDS: &str = "number title url state isDraft headRefName baseRefName \
	additions deletions updatedAt reviewDecision commits(last: 1) { nodes { commit { \
	statusCheckRollup { contexts(first: 100) { nodes { \
	... on CheckRun { name status conclusion detailsUrl startedAt completedAt } \
	... on StatusContext { context state targetUrl } } } } } } }";

/// One pull request as the API gives it. `None` for a `null`.
///
/// `gh pr list` makes a flat list of the last commit's checks; so does this.
pub(crate) fn from_api(mut node: serde_json::Value) -> Option<PullRequest> {
	let checks = "/commits/nodes/0/commit/statusCheckRollup/contexts/nodes";
	let checks = node.pointer_mut(checks).map(serde_json::Value::take);
	node.as_object_mut()?.insert("statusCheckRollup".into(), checks.unwrap_or_default());
	serde_json::from_value(node).ok().map(pull_request)
}

fn pull_request(raw: RawPr) -> PullRequest {
	let checks: Vec<PullRequestCheck> =
		raw.status_check_rollup.unwrap_or_default().into_iter().map(check_of).collect();
	let rollup = rollup_of(&checks);
	PullRequest {
		number: raw.number,
		title: raw.title,
		url: raw.url,
		state: match raw.state.as_str() {
			"OPEN" => PullRequestState::Open,
			"MERGED" => PullRequestState::Merged,
			// An unknown state is not shown as open: that is the one reading
			// that would send someone to review a PR that is not there.
			_ => PullRequestState::Closed,
		},
		is_draft: raw.is_draft,
		head_ref: raw.head_ref_name,
		base_ref: raw.base_ref_name,
		additions: raw.additions,
		deletions: raw.deletions,
		updated_at: raw.updated_at,
		merge_status: None,
		review_decision: match raw.review_decision.as_deref() {
			Some("APPROVED") => Some(ReviewDecision::Approved),
			Some("CHANGES_REQUESTED") => Some(ReviewDecision::ChangesRequested),
			Some("REVIEW_REQUIRED") => Some(ReviewDecision::ReviewRequired),
			_ => None,
		},
		checks,
		rollup,
	}
}

fn check_of(raw: RawCheck) -> PullRequestCheck {
	let status = match raw.state.as_deref() {
		// A commit status: one word says everything.
		Some(state) => match state {
			"SUCCESS" => CheckStatus::Success,
			"PENDING" | "EXPECTED" => CheckStatus::Pending,
			"FAILURE" | "ERROR" => CheckStatus::Failure,
			_ => CheckStatus::Neutral,
		},
		// A check run: not completed is pending, whatever its conclusion says.
		None if raw.status.as_deref() != Some("COMPLETED") => CheckStatus::Pending,
		None => match raw.conclusion.as_deref() {
			Some("SUCCESS") => CheckStatus::Success,
			Some("FAILURE" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE") => {
				CheckStatus::Failure
			}
			_ => CheckStatus::Neutral,
		},
	};
	PullRequestCheck {
		name: raw.name.or(raw.context).unwrap_or_default(),
		status,
		url: raw.details_url.or(raw.target_url).filter(|u| !u.is_empty()),
		started_at: real_time(raw.started_at),
		completed_at: real_time(raw.completed_at),
	}
}

/// GitHub sends the zero time for "not yet", not a null.
pub(crate) fn real_time(t: Option<String>) -> Option<String> {
	t.filter(|t| !t.is_empty() && !t.starts_with("0001-01-01"))
}

pub(crate) fn rollup_of(checks: &[PullRequestCheck]) -> CheckRollup {
	if checks.is_empty() {
		CheckRollup::None
	} else if checks.iter().any(|c| c.status == CheckStatus::Failure) {
		CheckRollup::Failure
	} else if checks.iter().any(|c| c.status == CheckStatus::Pending) {
		CheckRollup::Pending
	} else {
		CheckRollup::Success
	}
}

// ── Running gh ──────────────────────────────────────────────────────────────

pub(crate) struct Output {
	pub(crate) code: Option<i32>,
	pub(crate) stdout: String,
	pub(crate) stderr: String,
	pub(crate) timed_out: bool,
}

/// Run a forge CLI (`gh` or `glab`) with a real deadline: a stalled network must not hold a
/// blocking-pool thread forever.
///
/// It writes to files with no name, and not to pipes. A pipe ends when the last
/// program that holds it is gone, and that is not always the CLI: macOS makes a pipe
/// and keeps it from other children in two steps, so one spawned in between holds it
/// too, and a whole answer waits for a program that has nothing to do with it. A file
/// has all that the CLI wrote once it has exited, and it is never full.
pub(crate) fn run(
	bin: &Path,
	args: &[&str],
	cwd: Option<&Path>,
	timeout: Duration,
) -> std::io::Result<Output> {
	let (stdout, stderr) = (tempfile::tempfile()?, tempfile::tempfile()?);
	let mut cmd = Command::new(bin);
	cmd.args(args).stdin(Stdio::null()).stdout(stdout.try_clone()?).stderr(stderr.try_clone()?);
	if let Some(cwd) = cwd {
		cmd.current_dir(cwd);
	}
	// The AppImage's own library paths must not reach a child (03-backend
	// § TerminalManager); then make the CLI plain: no prompt, no colour, no
	// "a new release is available" on stderr to misread as a failure, and no
	// usage ping from glab (no telemetry, ours or a tool's we start).
	child_env::changes_for_current_env().apply_to_command(&mut cmd);
	cmd.env("GH_PROMPT_DISABLED", "1")
		.env("GH_NO_UPDATE_NOTIFIER", "1")
		.env("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1")
		.env("NO_PROMPT", "1")
		.env("GLAB_CHECK_UPDATE", "false")
		.env("GLAB_SEND_TELEMETRY", "false")
		.env("NO_COLOR", "1");

	debug!(bin = %bin.display(), ?args, "running a forge CLI");
	let mut child = cmd.spawn()?;
	let deadline = Instant::now() + timeout;

	let status = loop {
		match child.try_wait()? {
			Some(status) => break Some(status),
			None if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
			None => {
				warn!(?args, "the forge CLI did not answer in time");
				let _ = child.kill();
				let _ = child.wait();
				break None;
			}
		}
	};
	Ok(Output {
		code: status.and_then(|s| s.code()),
		stdout: written(stdout)?,
		stderr: written(stderr)?,
		timed_out: status.is_none(),
	})
}

/// All of a file whose position is where its writer left it.
fn written(mut file: File) -> std::io::Result<String> {
	let mut bytes = Vec::new();
	file.rewind()?;
	file.read_to_end(&mut bytes)?;
	Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
	use std::path::PathBuf;

	use super::*;

	fn fixture(name: &str) -> PathBuf {
		Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures/forge").join(name)
	}

	fn read_fixture(name: &str) -> String {
		std::fs::read_to_string(fixture(name)).expect("fixture")
	}

	#[test]
	fn a_failure_message_falls_back_to_stdout_and_then_to_none() {
		let out = |stderr: &str, stdout: &str| Output {
			stdout: stdout.to_string(),
			stderr: stderr.to_string(),
			code: Some(1),
			timed_out: false,
		};
		assert_eq!(failure_message(&out(" boom \n", "x")).as_deref(), Some("boom"));
		assert_eq!(
			failure_message(&out("", "{\"message\":\"403\"}")).as_deref(),
			Some("{\"message\":\"403\"}")
		);
		assert_eq!(failure_message(&out(" ", "\n")), None);
	}

	#[test]
	fn url_host_reads_every_remote_grammar() {
		assert_eq!(url_host("git@github.com:octo/repo.git").as_deref(), Some("github.com"));
		assert_eq!(url_host("https://github.com/octo/repo").as_deref(), Some("github.com"));
		assert_eq!(
			url_host("ssh://git@GHE.example.com:2222/o/r.git").as_deref(),
			Some("ghe.example.com")
		);
		assert_eq!(url_host("https://user:tok@gitlab.com/o/r").as_deref(), Some("gitlab.com"));
		assert_eq!(url_host("/srv/git/repo.git"), None);
		assert_eq!(url_host("../sibling"), None);
		assert_eq!(url_host("file:///srv/git/repo.git"), None);
	}

	#[cfg(windows)]
	#[test]
	fn windows_local_remotes_and_wsl_checkouts_do_not_probe_forges() {
		for path in [r"C:\code\repo", "D:/repo", r"\\?\C:\repo"] {
			assert_eq!(url_host(path), None);
		}
		let remote = r"\\wsl.localhost\Ubuntu\home\user\repo";
		assert_eq!(pull_requests(remote, None, None).status, PullRequestsStatus::NoRepository);
		assert!(issue_remotes(remote).is_empty());
	}

	#[cfg(windows)]
	#[test]
	fn windows_forge_process_runs_in_checkout_with_noninteractive_environment() {
		let tmp = tempfile::tempdir().expect("project");
		let cwd = tmp.path().join("checkout with spaces");
		std::fs::create_dir(&cwd).expect("checkout");
		let script = "[Console]::Write((Split-Path -Leaf (Get-Location).Path)); \
		              [Console]::Error.Write($env:GH_PROMPT_DISABLED + '/' + $env:GLAB_SEND_TELEMETRY)";
		let output = run(
			&crate::services::shell_path::user_shell(),
			&["-NoProfile", "-NonInteractive", "-Command", script],
			Some(&cwd),
			AUTH_TIMEOUT,
		)
		.expect("run PowerShell");
		assert_eq!(output.code, Some(0), "{}", output.stderr);
		assert_eq!(output.stdout, "checkout with spaces");
		assert_eq!(output.stderr, "1/false");
	}

	#[cfg(unix)]
	fn sh(script: &str, timeout: Duration) -> Output {
		run(Path::new("/bin/sh"), &["-c", script], None, timeout).expect("run sh")
	}

	/// What a program started at the same moment does by accident, `sleep` does here
	/// on purpose: it keeps the CLI's stdout and stderr open after the CLI is done.
	#[cfg(unix)]
	#[test]
	fn an_answer_is_whole_while_another_program_holds_its_output_open() {
		let started = Instant::now();
		let output = sh("echo answer; echo reason >&2; sleep 5 & exit 3", AUTH_TIMEOUT);

		assert_eq!(output.stdout, "answer\n");
		assert_eq!(output.stderr, "reason\n");
		assert_eq!(output.code, Some(3));
		assert!(started.elapsed() < Duration::from_secs(4), "waited for the other program");
	}

	#[cfg(unix)]
	#[test]
	fn an_answer_larger_than_a_pipe_is_read_whole() {
		let output = sh(
			"head -c 300000 /dev/zero | tr '\\0' o; head -c 300000 /dev/zero | tr '\\0' e >&2",
			AUTH_TIMEOUT,
		);

		assert_eq!(output.stdout, "o".repeat(300_000));
		assert_eq!(output.stderr, "e".repeat(300_000));
	}

	#[cfg(unix)]
	#[test]
	fn a_cli_that_does_not_answer_is_stopped_at_the_deadline() {
		let started = Instant::now();
		let output = sh("echo half; exec sleep 30", Duration::from_millis(500));

		assert!(output.timed_out);
		assert_eq!(output.code, None);
		assert_eq!(output.stdout, "half\n");
		assert!(started.elapsed() < Duration::from_secs(10));
	}

	#[test]
	fn github_dot_com_is_github_without_asking_gh() {
		assert!(is_github_host("github.com"));
		assert!(is_github_host("ssh.github.com"));
		assert!(!is_github_host("notgithub.com"));
	}

	#[test]
	fn a_failed_list_is_classified_by_what_gh_said() {
		let c = classify_failure;
		assert_eq!(c(Some(4), ""), PullRequestsStatus::SignedOut);
		assert_eq!(
			c(Some(1), "To get started with GitHub CLI, please run:  gh auth login"),
			PullRequestsStatus::SignedOut
		);
		assert_eq!(
			c(
				Some(1),
				"X No default remote repository has been set. please run `gh repo set-default`"
			),
			PullRequestsStatus::NoDefaultRepo
		);
		assert_eq!(
			c(Some(1), "error connecting to api.github.com\ncheck your internet connection"),
			PullRequestsStatus::Unreachable
		);
		assert_eq!(c(Some(1), "GraphQL: Something else"), PullRequestsStatus::Failed);
	}

	#[test]
	fn the_list_puts_open_first_then_newest_and_rolls_up_checks() {
		let octo = RepoSlug { owner: "octo".into(), name: "repo".into() };
		let prs = parse_pr_list(&read_fixture("pr-list.json"), Some(&octo)).unwrap();
		let order: Vec<u64> = prs.iter().map(|p| p.number).collect();
		// 118 and 121 are open (121 updated later); 109 merged, 97 closed. 4 is
		// open and newest, but its head is a fork's branch of the same name.
		assert_eq!(order, vec![121, 118, 109, 97]);

		let pr118 = prs.iter().find(|p| p.number == 118).unwrap();
		assert_eq!(pr118.rollup, CheckRollup::Failure);
		assert_eq!(pr118.review_decision, Some(ReviewDecision::ReviewRequired));
		assert_eq!(pr118.checks.len(), 3);
		let running = pr118.checks.iter().find(|c| c.name == "cargo test").unwrap();
		assert_eq!(running.status, CheckStatus::Pending);
		assert_eq!(running.completed_at, None, "the zero time means not yet");
		let status_ctx = pr118.checks.iter().find(|c| c.name == "ci/legacy").unwrap();
		assert_eq!(status_ctx.status, CheckStatus::Failure);
		assert_eq!(status_ctx.url.as_deref(), Some("https://ci.example.com/build/7"));

		let pr121 = prs.iter().find(|p| p.number == 121).unwrap();
		assert!(pr121.is_draft);
		assert_eq!(pr121.rollup, CheckRollup::None);

		let pr109 = prs.iter().find(|p| p.number == 109).unwrap();
		assert_eq!(pr109.state, PullRequestState::Merged);
		assert_eq!(pr109.rollup, CheckRollup::Success);
	}

	#[test]
	fn a_fork_contributor_sees_the_prs_from_their_fork_only() {
		let list = read_fixture("pr-list.json");
		// Pushing to the fork `someone-else/repo`: its PR is cross-repository
		// and is theirs; the parent's branches of the same name are not.
		let fork = RepoSlug { owner: "someone-else".into(), name: "repo".into() };
		let prs = parse_pr_list(&list, Some(&fork)).unwrap();
		assert_eq!(prs.iter().map(|p| p.number).collect::<Vec<_>>(), vec![4]);
		// No repository to compare with: only heads in the base repository.
		let prs = parse_pr_list(&list, None).unwrap();
		assert_eq!(prs.iter().map(|p| p.number).collect::<Vec<_>>(), vec![121, 118, 109, 97]);
	}

	#[test]
	fn repo_slug_reads_owner_and_name_from_every_remote_grammar() {
		let slug = |o: &str, n: &str| Some(RepoSlug { owner: o.into(), name: n.into() });
		assert_eq!(repo_slug("git@github.com:Octo/Repo.git"), slug("octo", "repo"));
		assert_eq!(repo_slug("https://github.com/octo/repo"), slug("octo", "repo"));
		assert_eq!(repo_slug("ssh://git@ghe.corp:22/team/svc.git/"), slug("team", "svc"));
		assert_eq!(repo_slug("https://github.com/octo"), None);
	}

	#[test]
	fn auth_text_reads_a_timeout_as_unreachable() {
		let auth = parse_auth_text(
			"github.com\n  X Timeout trying to log in to github.com using token (GH_TOKEN)\n",
		);
		assert!(auth.timed_out);
		assert_eq!(auth.hosts.len(), 1);
		assert!(!auth.hosts[0].ok);
	}

	#[test]
	fn auth_json_reports_each_host_and_the_overall_state() {
		let auth = parse_auth_json(&read_fixture("auth-status.json")).unwrap();
		assert_eq!(auth.state(), ForgeCliState::Connected);
		assert_eq!(auth.hosts.len(), 2);
		let ghe = auth.hosts.iter().find(|h| h.host == "ghe.example.com").unwrap();
		assert!(!ghe.ok);

		let auth = parse_auth_json(&read_fixture("auth-status-timeout.json")).unwrap();
		assert_eq!(auth.state(), ForgeCliState::Unreachable);

		let auth = parse_auth_json(r#"{"hosts":{}}"#).unwrap();
		assert_eq!(auth.state(), ForgeCliState::SignedOut);
	}

	#[test]
	fn auth_text_from_an_older_gh_is_read_too() {
		let auth = parse_auth_text(
			"github.com\n  ✓ Logged in to github.com account octo-user (keyring)\n\
			 ghe.example.com\n  X Failed to log in to ghe.example.com using token (GH_TOKEN)\n",
		);
		assert_eq!(auth.state(), ForgeCliState::Connected);
		assert_eq!(auth.hosts[0].login.as_deref(), Some("octo-user"));
		assert!(!auth.hosts[1].ok);
		let older = parse_auth_text("  ✓ Logged in to github.com as octo-user (oauth_token)");
		assert_eq!(older.hosts[0].login.as_deref(), Some("octo-user"));
	}

	// ── Against a fake gh and a real repository ────────────────────────────

	/// A `gh` that answers from the fixtures, and records the arguments of its
	/// last `pr list` so a test can see which branch was asked about.
	#[cfg(unix)]
	fn fake_gh(dir: &Path, pr_list: &str) -> PathBuf {
		let p = dir.join("gh");
		let log = dir.join("args.log");
		let script = format!(
			"#!/bin/sh\n\
			 case \"$1 $2\" in\n\
			   '--version ') echo 'gh version 2.99.0 (2026-01-01)' ;;\n\
			   'auth status') cat '{auth}' ;;\n\
			   'pr list') echo \"$@\" > '{log}'; {pr_list} ;;\n\
			 esac\n",
			auth = fixture("auth-status.json").display(),
			log = log.display(),
		);
		crate::test_support::write_script(&p, &script);
		p
	}

	fn repo_on_branch(dir: &Path, origin: &str, branch: &str) {
		let repo = Repository::init(dir).unwrap();
		let sig = git2::Signature::now("t", "t@example.com").unwrap();
		let tree = repo.treebuilder(None).unwrap().write().unwrap();
		let tree = repo.find_tree(tree).unwrap();
		let commit = repo.commit(None, &sig, &sig, "init", &tree, &[]).unwrap();
		let commit = repo.find_commit(commit).unwrap();
		repo.branch(branch, &commit, true).unwrap();
		repo.set_head(&format!("refs/heads/{branch}")).unwrap();
		repo.remote("origin", origin).unwrap();
	}

	#[cfg(unix)]
	#[test]
	fn lists_the_prs_of_the_checked_out_branch() {
		let tmp = tempfile::TempDir::new().unwrap();
		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		repo_on_branch(&repo_dir, "git@github.com:octo/repo.git", "feat/session-prs");
		let repo = Repository::open(&repo_dir).unwrap();
		repo.remote("upstream", "https://github.com/parent/repo").unwrap();
		repo.remote("mirror", "https://gitlab.com/octo/repo.git").unwrap();
		let gh = fake_gh(tmp.path(), &format!("cat '{}'", fixture("pr-list.json").display()));

		let out = pull_requests(repo_dir.to_str().unwrap(), Some(&gh), None);
		assert_eq!(out.status, PullRequestsStatus::Ready);
		assert_eq!(out.branch.as_deref(), Some("feat/session-prs"));
		assert_eq!(out.pull_requests.len(), 4);
		assert_eq!(
			out.repositories,
			["github.com/parent/repo", "github.com/octo/repo", "gitlab.com/octo/repo"]
		);
		let args = std::fs::read_to_string(tmp.path().join("args.log")).unwrap();
		assert!(args.contains("--head feat/session-prs"), "{args}");
		assert!(args.contains("--state all"), "{args}");
	}

	#[cfg(unix)]
	#[test]
	fn a_branch_tracking_the_base_is_asked_for_by_its_own_name() {
		// `git worktree add -b feat/x origin/main` leaves feat/x tracking
		// origin/main; its PR's head is feat/x all the same.
		let tmp = tempfile::TempDir::new().unwrap();
		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		repo_on_branch(&repo_dir, "git@github.com:octo/repo.git", "feat/x");
		let repo = Repository::open(&repo_dir).unwrap();
		let tip = repo.head().unwrap().target().unwrap();
		repo.reference("refs/remotes/origin/main", tip, true, "test").unwrap();
		repo.find_branch("feat/x", git2::BranchType::Local)
			.unwrap()
			.set_upstream(Some("origin/main"))
			.unwrap();
		let gh = fake_gh(tmp.path(), "echo '[]'");

		let out = pull_requests(repo_dir.to_str().unwrap(), Some(&gh), None);
		assert_eq!(out.branch.as_deref(), Some("feat/x"));
		let args = std::fs::read_to_string(tmp.path().join("args.log")).unwrap();
		assert!(args.contains("--head feat/x "), "{args}");

		// Only push.default=upstream pushes under the upstream's name.
		repo.config().unwrap().set_str("push.default", "upstream").unwrap();
		let out = pull_requests(repo_dir.to_str().unwrap(), Some(&gh), None);
		assert_eq!(out.branch.as_deref(), Some("main"));
	}

	#[cfg(unix)]
	#[test]
	fn a_signed_out_gh_is_a_state_not_an_error() {
		let tmp = tempfile::TempDir::new().unwrap();
		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		repo_on_branch(&repo_dir, "https://github.com/octo/repo", "main");
		let gh = fake_gh(tmp.path(), "echo 'run gh auth login' >&2; exit 4");

		let out = pull_requests(repo_dir.to_str().unwrap(), Some(&gh), None);
		assert_eq!(out.status, PullRequestsStatus::SignedOut);
		assert!(out.pull_requests.is_empty());
	}

	#[cfg(unix)]
	#[test]
	fn another_forge_is_not_github_and_gh_is_never_asked_for_prs() {
		let tmp = tempfile::TempDir::new().unwrap();
		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		repo_on_branch(&repo_dir, "git@bitbucket.org:octo/repo.git", "main");
		let gh = fake_gh(tmp.path(), "exit 1");
		let no_glab = tmp.path().join("no-such-glab");

		let out = pull_requests(repo_dir.to_str().unwrap(), Some(&gh), Some(&no_glab));
		assert_eq!(out.status, PullRequestsStatus::NoForge);
		assert!(!tmp.path().join("args.log").exists());
	}

	#[test]
	fn a_missing_gh_on_a_github_remote_says_so() {
		let tmp = tempfile::TempDir::new().unwrap();
		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		repo_on_branch(&repo_dir, "git@github.com:octo/repo.git", "main");

		let out =
			pull_requests(repo_dir.to_str().unwrap(), Some(&tmp.path().join("no-such-gh")), None);
		assert_eq!(out.status, PullRequestsStatus::CliMissing);
	}

	#[test]
	fn a_detached_head_or_no_repository_has_no_branch_to_ask_about() {
		let tmp = tempfile::TempDir::new().unwrap();
		let plain = tmp.path().join("plain");
		std::fs::create_dir(&plain).unwrap();
		assert_eq!(
			pull_requests(plain.to_str().unwrap(), None, None).status,
			PullRequestsStatus::NoRepository
		);

		let repo_dir = tmp.path().join("repo");
		std::fs::create_dir(&repo_dir).unwrap();
		repo_on_branch(&repo_dir, "git@github.com:octo/repo.git", "main");
		let repo = Repository::open(&repo_dir).unwrap();
		let head = repo.head().unwrap().peel_to_commit().unwrap().id();
		repo.set_head_detached(head).unwrap();
		repo.remote("work", "ssh://git@ssh.github.com:443/octo/work.git").unwrap();
		let out = pull_requests(repo_dir.to_str().unwrap(), None, None);
		assert_eq!(out.status, PullRequestsStatus::Detached);
		// A linked one can still be of this repository.
		assert_eq!(out.repositories, ["github.com/octo/repo", "github.com/octo/work"]);
	}

	#[cfg(unix)]
	#[test]
	fn check_reports_binary_version_and_hosts() {
		let tmp = tempfile::TempDir::new().unwrap();
		let gh = fake_gh(tmp.path(), "exit 0");
		let status = check(Some(&gh));
		assert_eq!(status.state, ForgeCliState::Connected);
		assert_eq!(status.version.as_deref(), Some("2.99.0"));
		assert!(status.hosts.iter().any(|h| h.host == "github.com" && h.ok));

		let missing = check(Some(&tmp.path().join("no-such-gh")));
		assert_eq!(missing.state, ForgeCliState::NotInstalled);
	}
}
