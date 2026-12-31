//! A project's GitLab issues (F34, ADR-0096), against a `glab` that answers from a
//! script. What is the same on any forge is tested in `github_issues.rs`.

// The fake CLI in forge_world is an executable POSIX shell script.
#![cfg(unix)]

mod forge_world;
mod issue_rows;
#[path = "../src/test_support.rs"]
mod test_support;

use factorai_lib::models::{
	IssueScope, IssueSource, IssueStateKind, SettingKey, Tracker, TrackerChoice, TrackerState,
};
use factorai_lib::services::forge_issues::{self, Repository};
use factorai_lib::services::issues::{self, AgentLink};
use factorai_lib::services::trackers::{Hosts, Source};
use forge_world::World;
use issue_rows::{index_session, named};
use serde_json::{json, Value};

fn gitlab(host: &str, path: &str) -> Repository {
	Repository { tracker: Tracker::GitLab, host: host.into(), path: path.into() }
}

fn billing() -> Repository {
	gitlab("gitlab.com", "team/sub/billing")
}

fn issue(number: u32) -> Value {
	json!({
		"id": format!("gid://gitlab/Issue/{number}"), "iid": number.to_string(),
		"reference": format!("team/sub/billing#{number}"),
		"title": format!("Title of {number}"),
		"webUrl": format!("https://gitlab.com/team/sub/billing/-/work_items/{number}"),
		"state": "opened", "description": "Off by **a** cent.",
		"labels": { "nodes": [{ "title": "bug" }] },
		"assignees": { "nodes": [{ "username": "ada" }] },
	})
}

/// What GitLab answers: these issues of the project, and these by id.
fn data(issues: &[Value], ids: &[Value]) -> Value {
	let mut data = json!({
		"currentUser": { "username": "ada" },
		"project": {
			"fullPath": "team/sub/billing", "issuesEnabled": true, "issues": { "nodes": issues },
		},
	});
	for (at, issue) in ids.iter().enumerate() {
		data[format!("i{at}")] = issue.clone();
	}
	data
}

/// Names are kept for the whole process, so this project is of this test.
#[test]
fn by_remote_is_whichever_forge_hosts_the_project() {
	let w = World::new(billing());
	let folder = w.project(&[("origin", "git@gitlab.com:Team/sub/ledger.git")]);
	let ours = Source::Forge(gitlab("gitlab.com", "Team/sub/ledger"));
	w.set(SettingKey::IssuesDefaultTracker, Some("remote"));
	assert_eq!(w.source(Hosts::Known), ours);
	w.set(SettingKey::IssuesDefaultTracker, Some("gitlab"));
	assert_eq!(w.source(Hosts::Known), ours);
	w.set(SettingKey::IssuesDefaultTracker, Some("github"));
	assert_eq!(w.source(Hosts::Known), Source::Nowhere);

	// With both, the remotes' own order decides, and a choice picks its forge.
	let repo = git2::Repository::open(&folder).expect("open");
	repo.remote("upstream", "https://github.com/octo/billing").expect("remote");
	w.set(SettingKey::IssuesDefaultTracker, Some("remote"));
	let github = Repository {
		tracker: Tracker::GitHub,
		host: "github.com".into(),
		path: "octo/billing".into(),
	};
	assert_eq!(w.source(Hosts::Known), Source::Forge(github));
	w.choose(Some(TrackerChoice::GitLab));
	assert_eq!(w.source(Hosts::Known), ours);

	// SSH over 443 is another host, for the same project.
	repo.remote_delete("origin").expect("delete");
	repo.remote("origin", "ssh://git@altssh.gitlab.com:443/Team/sub/ledger.git").expect("remote");
	assert_eq!(w.source(Hosts::Known), ours);
	repo.remote_delete("origin").expect("delete");
	let nowhere = Source::NoRepository { tracker: Tracker::GitLab, unknown: None };
	assert_eq!(w.source(Hosts::Known), nowhere);
}

/// The one test that asks: the hosts `glab` knows are kept for the whole process.
#[test]
fn a_self_managed_host_is_learned_from_glab_and_a_likelier_remote_waits_for_it() {
	let w = World::new(billing());
	w.project(&[
		("upstream", "ssh://git@gitlab.corp:2222/team/billing.git"),
		("origin", "git@github.com:ada/billing.git"),
	]);
	w.choose(Some(TrackerChoice::GitLab));
	let unknown = Some("gitlab.corp".to_owned());
	let unasked = Source::NoRepository { tracker: Tracker::GitLab, unknown };
	assert_eq!(w.source(Hosts::Known), unasked);
	let answer = forge_issues::no_repository(Tracker::GitLab, Some("gitlab.corp"));
	assert_eq!(answer.state, TrackerState::SignedOut);
	assert!(answer.message.is_some_and(|m| m.contains("glab auth login --hostname gitlab.corp")));

	// By remote, `origin` on github.com is no answer while `upstream` is unknown.
	w.choose(None);
	w.set(SettingKey::IssuesDefaultTracker, Some("remote"));
	let auth = json!({ "hosts": [{ "host": "gitlab.corp:8443", "state": "success" }] });
	std::fs::write(w.tmp.path().join("auth.json"), auth.to_string()).expect("auth");
	let there = gitlab("gitlab.corp", "team/billing");
	assert_eq!(w.source(Hosts::Ask), Source::Forge(there.clone()));
	assert_eq!(w.source(Hosts::Known), Source::Forge(there.clone()));

	// The API is where `glab` was signed in, port included.
	w.data(1, &data(&[], &[]));
	forge_issues::search(&w.db, &there, "x", 1).expect("search");
	assert!(w.asked()[0].contains("--hostname gitlab.corp:8443"), "{:?}", w.asked());
}

#[test]
fn numbers_and_ids_are_asked_for_within_what_a_query_may_cost() {
	let w = World::new(billing());
	index_session(&w.db, "p1", "s1", "One");
	let keys: Vec<String> = (1..=17).map(|n| format!("#{n}")).collect();
	let keys: Vec<_> = keys.iter().map(|key| (key.as_str(), IssueSource::Branch, "")).collect();
	named(&w.db, "s1", &keys);
	named(
		&w.db,
		"s1",
		&[
			("team/sub/billing#18", IssueSource::Prompt, "gitlab.com"),
			("team/other#19", IssueSource::Prompt, "gitlab.com"),
		],
	);
	// 17 is no issue.
	let mut there: Vec<Value> = (1..=16).chain([18]).map(issue).collect();
	there[0]["state"] = json!("closed");
	w.data(1, &data(&there, &[]));
	assert_eq!(w.refresh("s1", false, 100), (TrackerState::Connected, None));
	let asked = w.asked();
	assert_eq!(asked.len(), 1);
	assert!(asked[0].contains("--hostname gitlab.com"), "{asked:?}");
	assert!(asked[0].contains(r#"project(fullPath: "team/sub/billing")"#), "{asked:?}");
	assert!(asked[0].contains(r#""17","18""#) && !asked[0].contains("19"), "{asked:?}");

	let linked = w.linked(&IssueScope::Session("s1".into()));
	assert_eq!(linked.len(), 17);
	let of = |number: u32| {
		let key = format!("team/sub/billing#{number}");
		linked.iter().map(|l| &l.issue).find(|issue| issue.key == key).expect("linked")
	};
	assert_eq!(
		(of(1).state_kind, of(1).state_name.as_str()),
		(IssueStateKind::Completed, "Closed")
	);
	assert_eq!((of(2).state_name.as_str(), of(2).assigned_to_me), ("Open", true));
	assert_eq!(
		(of(2).labels.as_slice(), of(2).excerpt.as_str()),
		(["bug".into()].as_slice(), "Off by a cent.")
	);

	// Seventeen ids: five, ten and two.
	w.data(2, &data(&[], &[]));
	w.data(3, &data(&[], &[]));
	w.answers(4, 1, "", "dial tcp: lookup gitlab.com: no such host");
	assert_eq!(w.refresh("s1", false, 200).0, TrackerState::Unreachable);
	let asked = w.asked();
	let ids = |query: &str| query.matches("issue(id: ").count();
	assert_eq!([ids(&asked[1]), ids(&asked[2]), ids(&asked[3])], [5, 10, 2]);
	let missing = || {
		let linked = w.linked(&IssueScope::Session("s1".into()));
		linked.iter().filter(|l| l.issue.missing).count()
	};
	assert_eq!(missing(), 0, "a part of the answer never came");

	for n in 5..=7 {
		w.data(n, &data(&[], &[issue(18)]));
	}
	assert_eq!(w.refresh("s1", false, 300).0, TrackerState::Connected);
	assert_eq!(missing(), 16);
}

/// GitLab says `null` and nothing else about what a login cannot see.
#[test]
fn nobody_and_the_wrong_account_never_lose_an_issue() {
	let w = World::new(billing());
	index_session(&w.db, "p1", "s1", "One");
	named(&w.db, "s1", &[("#93", IssueSource::Branch, "")]);
	w.data(1, &data(&[issue(93)], &[]));
	w.refresh("s1", false, 100);
	named(&w.db, "s1", &[("#94", IssueSource::Branch, "")]);

	let signed_out = json!({ "currentUser": null, "project": null, "i0": null });
	let unseen = json!({ "currentUser": { "username": "bob" }, "project": null, "i0": null });
	for (n, answer, state, why) in [
		(2, signed_out, TrackerState::SignedOut, "not signed in to gitlab.com"),
		(3, unseen, TrackerState::Failed, "no project team/sub/billing on gitlab.com"),
	] {
		w.data(n, &answer);
		let (said, message) = w.refresh("s1", false, 200);
		assert_eq!(said, state);
		assert!(message.is_some_and(|m| m.contains(why)), "{why}");
		assert!(!w.linked(&IssueScope::Session("s1".into()))[0].issue.missing);
	}
	// So 94 is asked about again.
	w.data(4, &data(&[issue(94)], &[issue(93)]));
	assert_eq!(w.refresh("s1", false, 300).0, TrackerState::Connected);
	assert_eq!(w.keys("s1").len(), 2);

	// Nobody is not told that a public project has nothing to find.
	w.data(5, &json!({ "currentUser": null, "project": { "issues": { "nodes": [issue(1)] } } }));
	assert_eq!(w.search("retries").0, TrackerState::SignedOut);
}

#[test]
fn each_way_glab_can_fail_is_a_state() {
	let w = World::new(billing());
	let refused = r#"{"errors":[{"message":"Query has complexity of 251, which exceeds max"}]}"#;
	let expired = r#"{"errors":[{"message":"Invalid token"}]}"#;
	for (n, (stdout, stderr, state)) in [
		("", "glab: 401 Unauthorized (HTTP 401)", TrackerState::SignedOut),
		(expired, "glab: Invalid token", TrackerState::SignedOut),
		("", "dial tcp: lookup gitlab.com: no such host", TrackerState::Unreachable),
		(refused, "glab: Query has complexity of 251", TrackerState::Failed),
		("", "glab: something new", TrackerState::Failed),
	]
	.into_iter()
	.enumerate()
	{
		w.answers(n + 1, 1, stdout, stderr);
		let (said, message, _) = w.search("retries");
		assert_eq!(said, state, "{stderr}");
		assert!(message.is_some(), "{stderr}");
	}
	let mut off = data(&[], &[]);
	off["project"]["issuesEnabled"] = json!(false);
	w.data(6, &off);
	assert_eq!(w.search("").1.as_deref(), Some("team/sub/billing has its issues turned off."));
	w.set(SettingKey::GlabBinaryPath, Some("/nonexistent/glab"));
	assert_eq!(w.search("").0, TrackerState::CliMissing);
}

#[test]
fn a_search_is_yours_first_or_what_the_text_finds() {
	let w = World::new(billing());
	w.data(1, &data(&[issue(1), issue(2)], &[]));
	w.data(2, &data(&[issue(2)], &[]));
	assert_eq!(w.search("  ").2, ["team/sub/billing#2", "team/sub/billing#1"]);
	assert!(w.asked()[0].contains("issues(state: opened, first: 20"), "{:?}", w.asked());
	assert!(w.asked()[1].contains(r#"assigneeUsernames: ["ada"]"#), "{:?}", w.asked());

	w.data(3, &data(&[issue(3)], &[]));
	assert_eq!(w.search(r#"off "by" one"#).2, ["team/sub/billing#3"]);
	assert!(w.asked()[2].contains(r#"issues(search: "off \"by\" one""#), "{:?}", w.asked());

	w.data(4, &data(&[issue(93)], &[]));
	assert_eq!(
		w.search("https://gitlab.com/team/sub/billing/-/issues/93").2,
		["team/sub/billing#93"]
	);
	// No such issue: a word to look for.
	w.data(5, &data(&[], &[]));
	w.data(6, &data(&[issue(12)], &[]));
	assert_eq!(w.search("500").2, ["team/sub/billing#12"]);
}

#[test]
fn an_agent_links_a_gitlab_issue_beside_githubs() {
	let w = World::new(billing());
	w.data(1, &data(&[issue(93)], &[]));
	assert!(matches!(w.agent_links("93"), AgentLink::Linked(i) if i.key == "team/sub/billing#93"));
	assert_eq!(w.keys("s1"), ["team/sub/billing#93"]);
	let scope = IssueScope::Session("s1".into());
	let github = w.db.read(|conn| issues::linked(conn, Tracker::GitHub, &scope)).expect("linked");
	assert!(github.is_empty());
	w.data(2, &data(&[], &[]));
	let AgentLink::Refused(said) = w.agent_links("94") else { panic!("linked") };
	assert_eq!(said, "team/sub/billing has no issue #94 that glab can see.");
}

/// `cargo test --test gitlab_issues -- --ignored`, with a signed-in `glab`. Every
/// query the app sends, read only, about a public project, at its largest.
#[test]
#[ignore = "reaches GitLab through the real glab"]
fn the_real_glab_answers_every_query_we_send() {
	let there = gitlab("gitlab.com", "gitlab-org/cli");
	let w = World::new(there.clone());
	w.set(SettingKey::GlabBinaryPath, None);
	let search = |text: &str| {
		let answer = forge_issues::search(&w.db, &there, text, 1).expect("search");
		assert_eq!((answer.state, answer.message), (TrackerState::Connected, None), "{text}");
		answer.issues
	};
	let open = search("");
	assert!(open.len() > IDS, "open issues");
	let issue = &open[0];
	let number = issue.key.trim_start_matches("gitlab-org/cli#");
	for text in [number, &issue.key, &issue.url] {
		let one = search(text);
		assert_eq!((one.len(), &one[0].id), (1, &issue.id), "{text}");
	}
	assert!(!search("merge request").is_empty());

	index_session(&w.db, "p", "s1", "");
	for issue in &open {
		w.db.with_mut(|conn| issues::link(conn, "s1", issue, IssueSource::Hand, 1)).expect("link");
	}
	let keys: Vec<String> = (1..=80).map(|n| format!("#{n}")).collect();
	let keys: Vec<_> = keys.iter().map(|key| (key.as_str(), IssueSource::Branch, "")).collect();
	named(&w.db, "s1", &keys);
	assert_eq!(w.refresh("s1", false, 9), (TrackerState::Connected, None));
	let linked = w.linked(&IssueScope::Session("s1".into()));
	for issue in &open {
		let ours = linked.iter().find(|l| l.issue.id == issue.id).expect("still linked");
		assert_eq!((ours.issue.fetched_at, ours.issue.missing), (9, false));
	}
	assert!(linked.len() > open.len(), "some of #1 to #80 are issues");
}

/// More than go beside the numbers, so that the largest query is sent.
const IDS: usize = 15;
