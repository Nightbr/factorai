//! The stacks that pull requests are in (F33, ADR-0118): beside the ones on a branch,
//! on the ones linked to a session, and on a host too old to know them. Against a `gh`
//! that answers from a script.

// The fake CLI is an executable POSIX shell script.
#![cfg(unix)]

#[path = "../src/test_support.rs"]
mod test_support;

use std::path::{Path, PathBuf};

use factorai_lib::db::Db;
use factorai_lib::models::{
	CheckRollup, PullRequestLinkState, PullRequestSource, PullRequestStack, PullRequestsStatus,
	SettingKey,
};
use factorai_lib::services::{forge, pull_request_links as links, settings};
use git2::{Repository, Signature};
use serde_json::{json, Value};
use tempfile::TempDir;

/// Prints `list` for `pr list`. For `api`, `whole` when stacks are asked for with what
/// is in them, `which` when only their ids are, and `plain` when neither is, and it
/// writes down what it was asked.
fn fake_gh(dir: &Path) -> PathBuf {
	let bin = dir.join("gh");
	let script = format!(
		"#!/bin/sh\ncd '{}'\ncase \"$1\" in\n\
		 auth) cat auth.json ;;\n\
		 pr) cat list ;;\n\
		 api) printf '%s\\n' \"$*\" >> asked\n\
		 case \"$*\" in\n\
		 *'entries('*) cat whole; grep -q '\"data\"' whole ;;\n\
		 *'stack {{'*) cat which; grep -q '\"data\"' which ;;\n\
		 *) cat plain ;;\n\
		 esac ;;\nesac\n",
		dir.display()
	);
	test_support::write_script(&bin, &script);
	bin
}

fn write(dir: &Path, name: &str, answer: &Value) {
	std::fs::write(dir.join(name), answer.to_string()).expect("write");
}

fn asked(dir: &Path) -> Vec<String> {
	let asked = std::fs::read_to_string(dir.join("asked")).unwrap_or_default();
	asked.lines().map(str::to_owned).collect()
}

fn pull_request(host: &str, number: u64) -> Value {
	let check = json!({ "name": "lint", "status": "COMPLETED", "conclusion": "FAILURE" });
	let commit = json!({ "statusCheckRollup": { "contexts": { "nodes": [check] } } });
	json!({
		"number": number, "title": format!("Title of {number}"), "state": "OPEN",
		"url": format!("https://{host}/octo/billing/pull/{number}"),
		"headRefName": format!("feat/{number}"), "updatedAt": "2026-12-27T09:00:00Z",
		"commits": { "nodes": [{ "commit": commit }] },
	})
}

/// `numbers` from the bottom up, as GitHub counts.
fn stack(host: &str, numbers: &[u64]) -> Value {
	let entries: Vec<Value> = numbers
		.iter()
		.zip(1..)
		.map(|(number, at)| json!({ "position": at, "pullRequest": pull_request(host, *number) }))
		.collect();
	json!({ "baseRefName": "main", "entries": { "nodes": entries } })
}

/// `numbers` as `p0`, `p1` and so on, each in the stack with the id beside it.
fn which(host: &str, numbers: &[(u64, Option<&str>)]) -> Value {
	let all = numbers.iter().enumerate().map(|(at, (number, id))| {
		let mut it = pull_request(host, *number);
		it["stack"] = id.map_or(Value::Null, |id| json!({ "id": id }));
		(format!("p{at}"), json!({ "pullRequest": it }))
	});
	json!({ "data": all.collect::<serde_json::Map<_, _>>() })
}

/// The same for whole stacks.
fn whole(stacks: &[Value]) -> Value {
	let all = stacks
		.iter()
		.enumerate()
		.map(|(at, stack)| (format!("p{at}"), json!({ "pullRequest": { "stack": stack } })));
	json!({ "data": all.collect::<serde_json::Map<_, _>>() })
}

fn numbers(stack: &PullRequestStack) -> Vec<u64> {
	stack.pull_requests.iter().map(|pr| pr.number).collect()
}

fn refusal() -> Value {
	let message = "Field 'stack' doesn't exist on type 'PullRequest'";
	json!({ "errors": [{ "path": ["query", "p0", "pullRequest", "stack"], "message": message,
		"extensions": { "code": "undefinedField" } }] })
}

/// A session with a link to each of `numbers`, the first one the latest.
fn linked_to(dir: &Path, gh: &Path, host: &str, numbers: &[u64]) -> Db {
	let db = Db::open(&dir.join("data")).expect("db");
	let gh = gh.to_string_lossy();
	db.with(|conn| settings::set(conn, SettingKey::GhBinaryPath, Some(gh.as_ref()))).expect("set");
	for (number, at) in numbers.iter().rev().zip(1..) {
		let url = format!("https://{host}/octo/billing/pull/{number}");
		let reference = links::Reference::parse(&url).expect("a pull request");
		let source = PullRequestSource::Transcript;
		db.with(|conn| links::link(conn, "s1", &reference, source, at)).expect("link");
	}
	db
}

fn checkout(dir: &Path, branch: &str) -> PathBuf {
	let root = dir.join("repo");
	let repo = Repository::init(&root).expect("init");
	let sig = Signature::now("t", "t@example.com").expect("signature");
	let tree = repo.treebuilder(None).expect("tree").write().expect("tree");
	let tree = repo.find_tree(tree).expect("tree");
	repo.commit(Some(&format!("refs/heads/{branch}")), &sig, &sig, "init", &tree, &[])
		.expect("commit");
	repo.set_head(&format!("refs/heads/{branch}")).expect("head");
	repo.remote("origin", "git@github.com:octo/billing.git").expect("remote");
	root
}

#[test]
fn a_linked_one_brings_the_whole_stack() {
	let tmp = TempDir::new().expect("tempdir");
	let gh = fake_gh(tmp.path());
	let db = linked_to(tmp.path(), &gh, "github.com", &[48]);
	write(tmp.path(), "which", &which("github.com", &[(48, Some("S1"))]));
	write(tmp.path(), "whole", &whole(&[stack("github.com", &[38, 48, 56])]));

	let linked = links::linked(&db, "s1").expect("linked");
	assert_eq!(linked.len(), 1, "the others are not linked");
	assert_eq!(linked[0].pull_request.as_ref().map(|pr| pr.number), Some(48));
	let stack = linked[0].stack.as_ref().expect("a stack");
	assert_eq!((stack.base_ref.as_str(), numbers(stack)), ("main", vec![56, 48, 38]));
	assert!(stack.pull_requests.iter().all(|pr| pr.rollup == CheckRollup::Failure));
	assert_eq!(asked(tmp.path()).len(), 2);
}

#[test]
fn a_long_stack_is_whole_and_asked_for_once() {
	let tmp = TempDir::new().expect("tempdir");
	let gh = fake_gh(tmp.path());
	let db = linked_to(tmp.path(), &gh, "github.com", &[25, 3, 70, 90]);
	let ids = [(25, Some("S1")), (3, Some("S1")), (70, Some("S2")), (90, None)];
	write(tmp.path(), "which", &which("github.com", &ids));
	let long: Vec<u64> = (1..=25).collect();
	let stacks = [stack("github.com", &long), stack("github.com", &[70, 71])];
	write(tmp.path(), "whole", &whole(&stacks));

	let linked = links::linked(&db, "s1").expect("linked");
	let brought: Vec<_> = linked.iter().map(|l| l.stack.as_ref().map(numbers)).collect();
	let long: Vec<u64> = long.into_iter().rev().collect();
	assert_eq!(brought, [Some(long.clone()), Some(long), Some(vec![71, 70]), None]);

	let asked = asked(tmp.path());
	assert_eq!(asked.len(), 2);
	assert!(asked[1].contains("entries(first: 100)"), "{}", asked[1]);
	let about = |number: u64| asked[1].contains(&format!("pullRequest(number: {number})"));
	assert_eq!([25, 3, 70, 90].map(about), [true, false, true, false], "one of each stack");
}

#[test]
fn linked_ones_show_without_a_stack_that_did_not_come() {
	let tmp = TempDir::new().expect("tempdir");
	let gh = fake_gh(tmp.path());
	let db = linked_to(tmp.path(), &gh, "github.com", &[48]);
	write(tmp.path(), "which", &which("github.com", &[(48, Some("S1"))]));
	write(tmp.path(), "whole", &json!({ "errors": [{ "message": "Something went wrong" }] }));

	let linked = links::linked(&db, "s1").expect("linked");
	assert_eq!(linked[0].state, PullRequestLinkState::Ready);
	assert!(linked[0].stack.is_none());
}

#[test]
fn the_ones_on_a_branch_are_asked_about_after_the_list() {
	let tmp = TempDir::new().expect("tempdir");
	let gh = fake_gh(tmp.path());
	let root = checkout(tmp.path(), "feat/48");
	let root = root.to_str().expect("utf-8");
	write(tmp.path(), "list", &json!([]));
	assert!(forge::pull_requests(root, Some(&gh), None).stacks.is_empty());
	assert!(asked(tmp.path()).is_empty(), "a branch with none costs nothing more");

	write(tmp.path(), "list", &json!([pull_request("github.com", 48)]));
	let there = which("github.com", &[(48, Some("S1"))]);
	write(tmp.path(), "which", &there);
	write(tmp.path(), "whole", &whole(&[stack("github.com", &[38, 48])]));
	let out = forge::pull_requests(root, Some(&gh), None);
	assert_eq!(out.pull_requests.len(), 1);
	assert_eq!(out.stacks.iter().map(numbers).collect::<Vec<_>>(), [[48, 38]]);
	assert!(!asked(tmp.path())[0].contains("fragment"), "GraphQL refuses an unused one");

	// The list came, so the branch has its pull request all the same.
	write(tmp.path(), "which", &json!({ "errors": [{ "message": "Something went wrong" }] }));
	let out = forge::pull_requests(root, Some(&gh), None);
	assert_eq!((out.status, out.pull_requests.len()), (PullRequestsStatus::Ready, 1));
	assert!(out.stacks.is_empty());
	write(tmp.path(), "which", &there);
	assert_eq!(forge::pull_requests(root, Some(&gh), None).stacks.len(), 1, "and asked again");
}

#[test]
fn a_host_that_does_not_know_stacks_is_asked_for_them_once() {
	let tmp = TempDir::new().expect("tempdir");
	let gh = fake_gh(tmp.path());
	let login = json!({ "state": "success", "active": true, "host": "github.old", "login": "ada" });
	write(tmp.path(), "auth.json", &json!({ "hosts": { "github.old": [login] } }));
	let db = linked_to(tmp.path(), &gh, "github.old", &[48]);
	write(tmp.path(), "which", &refusal());
	let it = pull_request("github.old", 48);
	write(tmp.path(), "plain", &json!({ "data": { "p0": { "pullRequest": it } } }));

	for questions in [2, 3] {
		let linked = links::linked(&db, "s1").expect("linked");
		assert_eq!(linked[0].state, PullRequestLinkState::Ready, "{:?}", linked[0].message);
		assert!(linked[0].stack.is_none());
		assert_eq!(asked(tmp.path()).len(), questions);
	}
}
