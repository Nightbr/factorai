//! Linking issues to sessions and keeping them current (F34), against the stub.

mod linear_stub;

use std::sync::Arc;

use factorai_lib::db::Db;
use factorai_lib::models::{
	Issue, IssueScope, IssueSource, IssueStateKind, LinearState, LinkedIssue, SettingKey,
	TrackerChoice,
};
use factorai_lib::services::linear::{self, AgentLink, Client};
use factorai_lib::services::secrets::SecretError;
use factorai_lib::services::{issue_keys, issues, profiles, settings};
use linear_stub::{acme, offline, refused, stub, stub_by, workspace, world, World};
use parking_lot::Mutex;
use serde_json::{json, Value};

fn node(key: &str, state: &str) -> Value {
	json!({
		"id": format!("id-{key}"), "identifier": key, "title": format!("Title of {key}"),
		"url": format!("https://linear.app/acme/issue/{key}/title"),
		"description": "Off by **a cent**.", "priority": 2, "priorityLabel": "High",
		"state": { "name": "In Progress", "type": state },
		"assignee": { "displayName": "ada", "isMe": true },
	})
}

fn data(value: Value) -> (u16, String) {
	(200, json!({ "data": value }).to_string())
}

fn nodes(of: &[Value]) -> (u16, String) {
	data(json!({ "issues": { "nodes": of } }))
}

fn not_found() -> (u16, String) {
	let body = r#"{"errors":[{"message":"Entity not found: Issue","extensions":{"code":"INPUT_ERROR"}}],"data":null}"#;
	(200, body.to_owned())
}

fn issue(key: &str, fetched_at: i64) -> Issue {
	Issue {
		workspace_id: "w-acme".into(),
		id: format!("id-{key}"),
		key: key.into(),
		title: "As it was".into(),
		url: format!("https://linear.app/acme/issue/{key}"),
		state_name: "Todo".into(),
		state_kind: IssueStateKind::Unstarted,
		priority: None,
		assignee: None,
		assigned_to_me: false,
		excerpt: String::new(),
		fetched_at,
		missing: false,
	}
}

fn session(id: &str) -> IssueScope {
	IssueScope::Session(id.into())
}

fn linked(db: &Db, scope: &IssueScope) -> Vec<LinkedIssue> {
	db.read(|conn| issues::linked(conn, scope)).expect("linked")
}

fn keys(db: &Db, scope: &IssueScope) -> Vec<String> {
	linked(db, scope).into_iter().map(|l| l.issue.key).collect()
}

fn link(db: &Db, id: &str, key: &str, source: IssueSource, now: i64) -> bool {
	db.with_mut(|conn| issues::link(conn, id, &issue(key, now), source, now)).expect("link")
}

fn unlink(db: &Db, id: &str, key: &str) {
	db.with(|conn| issues::unlink(conn, id, "w-acme", &format!("id-{key}"), 50)).expect("unlink")
}

async fn refresh(
	w: &World,
	client: &Client,
	scope: IssueScope,
	by_hand: bool,
) -> (LinearState, Option<String>) {
	let answer =
		linear::refresh(w.db.clone(), w.secrets.clone(), client, scope, by_hand, 100).await;
	let answer = answer.expect("refresh");
	(answer.state, answer.message)
}

async fn search(w: &World, client: &Client, text: &str) -> factorai_lib::models::IssueAnswer {
	linear::search(w.db.clone(), w.secrets.clone(), client, text, 100).await.expect("search")
}

/// A project with one session, the least that `sessions` needs.
fn index_session(db: &Db, project: &str, id: &str, title: &str) {
	let store = std::path::Path::new("/nonexistent-store");
	let profile = profiles::ensure_default(db, store).expect("default profile");
	db.with(|conn| {
		conn.execute(
			"INSERT OR IGNORE INTO projects(id, real_path, display_name, opened_at)
			 VALUES (?1, '/code/' || ?1, ?1, 0)",
			[project],
		)?;
		conn.execute(
			"INSERT INTO discovered_projects(profile_id, key, real_path, project_id)
			 VALUES (?1, ?2, '/code/' || ?3, ?3)",
			[&profile.id, id, project],
		)?;
		conn.execute(
			"INSERT INTO sessions(id, discovered_id, title, created_at, updated_at, turn_count,
			                      file_mtime, file_size)
			 VALUES (?1, (SELECT id FROM discovered_projects WHERE key = ?1), ?2, 0, 0, 0, 0, 0)",
			[id, title],
		)?;
		Ok(())
	})
	.expect("index a session");
}

#[tokio::test]
async fn an_unlink_by_hand_holds_until_a_hand_links_it_again() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;

	assert!(link(&w.db, "s1", "BIL-1", IssueSource::Branch, 10));
	assert!(!link(&w.db, "s1", "BIL-1", IssueSource::Prompt, 11));
	assert_eq!(linked(&w.db, &session("s1"))[0].links[0].source, IssueSource::Branch);

	unlink(&w.db, "s1", "BIL-1");
	for source in [IssueSource::Branch, IssueSource::Prompt, IssueSource::Agent] {
		assert!(!link(&w.db, "s1", "BIL-1", source, 60));
	}
	assert!(keys(&w.db, &session("s1")).is_empty());
	// It was this session's link, not the issue's.
	link(&w.db, "s2", "BIL-1", IssueSource::Branch, 61);
	assert_eq!(keys(&w.db, &session("s2")), ["BIL-1"]);

	assert!(link(&w.db, "s1", "BIL-1", IssueSource::Hand, 70));
	let back = linked(&w.db, &session("s1"));
	assert_eq!((back[0].links[0].source, back[0].links[0].linked_at), (IssueSource::Hand, 70));
}

#[tokio::test]
async fn a_refresh_keeps_what_linear_says_and_marks_what_it_no_longer_has() {
	let (_tmp, w) = world();
	let (client, requests) = stub(vec![acme("Acme"), nodes(&[node("BIL-1", "started")])]);
	w.connect(&client, "k").await;
	link(&w.db, "s1", "BIL-1", IssueSource::Hand, 10);
	link(&w.db, "s1", "BIL-2", IssueSource::Hand, 11);

	assert_eq!(refresh(&w, &client, session("s1"), false).await, (LinearState::Connected, None));
	let _connect = requests.recv().expect("connect");
	let asked = requests.recv().expect("refresh").1;
	assert!(asked.contains("id-BIL-1") && asked.contains("id-BIL-2"), "one request for both");

	let now = linked(&w.db, &session("s1"));
	assert_eq!(now.iter().map(|l| &l.issue.key).collect::<Vec<_>>(), ["BIL-2", "BIL-1"]);
	assert!(now[0].issue.missing);
	assert_eq!(now[0].issue.title, "As it was", "the last it said");
	let fresh = &now[1].issue;
	assert_eq!(fresh.title, "Title of BIL-1");
	assert_eq!(fresh.state_kind, IssueStateKind::Started);
	assert_eq!(fresh.priority.as_deref(), Some("High"));
	assert_eq!(fresh.excerpt, "Off by a cent.");
	assert!(fresh.assigned_to_me && !fresh.missing);
	assert_eq!(fresh.fetched_at, 100);
}

#[tokio::test]
async fn offline_the_last_answer_stays() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	link(&w.db, "s1", "BIL-1", IssueSource::Hand, 10);

	let (state, message) = refresh(&w, &offline(), session("s1"), false).await;
	assert_eq!(state, LinearState::Unreachable);
	assert!(message.is_some());
	let kept = linked(&w.db, &session("s1"));
	assert_eq!((kept[0].issue.fetched_at, kept[0].issue.missing), (10, false));
}

/// A minute's poll must not put an unlock prompt on screen each minute.
#[tokio::test]
async fn a_poll_does_not_ask_a_keychain_that_refused_twice() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	link(&w.db, "s1", "BIL-1", IssueSource::Hand, 10);
	*w.keychain.fails.lock() = Some(SecretError::Refused("it is locked".into()));
	// A client that has not read the key yet, as after a launch.
	let (client, _requests) = stub(vec![nodes(&[node("BIL-1", "started")])]);
	let before = *w.keychain.calls.lock();

	for _ in 0..3 {
		let (state, _) = refresh(&w, &client, session("s1"), false).await;
		assert_eq!(state, LinearState::KeyUnavailable);
	}
	assert_eq!(*w.keychain.calls.lock() - before, 1);

	*w.keychain.fails.lock() = None;
	let (state, _) = refresh(&w, &client, session("s1"), true).await;
	assert_eq!(state, LinearState::Connected, "the refresh button asks again");
}

#[tokio::test]
async fn a_refused_key_is_read_afresh_the_next_time() {
	let (_tmp, w) = world();
	let (client, requests) =
		stub(vec![acme("Acme"), refused(), nodes(&[node("BIL-1", "started")])]);
	w.connect(&client, "old").await;
	link(&w.db, "s1", "BIL-1", IssueSource::Hand, 10);
	let (state, _) = refresh(&w, &client, session("s1"), false).await;
	assert_eq!(state, LinearState::KeyRejected);

	w.keychain.items.lock().insert("linear-w-acme".into(), "new".into());
	let (state, _) = refresh(&w, &client, session("s1"), false).await;
	assert_eq!(state, LinearState::Connected);
	assert_eq!(requests.iter().nth(2).expect("request").0.as_deref(), Some("new"));
}

#[tokio::test]
async fn nothing_linked_is_nothing_to_ask() {
	let (_tmp, w) = world();
	assert_eq!(refresh(&w, &offline(), session("s1"), false).await.0, LinearState::NotConnected);
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	assert_eq!(refresh(&w, &offline(), session("s1"), false).await.0, LinearState::Connected);
}

#[tokio::test]
async fn a_search_is_mine_then_one_issue_then_the_workspace() {
	let (_tmp, w) = world();
	let (client, requests) = stub(vec![
		acme("Acme"),
		data(json!({ "viewer": { "assignedIssues": { "nodes": [node("BIL-1", "started")] } } })),
		data(json!({ "issue": node("BIL-142", "completed") })),
		not_found(),
		data(json!({ "searchIssues": { "nodes": [node("BIL-9", "backlog")] } })),
		data(json!({ "searchIssues": { "nodes": [] } })),
		not_found(),
	]);
	w.connect(&client, "k").await;
	let found = |answer: factorai_lib::models::IssueAnswer| {
		assert_eq!((answer.state, answer.message), (LinearState::Connected, None));
		answer.issues.into_iter().map(|i| i.key).collect::<Vec<_>>()
	};

	assert_eq!(found(search(&w, &client, " ").await), ["BIL-1"]);
	assert_eq!(found(search(&w, &client, "bil-142").await), ["BIL-142"]);
	// Shaped like a key and not one, so a word to look for.
	assert_eq!(found(search(&w, &client, "UTF-8").await), ["BIL-9"]);
	assert!(found(search(&w, &client, "rounding").await).is_empty());
	let gone = "https://linear.app/acme/issue/BIL-7/gone";
	assert!(found(search(&w, &client, gone).await).is_empty());

	let bodies: Vec<String> = requests.iter().take(7).map(|(_, body)| body).collect();
	assert!(bodies[2].contains("BIL-142"));
	assert!(bodies[4].contains("searchIssues") && bodies[4].contains("UTF-8"));
	// Finding is not linking.
	assert!(keys(&w.db, &session("s1")).is_empty());
}

#[tokio::test]
async fn a_url_from_another_workspace_says_so_without_asking() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	let answer = search(&w, &client, "https://linear.app/beta/issue/BET-1").await;
	assert!(answer.issues.is_empty());
	assert_eq!(
		answer.message.as_deref(),
		Some("That issue is in linear.app/beta. You are connected to Acme.")
	);
}

#[tokio::test]
async fn a_project_lists_each_issue_once_with_its_sessions() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	index_session(&w.db, "p1", "s1", "Fix rounding");
	index_session(&w.db, "p1", "s2", "Review rounding");
	index_session(&w.db, "p2", "s3", "Elsewhere");
	link(&w.db, "s1", "BIL-1", IssueSource::Hand, 10);
	link(&w.db, "s2", "BIL-1", IssueSource::Branch, 20);
	link(&w.db, "s2", "BIL-2", IssueSource::Hand, 15);
	link(&w.db, "s3", "BIL-3", IssueSource::Hand, 30);

	let project = linked(&w.db, &IssueScope::Project("p1".into()));
	let shape: Vec<(&str, Vec<&str>)> = project
		.iter()
		.map(|l| (l.issue.key.as_str(), l.links.iter().map(|k| k.session_title.as_str()).collect()))
		.collect();
	assert_eq!(
		shape,
		[("BIL-1", vec!["Review rounding", "Fix rounding"]), ("BIL-2", vec!["Review rounding"])]
	);
}

#[tokio::test]
async fn a_workspaces_links_leave_with_it_and_come_back() {
	let (_tmp, w) = world();
	let (client, _requests) =
		stub(vec![acme("Acme"), workspace("w-beta", "Beta", "beta"), acme("Acme")]);
	w.connect(&client, "k").await;
	link(&w.db, "s1", "BIL-1", IssueSource::Hand, 10);
	w.connect(&client, "k").await;
	assert!(keys(&w.db, &session("s1")).is_empty());
	linear::disconnect(&w.db, &w.secrets).expect("disconnect");
	assert!(keys(&w.db, &session("s1")).is_empty());
	w.connect(&client, "k").await;
	assert_eq!(keys(&w.db, &session("s1")), ["BIL-1"]);
}

#[tokio::test]
async fn links_follow_a_session_to_its_agents_id_and_go_with_it() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	link(&w.db, "provisional", "BIL-1", IssueSource::Hand, 10);
	link(&w.db, "provisional", "BIL-2", IssueSource::Hand, 11);
	unlink(&w.db, "provisional", "BIL-2");
	link(&w.db, "other", "BIL-2", IssueSource::Hand, 12);

	w.db.with(|conn| issues::adopt(conn, "provisional", "adopted")).expect("adopt");
	assert!(keys(&w.db, &session("provisional")).is_empty());
	assert_eq!(keys(&w.db, &session("adopted")), ["BIL-1"]);
	assert!(!link(&w.db, "adopted", "BIL-2", IssueSource::Agent, 13), "still dismissed");

	w.db.with_mut(|conn| {
		let tx = conn.transaction()?;
		issues::forget_session(&tx, "adopted")?;
		tx.commit()?;
		Ok(())
	})
	.expect("forget");
	let stored: Vec<String> =
		w.db.read(|conn| {
			let mut stmt = conn.prepare("SELECT key FROM issues")?;
			let keys = stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
			Ok(keys)
		})
		.expect("issues");
	assert_eq!(stored, ["BIL-2"], "an issue another session links stays");
}

#[tokio::test]
async fn the_default_tracker_is_linear_once_connected_unless_chosen() {
	let (_tmp, w) = world();
	let default = || w.db.read(issues::default_tracker).expect("default");
	assert_eq!(default(), TrackerChoice::None);
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	assert_eq!(default(), TrackerChoice::Linear);
	let choose = |value| {
		w.db.with(|conn| settings::set(conn, SettingKey::IssuesDefaultTracker, value)).expect("set")
	};
	choose(Some("none"));
	assert_eq!(default(), TrackerChoice::None);
	choose(None);
	linear::disconnect(&w.db, &w.secrets).expect("disconnect");
	assert_eq!(default(), TrackerChoice::None);
}

/// The button is also the way back from a search the keychain refused.
#[tokio::test]
async fn the_refresh_button_opens_a_refused_key_with_nothing_linked() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	*w.keychain.fails.lock() = Some(SecretError::Refused("it is locked".into()));
	let (client, requests) = stub(vec![]);

	let (state, _) = refresh(&w, &client, session("s1"), true).await;
	assert_eq!(state, LinearState::KeyUnavailable);
	*w.keychain.fails.lock() = None;
	let (state, _) = refresh(&w, &client, session("s1"), true).await;
	assert_eq!(state, LinearState::Connected);
	assert!(requests.try_recv().is_err(), "there is no issue to ask about");
}

#[test]
fn a_project_keeps_the_tracker_chosen_for_it_until_it_is_cleared() {
	let (_tmp, w) = world();
	w.db.with(|conn| {
		conn.execute(
			"INSERT INTO projects (id, real_path, display_name, opened_at) VALUES ('p', '/p', 'p', 0)",
			[],
		)?;
		Ok(())
	})
	.expect("project");
	let tracker = || {
		let projects = w.db.read(factorai_lib::commands::projects::list_projects_in);
		projects.expect("projects")[0].tracker
	};
	assert_eq!(tracker(), None);
	for choice in [Some(TrackerChoice::None), Some(TrackerChoice::Linear), None] {
		w.db.with(|conn| issues::set_project_tracker(conn, "p", choice)).expect("choose");
		assert_eq!(tracker(), choice);
		// Nothing is connected, so the app's default is none.
		let used = w.db.read(|conn| issues::tracker_of(conn, "p")).expect("tracker");
		assert_eq!(used, choice.unwrap_or(TrackerChoice::None));
	}
}

/// What the indexer would have noted for a session.
fn named(db: &Db, id: &str, of: &[(&str, IssueSource, &str)]) {
	let named = of.iter().zip(1..).map(|((key, source, workspace), at)| {
		let (key, workspace_key) = ((*key).to_owned(), (*workspace).to_owned());
		(issue_keys::Named { key, source: *source, workspace_key }, at)
	});
	db.with_mut(|conn| {
		let tx = conn.transaction()?;
		issue_keys::remember(&tx, id, &named.collect())?;
		tx.commit()?;
		Ok(())
	})
	.expect("remember");
}

#[tokio::test]
async fn a_named_key_links_when_linear_knows_it_and_is_asked_about_once() {
	let (_tmp, w) = world();
	let (client, requests) = stub_by(move |asked| {
		let both = [node("BIL-1", "started"), node("BIL-2", "started")];
		Some(match asked {
			_ if asked.contains("organization") => acme("Acme"),
			_ if asked.contains("UTF") && !asked.contains("BIL") => {
				nodes(&[node("UTF-8", "started")])
			}
			_ => nodes(&both),
		})
	});
	w.connect(&client, "k").await;
	named(
		&w.db,
		"s1",
		&[
			("BIL-1", IssueSource::Branch, ""),
			("UTF-8", IssueSource::Branch, ""),
			("BIL-1", IssueSource::Prompt, "acme"),
			("BIL-2", IssueSource::Prompt, "acme"),
			("BIL-3", IssueSource::Prompt, "globex"),
		],
	);
	let _connect = requests.recv().expect("connect");

	assert_eq!(refresh(&w, &client, session("s1"), false).await, (LinearState::Connected, None));
	let asked: Value = serde_json::from_str(&requests.recv().expect("keys").1).expect("json");
	let of = |team: &str, numbers: Value| json!({ "team": { "key": { "eq": team } }, "number": { "in": numbers } });
	assert_eq!(
		asked["variables"]["filter"],
		json!({ "or": [of("BIL", json!([1, 2])), of("UTF", json!([8]))] }),
		"not BIL-3, which is in another workspace"
	);
	let links = linked(&w.db, &session("s1"));
	let by: Vec<_> = links.iter().map(|l| (l.issue.key.as_str(), l.links[0].source)).collect();
	assert_eq!(by, [("BIL-2", IssueSource::Prompt), ("BIL-1", IssueSource::Branch)]);

	// The next poll asks about the linked ones only, by id.
	refresh(&w, &client, session("s1"), false).await;
	assert!(requests.recv().expect("poll").1.contains("id-BIL-1"));

	// The button asks again about what was not an issue, and only about that.
	unlink(&w.db, "s1", "BIL-1");
	refresh(&w, &client, session("s1"), true).await;
	let again: Vec<Value> =
		requests.try_iter().map(|(_, body)| serde_json::from_str(&body).expect("json")).collect();
	let filters: Vec<&Value> =
		again.iter().map(|asked| &asked["variables"]["filter"]).filter(|f| !f.is_null()).collect();
	assert_eq!(filters, [&json!({ "or": [of("UTF", json!([8]))] })]);
	assert_eq!(keys(&w.db, &session("s1")), ["BIL-2", "UTF-8"], "the unlink holds");
}

#[tokio::test]
async fn an_unanswered_key_is_asked_about_again() {
	let (_tmp, w) = world();
	let (client, _requests) =
		stub(vec![acme("Acme"), refused(), nodes(&[node("BIL-1", "started")])]);
	w.connect(&client, "k").await;
	named(&w.db, "s1", &[("BIL-1", IssueSource::Branch, "")]);
	assert_eq!(refresh(&w, &client, session("s1"), false).await.0, LinearState::KeyRejected);
	assert!(keys(&w.db, &session("s1")).is_empty());
	refresh(&w, &client, session("s1"), false).await;
	assert_eq!(keys(&w.db, &session("s1")), ["BIL-1"]);
}

#[tokio::test]
async fn one_failed_question_does_not_cost_the_other_its_answer() {
	for by_name_fails in [true, false] {
		let (_tmp, w) = world();
		let (client, _requests) = stub_by(move |asked| {
			Some(match asked {
				_ if asked.contains("organization") => acme("Acme"),
				_ if asked.contains("$filter") == by_name_fails => (502, String::new()),
				_ => nodes(&[node("BIL-1", "started"), node("BIL-2", "started")]),
			})
		});
		w.connect(&client, "k").await;
		link(&w.db, "s1", "BIL-1", IssueSource::Hand, 10);
		named(&w.db, "s1", &[("BIL-2", IssueSource::Branch, "")]);
		let (state, message) = refresh(&w, &client, session("s1"), false).await;
		assert!(state == LinearState::Unreachable && message.is_some());
		let now = linked(&w.db, &session("s1"));
		let of_1 = now.iter().find(|l| l.issue.key == "BIL-1").expect("BIL-1");
		assert_eq!(of_1.issue.title == "Title of BIL-1", by_name_fails);
		assert_eq!(now.len(), if by_name_fails { 1 } else { 2 });
	}
}

#[tokio::test]
async fn a_new_key_is_asked_about_before_the_ones_that_were_not_issues() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	index_session(&w.db, "p1", "s1", "One");
	index_session(&w.db, "p1", "s2", "Two");
	index_session(&w.db, "p2", "s3", "Elsewhere");
	let connection = w.db.read(linear::stored).expect("stored").expect("a connection");
	let scope = IssueScope::Project("p1".into());
	let pending = |again| {
		let read = |conn: &rusqlite::Connection| {
			issue_keys::pending(conn, &connection.identity, &scope, again)
		};
		w.db.read(read).expect("pending")
	};
	let of = |n: usize| format!("NODE-{n}");
	let old: Vec<String> = (1..=150).map(of).collect();
	let old: Vec<_> = old.iter().map(|key| (key.as_str(), IssueSource::Branch, "")).collect();
	named(&w.db, "s1", &old);
	named(&w.db, "s2", &old);
	named(&w.db, "s3", &[("BIL-9", IssueSource::Branch, "")]);
	let first = pending(false);
	assert_eq!(first.len(), 200, "a hundred keys, each named by two sessions");
	let settle = |asked: &[issue_keys::Pending]| {
		w.db.with_mut(|conn| issue_keys::settle(conn, "w-acme", asked, &[])).expect("settle");
	};
	settle(&first);
	settle(&pending(false));
	assert!(pending(false).is_empty());

	named(&w.db, "s1", &[("BIL-1", IssueSource::Branch, "")]);
	assert_eq!(pending(true)[0].named.key, "BIL-1");
}

#[test]
fn named_keys_follow_a_session_and_go_with_it() {
	let (_tmp, w) = world();
	let rows = |id: &str| -> i64 {
		w.db.read(|conn| {
			let sql = "SELECT count(*) FROM session_issue_keys WHERE session_id = ?1";
			Ok(conn.query_row(sql, [id], |r| r.get(0))?)
		})
		.expect("count")
	};
	named(&w.db, "minted", &[("BIL-1", IssueSource::Branch, "")]);
	w.db.with(|conn| issues::adopt(conn, "minted", "own")).expect("adopt");
	assert_eq!((rows("minted"), rows("own")), (0, 1));
	w.db.with_mut(|conn| {
		let tx = conn.transaction()?;
		issues::forget_session(&tx, "own")?;
		tx.commit()?;
		Ok(())
	})
	.expect("forget");
	assert_eq!(rows("own"), 0);
}

async fn agent_links(w: &World, client: &Client, id: &str, named: &str) -> AgentLink {
	let id = id.to_owned();
	agent_links_as(w, client, named, move || Some(id.clone())).await
}

async fn agent_links_as(
	w: &World,
	client: &Client,
	named: &str,
	session: impl Fn() -> Option<String> + Send + Sync + 'static,
) -> AgentLink {
	let (db, secrets, session) = (w.db.clone(), w.secrets.clone(), Arc::new(session));
	linear::link_for_agent(db, secrets, client, named, session, 100).await.expect("link")
}

#[tokio::test]
async fn an_agent_links_an_issue_linear_knows_and_cannot_undo_an_unlink() {
	let (_tmp, w) = world();
	let one = || data(json!({ "issue": node("BIL-1", "started") }));
	let (client, requests) = stub(vec![acme("Acme"), one(), one(), one(), not_found()]);
	w.connect(&client, "k").await;

	let first = agent_links(&w, &client, "s1", " bil-1 ").await;
	assert!(matches!(first, AgentLink::Linked(issue) if issue.key == "BIL-1"));
	let links = linked(&w.db, &session("s1"));
	assert_eq!(links[0].links[0].source, IssueSource::Agent);
	let url = "https://linear.app/acme/issue/BIL-1/title";
	assert!(matches!(agent_links(&w, &client, "s1", url).await, AgentLink::Already(_)));

	unlink(&w.db, "s1", "BIL-1");
	assert!(matches!(agent_links(&w, &client, "s1", "BIL-1").await, AgentLink::Dismissed(_)));
	assert!(keys(&w.db, &session("s1")).is_empty());

	let why = |link: AgentLink| match link {
		AgentLink::Refused(why) => why,
		other => panic!("{other:?}"),
	};
	assert!(why(agent_links(&w, &client, "s1", "UTF-8").await).contains("no issue UTF-8"));
	assert_eq!(requests.try_iter().count(), 5);
	// These two are answered without asking.
	assert!(why(agent_links(&w, &client, "s1", "the retry bug").await).contains("neither"));
	let other = "https://linear.app/globex/issue/BIL-1";
	assert!(why(agent_links(&w, &client, "s1", other).await).contains("globex"));
}

#[tokio::test]
async fn an_agent_is_told_when_linear_cannot_be_asked() {
	let (_tmp, w) = world();
	let refused_with = |link: AgentLink| match link {
		AgentLink::Refused(why) => why,
		other => panic!("{other:?}"),
	};
	let none = agent_links(&w, &offline(), "s1", "BIL-1").await;
	assert!(refused_with(none).contains("Settings"));
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "k").await;
	let down = agent_links(&w, &offline(), "s1", "BIL-1").await;
	assert!(refused_with(down).contains("Linear"));
	assert!(keys(&w.db, &session("s1")).is_empty());
}

/// Linear takes its time, and the session, or the connection, may not be there
/// when it answers.
#[tokio::test]
async fn an_agents_link_goes_to_what_is_there_when_linear_answers() {
	let (_tmp, w) = world();
	let now = Arc::new(Mutex::new(Some("provisional".to_owned())));
	let next = Arc::new(Mutex::new(None::<String>));
	let (n, x, db) = (now.clone(), next.clone(), w.db.clone());
	let (client, _requests) = stub_by(move |asked| {
		if asked.contains("organization") {
			return Some(acme("Acme"));
		}
		*n.lock() = x.lock().clone();
		if asked.contains("BIL-3") {
			let gone = db.with(|conn| Ok(conn.execute("DELETE FROM tracker_connections", [])?));
			assert_eq!(gone.expect("disconnect"), 1);
		}
		Some(data(json!({ "issue": node("BIL-1", "started") })))
	});
	w.connect(&client, "k").await;
	let ask = |named: &'static str| {
		let now = now.clone();
		agent_links_as(&w, &client, named, move || now.lock().clone())
	};
	*next.lock() = Some("its-own".into());
	assert!(matches!(ask("BIL-1").await, AgentLink::Linked(_)));
	assert_eq!(keys(&w.db, &session("its-own")), ["BIL-1"]);
	assert!(keys(&w.db, &session("provisional")).is_empty());

	let rows = || {
		let count = |conn: &rusqlite::Connection| {
			Ok(conn.query_row("SELECT COUNT(*) FROM session_issues", [], |r| r.get::<_, i64>(0))?)
		};
		w.db.read(count).expect("count")
	};
	*next.lock() = None;
	assert!(matches!(ask("BIL-2").await, AgentLink::Refused(why) if why.contains("ended")));
	assert_eq!(rows(), 1);
	*next.lock() = Some("other".into());
	assert!(matches!(ask("BIL-3").await, AgentLink::Refused(why) if why.contains("connection")));
	assert_eq!(rows(), 1);
}
