//! Everything the Linear tests share: a server on loopback that answers with
//! canned JSON, a keychain in memory, and a database in a temp directory.

use std::collections::HashMap;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::TcpListener;
use std::sync::mpsc::{channel, Receiver};
use std::sync::Arc;

use factorai_lib::db::Db;
use factorai_lib::models::LinearStatus;
use factorai_lib::services::linear::{self, Client};
use factorai_lib::services::secrets::{Keychain, SecretError, SecretStore};
use parking_lot::Mutex;
use tempfile::TempDir;

/// What the stub was sent: the `Authorization` header and the body.
pub type Request = (Option<String>, String);

/// A server that gives each request the next answer, and closes.
pub fn stub(answers: Vec<(u16, String)>) -> (Client, Receiver<Request>) {
	let mut answers = answers.into_iter();
	stub_by(move |_| answers.next())
}

/// A server that answers by what the body says, until there is no answer. For two
/// questions asked together, whose order is nobody's business.
pub fn stub_by(
	mut answer: impl FnMut(&str) -> Option<(u16, String)> + Send + 'static,
) -> (Client, Receiver<Request>) {
	let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
	let port = listener.local_addr().expect("addr").port();
	let (seen, requests) = channel();
	std::thread::spawn(move || loop {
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
		let sent = String::from_utf8(sent).expect("utf-8");
		let Some((status, body)) = answer(&sent) else { return };
		let _ = seen.send((auth, sent));
		write!(
				stream,
				"HTTP/1.1 {status} Stub\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
				body.len()
			)
			.expect("answer");
	});
	(Client::new(format!("http://127.0.0.1:{port}/graphql")), requests)
}

/// Nobody listens here: the port was free a moment ago.
pub fn offline() -> Client {
	let port = TcpListener::bind("127.0.0.1:0").expect("bind").local_addr().expect("addr").port();
	Client::new(format!("http://127.0.0.1:{port}/graphql"))
}

pub fn acme(name: &str) -> (u16, String) {
	workspace("w-acme", name, "acme")
}

pub fn workspace(id: &str, name: &str, key: &str) -> (u16, String) {
	let data = serde_json::json!({ "data": {
		"viewer": { "name": "Ada Lovelace" },
		"organization": { "id": id, "name": name, "urlKey": key },
	}});
	(200, data.to_string())
}

pub fn refused() -> (u16, String) {
	let body = r#"{"errors":[{"message":"no","extensions":{"code":"AUTHENTICATION_ERROR"}}]}"#;
	(401, body.to_owned())
}

#[derive(Default)]
pub struct Fake {
	pub items: Mutex<HashMap<String, String>>,
	pub fails: Mutex<Option<SecretError>>,
	pub calls: Mutex<usize>,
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

pub struct World {
	pub db: Db,
	pub keychain: Arc<Fake>,
	pub secrets: Arc<SecretStore>,
}

/// The directory goes with the test, so the caller holds it.
pub fn world() -> (TempDir, World) {
	let tmp = TempDir::new().expect("tempdir");
	let db = Db::open(&tmp.path().join("data")).expect("db");
	let keychain = Arc::new(Fake::default());
	let files = Some(tmp.path().join("credentials"));
	let secrets = Arc::new(SecretStore::new(keychain.clone(), files));
	(tmp, World { db, keychain, secrets })
}

impl World {
	pub async fn connect(&self, client: &Client, key: &str) -> LinearStatus {
		linear::connect(self.db.clone(), self.secrets.clone(), client, key.into(), 1)
			.await
			.expect("connect")
	}
}
