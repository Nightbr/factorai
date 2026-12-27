//! The stacks that pull requests are in (F33, ADR-0118): beside the ones on a branch,
//! on the ones linked to a session, and on a host too old to know them. Against a `gh`
//! that answers from a script.

// The fake CLI is an executable POSIX shell script.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt as _;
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

/// Prints `list` for `pr list`. For `api`, `stacked` when stacks are asked for and
/// `plain` when they are not, and it writes down what it was asked.
fn fake_gh(dir: &Path) -> PathBuf {
	let bin = dir.join("gh");
	let script = format!(
		"#!/bin/sh\ncd '{}'\ncase \"$1\" in\n\
		 auth) cat auth.json ;;\n\
		 pr) cat list ;;\n\
		 api) printf '%s\\n' \"$*\" >> asked\n\
		 case \"$*\" in\n\
		 *'stack {{'*) cat stacked; grep -q '\"data\"' stacked ;;\n\
		 *) cat plain ;;\n\
		 esac ;;\nesac\n",
		dir.display()
	);
	std::fs::write(&bin, script).expect("script");
	std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).expect("chmod");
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

fn numbers(stack: &PullRequestStack) -> Vec<u64> {
	stack.pull_requests.iter().map(|pr| pr.number).collect()
}

fn refusal() -> Value {
	let message = "Field 'stack' doesn't exist on type 'PullRequest'";
	json!({ "errors": [{ "path": ["query", "p0", "pullRequest", "stack"], "message": message,
		"extensions": { "code": "undefinedField" } }] })
}

/// A session with one link, to `number`.
fn linked_to(dir: &Path, gh: &Path, host: &str, number: u64) -> Db {
	let db = Db::open(&dir.join("data")).expect("db");
	let gh = gh.to_string_lossy();
	db.with(|conn| settings::set(conn, SettingKey::GhBinaryPath, Some(gh.as_ref()))).expect("set");
	let url = format!("https://{host}/octo/billing/pull/{number}");
	let reference = links::Reference::parse(&url).expect("a pull request");
	let source = PullRequestSource::Transcript;
	db.with(|conn| links::link(conn, "s1", &reference, source, 1)).expect("link");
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
fn a_linked_one_brings_the_whole_stack_in_one_question() {
	let tmp = TempDir::new().expect("tempdir");
	let gh = fake_gh(tmp.path());
	let db = linked_to(tmp.path(), &gh, "github.com", 48);
	let mut it = pull_request("github.com", 48);
	it["stack"] = stack("github.com", &[38, 48, 56]);
	write(tmp.path(), "stacked", &json!({ "data": { "p0": { "pullRequest": it } } }));

	let linked = links::linked(&db, "s1").expect("linked");
	assert_eq!(linked.len(), 1, "the others are not linked");
	assert_eq!(linked[0].pull_request.as_ref().map(|pr| pr.number), Some(48));
	let stack = linked[0].stack.as_ref().expect("a stack");
	assert_eq!((stack.base_ref.as_str(), numbers(stack)), ("main", vec![56, 48, 38]));
	assert!(stack.pull_requests.iter().all(|pr| pr.rollup == CheckRollup::Failure));
	assert_eq!(asked(tmp.path()).len(), 1);
}

#[test]
fn the_ones_on_a_branch_are_asked_about_after_the_list() {
	let tmp = TempDir::new().expect("tempdir");
	let gh = fake_gh(tmp.path());
	let root = checkout(tmp.path(), "feat/48");
	let root = root.to_str().expect("utf-8");
	write(tmp.path(), "list", &json!([]));
	write(tmp.path(), "stacked", &json!({ "data": {} }));
	assert!(forge::pull_requests(root, Some(&gh), None).stacks.is_empty());
	assert!(asked(tmp.path()).is_empty(), "a branch with none costs nothing more");

	write(tmp.path(), "list", &json!([pull_request("github.com", 48)]));
	let there = json!({ "p0": { "pullRequest": { "stack": stack("github.com", &[38, 48]) } } });
	write(tmp.path(), "stacked", &json!({ "data": there }));
	let out = forge::pull_requests(root, Some(&gh), None);
	assert_eq!(out.pull_requests.len(), 1);
	assert_eq!(out.stacks.iter().map(numbers).collect::<Vec<_>>(), [[48, 38]]);

	// The list came, so the branch has its pull request all the same.
	write(tmp.path(), "stacked", &json!({ "errors": [{ "message": "Something went wrong" }] }));
	let out = forge::pull_requests(root, Some(&gh), None);
	assert_eq!((out.status, out.pull_requests.len()), (PullRequestsStatus::Ready, 1));
	assert!(out.stacks.is_empty());
	write(tmp.path(), "stacked", &json!({ "data": there }));
	assert_eq!(forge::pull_requests(root, Some(&gh), None).stacks.len(), 1, "and asked again");
}

#[test]
fn a_host_that_does_not_know_stacks_is_asked_for_them_once() {
	let tmp = TempDir::new().expect("tempdir");
	let gh = fake_gh(tmp.path());
	let login = json!({ "state": "success", "active": true, "host": "github.old", "login": "ada" });
	write(tmp.path(), "auth.json", &json!({ "hosts": { "github.old": [login] } }));
	let db = linked_to(tmp.path(), &gh, "github.old", 48);
	write(tmp.path(), "stacked", &refusal());
	let it = pull_request("github.old", 48);
	write(tmp.path(), "plain", &json!({ "data": { "p0": { "pullRequest": it } } }));

	for questions in [2, 3] {
		let linked = links::linked(&db, "s1").expect("linked");
		assert_eq!(linked[0].state, PullRequestLinkState::Ready, "{:?}", linked[0].message);
		assert!(linked[0].stack.is_none());
		assert_eq!(asked(tmp.path()).len(), questions);
	}
}
