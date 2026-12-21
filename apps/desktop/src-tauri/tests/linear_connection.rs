//! Connecting Linear, end to end but for the network and the keychain: a stub
//! server on loopback answers with canned JSON, and the keychain is in memory
//! (F34, ADR-0094).

use std::collections::HashMap;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::TcpListener;
use std::sync::mpsc::{channel, Receiver};
use std::sync::Arc;

use factorai_lib::db::Db;
use factorai_lib::models::{LinearState, SecretHome};
use factorai_lib::services::linear::{self, Client};
use factorai_lib::services::secrets::{Keychain, SecretError, SecretStore};
use parking_lot::Mutex;
use tempfile::TempDir;

/// What the stub was sent: the `Authorization` header and the body.
type Request = (Option<String>, String);

/// A server that gives each request the next answer, and closes.
fn stub(answers: Vec<(u16, String)>) -> (Client, Receiver<Request>) {
	let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
	let port = listener.local_addr().expect("addr").port();
	let (seen, requests) = channel();
	std::thread::spawn(move || {
		for (status, body) in answers {
			let (mut stream, _) = listener.accept().expect("accept");
			let mut reader = BufReader::new(stream.try_clone().expect("clone"));
			let (mut auth, mut length) = (None, 0);
			loop {
				let mut line = String::new();
				reader.read_line(&mut line).expect("header");
				let Some((name, value)) = line.trim_end().split_once(": ") else {
					if line.trim_end().is_empty() {
						break;
					}
					continue;
				};
				match name.to_ascii_lowercase().as_str() {
					"authorization" => auth = Some(value.to_owned()),
					"content-length" => length = value.parse().expect("length"),
					_ => {}
				}
			}
			let mut sent = vec![0; length];
			reader.read_exact(&mut sent).expect("body");
			let _ = seen.send((auth, String::from_utf8(sent).expect("utf-8")));
			write!(
				stream,
				"HTTP/1.1 {status} Stub\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
				body.len()
			)
			.expect("answer");
		}
	});
	(Client::new(format!("http://127.0.0.1:{port}/graphql")), requests)
}

/// Nobody listens here: the port was free a moment ago.
fn offline() -> Client {
	let port = TcpListener::bind("127.0.0.1:0").expect("bind").local_addr().expect("addr").port();
	Client::new(format!("http://127.0.0.1:{port}/graphql"))
}

fn acme(name: &str) -> (u16, String) {
	workspace("w-acme", name, "acme")
}

fn workspace(id: &str, name: &str, key: &str) -> (u16, String) {
	let data = serde_json::json!({ "data": {
		"viewer": { "name": "Ada Lovelace" },
		"organization": { "id": id, "name": name, "urlKey": key },
	}});
	(200, data.to_string())
}

fn refused() -> (u16, String) {
	let body = r#"{"errors":[{"message":"no","extensions":{"code":"AUTHENTICATION_ERROR"}}]}"#;
	(401, body.to_owned())
}

#[derive(Default)]
struct Fake {
	items: Mutex<HashMap<String, String>>,
	fails: Mutex<Option<SecretError>>,
	calls: Mutex<usize>,
}

impl Fake {
	fn check(&self) -> Result<(), SecretError> {
		*self.calls.lock() += 1;
		self.fails.lock().clone().map_or(Ok(()), Err)
	}
}

impl Keychain for Fake {
	fn set(&self, account: &str, _label: &str, secret: &str) -> Result<(), SecretError> {
		self.check()?;
		self.items.lock().insert(account.into(), secret.into());
		Ok(())
	}
	fn get(&self, account: &str) -> Result<Option<String>, SecretError> {
		self.check()?;
		Ok(self.items.lock().get(account).cloned())
	}
	fn delete(&self, account: &str) -> Result<(), SecretError> {
		self.check()?;
		self.items.lock().remove(account);
		Ok(())
	}
}

struct World {
	tmp: TempDir,
	db: Db,
	keychain: Arc<Fake>,
	secrets: Arc<SecretStore>,
}

fn world() -> World {
	let tmp = TempDir::new().expect("tempdir");
	let db = Db::open(&tmp.path().join("data")).expect("db");
	let keychain = Arc::new(Fake::default());
	let files = Some(tmp.path().join("credentials"));
	let secrets = Arc::new(SecretStore::new(keychain.clone(), files));
	World { tmp, db, keychain, secrets }
}

impl World {
	async fn connect(&self, client: &Client, key: &str) -> factorai_lib::models::LinearStatus {
		linear::connect(self.db.clone(), self.secrets.clone(), client, key.into(), 1)
			.await
			.expect("connect")
	}
	async fn status(&self, client: &Client) -> factorai_lib::models::LinearStatus {
		linear::status(self.db.clone(), self.secrets.clone(), client).await.expect("status")
	}
}

#[tokio::test]
async fn connecting_checks_the_key_then_keeps_it_in_the_keychain() {
	let w = world();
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
	let status = w.status(&client).await;
	assert_eq!(status.state, LinearState::Connected);
	assert_eq!(status.workspace_name.as_deref(), Some("Acme Inc"));
	assert_eq!(requests.recv().expect("request").0.as_deref(), Some("lin_api_one"));
}

#[tokio::test]
async fn the_key_is_in_neither_the_database_nor_the_answer() {
	let w = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	let status = w.connect(&client, "lin_api_secret").await;
	assert!(!serde_json::to_string(&status).expect("json").contains("lin_api_secret"));
	for entry in std::fs::read_dir(w.tmp.path().join("data")).expect("data dir") {
		let path = entry.expect("entry").path();
		let bytes = std::fs::read(&path).expect("read");
		let found = bytes.windows(14).any(|part| part == b"lin_api_secret");
		assert!(!found, "the key is in {}", path.display());
	}
}

#[tokio::test]
async fn a_refused_key_stores_nothing_and_leaves_the_connection_alone() {
	let w = world();
	let (client, _requests) = stub(vec![acme("Acme"), refused(), acme("Acme")]);
	w.connect(&client, "lin_api_good").await;

	let status = w.connect(&client, "lin_api_bad").await;
	assert_eq!(status.state, LinearState::KeyRejected);
	assert_eq!(w.keychain.items.lock().get("linear-w-acme").expect("item"), "lin_api_good");
	assert_eq!(w.status(&client).await.state, LinearState::Connected);
}

#[tokio::test]
async fn a_revoked_key_and_an_offline_network_are_different_states() {
	let w = world();
	let (client, _requests) = stub(vec![acme("Acme"), refused()]);
	w.connect(&client, "lin_api_one").await;

	let revoked = w.status(&client).await;
	assert_eq!(revoked.state, LinearState::KeyRejected);
	// Who it was connected as still shows, so the card can say which key to replace.
	assert_eq!(revoked.workspace_name.as_deref(), Some("Acme"));

	let away = w.status(&offline()).await;
	assert_eq!(away.state, LinearState::Unreachable);
	assert_eq!(away.workspace_name.as_deref(), Some("Acme"));
	assert!(away.message.is_some());
}

#[tokio::test]
async fn with_no_keychain_the_key_is_in_a_file_and_the_status_says_so() {
	let w = world();
	*w.keychain.fails.lock() = Some(SecretError::NoKeychain("nothing answered".into()));
	let (client, _requests) = stub(vec![acme("Acme"), acme("Acme")]);

	assert_eq!(w.connect(&client, "lin_api_one").await.storage, Some(SecretHome::File));
	let status = w.status(&client).await;
	assert_eq!(status.state, LinearState::Connected);
	assert_eq!(status.storage, Some(SecretHome::File));
}

#[tokio::test]
async fn a_keychain_that_refuses_is_said_and_nothing_is_stored() {
	let w = world();
	*w.keychain.fails.lock() = Some(SecretError::Refused("it is locked".into()));
	let (client, _requests) = stub(vec![acme("Acme")]);

	let status = w.connect(&client, "lin_api_one").await;
	assert_eq!(status.state, LinearState::KeyUnavailable);
	assert_eq!(status.message.as_deref(), Some("The keychain refused: it is locked."));
	assert_eq!(w.status(&offline()).await.state, LinearState::NotConnected);
}

#[tokio::test]
async fn another_workspace_replaces_the_first_and_its_key() {
	let w = world();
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
	let w = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "lin_api_one").await;

	let status = linear::disconnect(&w.db, &w.secrets).expect("disconnect");
	assert_eq!((status.state, status.message), (LinearState::NotConnected, None));
	assert!(w.keychain.items.lock().is_empty());
	assert_eq!(w.status(&offline()).await.state, LinearState::NotConnected);
}

#[tokio::test]
async fn disconnecting_works_when_the_keychain_does_not_and_says_what_is_left() {
	let w = world();
	let (client, _requests) = stub(vec![acme("Acme")]);
	w.connect(&client, "lin_api_one").await;
	*w.keychain.fails.lock() = Some(SecretError::Refused("it is locked".into()));

	let status = linear::disconnect(&w.db, &w.secrets).expect("disconnect");
	assert_eq!(status.state, LinearState::NotConnected);
	assert!(status.message.expect("message").contains("Revoke it in Linear"));
}

#[tokio::test]
async fn with_no_connection_the_keychain_is_never_opened() {
	let w = world();
	assert_eq!(w.status(&offline()).await.state, LinearState::NotConnected);
	assert_eq!(*w.keychain.calls.lock(), 0);
}

/// The real API, by hand, with a key of your own in a file:
/// `FACTORAI_LINEAR_KEY_FILE=… cargo test --test linear_connection -- --ignored`.
/// It prints and asserts nothing from the workspace.
#[tokio::test]
#[ignore = "reaches Linear with a real key"]
async fn the_real_api_says_whose_key_it_is() {
	let path = std::env::var("FACTORAI_LINEAR_KEY_FILE").expect("FACTORAI_LINEAR_KEY_FILE");
	let key = std::fs::read_to_string(path).expect("key file");
	let who = Client::default().identity(key.trim()).await.expect("identity");
	assert!(!who.workspace_id.is_empty() && !who.workspace_key.is_empty());
}
