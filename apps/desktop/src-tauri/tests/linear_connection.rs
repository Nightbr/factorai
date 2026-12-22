//! Connecting Linear, end to end but for the network and the keychain
//! (F34, ADR-0094).

mod linear_stub;

use factorai_lib::models::{
	IssueScope, IssueSource, LinearState, LinearStatus, SecretHome, Tracker, TrackerState,
};
use factorai_lib::services::linear::{self, Client};
use factorai_lib::services::secrets::SecretError;
use factorai_lib::services::{issue_keys, issues};
use linear_stub::{acme, offline, refused, stub, workspace, world, World};

async fn ask(w: &World, client: &Client) -> LinearStatus {
	linear::status(w.db.clone(), w.secrets.clone(), client).await.expect("status")
}

#[tokio::test]
async fn connecting_checks_the_key_then_keeps_it_in_the_keychain() {
	let (_tmp, w) = world();
	let (client, requests) = stub(vec![acme("Acme"), acme("Acme Inc")]);

	let status = w.connect(&client, "  lin_api_one\n").await;
	assert_eq!(status.state, LinearState::Connected);
	assert_eq!(status.workspace_name.as_deref(), Some("Acme"));
	assert_eq!(status.workspace_key.as_deref(), Some("acme"));
	assert_eq!(status.user_name.as_deref(), Some("Ada Lovelace"));
	assert_eq!(status.storage, Some(SecretHome::Keychain));

	// As it is, trimmed, and with no `Bearer`: that prefix is for OAuth.
	let (auth, _) = requests.recv().expect("request");
	assert_eq!(auth.as_deref(), Some("lin_api_one"));
	assert_eq!(w.keychain.items.lock().get("linear-w-acme").expect("item"), "lin_api_one");

	// And the next look asks Linear with the stored key, and believes its names.
	let status = ask(&w, &client).await;
	assert_eq!(status.state, LinearState::Connected);
	assert_eq!(status.workspace_name.as_deref(), Some("Acme Inc"));
	assert_eq!(requests.recv().expect("request").0.as_deref(), Some("lin_api_one"));
}

#[tokio::test]
async fn the_key_is_in_neither_the_database_nor_the_answer() {
	let (tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	let status = w.connect(&client, "lin_api_secret").await;
	assert!(!serde_json::to_string(&status).expect("json").contains("lin_api_secret"));
	for entry in std::fs::read_dir(tmp.path().join("data")).expect("data dir") {
		let path = entry.expect("entry").path();
		let bytes = std::fs::read(&path).expect("read");
		let found = bytes.windows(14).any(|part| part == b"lin_api_secret");
		assert!(!found, "the key is in {}", path.display());
	}
}

#[tokio::test]
async fn an_api_error_cannot_echo_a_stored_key_to_the_renderer() {
	let (_tmp, w) = world();
	let body = r#"{"errors":[{"message":"Invalid Authorization header: lin_api_secret"}]}"#;
	let (client, _requests) = stub(vec![acme("Acme"), (200, body.to_owned())]);
	w.connect(&client, "lin_api_secret").await;
	let status = ask(&w, &client).await;
	assert_eq!(status.state, LinearState::Unreachable);
	assert!(!serde_json::to_string(&status).expect("json").contains("lin_api_secret"));
}

#[tokio::test]
async fn a_refused_key_stores_nothing_and_leaves_the_connection_alone() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme"), refused(), acme("Acme")]);
	w.connect(&client, "lin_api_good").await;

	let status = w.connect(&client, "lin_api_bad").await;
	assert_eq!(status.state, LinearState::KeyRejected);
	assert_eq!(w.keychain.items.lock().get("linear-w-acme").expect("item"), "lin_api_good");
	assert_eq!(ask(&w, &client).await.state, LinearState::Connected);
}

#[tokio::test]
async fn a_revoked_key_and_an_offline_network_are_different_states() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme"), refused()]);
	w.connect(&client, "lin_api_one").await;

	let revoked = ask(&w, &client).await;
	assert_eq!(revoked.state, LinearState::KeyRejected);
	// Who it was connected as still shows, so the card can say which key to replace.
	assert_eq!(revoked.workspace_name.as_deref(), Some("Acme"));

	let away = ask(&w, &offline()).await;
	assert_eq!(away.state, LinearState::Unreachable);
	assert_eq!(away.workspace_name.as_deref(), Some("Acme"));
	assert!(away.message.is_some());
}

#[cfg(unix)]
#[tokio::test]
async fn with_no_keychain_the_key_is_in_a_file_and_the_status_says_so() {
	let (_tmp, w) = world();
	*w.keychain.fails.lock() = Some(SecretError::NoKeychain("nothing answered".into()));
	let (client, _requests) = stub(vec![acme("Acme"), acme("Acme")]);

	assert_eq!(w.connect(&client, "lin_api_one").await.storage, Some(SecretHome::File));
	let status = ask(&w, &client).await;
	assert_eq!(status.state, LinearState::Connected);
	assert_eq!(status.storage, Some(SecretHome::File));
}

#[tokio::test]
async fn a_keychain_that_refuses_is_said_and_nothing_is_stored() {
	let (_tmp, w) = world();
	*w.keychain.fails.lock() = Some(SecretError::Refused("it is locked".into()));
	let (client, _requests) = stub(vec![acme("Acme")]);

	let status = w.connect(&client, "lin_api_one").await;
	assert_eq!(status.state, LinearState::KeyUnavailable);
	assert_eq!(status.message.as_deref(), Some("The keychain refused: it is locked."));
	assert_eq!(ask(&w, &offline()).await.state, LinearState::NotConnected);
}

#[tokio::test]
async fn another_workspace_replaces_the_first_and_its_key() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme"), workspace("w-beta", "Beta", "beta")]);
	w.connect(&client, "lin_api_one").await;
	let status = w.connect(&client, "lin_api_two").await;
	assert_eq!(status.workspace_name.as_deref(), Some("Beta"));

	let items = w.keychain.items.lock();
	assert_eq!(items.len(), 1);
	assert_eq!(items.get("linear-w-beta").expect("item"), "lin_api_two");
}

#[tokio::test]
async fn disconnecting_deletes_the_key() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "lin_api_one").await;

	let status = linear::disconnect(&w.db, &w.secrets).expect("disconnect");
	assert_eq!((status.state, status.message), (LinearState::NotConnected, None));
	assert!(w.keychain.items.lock().is_empty());
	assert_eq!(ask(&w, &offline()).await.state, LinearState::NotConnected);
}

#[tokio::test]
async fn disconnecting_works_when_the_keychain_does_not_and_says_what_is_left() {
	let (_tmp, w) = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "lin_api_one").await;
	*w.keychain.fails.lock() = Some(SecretError::Refused("it is locked".into()));

	let status = linear::disconnect(&w.db, &w.secrets).expect("disconnect");
	assert_eq!(status.state, LinearState::NotConnected);
	assert!(status.message.expect("message").contains("Revoke it in Linear"));
}

#[tokio::test]
async fn with_no_connection_the_keychain_is_never_opened() {
	let (_tmp, w) = world();
	assert_eq!(ask(&w, &offline()).await.state, LinearState::NotConnected);
	assert_eq!(*w.keychain.calls.lock(), 0);
}

fn workspace_key(w: &World) -> String {
	let stored = w.db.read(linear::stored).expect("stored").expect("a connection");
	stored.identity.workspace_key
}

/// The real API, by hand, with a key of your own in a file:
/// `FACTORAI_LINEAR_KEY_FILE=… cargo test --test linear_connection -- --ignored`.
/// Every query the app sends, read only. The assertions name no value, so a
/// failure prints nothing from the workspace.
#[tokio::test]
#[ignore = "reaches Linear with a real key"]
async fn the_real_api_answers_every_query_we_send() {
	let path = std::env::var("FACTORAI_LINEAR_KEY_FILE").expect("FACTORAI_LINEAR_KEY_FILE");
	let key = std::fs::read_to_string(path).expect("key file");
	let client = Client::default();
	let (_tmp, w) = world();
	assert!(w.connect(&client, &key).await.state == LinearState::Connected, "connect");

	let search = |text: String| {
		let (db, secrets, client) = (w.db.clone(), w.secrets.clone(), &client);
		async move { linear::search(db, secrets, client, &text, 1).await.expect("search") }
	};
	let assigned = search(String::new()).await;
	assert!(assigned.state == TrackerState::Connected, "assigned");
	let found = search("the".into()).await;
	assert!(found.state == TrackerState::Connected && !found.issues.is_empty(), "search");

	let issue = found.issues[0].clone();
	for reference in [issue.key.to_lowercase(), issue.url.clone()] {
		let one = search(reference).await;
		assert!(one.issues.len() == 1 && one.issues[0].id == issue.id, "one issue");
	}
	let team = issue.key.split('-').next().unwrap_or_default();
	let none =
		search(format!("https://linear.app/{}/issue/{team}-999999", workspace_key(&w))).await;
	assert!(none.state == TrackerState::Connected && none.issues.is_empty(), "no such issue");

	w.db.with_mut(|conn| issues::link(conn, "s1", &issue, IssueSource::Hand, 1)).expect("link");
	let scope = IssueScope::Session("s1".into());
	let again = linear::refresh(w.db.clone(), w.secrets.clone(), &client, scope.clone(), false, 5)
		.await
		.expect("refresh");
	assert!(again.state == TrackerState::Connected, "refresh");
	let linked = w.db.read(|conn| issues::linked(conn, Tracker::Linear, &scope)).expect("linked");
	assert!(linked.len() == 1 && linked[0].issue.fetched_at == 5, "refreshed");
	assert!(!linked[0].issue.missing, "still there");

	// As many keys as one refresh asks about, all but one of no team.
	let of = |key: String| {
		let source = IssueSource::Branch;
		(issue_keys::Named { key, source, workspace_key: String::new() }, 1)
	};
	let made_up = (1..100).map(|n| of(format!("ZQ{n}X-8")));
	let named = made_up.chain([of(issue.key.clone())]).collect();
	w.db.with_mut(|conn| {
		let tx = conn.transaction()?;
		issue_keys::remember(&tx, "s2", &named)?;
		tx.commit()?;
		Ok(())
	})
	.expect("remember");
	let scope = IssueScope::Session("s2".into());
	let keys = linear::refresh(w.db.clone(), w.secrets.clone(), &client, scope.clone(), false, 5);
	assert!(keys.await.expect("refresh").state == TrackerState::Connected, "keys");
	let linked = w.db.read(|conn| issues::linked(conn, Tracker::Linear, &scope)).expect("linked");
	assert!(linked.len() == 1 && linked[0].issue.id == issue.id, "the one that is an issue");
}
