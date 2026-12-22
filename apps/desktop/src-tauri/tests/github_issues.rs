//! A project's GitHub issues (F34, ADR-0096), against a `gh` that answers from a
//! script and a repository with real remotes.

mod issue_rows;

use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use factorai_lib::db::Db;
use factorai_lib::models::{
	IssueScope, IssueSource, IssueStateKind, LinkedIssue, SettingKey, Tracker, TrackerChoice,
	TrackerState,
};
use factorai_lib::services::forge_issues::{self, Repository};
use factorai_lib::services::issues::{self, AgentLink, SessionNow};
use factorai_lib::services::trackers::{self, Hosts, Source};
use factorai_lib::services::{issue_keys, settings};
use issue_rows::{index_session, named};
use serde_json::{json, Value};
use tempfile::TempDir;

struct World {
	tmp: TempDir,
	db: Db,
}

impl World {
	fn new() -> Self {
		let tmp = TempDir::new().expect("tempdir");
		let db = Db::open(&tmp.path().join("data")).expect("db");
		let gh = tmp.path().join("gh");
		// Each `gh api` prints the next answer and exits as it says.
		let script = format!(
			"#!/bin/sh\ncd '{}'\ncase \"$1\" in\n\
			 auth) cat auth.json ;;\n\
			 api) printf '%s\\n' \"$*\" >> asked; n=$(wc -l < asked | tr -d ' ')\n\
			 cat \"answer.$n\"; cat \"stderr.$n\" >&2; exit \"$(cat \"code.$n\")\" ;;\n\
			 esac\n",
			tmp.path().display()
		);
		std::fs::write(&gh, script).expect("script");
		std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).expect("chmod");
		let world = Self { tmp, db };
		world.set(SettingKey::GhBinaryPath, Some(&gh.to_string_lossy()));
		world
	}

	fn set(&self, key: SettingKey, value: Option<&str>) {
		self.db.with(|conn| settings::set(conn, key, value)).expect("set");
	}

	/// What the nth `gh api` answers, from 1.
	fn answers(&self, n: usize, code: i32, stdout: &str, stderr: &str) {
		let write = |name: &str, text: &str| {
			std::fs::write(self.tmp.path().join(format!("{name}.{n}")), text).expect("write");
		};
		write("answer", stdout);
		write("stderr", stderr);
		write("code", &code.to_string());
	}

	fn data(&self, n: usize, data: &Value) {
		self.answers(n, 0, &json!({ "data": data }).to_string(), "");
	}

	fn asked(&self) -> Vec<String> {
		let asked = std::fs::read_to_string(self.tmp.path().join("asked")).unwrap_or_default();
		asked.lines().map(str::to_owned).collect()
	}

	/// A folder with these remotes, indexed as project `p`.
	fn project(&self, remotes: &[(&str, &str)]) -> PathBuf {
		let folder = self.tmp.path().join("checkout");
		let repo = git2::Repository::init(&folder).expect("init");
		for (name, url) in remotes {
			repo.remote(name, url).expect("remote");
		}
		self.db
			.with(|conn| {
				conn.execute(
					"INSERT INTO projects (id, real_path, display_name, opened_at)
					 VALUES ('p', ?1, 'p', 0)",
					[folder.to_string_lossy()],
				)?;
				Ok(())
			})
			.expect("project");
		folder
	}

	fn source(&self, hosts: Hosts) -> Source {
		trackers::source(&self.db, "p", hosts).expect("source")
	}

	fn choose(&self, choice: Option<TrackerChoice>) {
		self.db.with(|conn| trackers::set_choice(conn, "p", choice)).expect("choose");
	}

	fn linked(&self, scope: &IssueScope) -> Vec<LinkedIssue> {
		self.db.read(|conn| issues::linked(conn, Tracker::GitHub, scope)).expect("linked")
	}

	fn keys(&self, id: &str) -> Vec<String> {
		let linked = self.linked(&IssueScope::Session(id.into()));
		linked.into_iter().map(|l| l.issue.key).collect()
	}

	fn refresh(&self, id: &str, by_hand: bool, now: i64) -> (TrackerState, Option<String>) {
		let scope = IssueScope::Session(id.into());
		let answer = forge_issues::refresh(&self.db, &billing(), &scope, by_hand, now);
		let answer = answer.expect("refresh");
		(answer.state, answer.message)
	}

	fn search(&self, text: &str) -> (TrackerState, Option<String>, Vec<String>) {
		let answer = forge_issues::search(&self.db, &billing(), text, 100).expect("search");
		(answer.state, answer.message, answer.issues.into_iter().map(|i| i.key).collect())
	}

	fn agent_links(&self, named: &str) -> AgentLink {
		let session: SessionNow = Arc::new(|| Some("s1".into()));
		forge_issues::link_for_agent(&self.db, &billing(), named, &session, 100).expect("link")
	}
}

fn github(path: &str) -> Repository {
	Repository { tracker: Tracker::GitHub, host: "github.com".into(), path: path.into() }
}

fn billing() -> Repository {
	github("octo/billing")
}

fn issue(repository: &str, number: u32) -> Value {
	json!({
		"id": format!("I_{repository}_{number}"), "number": number,
		"title": format!("Title of {number}"),
		"url": format!("https://github.com/{repository}/issues/{number}"),
		"state": "OPEN", "stateReason": null, "bodyText": "Off by\n a  cent.",
		"repository": { "nameWithOwner": repository },
		"labels": { "nodes": [{ "name": "bug" }] },
		"assignees": { "nodes": [{ "login": "ada" }] },
	})
}

/// What GitHub answers about numbers of octo/billing: `null` for no issue.
fn by_number(numbers: &[(u32, Value)]) -> Value {
	let mut repository = json!({ "nameWithOwner": "octo/billing" });
	for (number, issue) in numbers {
		repository[format!("n{number}")] = issue.clone();
	}
	json!({ "viewer": { "login": "ada" }, "repository": repository })
}

fn found(name: &str, mine: &[Value], found: &[Value]) -> Value {
	json!({
		"viewer": { "login": "ada" },
		"repository": { "nameWithOwner": name, "hasIssuesEnabled": true },
		"mine": { "nodes": mine }, "found": { "nodes": found },
	})
}

const NOT_FOUND: &str = r#"{"type":"NOT_FOUND","message":"Could not resolve to an Issue"}"#;

#[test]
fn a_projects_issues_are_where_its_remotes_say() {
	let w = World::new();
	let folder = w.project(&[("origin", "git@github.com:ada/Billing.git")]);
	assert_eq!(w.source(Hosts::Known), Source::Nowhere, "nobody chose a tracker");
	w.set(SettingKey::IssuesDefaultTracker, Some("github"));
	assert_eq!(w.source(Hosts::Known), Source::Forge(github("ada/Billing")));

	let repo = git2::Repository::open(&folder).expect("open");
	repo.remote("backup", "https://gitlab.com/ada/billing.git").expect("remote");
	repo.remote("upstream", "https://github.com/octo/billing").expect("remote");
	assert_eq!(w.source(Hosts::Known), Source::Forge(billing()), "a fork's parent");
	let mut config = repo.config().expect("config");
	config.set_str("remote.origin.gh-resolved", "base").expect("set-default");
	assert_eq!(w.source(Hosts::Known), Source::Forge(github("ada/Billing")));
	config.set_str("remote.origin.gh-resolved", "team/ledger").expect("set-default");
	assert_eq!(w.source(Hosts::Known), Source::Forge(github("team/ledger")));

	w.choose(Some(TrackerChoice::None));
	assert_eq!(w.source(Hosts::Known), Source::Nowhere);
}

#[test]
fn a_default_that_does_not_fit_is_silent_and_a_choice_is_not() {
	let w = World::new();
	w.project(&[("origin", "git@gitlab.com:octo/billing.git")]);
	w.set(SettingKey::IssuesDefaultTracker, Some("github"));
	assert_eq!(w.source(Hosts::Known), Source::Nowhere);
	w.choose(Some(TrackerChoice::GitHub));
	assert_eq!(w.source(Hosts::Known), Source::NoRepository(Tracker::GitHub));
	let answer = forge_issues::no_repository(Tracker::GitHub);
	assert_eq!(answer.state, TrackerState::NoRepository);
}

/// The one test that asks: the hosts `gh` knows are kept for the whole process.
#[test]
fn an_enterprise_host_is_learned_from_gh_and_only_when_it_may_be_asked() {
	let w = World::new();
	w.project(&[("origin", "ssh://git@ghe.corp:22/octo/billing.git")]);
	w.choose(Some(TrackerChoice::GitHub));
	let auth = json!({ "hosts": { "ghe.corp": [{ "host": "ghe.corp", "state": "success" }] } });
	std::fs::write(w.tmp.path().join("auth.json"), auth.to_string()).expect("auth");
	assert_eq!(w.source(Hosts::Known), Source::NoRepository(Tracker::GitHub));
	let there = Repository { host: "ghe.corp".into(), ..billing() };
	assert_eq!(w.source(Hosts::Ask), Source::Forge(there.clone()));
	assert_eq!(w.source(Hosts::Known), Source::Forge(there));
}

#[test]
fn a_number_links_when_it_is_an_issue_and_is_asked_about_once() {
	let w = World::new();
	index_session(&w.db, "p1", "s1", "One");
	named(
		&w.db,
		"s1",
		&[
			("#93", IssueSource::Branch, ""),
			("#94", IssueSource::Branch, ""),
			("BIL-7", IssueSource::Branch, ""),
			("octo/billing#95", IssueSource::Prompt, "github.com"),
			("octo/ledger#96", IssueSource::Prompt, "github.com"),
			("octo/billing#97", IssueSource::Prompt, "ghe.corp"),
		],
	);
	let mut closed = issue("octo/billing", 95);
	closed["state"] = json!("CLOSED");
	closed["stateReason"] = json!("NOT_PLANNED");
	let data = by_number(&[(93, issue("octo/billing", 93)), (94, Value::Null), (95, closed)]);
	let body = format!(r#"{{"data":{data},"errors":[{NOT_FOUND}]}}"#);
	// 94 is a pull request, and gh exits 1 to say so.
	w.answers(1, 1, &body, "gh: Could not resolve to an Issue with the number of 94.");

	assert_eq!(w.refresh("s1", false, 100), (TrackerState::Connected, None));
	let asked = &w.asked()[0];
	assert!(asked.contains(r#"repository(owner: "octo", name: "billing")"#), "{asked}");
	assert!(asked.contains("--hostname github.com"), "{asked}");
	assert!(!asked.contains("96") && !asked.contains("97"), "not this project's: {asked}");

	let linked = w.linked(&IssueScope::Session("s1".into()));
	assert_eq!(w.keys("s1"), ["octo/billing#95", "octo/billing#93"]);
	assert_eq!(linked[0].links[0].source, IssueSource::Prompt);
	assert_eq!(linked[0].issue.state_kind, IssueStateKind::Canceled);
	let open = &linked[1].issue;
	assert_eq!((open.state_kind, open.state_name.as_str()), (IssueStateKind::Unstarted, "Open"));
	assert_eq!(
		(open.labels.as_slice(), open.assigned_to_me),
		(["bug".to_owned()].as_slice(), true)
	);
	assert_eq!(open.excerpt, "Off by a cent.");
	assert_eq!(open.workspace_id, "github.com");

	// Only the two that are linked, by id. The numbers were answered.
	let mut data = by_number(&[]);
	data["nodes"] = json!([issue("octo/billing", 93), null]);
	w.data(2, &data);
	assert_eq!(w.refresh("s1", false, 200).0, TrackerState::Connected);
	let asked = &w.asked()[1];
	assert!(asked.contains("I_octo/billing_93") && !asked.contains("issue(number"), "{asked}");
	let missing: Vec<bool> =
		w.linked(&IssueScope::Session("s1".into())).into_iter().map(|l| l.issue.missing).collect();
	assert_eq!(missing, [true, false], "95 is gone");
}

/// `#93` is another issue in another repository, and the refresh button asks
/// again about what was no issue.
#[test]
fn an_answer_is_one_repositorys_and_not_for_ever() {
	let w = World::new();
	index_session(&w.db, "p1", "s1", "One");
	named(&w.db, "s1", &[("#93", IssueSource::Branch, ""), ("#94", IssueSource::Branch, "")]);
	w.data(1, &by_number(&[(93, issue("octo/billing", 93)), (94, Value::Null)]));
	w.refresh("s1", false, 100);
	let pending = |repository: &Repository, again: bool| -> Vec<String> {
		let asking = issue_keys::Asking::forge(repository);
		let scope = IssueScope::Session("s1".into());
		let read = w.db.read(|conn| issue_keys::pending(conn, &scope, &asking, again));
		read.expect("pending").into_iter().map(|p| p.named.key).collect()
	};
	assert_eq!(pending(&billing(), false), [""; 0]);
	assert_eq!(pending(&github("Octo/Billing"), true), ["#94"]);
	assert_eq!(pending(&github("octo/ledger"), false).len(), 2);
}

#[test]
fn what_github_withholds_is_neither_gone_nor_answered() {
	let w = World::new();
	index_session(&w.db, "p1", "s1", "One");
	named(&w.db, "s1", &[("#93", IssueSource::Branch, "")]);
	w.data(1, &by_number(&[(93, issue("octo/billing", 93))]));
	w.refresh("s1", false, 100);
	named(&w.db, "s1", &[("#94", IssueSource::Branch, "")]);

	let sso = r#"{"type":"FORBIDDEN","message":"Resource protected by organization SAML"}"#;
	let mut data = by_number(&[(94, Value::Null)]);
	data["nodes"] = json!([null]);
	w.answers(2, 1, &format!(r#"{{"data":{data},"errors":[{sso}]}}"#), "gh: SAML");
	let (state, message) = w.refresh("s1", false, 200);
	assert_eq!(state, TrackerState::Failed);
	assert!(message.is_some_and(|m| m.contains("SAML")));
	assert!(!w.linked(&IssueScope::Session("s1".into()))[0].issue.missing);

	// So 94 is asked about again, and by now it answers.
	let mut data = by_number(&[(94, issue("octo/billing", 94))]);
	data["nodes"] = json!([issue("octo/billing", 93)]);
	w.data(3, &data);
	assert_eq!(w.refresh("s1", false, 300).0, TrackerState::Connected);
	assert_eq!(w.keys("s1").len(), 2);
}

#[test]
fn each_way_gh_can_fail_is_a_state_and_the_links_stay() {
	let w = World::new();
	index_session(&w.db, "p1", "s1", "One");
	named(&w.db, "s1", &[("#93", IssueSource::Branch, "")]);
	w.data(1, &by_number(&[(93, issue("octo/billing", 93))]));
	w.refresh("s1", false, 100);
	let no_repository = format!(r#"{{"data":{{"repository":null}},"errors":[{NOT_FOUND}]}}"#);
	let limited = r#"{"errors":[{"type":"RATE_LIMITED","message":"API rate limit exceeded"}]}"#;
	let bad_token = r#"{"message":"Bad credentials","status":"401"}"#;
	for (n, (code, stdout, stderr, state)) in [
		(
			4,
			"",
			"To get started with GitHub CLI, please run:  gh auth login",
			TrackerState::SignedOut,
		),
		(1, bad_token, "gh: Bad credentials (HTTP 401)", TrackerState::SignedOut),
		(1, "", "error connecting to api.github.com", TrackerState::Unreachable),
		(1, limited, "gh: API rate limit exceeded", TrackerState::Unreachable),
		(1, "", "gh: something new", TrackerState::Failed),
	]
	.into_iter()
	.enumerate()
	{
		w.answers(n + 2, code, stdout, stderr);
		let (said, message) = w.refresh("s1", false, 200);
		assert_eq!(said, state, "{stderr}");
		assert!(message.is_some(), "{stderr}");
		assert_eq!(w.keys("s1"), ["octo/billing#93"]);
	}
	w.answers(7, 1, &no_repository, "gh: Could not resolve to a Repository");
	let (state, message, _) = w.search("retries");
	assert_eq!(state, TrackerState::Failed);
	assert!(message.is_some_and(|m| m.contains("octo/billing on github.com")));

	w.set(SettingKey::GhBinaryPath, Some("/nonexistent/gh"));
	assert_eq!(w.refresh("s1", false, 300).0, TrackerState::CliMissing);
	assert_eq!(w.search("").0, TrackerState::CliMissing);
}

#[test]
fn nothing_typed_is_yours_first_and_then_the_latest_open_ones() {
	let w = World::new();
	let (one, two) = (issue("octo/billing", 1), issue("octo/billing", 2));
	w.data(1, &found("octo/billing", std::slice::from_ref(&two), &[one, two.clone(), json!({})]));
	let (state, _, keys) = w.search("  ");
	assert_eq!(state, TrackerState::Connected);
	assert_eq!(keys, ["octo/billing#2", "octo/billing#1"]);
	assert!(w.asked()[0].contains("repo:octo/billing is:issue is:open assignee:@me"));

	// Typed: this repository only, whatever qualifiers the text has, and the text
	// cannot end the string it is in.
	w.data(2, &found("octo/billing", &[], &[issue("octo/billing", 3), issue("octo/other", 4)]));
	assert_eq!(w.search(r#"off "by" one repo:octo/other"#).2, ["octo/billing#3"]);
	assert!(w.asked()[1].contains(r#"is:issue off \"by\" one repo:octo/other"#), "{:?}", w.asked());
}

/// Names are kept for the whole process, so these repositories are of this test.
#[test]
fn a_renamed_repository_goes_by_its_new_name() {
	let w = World::new();
	let old = github("octo/old-name");
	w.data(1, &found("octo/new-name", &[], &[]));
	w.data(2, &found("octo/new-name", &[], &[issue("octo/new-name", 5)]));
	let answer = forge_issues::search(&w.db, &old, "retries", 1).expect("search");
	assert_eq!(answer.issues[0].key, "octo/new-name#5");
	assert!(w.asked()[1].contains("repo:octo/new-name is:issue retries"));

	// A remote still has the old name, and a prompt has the URL of today.
	let w = World::new();
	w.project(&[("origin", "git@github.com:octo/before.git")]);
	w.choose(Some(TrackerChoice::GitHub));
	index_session(&w.db, "p1", "s1", "One");
	named(&w.db, "s1", &[("octo/after#93", IssueSource::Prompt, "github.com")]);
	let mut empty = by_number(&[]);
	empty["repository"]["nameWithOwner"] = json!("octo/after");
	let mut data = by_number(&[(93, issue("octo/after", 93))]);
	data["repository"]["nameWithOwner"] = json!("octo/after");
	w.data(1, &empty);
	w.data(2, &data);
	let scope = IssueScope::Session("s1".into());
	let before = github("octo/before");
	assert_eq!(w.source(Hosts::Known), Source::Forge(before.clone()));
	let answer = forge_issues::refresh(&w.db, &before, &scope, false, 1).expect("refresh");
	assert_eq!((answer.state, answer.message), (TrackerState::Connected, None));
	assert_eq!(w.keys("s1"), ["octo/after#93"]);
	assert_eq!(w.source(Hosts::Known), Source::Forge(github("octo/after")));
}

/// An account that cannot see the repository says nothing about its issues.
#[test]
fn an_issue_is_not_gone_because_its_repository_cannot_be_seen() {
	let w = World::new();
	index_session(&w.db, "p1", "s1", "One");
	named(&w.db, "s1", &[("#93", IssueSource::Branch, "")]);
	w.data(1, &by_number(&[(93, issue("octo/billing", 93))]));
	w.refresh("s1", false, 100);
	let unseen = format!(
		r#"{{"data":{{"viewer":{{"login":"bob"}},"repository":null,"nodes":[null]}},"errors":[{NOT_FOUND},{NOT_FOUND}]}}"#
	);
	w.answers(2, 1, &unseen, "gh: Could not resolve to a Repository");
	let (state, message) = w.refresh("s1", false, 200);
	assert_eq!(state, TrackerState::Failed);
	assert!(message.is_some_and(|m| m.contains("octo/billing on github.com")));
	assert!(!w.linked(&IssueScope::Session("s1".into()))[0].issue.missing);
}

#[test]
fn a_repository_without_issues_says_so() {
	let w = World::new();
	let mut data = found("octo/billing", &[], &[]);
	data["repository"]["hasIssuesEnabled"] = json!(false);
	w.data(1, &data);
	let (state, message, _) = w.search("");
	assert_eq!(state, TrackerState::Failed);
	assert_eq!(message.as_deref(), Some("octo/billing has its issues turned off."));
}

#[test]
fn a_number_or_a_url_finds_that_issue() {
	let w = World::new();
	w.data(1, &by_number(&[(93, issue("octo/billing", 93))]));
	assert_eq!(w.search("93").2, ["octo/billing#93"]);

	// No such issue: a word to look for.
	w.data(2, &by_number(&[(500, Value::Null)]));
	w.data(3, &found("octo/billing", &[], &[issue("octo/billing", 12)]));
	assert_eq!(w.search("500").2, ["octo/billing#12"]);

	// Another repository's, by its URL.
	let mut data = by_number(&[(7, issue("team/ledger", 7))]);
	data["repository"]["nameWithOwner"] = json!("team/ledger");
	w.data(4, &data);
	assert_eq!(w.search("https://github.com/team/ledger/issues/7").2, ["team/ledger#7"]);
	assert!(w.asked()[3].contains(r#"owner: "team", name: "ledger""#));

	let (state, message, keys) = w.search("https://gitlab.com/octo/billing/-/issues/7");
	assert_eq!((state, keys.len()), (TrackerState::Connected, 0));
	assert!(message.is_some_and(|m| m.contains("gitlab.com") && m.contains("github.com")));
	assert_eq!(w.asked().len(), 4, "nobody was asked about another host");
}

#[test]
fn an_agent_links_a_real_issue_and_cannot_undo_an_unlink() {
	let w = World::new();
	for n in 1..=3 {
		w.data(n, &by_number(&[(93, issue("octo/billing", 93))]));
	}
	assert!(matches!(w.agent_links("#93"), AgentLink::Linked(i) if i.key == "octo/billing#93"));
	assert!(matches!(w.agent_links("93"), AgentLink::Already(_)));
	let id = "I_octo/billing_93";
	w.db.with(|c| issues::unlink(c, "s1", Tracker::GitHub, "github.com", id, 150)).expect("unlink");
	let url = "https://github.com/octo/billing/issues/93";
	assert!(matches!(w.agent_links(url), AgentLink::Dismissed(_)));

	w.data(4, &by_number(&[(94, Value::Null)]));
	for (named, why) in [
		("94", "octo/billing has no issue #94. It may be a pull request."),
		("the retries one", "neither an issue number"),
		("https://ghe.corp/octo/billing/issues/1", "ghe.corp"),
	] {
		let AgentLink::Refused(said) = w.agent_links(named) else { panic!("{named} linked") };
		assert!(said.contains(why), "{said}");
	}
}

/// Two trackers' links to one session: each is read with its own.
#[test]
fn a_project_that_changes_tracker_keeps_both_sets_of_links() {
	let w = World::new();
	w.data(1, &by_number(&[(93, issue("octo/billing", 93))]));
	w.agent_links("93");
	let scope = IssueScope::Session("s1".into());
	let linear = w.db.read(|conn| issues::linked(conn, Tracker::Linear, &scope)).expect("linked");
	assert!(linear.is_empty());
	assert_eq!(w.keys("s1"), ["octo/billing#93"]);
	assert!(Path::new(&w.tmp.path().join("asked")).exists());
}

/// `cargo test --test github_issues -- --ignored`, with a signed-in `gh`. Every
/// query the app sends, read only, about public repositories. One of them has
/// been renamed.
#[test]
#[ignore = "reaches GitHub through the real gh"]
fn the_real_gh_answers_every_query_we_send() {
	let w = World::new();
	w.set(SettingKey::GhBinaryPath, None);
	let there = github("cli/cli");
	let search = |repository: &Repository, text: &str| {
		let answer = forge_issues::search(&w.db, repository, text, 1).expect("search");
		assert_eq!((answer.state, answer.message), (TrackerState::Connected, None), "{text}");
		answer.issues
	};
	assert!(!search(&there, "").is_empty(), "open issues");
	let found = search(&there, "is:closed label:bug \"exit code\"");
	let issue = found.first().expect("a closed bug");
	assert!(issue.labels.iter().any(|label| label == "bug"), "{issue:?}");
	let number = issue.key.trim_start_matches("cli/cli#");
	for text in [number, &issue.key, &issue.url] {
		let one = search(&there, text);
		assert_eq!((one.len(), &one[0].id), (1, &issue.id), "{text}");
	}
	let renamed = search(&github("facebook/jest"), "snapshot");
	assert!(renamed.iter().all(|issue| issue.key.starts_with("jestjs/jest#")), "{renamed:?}");
	assert!(!renamed.is_empty(), "the present name was asked");

	// #1 to #3 of cli/cli are not all issues, and `gh` exits 1 for those that are not.
	index_session(&w.db, "p", "s1", "");
	w.db.with_mut(|conn| issues::link(conn, "s1", issue, IssueSource::Hand, 1)).expect("link");
	let branch = ["#1", "#2", "#3", &format!("#{number}")];
	named(&w.db, "s1", &branch.map(|key| (key, IssueSource::Branch, "")));
	let scope = IssueScope::Session("s1".into());
	let answer = forge_issues::refresh(&w.db, &there, &scope, false, 9).expect("refresh");
	assert_eq!((answer.state, answer.message), (TrackerState::Connected, None));
	let linked = w.linked(&scope);
	let ours = linked.iter().find(|l| l.issue.id == issue.id).expect("still linked");
	assert_eq!((ours.issue.fetched_at, ours.issue.missing), (9, false));
}
