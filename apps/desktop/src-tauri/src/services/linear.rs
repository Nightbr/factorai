//! Linear: the connection, and the API client behind it (F34, ADR-0094).
//!
//! Three things meet here: the `tracker_connections` row (who we are connected
//! as, and where the key is), the [`SecretStore`] (the key), and Linear's
//! GraphQL API. **A failure is a state, never an `Err`**: offline, a revoked key
//! and a locked keychain are each something the settings card explains.

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::header::{HeaderValue, AUTHORIZATION};
use reqwest::StatusCode;
use rusqlite::{params, Connection, OptionalExtension as _};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tracing::{debug, warn};

use crate::commands::off_main;
use crate::db::Db;
use crate::error::AppResult;
use crate::models::{LinearState, LinearStatus, SecretHome};
use crate::services::secrets::{SecretError, SecretStore};

const TRACKER: &str = "linear";
const ENDPOINT: &str = "https://api.linear.app/graphql";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const TIMEOUT: Duration = Duration::from_secs(15);

/// What the keychain's own window calls the item.
const SECRET_LABEL: &str = "factorai: Linear API key";

/// Why Linear gave no answer we can use.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum LinearError {
	/// The key is wrong, revoked, or not allowed to read.
	#[error("Linear refused the key")]
	Rejected,
	#[error("Linear is limiting requests from this key. Try again in a few minutes.")]
	RateLimited,
	#[error("{0}")]
	Unreachable(String),
}

/// Who a key belongs to, and in which workspace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
	pub workspace_id: String,
	pub workspace_name: String,
	pub workspace_key: String,
	pub user_name: String,
}

/// Linear's GraphQL API. Building one opens nothing: the HTTP client, which
/// reads the system's certificates, is made by the first request.
pub struct Client {
	endpoint: String,
	http: OnceLock<reqwest::Client>,
}

impl Default for Client {
	fn default() -> Self {
		Self::new(ENDPOINT)
	}
}

impl Client {
	pub fn new(endpoint: impl Into<String>) -> Self {
		Self { endpoint: endpoint.into(), http: OnceLock::new() }
	}

	/// The client the app uses. A dev build can be pointed at a stub, which is
	/// how the settings card is checked in the real window without an account.
	pub fn for_app() -> Self {
		#[cfg(debug_assertions)]
		if let Ok(endpoint) = std::env::var("FACTORAI_LINEAR_ENDPOINT") {
			return Self::new(endpoint);
		}
		Self::default()
	}

	fn http(&self) -> Result<&reqwest::Client, LinearError> {
		if let Some(client) = self.http.get() {
			return Ok(client);
		}
		// reqwest is built without a TLS provider of its own, so one has to be
		// the process's default. The updater installs the same one the same way,
		// and whichever runs first wins (Cargo.toml says why not aws-lc-rs).
		if rustls::crypto::CryptoProvider::get_default().is_none() {
			let _ = rustls::crypto::ring::default_provider().install_default();
		}
		let client = reqwest::Client::builder()
			.user_agent(concat!("factorai/", env!("CARGO_PKG_VERSION")))
			.connect_timeout(CONNECT_TIMEOUT)
			.timeout(TIMEOUT)
			// The key goes to Linear and nowhere Linear might point us.
			.redirect(reqwest::redirect::Policy::none())
			.build()
			.map_err(|e| {
				warn!(error = %e, "could not build the HTTP client");
				LinearError::Unreachable("factorai could not start a secure connection.".into())
			})?;
		Ok(self.http.get_or_init(|| client))
	}

	async fn query<T: DeserializeOwned>(
		&self,
		key: &str,
		query: &str,
		variables: Value,
	) -> Result<T, LinearError> {
		// A personal key goes in as it is, with no `Bearer`. One with a line
		// break or a control character in it cannot be a key, or a header.
		let mut auth = HeaderValue::from_str(key).map_err(|_| LinearError::Rejected)?;
		auth.set_sensitive(true);
		let response = self
			.http()?
			.post(&self.endpoint)
			.header(AUTHORIZATION, auth)
			.json(&json!({ "query": query, "variables": variables }))
			.send()
			.await
			.map_err(unreachable)?;
		let status = response.status();
		let body = response.text().await.map_err(unreachable)?;
		read_answer(status, &body)
	}

	/// Whose key this is. The cheapest question that proves a key can read.
	pub async fn identity(&self, key: &str) -> Result<Identity, LinearError> {
		#[derive(Deserialize)]
		struct Data {
			viewer: Viewer,
			organization: Organization,
		}
		#[derive(Deserialize)]
		struct Viewer {
			name: String,
		}
		#[derive(Deserialize)]
		#[serde(rename_all = "camelCase")]
		struct Organization {
			id: String,
			name: String,
			url_key: String,
		}
		let data: Data = self
			.query(key, "query { viewer { name } organization { id name urlKey } }", json!({}))
			.await?;
		Ok(Identity {
			workspace_id: data.organization.id,
			workspace_name: data.organization.name,
			workspace_key: data.organization.url_key,
			user_name: data.viewer.name,
		})
	}
}

fn unreachable(e: reqwest::Error) -> LinearError {
	debug!(error = ?e.without_url(), "a request to Linear failed");
	LinearError::Unreachable("Linear did not answer. Check your connection.".into())
}

/// GraphQL answers `200` with an `errors` array as readily as it answers `401`,
/// so the body is read whatever the status, and the error's own code decides.
fn read_answer<T: DeserializeOwned>(status: StatusCode, body: &str) -> Result<T, LinearError> {
	#[derive(Deserialize)]
	struct Answer {
		data: Option<Value>,
		#[serde(default)]
		errors: Vec<ApiError>,
	}
	#[derive(Deserialize)]
	struct ApiError {
		#[serde(default)]
		message: String,
		#[serde(default)]
		extensions: Value,
	}
	let answer: Option<Answer> = serde_json::from_str(body).ok();
	let error = answer.as_ref().and_then(|a| a.errors.first());
	let code = error.and_then(|e| e.extensions["code"].as_str()).unwrap_or_default();

	match (status, code) {
		// A bare 403 is as likely a proxy between us as it is Linear.
		(StatusCode::UNAUTHORIZED, _) | (_, "AUTHENTICATION_ERROR" | "FORBIDDEN") => {
			return Err(LinearError::Rejected)
		}
		(StatusCode::TOO_MANY_REQUESTS, _) | (_, "RATELIMITED") => {
			return Err(LinearError::RateLimited)
		}
		_ => {}
	}
	if let Some(error) = error {
		return Err(LinearError::Unreachable(format!("Linear answered: {}", error.message)));
	}
	answer
		.and_then(|a| a.data)
		.filter(|_| status.is_success())
		.and_then(|data| serde_json::from_value(data).ok())
		.ok_or_else(|| {
			LinearError::Unreachable(format!(
				"Linear answered {} with something factorai cannot read.",
				status.as_u16()
			))
		})
}

/// The stored half of a connection: everything but the key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredConnection {
	pub identity: Identity,
	pub storage: SecretHome,
}

/// The workspace we are connected to, without opening the keychain.
pub fn stored(conn: &Connection) -> AppResult<Option<StoredConnection>> {
	let row = conn
		.query_row(
			"SELECT workspace_id, workspace_name, workspace_key, user_name, secret_home
			 FROM tracker_connections WHERE tracker = ?1",
			[TRACKER],
			|row| {
				let home: String = row.get(4)?;
				Ok(StoredConnection {
					identity: Identity {
						workspace_id: row.get(0)?,
						workspace_name: row.get(1)?,
						workspace_key: row.get(2)?,
						user_name: row.get(3)?,
					},
					storage: match home.as_str() {
						"file" => SecretHome::File,
						_ => SecretHome::Keychain,
					},
				})
			},
		)
		.optional()?;
	Ok(row)
}

/// Record the one connection Linear has, in place of any other.
fn store(db: &Db, connection: &StoredConnection, now: i64) -> AppResult<()> {
	let StoredConnection { identity, storage } = connection;
	let home = match storage {
		SecretHome::Keychain => "keychain",
		SecretHome::File => "file",
	};
	db.with_mut(|conn| {
		let tx = conn.transaction()?;
		tx.execute("DELETE FROM tracker_connections WHERE tracker = ?1", [TRACKER])?;
		tx.execute(
			"INSERT INTO tracker_connections
			 (tracker, workspace_id, workspace_name, workspace_key, user_name, secret_home, connected_at)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
			params![
				TRACKER,
				identity.workspace_id,
				identity.workspace_name,
				identity.workspace_key,
				identity.user_name,
				home,
				now
			],
		)?;
		tx.commit()?;
		Ok(())
	})
}

/// Keep the names Linear has now. Only a row that is still there: a disconnect
/// may have finished while Linear was answering.
fn rename(db: &Db, identity: &Identity) -> AppResult<()> {
	db.with(|conn| {
		conn.execute(
			"UPDATE tracker_connections SET workspace_name = ?3, workspace_key = ?4, user_name = ?5
			 WHERE tracker = ?1 AND workspace_id = ?2",
			params![
				TRACKER,
				identity.workspace_id,
				identity.workspace_name,
				identity.workspace_key,
				identity.user_name
			],
		)?;
		Ok(())
	})
}

/// The name a workspace's key has in the keychain, or its file's.
fn account(workspace_id: &str) -> String {
	format!("{TRACKER}-{workspace_id}")
}

/// The key of the connected workspace, for a request. Opens the keychain, which
/// may ask the human to unlock it, so it blocks for as long as they take.
fn key_of(secrets: &SecretStore, connection: &StoredConnection) -> Result<String, SecretError> {
	let account = account(&connection.identity.workspace_id);
	secrets.read(&account, connection.storage)?.ok_or_else(|| match connection.storage {
		SecretHome::Keychain => SecretError::Refused("it no longer has the key".into()),
		SecretHome::File => SecretError::File("it is gone".into()),
	})
}

fn status_of(
	connection: Option<&StoredConnection>,
	state: LinearState,
	message: Option<String>,
) -> LinearStatus {
	let identity = connection.map(|c| &c.identity);
	LinearStatus {
		state,
		workspace_name: identity.map(|i| i.workspace_name.clone()),
		workspace_key: identity.map(|i| i.workspace_key.clone()),
		user_name: identity.map(|i| i.user_name.clone()),
		storage: connection.map(|c| c.storage),
		message,
	}
}

fn failure(e: &LinearError) -> (LinearState, Option<String>) {
	let state = match e {
		LinearError::Rejected => LinearState::KeyRejected,
		LinearError::RateLimited | LinearError::Unreachable(_) => LinearState::Unreachable,
	};
	(state, Some(e.to_string()))
}

/// What the keychain or its file said, as a sentence.
fn in_words(e: &SecretError) -> String {
	let text = e.to_string();
	let mut chars = text.chars();
	let first = chars.next().map(|c| c.to_uppercase().to_string()).unwrap_or_default();
	format!("{first}{}.", chars.as_str())
}

/// Whether the stored key still works, asked of Linear now.
pub async fn status(db: Db, secrets: Arc<SecretStore>, client: &Client) -> AppResult<LinearStatus> {
	let reader = db.clone();
	let found = off_main(move || {
		let Some(connection) = reader.read(stored)? else { return Ok(None) };
		let key = key_of(&secrets, &connection);
		Ok(Some((connection, key)))
	})
	.await?;
	let Some((connection, key)) = found else {
		return Ok(status_of(None, LinearState::NotConnected, None));
	};
	let key = match key {
		Ok(key) => key,
		Err(e) => {
			warn!(error = ?e, "could not read the stored Linear key");
			let state = LinearState::KeyUnavailable;
			return Ok(status_of(Some(&connection), state, Some(in_words(&e))));
		}
	};
	Ok(match client.identity(&key).await {
		// The names as Linear has them now: a workspace can be renamed.
		Ok(identity) => {
			if identity != connection.identity {
				let identity = identity.clone();
				off_main(move || rename(&db, &identity)).await?;
			}
			let live = StoredConnection { identity, storage: connection.storage };
			status_of(Some(&live), LinearState::Connected, None)
		}
		Err(e) => {
			let (state, message) = failure(&e);
			status_of(Some(&connection), state, message)
		}
	})
}

/// Check a key with Linear, then keep it. **The status is this attempt's**: when
/// it is not `connected` nothing was stored, and a connection there already was
/// is as it was.
pub async fn connect(
	db: Db,
	secrets: Arc<SecretStore>,
	client: &Client,
	key: String,
	now: i64,
) -> AppResult<LinearStatus> {
	let key = key.trim().to_owned();
	let identity = match client.identity(&key).await {
		Ok(identity) => identity,
		Err(e) => {
			let (state, message) = failure(&e);
			return Ok(status_of(None, state, message));
		}
	};
	off_main(move || {
		let _writing = secrets.writing();
		let previous = db.read(stored)?;
		let name = account(&identity.workspace_id);
		let storage = match secrets.save(&name, SECRET_LABEL, &key) {
			Ok(storage) => storage,
			Err(e) => {
				warn!(error = ?e, "could not store the Linear key");
				return Ok(status_of(None, LinearState::KeyUnavailable, Some(in_words(&e))));
			}
		};
		let connection = StoredConnection { identity, storage };
		if let Err(e) = store(&db, &connection, now) {
			// Nothing would point at the key, so it does not stay.
			if previous.is_none() {
				let _ = secrets.delete(&name, storage);
			}
			return Err(e);
		}
		secrets.tidy(&name, storage);
		// Another workspace's key has no row left to find it by.
		if let Some(old) = previous {
			let old_name = account(&old.identity.workspace_id);
			if old_name != name {
				if let Err(e) = secrets.delete(&old_name, old.storage) {
					warn!(error = %e, "the previous workspace's key is still stored");
				}
			}
		}
		Ok(status_of(Some(&connection), LinearState::Connected, None))
	})
	.await
}

/// Forget the workspace and its key. **Always ends disconnected**, or a keychain
/// that is gone for good would be a connection nobody can remove. A key that
/// could not be deleted is said in `message`, because then only revoking it in
/// Linear makes it harmless.
pub fn disconnect(db: &Db, secrets: &SecretStore) -> AppResult<LinearStatus> {
	let _writing = secrets.writing();
	let mut message = None;
	if let Some(connection) = db.read(stored)? {
		let name = account(&connection.identity.workspace_id);
		if let Err(e) = secrets.delete(&name, connection.storage) {
			warn!(error = %e, "could not delete the stored key");
			message = Some(format!(
				"Disconnected, but the key may still be stored. {} Revoke it in Linear.",
				in_words(&e)
			));
		}
		db.with(|conn| {
			conn.execute("DELETE FROM tracker_connections WHERE tracker = ?1", [TRACKER])?;
			Ok(())
		})?;
	}
	Ok(status_of(None, LinearState::NotConnected, message))
}

#[cfg(test)]
mod tests {
	use super::*;

	fn read(status: u16, body: &str) -> Result<Value, LinearError> {
		read_answer(StatusCode::from_u16(status).expect("status"), body)
	}

	#[test]
	fn data_is_read_from_a_success() {
		assert_eq!(read(200, r#"{"data":{"a":1}}"#), Ok(json!({ "a": 1 })));
	}

	/// The body Linear sent for a made-up key on 2026-12-21.
	#[test]
	fn a_refused_key_is_rejected_by_status_or_by_code() {
		let body = r#"{"errors":[{"message":"Authentication required, not authenticated",
			"extensions":{"type":"authentication error","code":"AUTHENTICATION_ERROR","statusCode":401}}]}"#;
		assert_eq!(read(401, body), Err(LinearError::Rejected));
		assert_eq!(read(200, body), Err(LinearError::Rejected));
		assert_eq!(read(401, "not json"), Err(LinearError::Rejected));
	}

	#[test]
	fn a_rate_limit_is_not_a_bad_key() {
		let body = r#"{"errors":[{"message":"slow down","extensions":{"code":"RATELIMITED"}}]}"#;
		assert_eq!(read(400, body), Err(LinearError::RateLimited));
		assert_eq!(read(429, ""), Err(LinearError::RateLimited));
	}

	#[test]
	fn an_answer_that_is_neither_is_unreachable() {
		for (status, body) in [
			(502, "<html>bad gateway</html>"),
			(403, "<html>blocked by your organisation</html>"),
			(200, "{}"),
			(200, r#"{"data":null}"#),
			(200, r#"{"errors":[{"message":"boom"}]}"#),
		] {
			assert!(
				matches!(read(status, body), Err(LinearError::Unreachable(_))),
				"{status} {body}"
			);
		}
	}

	#[test]
	fn a_keychain_error_reads_as_a_sentence() {
		assert_eq!(
			in_words(&SecretError::Refused("it is locked".into())),
			"The keychain refused: it is locked."
		);
	}
}
