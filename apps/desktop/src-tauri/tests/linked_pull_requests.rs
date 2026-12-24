//! What the forges say of the pull requests linked to a session, and what it takes
//! to link one by its URL (F33, ADR-0101), against a `gh` and a `glab` that answer
//! from a script.

// The fake CLIs are executable POSIX shell scripts.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt as _;
use std::sync::Arc;

use factorai_lib::db::Db;
use factorai_lib::models::{
	CheckRollup, Forge, LinkedPullRequest, MergeStatus, PullRequestLinkState as State,
	PullRequestSource, PullRequestState, SettingKey,
};
use factorai_lib::services::issues::{AgentLink, SessionNow};
use factorai_lib::services::{pull_request_links as links, settings};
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
		let world = Self { tmp, db };
		for (cli, key) in [("gh", SettingKey::GhBinaryPath), ("glab", SettingKey::GlabBinaryPath)] {
			let home = world.tmp.path().join(cli);
			std::fs::create_dir(&home).expect("mkdir");
			// `api` prints the answer it was given, and exits as it was told.
			let script = format!(
				"#!/bin/sh\ncd '{}'\ncase \"$1\" in\n\
				 auth) echo asked >> auth-asked; cat auth.json ;;\n\
				 api) printf '%s\\n' \"$*\" >> asked; cat answer; cat stderr >&2; \
				 exit \"$(cat code)\" ;;\nesac\n",
				home.display()
			);
			std::fs::write(home.join("auth.json"), r#"{"hosts":{}}"#).expect("write");
			let bin = home.join("cli");
			std::fs::write(&bin, script).expect("script");
			std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).expect("chmod");
			let bin = bin.to_string_lossy().into_owned();
			world.db.with(|conn| settings::set(conn, key, Some(&bin))).expect("set");
			world.answers(cli, 1, "", "nobody told the script what to say");
		}
		world
	}

	fn answers(&self, cli: &str, code: i32, stdout: &str, stderr: &str) {
		for (name, text) in [("answer", stdout), ("stderr", stderr), ("code", &code.to_string())] {
			std::fs::write(self.tmp.path().join(cli).join(name), text).expect("write");
		}
	}

	fn asked(&self, cli: &str) -> Vec<String> {
		let asked = std::fs::read_to_string(self.tmp.path().join(cli).join("asked"));
		asked.unwrap_or_default().lines().map(str::to_owned).collect()
	}

	/// As a transcript links them: without asking anyone.
	fn link(&self, url: &str, at: i64) {
		let reference = links::Reference::parse(url).expect("a pull request");
		let source = PullRequestSource::Transcript;
		self.db.with(|conn| links::link(conn, "s1", &reference, source, at)).expect("link");
	}

	fn linked(&self) -> Vec<LinkedPullRequest> {
		links::linked(&self.db, "s1").expect("linked")
	}

	fn by_hand(&self, url: &str) -> Option<String> {
		links::link_by_hand(&self.db, || "s1".into(), url, 100).expect("link by hand")
	}

	fn by_agent(&self, url: &str) -> AgentLink<String> {
		let session: SessionNow = Arc::new(|| Some("s1".into()));
		links::link_for_agent(&self.db, url, &session, 100).expect("link for an agent")
	}

	fn urls(&self) -> Vec<String> {
		let sql = "SELECT url FROM session_pull_requests WHERE dismissed_at IS NULL ORDER BY url";
		let urls = self.db.with(|conn| {
			let mut rows = conn.prepare(sql)?;
			let urls = rows.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
			Ok(urls)
		});
		urls.expect("urls")
	}
}

fn pr(number: u32) -> String {
	format!("https://github.com/octo/billing/pull/{number}")
}

fn mr(number: u32) -> String {
	format!("https://gitlab.com/team/sub/svc/-/merge_requests/{number}")
}

fn on_github(number: u32, state: &str) -> Value {
	let checks = json!([
		{ "name": "lint", "status": "COMPLETED", "conclusion": "SUCCESS", "detailsUrl": "https://ci/1",
		  "startedAt": "2026-12-24T11:23:01Z", "completedAt": "2026-12-24T11:23:59Z" },
		{ "context": "deploy", "state": "PENDING", "targetUrl": "https://ci/2" },
	]);
	let commit = json!({ "statusCheckRollup": { "contexts": { "nodes": checks } } });
	json!({ "pullRequest": {
		"number": number, "title": format!("Title of {number}"), "url": pr(number), "state": state,
		"isDraft": false, "headRefName": "feat/x", "baseRefName": "main", "additions": 12,
		"deletions": 3, "updatedAt": "2026-12-24T11:25:33Z", "reviewDecision": "APPROVED",
		"commits": { "nodes": [{ "commit": commit }] },
	} })
}

fn on_gitlab(number: u32) -> Value {
	let job = json!({ "name": "unit", "status": "FAILED", "webPath": "/team/sub/svc/-/jobs/1",
		"startedAt": null, "finishedAt": null, "allowFailure": false });
	json!({ "mergeRequest": {
		"iid": number.to_string(), "title": format!("Title of {number}"), "webUrl": mr(number),
		"state": "opened", "draft": false, "sourceBranch": "feat/x", "targetBranch": "main",
		"updatedAt": "2026-12-24T11:25:33Z", "detailedMergeStatus": "NOT_APPROVED",
		"diffStatsSummary": { "additions": 1, "deletions": 2 },
		"headPipeline": { "jobs": { "nodes": [job] } },
	} })
}

fn answer(data: &Value) -> String {
	json!({ "data": data }).to_string()
}

#[test]
fn each_host_is_asked_once_about_all_of_its_own() {
	let w = World::new();
	for (url, at) in [(pr(42), 1), (mr(7), 2), (pr(9), 3)] {
		w.link(&url, at);
	}
	// The latest link first, so 9 is asked about before 42.
	let there = json!({ "p0": on_github(9, "MERGED"), "p1": on_github(42, "OPEN") });
	w.answers("gh", 0, &answer(&there), "");
	let there = json!({ "currentUser": { "username": "ada" }, "p0": on_gitlab(7) });
	w.answers("glab", 0, &answer(&there), "");

	let linked = w.linked();
	let numbers: Vec<u64> = linked.iter().map(|l| l.number).collect();
	assert_eq!(numbers, [9, 7, 42]);
	assert!(linked.iter().all(|l| l.state == State::Ready && l.message.is_none()));

	let open = &linked[2];
	assert_eq!((open.repository.as_str(), open.forge), ("octo/billing", Forge::GitHub));
	assert_eq!((open.source, open.linked_at), (PullRequestSource::Transcript, 1));
	let described = open.pull_request.as_ref().expect("described");
	assert_eq!(described.title, "Title of 42");
	assert_eq!(described.state, PullRequestState::Open);
	assert_eq!(described.rollup, CheckRollup::Pending, "a check run and a commit status");
	assert_eq!(described.checks.len(), 2);

	let described = linked[1].pull_request.as_ref().expect("described");
	assert_eq!((linked[1].repository.as_str(), linked[1].forge), ("team/sub/svc", Forge::GitLab));
	assert_eq!(described.merge_status, Some(MergeStatus::NeedsApproval));
	assert_eq!(
		described.checks[0].url.as_deref(),
		Some("https://gitlab.com/team/sub/svc/-/jobs/1")
	);

	let asked = w.asked("gh");
	assert_eq!(asked.len(), 1);
	assert!(asked[0].starts_with("api graphql --hostname github.com -f query="), "{}", asked[0]);
	assert!(asked[0].contains(r#"p1: repository(owner: "octo", name: "billing")"#), "{}", asked[0]);
	assert_eq!(w.asked("glab").len(), 1);
}

#[test]
fn a_query_stays_under_what_gitlab_accepts() {
	let w = World::new();
	for number in 1..=7 {
		w.link(&mr(number), i64::from(number));
	}
	w.answers("glab", 0, &answer(&json!({ "currentUser": { "username": "ada" } })), "");
	assert_eq!(w.linked().len(), 7);
	let counts: Vec<usize> =
		w.asked("glab").iter().map(|query| query.matches("mergeRequest(").count()).collect();
	assert_eq!(counts, [5, 2]);

	// A host that is not there is waited for once, not once a query.
	w.answers("glab", 1, "", "dial tcp: lookup gitlab.com: no such host");
	let linked = w.linked();
	assert!(linked.iter().all(|l| l.state == State::Unreachable), "{linked:?}");
	assert_eq!(w.asked("glab").len(), 3);
}

#[test]
fn one_that_cannot_be_read_says_why_beside_the_ones_that_can() {
	let w = World::new();
	w.link(&pr(9), 2);
	w.link(&pr(42), 1);
	let why = |w: &World| -> Vec<(State, String)> {
		w.linked().into_iter().map(|l| (l.state, l.message.unwrap_or_default())).collect()
	};
	// `gh` exits 1 with the data and the error.
	let not_found = json!({
		"data": { "p0": on_github(9, "OPEN"), "p1": { "pullRequest": null } },
		"errors": [{ "type": "NOT_FOUND", "path": ["p1", "pullRequest"], "message": "Could not" }],
	});
	w.answers("gh", 1, &not_found.to_string(), "gh: Could not resolve to a PullRequest");
	let answers = why(&w);
	assert_eq!(answers[0], (State::Ready, String::new()));
	assert_eq!(answers[1].0, State::Missing);
	assert!(answers[1].1.contains("octo/billing#42"), "{}", answers[1].1);

	// An organization that wants its single sign-on is not one that is missing.
	let withheld = json!({
		"data": { "p0": on_github(9, "OPEN"), "p1": null },
		"errors": [{ "type": "FORBIDDEN", "path": ["p1"], "message": "Resource protected by SAML" }],
	});
	w.answers("gh", 1, &withheld.to_string(), "");
	assert_eq!(why(&w)[1].0, State::Failed);
	assert!(why(&w)[1].1.contains("SAML"));
	// And each has its own reason.
	let both = json!({
		"data": { "p0": { "pullRequest": null }, "p1": null },
		"errors": [
			{ "type": "FORBIDDEN", "path": ["p1"], "message": "Resource protected by SAML" },
			{ "type": "NOT_FOUND", "path": ["p0", "pullRequest"], "message": "Could not" },
		],
	});
	w.answers("gh", 1, &both.to_string(), "");
	let states: Vec<State> = why(&w).into_iter().map(|(state, _)| state).collect();
	assert_eq!(states, [State::Missing, State::Failed]);

	for (code, stderr, state) in [
		(4, "To get started with GitHub CLI, please run:  gh auth login", State::SignedOut),
		(1, "error connecting to api.github.com", State::Unreachable),
		(1, "something else", State::Failed),
	] {
		w.answers("gh", code, "", stderr);
		assert!(why(&w).iter().all(|(s, m)| *s == state && !m.is_empty()), "{stderr}");
	}
}

#[test]
fn gitlab_hides_what_a_signed_out_login_cannot_see() {
	let w = World::new();
	w.link(&mr(7), 1);
	w.answers("glab", 0, &answer(&json!({ "currentUser": null, "p0": null })), "");
	assert_eq!(w.linked()[0].state, State::SignedOut);
	let there = json!({ "currentUser": { "username": "ada" }, "p0": { "mergeRequest": null } });
	w.answers("glab", 0, &answer(&there), "");
	let linked = w.linked();
	assert_eq!(linked[0].state, State::Missing);
	assert!(linked[0].message.as_deref().is_some_and(|m| m.contains("team/sub/svc!7")));
}

/// The hosts the CLIs know are kept for the whole process, so this is one test.
#[test]
fn a_host_that_its_cli_does_not_know_is_never_asked() {
	let w = World::new();
	let known = r#"{"hosts":{"github.corp":[{"state":"success","active":true,"host":"github.corp","login":"ada"}]}}"#;
	std::fs::write(w.tmp.path().join("gh/auth.json"), known).expect("write");
	let known = r#"{"hosts":[{"host":"gitlab.corp:8443","state":"success","user":"ada"}]}"#;
	std::fs::write(w.tmp.path().join("glab/auth.json"), known).expect("write");
	w.answers("gh", 0, &answer(&json!({ "p0": on_github(42, "OPEN") })), "");
	let there = json!({ "currentUser": { "username": "ada" }, "p0": on_gitlab(7) });
	w.answers("glab", 0, &answer(&there), "");

	let evil = "https://github.evil.example/octo/billing/pull/42";
	w.link(evil, 4);
	w.link("https://gitlab.evil.example/octo/billing/-/merge_requests/7", 3);
	let linked = w.linked();
	assert!(linked.iter().all(|l| l.state == State::SignedOut), "{linked:?}");
	let message = linked[0].message.as_deref().unwrap_or_default();
	assert!(message.contains("gh auth login --hostname github.evil.example"), "{message}");
	assert!(w.by_hand(evil).is_some(), "nor by hand");
	assert!(w.asked("gh").is_empty() && w.asked("glab").is_empty());

	w.link("https://github.corp/octo/billing/pull/42", 2);
	w.link("https://gitlab.corp/team/svc/-/merge_requests/7", 1);
	assert!(w.linked()[2..].iter().all(|l| l.state == State::Ready));
	assert!(w.asked("gh")[0].contains("--hostname github.corp "));
	// With the port its login has, which a URL need not spell.
	assert!(w.asked("glab")[0].contains("--hostname gitlab.corp:8443 "));

	// The refusal says how to sign in, and the next try sees that it was done.
	let new = "https://github.new.example/octo/billing/pull/42";
	assert!(w.by_hand(new).is_some_and(|why| why.contains("gh auth login")));
	let known = r#"{"hosts":{"github.new.example":[{"state":"success","active":true,"host":"github.new.example","login":"ada"}]}}"#;
	std::fs::write(w.tmp.path().join("gh/auth.json"), known).expect("write");
	assert_eq!(w.by_hand(new), None);
}

#[test]
fn a_url_is_linked_by_hand_once_its_forge_confirms_it() {
	let w = World::new();
	assert!(w.by_hand("octo/billing#42").is_some_and(|why| why.contains("not the URL")));
	assert!(w.by_hand("https://github.com/octo/billing/issues/42").is_some());
	assert!(w.asked("gh").is_empty());

	w.answers("gh", 0, &answer(&json!({ "p0": { "pullRequest": null } })), "");
	assert!(w.by_hand(&pr(42)).is_some_and(|why| why.contains("octo/billing#42")));
	w.answers("gh", 1, "", "error connecting to api.github.com");
	assert!(w.by_hand(&pr(42)).is_some_and(|why| why.contains("did not answer")));
	assert!(w.urls().is_empty(), "nothing it could not confirm");

	// Under the name the repository has now.
	w.answers("gh", 0, &answer(&json!({ "p0": on_github(42, "OPEN") })), "");
	assert_eq!(w.by_hand("github.com/octo/bills/pull/42/files"), None);
	assert_eq!(w.urls(), [pr(42)]);
	assert_eq!(w.linked()[0].source, PullRequestSource::Hand);
}

#[test]
fn an_agent_links_its_own_session_and_cannot_undo_an_unlink() {
	let w = World::new();
	w.answers("gh", 0, &answer(&json!({ "p0": on_github(42, "OPEN") })), "");
	let name = || "octo/billing#42".to_owned();
	assert_eq!(w.by_agent(&pr(42)), AgentLink::Linked(name()));
	assert_eq!(w.by_agent(&pr(42)), AgentLink::Already(name()));
	w.db.with(|conn| links::unlink(conn, "s1", &pr(42), 1)).expect("unlink");
	assert_eq!(w.by_agent(&pr(42)), AgentLink::Dismissed(name()));
	assert!(w.urls().is_empty());
	assert_eq!(w.by_hand(&pr(42)), None);
	assert_eq!(w.urls(), [pr(42)]);

	// Nor by the old name of a repository, which its transcript linked it by.
	let old = "https://github.com/octo/bills/pull/42";
	w.db.with(|conn| Ok(conn.execute("DELETE FROM session_pull_requests", [])?)).expect("forget");
	w.link(old, 1);
	w.db.with(|conn| links::unlink(conn, "s1", old, 2)).expect("unlink");
	assert_eq!(w.by_agent(old), AgentLink::Dismissed(name()));
	assert!(w.urls().is_empty());

	assert!(matches!(w.by_agent("#42"), AgentLink::Refused(why) if why.contains("not the URL")));
	let ended: SessionNow = Arc::new(|| None);
	let late = links::link_for_agent(&w.db, &pr(42), &ended, 1).expect("link");
	assert!(matches!(late, AgentLink::Refused(why) if why.contains("ended")));
}

/// A new session can take its agent's id while its forge is asked (ADR-0062).
#[test]
fn a_link_by_hand_goes_to_the_id_the_session_has_by_then() {
	let w = World::new();
	w.answers("gh", 0, &answer(&json!({ "p0": on_github(42, "OPEN") })), "");
	let asked = w.tmp.path().join("gh/asked");
	let now = || if asked.exists() { "own" } else { "provisional" }.to_owned();
	assert_eq!(links::link_by_hand(&w.db, now, &pr(42), 1).expect("link"), None);
	assert_eq!(links::linked(&w.db, "own").expect("linked").len(), 1);
}
