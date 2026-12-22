//! Linear: the connection, and the API client behind it (F34, ADR-0094).
//!
//! Three things meet here: the `tracker_connections` row (who we are connected
//! as, and where the key is), the [`SecretStore`] (the key), and Linear's
//! GraphQL API. **A failure is a state, never an `Err`**: offline, a revoked key
//! and a locked keychain are each something the settings card explains.

use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use parking_lot::Mutex;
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
use crate::models::{
	Issue, IssueAnswer, IssueScope, IssueSource, IssueStateKind, LinearState, LinearStatus,
	SecretHome,
};
use crate::services::secrets::{SecretError, SecretStore};
use crate::services::{issue_keys, issues};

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
	/// Linear answered, and has no such thing.
	#[error("Linear has no such issue")]
	NotFound,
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
	/// What the keychain last said, so that a poll does not open it each minute
	/// and one that refused is not asked again until the human asks.
	key: Mutex<Option<CachedKey>>,
	/// Held while the keychain is open, so that two requests are one prompt.
	opening: tokio::sync::Mutex<()>,
}

/// The key of one account, or why there is none.
type CachedKey = (String, Result<String, SecretError>);

/// How many issues a search shows.
const RESULTS: usize = 20;

/// How much of a description a card shows.
const EXCERPT_CHARS: usize = 280;

/// What is read of an issue, wherever it comes from.
const ISSUE_FIELDS: &str = "id identifier title url description priority priorityLabel \
	state { name type } assignee { displayName isMe }";

#[derive(Deserialize)]
struct ApiIssues {
	nodes: Vec<ApiIssue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiIssue {
	id: String,
	identifier: String,
	title: String,
	url: String,
	description: Option<String>,
	/// 0 is no priority.
	priority: f64,
	priority_label: String,
	state: ApiState,
	assignee: Option<ApiUser>,
}

#[derive(Deserialize)]
struct ApiState {
	name: String,
	r#type: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiUser {
	display_name: String,
	is_me: bool,
}

impl ApiIssue {
	fn into_issue(self, workspace_id: &str, now: i64) -> Issue {
		Issue {
			workspace_id: workspace_id.to_owned(),
			id: self.id,
			key: self.identifier,
			title: self.title,
			url: self.url,
			state_name: self.state.name,
			state_kind: IssueStateKind::parse(&self.state.r#type),
			priority: (self.priority > 0.0).then_some(self.priority_label),
			assigned_to_me: self.assignee.as_ref().is_some_and(|a| a.is_me),
			assignee: self.assignee.map(|a| a.display_name),
			excerpt: excerpt(self.description.as_deref().unwrap_or_default()),
			fetched_at: now,
			missing: false,
		}
	}
}

/// The start of a Markdown description as one line of plain text: enough to
/// recognise the issue by, not a rendering of it.
fn excerpt(markdown: &str) -> String {
	let mut words = Vec::new();
	for line in unlinked(markdown).lines() {
		let mut line = line.trim_start();
		// A heading, a quote or a list item: its mark, then a space.
		if let Some((mark, rest)) = line.split_once(' ') {
			let numbered = mark.strip_suffix('.').is_some_and(|n| n.parse::<u32>().is_ok());
			if numbered
				|| matches!(mark, ">" | "-" | "*" | "+")
				|| mark.trim_matches('#').is_empty()
			{
				line = rest;
			}
		}
		let plain = line.replace("**", "").replace('`', "");
		words.extend(plain.split_whitespace().map(str::to_owned));
	}
	let line = words.join(" ");
	match line.char_indices().nth(EXCERPT_CHARS) {
		Some((end, _)) => format!("{}…", line[..end].trim_end()),
		None => line,
	}
}

/// Markdown with each `[text](url)` as its text and each `![alt](url)` gone.
fn unlinked(markdown: &str) -> String {
	let mut out = String::with_capacity(markdown.len());
	let mut rest = markdown;
	while let Some(open) = rest.find('[') {
		let (before, from) = rest.split_at(open);
		let link = from.split_once("](").and_then(|(text, after)| {
			let (_url, after) = after.split_once(')')?;
			let text = &text[1..];
			(!text.contains(['[', '\n'])).then_some((text, after))
		});
		match (link, before.strip_suffix('!')) {
			(Some((_alt, after)), Some(before)) => {
				out.push_str(before);
				rest = after;
			}
			(Some((text, after)), None) => {
				out.push_str(before);
				out.push_str(text);
				rest = after;
			}
			(None, _) => {
				out.push_str(before);
				out.push('[');
				rest = &from[1..];
			}
		}
	}
	out.push_str(rest);
	out
}

/// What was typed in the search field, when it names one issue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reference {
	pub key: String,
	/// The workspace of a URL. A bare key does not say.
	pub workspace: Option<String>,
}

/// Read `BIL-142`, or a Linear issue URL. Only the shape: `UTF-8` passes, and it
/// is Linear that says there is no such issue.
pub fn reference(text: &str) -> Option<Reference> {
	let text = text.trim();
	let (key, workspace) = match text.split_once("linear.app/") {
		Some(("https://" | "http://" | "", path)) => {
			let mut parts = path.split(['/', '?', '#']);
			let workspace = parts.next()?;
			if parts.next()? != "issue" {
				return None;
			}
			(parts.next()?, Some(workspace.to_owned()))
		}
		Some(_) => return None,
		None => (text, None),
	};
	is_key(key).then(|| Reference { key: key.to_ascii_uppercase(), workspace })
}

/// A team's key, a dash and a number.
pub fn is_key(text: &str) -> bool {
	let Some((team, number)) = text.split_once('-') else { return false };
	team.starts_with(|c: char| c.is_ascii_alphabetic())
		&& team.len() <= 10
		&& team.chars().all(|c| c.is_ascii_alphanumeric())
		&& (1..=7).contains(&number.len())
		&& number.chars().all(|c| c.is_ascii_digit())
}

impl Default for Client {
	fn default() -> Self {
		Self::new(ENDPOINT)
	}
}

impl Client {
	pub fn new(endpoint: impl Into<String>) -> Self {
		Self {
			endpoint: endpoint.into(),
			http: OnceLock::new(),
			key: Mutex::new(None),
			opening: tokio::sync::Mutex::new(()),
		}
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

	/// One issue by its key or its id, in any case. `None` when there is none.
	async fn issue(&self, key: &str, id: &str) -> Result<Option<ApiIssue>, LinearError> {
		#[derive(Deserialize)]
		struct Data {
			issue: ApiIssue,
		}
		let query = format!("query($id: String!) {{ issue(id: $id) {{ {ISSUE_FIELDS} }} }}");
		match self.query::<Data>(key, &query, json!({ "id": id })).await {
			Ok(data) => Ok(Some(data.issue)),
			Err(LinearError::NotFound) => Ok(None),
			Err(e) => Err(e),
		}
	}

	/// Issues by id. One Linear no longer has is not in the answer.
	async fn issues(&self, key: &str, ids: &[String]) -> Result<Vec<ApiIssue>, LinearError> {
		if ids.is_empty() {
			return Ok(Vec::new());
		}
		#[derive(Deserialize)]
		struct Data {
			issues: ApiIssues,
		}
		let query = format!(
			"query($ids: [ID!], $first: Int) {{
			   issues(first: $first, includeArchived: true, filter: {{ id: {{ in: $ids }} }}) {{
			     nodes {{ {ISSUE_FIELDS} }} }} }}"
		);
		let variables = json!({ "ids": ids, "first": ids.len() });
		Ok(self.query::<Data>(key, &query, variables).await?.issues.nodes)
	}

	/// Issues by key, archived ones too. **A key of no team here, or of no issue, is
	/// not in the answer**, which is how `UTF-8` is told from `BIL-8`.
	async fn named(&self, key: &str, names: &[&str]) -> Result<Vec<ApiIssue>, LinearError> {
		if names.is_empty() {
			return Ok(Vec::new());
		}
		#[derive(Deserialize)]
		struct Data {
			issues: ApiIssues,
		}
		let mut teams: BTreeMap<&str, Vec<u32>> = BTreeMap::new();
		for (team, number) in names.iter().filter_map(|name| name.split_once('-')) {
			if let Ok(number) = number.parse() {
				teams.entry(team).or_default().push(number);
			}
		}
		let of_team = |(team, numbers): (&&str, &Vec<u32>)| json!({ "team": { "key": { "eq": team } }, "number": { "in": numbers } });
		let filter = json!({ "or": teams.iter().map(of_team).collect::<Vec<_>>() });
		let query = format!(
			"query($filter: IssueFilter, $first: Int) {{
			   issues(first: $first, includeArchived: true, filter: $filter) {{
			     nodes {{ {ISSUE_FIELDS} }} }} }}"
		);
		let variables = json!({ "filter": filter, "first": names.len() });
		Ok(self.query::<Data>(key, &query, variables).await?.issues.nodes)
	}

	/// The open issues assigned to the key's owner, latest change first.
	async fn assigned(&self, key: &str) -> Result<Vec<ApiIssue>, LinearError> {
		#[derive(Deserialize)]
		struct Data {
			viewer: Viewer,
		}
		#[derive(Deserialize)]
		#[serde(rename_all = "camelCase")]
		struct Viewer {
			assigned_issues: ApiIssues,
		}
		let query = format!(
			"query($first: Int) {{ viewer {{ assignedIssues(first: $first, orderBy: updatedAt,
			   filter: {{ state: {{ type: {{ nin: [\"completed\", \"canceled\", \"duplicate\"] }} }} }}) {{
			     nodes {{ {ISSUE_FIELDS} }} }} }} }}"
		);
		let data: Data = self.query(key, &query, json!({ "first": RESULTS })).await?;
		Ok(data.viewer.assigned_issues.nodes)
	}

	/// The whole workspace, as Linear ranks it.
	async fn find(&self, key: &str, term: &str) -> Result<Vec<ApiIssue>, LinearError> {
		#[derive(Deserialize)]
		#[serde(rename_all = "camelCase")]
		struct Data {
			search_issues: ApiIssues,
		}
		let query = format!(
			"query($term: String!, $first: Int) {{
			   searchIssues(term: $term, first: $first) {{ nodes {{ {ISSUE_FIELDS} }} }} }}"
		);
		let data: Data = self.query(key, &query, json!({ "term": term, "first": RESULTS })).await?;
		Ok(data.search_issues.nodes)
	}

	fn remember(&self, account: String, key: Result<String, SecretError>) {
		*self.key.lock() = Some((account, key));
	}

	/// Drop the key held in memory, for a disconnect or a key that was refused.
	pub fn forget_key(&self) {
		*self.key.lock() = None;
	}

	fn remembered(&self, account: &str) -> Option<Result<String, SecretError>> {
		self.key.lock().as_ref().filter(|(of, _)| of == account).map(|(_, key)| key.clone())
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
		// Its code is `INPUT_ERROR`, which a malformed query has too.
		if error.message.starts_with("Entity not found") {
			return Err(LinearError::NotFound);
		}
		// An API error can quote the Authorization header. Neither the renderer nor
		// the agent may receive a key from the host (ADR-0094).
		return Err(LinearError::Unreachable("Linear could not complete the request.".into()));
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
		LinearError::RateLimited | LinearError::NotFound | LinearError::Unreachable(_) => {
			LinearState::Unreachable
		}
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

/// The connected workspace and its key, or the state that stands in the way.
enum Opened {
	Key(StoredConnection, String),
	Not(Option<StoredConnection>, LinearState, Option<String>),
}

/// Get what a request needs. With `again`, a keychain that refused is asked once
/// more, which can put its prompt on screen: only for something the human did.
async fn open(
	db: &Db,
	secrets: Arc<SecretStore>,
	client: &Client,
	again: bool,
) -> AppResult<Opened> {
	let _opening = client.opening.lock().await;
	let reader = db.clone();
	let Some(connection) = off_main(move || reader.read(stored)).await? else {
		return Ok(Opened::Not(None, LinearState::NotConnected, None));
	};
	let account = account(&connection.identity.workspace_id);
	let key = match client.remembered(&account) {
		Some(key) if key.is_ok() || !again => key,
		_ => {
			let of = connection.clone();
			let key = off_main(move || Ok(key_of(&secrets, &of))).await?;
			client.remember(account, key.clone());
			key
		}
	};
	Ok(match key {
		Ok(key) => Opened::Key(connection, key),
		Err(e) => {
			warn!(error = ?e, "could not read the stored Linear key");
			Opened::Not(Some(connection), LinearState::KeyUnavailable, Some(in_words(&e)))
		}
	})
}

/// What a request that failed leaves to say.
fn failed(client: &Client, e: &LinearError) -> (LinearState, Option<String>) {
	if *e == LinearError::Rejected {
		// It may have been replaced since: read it afresh next time.
		client.forget_key();
	}
	failure(e)
}

/// Whether the stored key still works, asked of Linear now.
pub async fn status(db: Db, secrets: Arc<SecretStore>, client: &Client) -> AppResult<LinearStatus> {
	let (connection, key) = match open(&db, secrets, client, true).await? {
		Opened::Key(connection, key) => (connection, key),
		Opened::Not(connection, state, message) => {
			return Ok(status_of(connection.as_ref(), state, message))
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
			let (state, message) = failed(client, &e);
			status_of(Some(&connection), state, message)
		}
	})
}

fn answer(state: LinearState, message: Option<String>, issues: Vec<Issue>) -> IssueAnswer {
	IssueAnswer { state, message, issues }
}

/// Link what the sessions in a scope name, then ask again about every issue linked
/// there, and keep the answer. With nothing to ask it asks nothing.
pub async fn refresh(
	db: Db,
	secrets: Arc<SecretStore>,
	client: &Client,
	scope: IssueScope,
	by_hand: bool,
	now: i64,
) -> AppResult<IssueAnswer> {
	let (reader, of) = (db.clone(), scope.clone());
	let asking = off_main(move || {
		let Some(connection) = reader.read(stored)? else { return Ok(None) };
		if let IssueScope::Session(id) = &of {
			issue_keys::remember_worktree(&reader, id, now)?;
		}
		reader.read(|conn| {
			let named = issue_keys::pending(conn, &connection.identity, &of, by_hand)?;
			let ids = issues::linked_ids(conn, &connection.identity.workspace_id, &of)?;
			Ok(Some((connection.identity.workspace_id, named, ids)))
		})
	})
	.await?;
	let (asked_of, named, ids) = match asking {
		None => return Ok(answer(LinearState::NotConnected, None, Vec::new())),
		// By hand it still opens the key: that button is also the way back from a
		// keychain that said no to a search.
		Some((_, named, ids)) if named.is_empty() && ids.is_empty() && !by_hand => {
			return Ok(answer(LinearState::Connected, None, Vec::new()))
		}
		Some(asking) => asking,
	};
	let (connection, key) = match open(&db, secrets, client, by_hand).await? {
		Opened::Key(connection, key) => (connection, key),
		Opened::Not(_, state, message) => return Ok(answer(state, message, Vec::new())),
	};
	if connection.identity.workspace_id != asked_of {
		// Another workspace was connected meanwhile, and these are not its keys.
		return Ok(answer(LinearState::Connected, None, Vec::new()));
	}
	let mut names: Vec<&str> = named.iter().map(|p| p.named.key.as_str()).collect();
	names.sort_unstable();
	names.dedup();
	// Together, and each kept by itself: a failure of one is not the other's.
	let (by_name, by_id) = tokio::join!(client.named(&key, &names), client.issues(&key, &ids));
	let workspace = connection.identity.workspace_id;
	let mut error = None;
	let mut described = |found: Result<Vec<ApiIssue>, LinearError>| -> Option<Vec<Issue>> {
		let found = found.map_err(|e| error.get_or_insert(e)).ok()?;
		Some(found.into_iter().map(|issue| issue.into_issue(&workspace, now)).collect())
	};
	let (by_name, by_id) = (described(by_name), described(by_id));
	off_main(move || {
		db.with_mut(|conn| {
			if let Some(found) = by_id {
				issues::store_refresh(conn, &workspace, &ids, &found)?;
			}
			if let Some(found) = by_name {
				issue_keys::settle(conn, &workspace, &named, &found)?;
			}
			Ok(())
		})
	})
	.await?;
	let (state, message) = match &error {
		Some(e) => failed(client, e),
		None => (LinearState::Connected, None),
	};
	Ok(answer(state, message, Vec::new()))
}

fn elsewhere(other: &str, connected: &str) -> String {
	format!("That issue is in linear.app/{other}. You are connected to {connected}.")
}

/// The id a session has when asked, or `None` once its terminal is gone.
pub type SessionNow = Arc<dyn Fn() -> Option<String> + Send + Sync>;

/// What became of an agent's `linkIssue` (F34).
#[derive(Debug)]
pub enum AgentLink {
	Linked(Issue),
	Already(Issue),
	/// The human unlinked it, and that holds.
	Dismissed(Issue),
	/// No link, and why, for the agent to read.
	Refused(String),
}

/// Link the issue an agent names to its session, once Linear has said it is one.
///
/// `session` is asked **after** Linear answers: a Codex session can take its own
/// id in between (ADR-0062), and either kind can end or be deleted. A link under
/// an id nobody has any more would never be shown nor cleaned up.
pub async fn link_for_agent(
	db: Db,
	secrets: Arc<SecretStore>,
	client: &Client,
	named: &str,
	session: SessionNow,
	now: i64,
) -> AppResult<AgentLink> {
	let refused = |why: &str| Ok(AgentLink::Refused(why.to_owned()));
	let Some(named) = reference(named.trim()) else {
		return refused("That is neither an issue key like BIL-142 nor the URL of a Linear issue.");
	};
	let (connection, key) = match open(&db, secrets, client, false).await? {
		Opened::Key(connection, key) => (connection, key),
		Opened::Not(None, ..) => {
			return refused(
				"Linear is not connected. The human connects it in factorai's Settings, under Integrations.",
			)
		}
		Opened::Not(_, _, message) => {
			return refused(message.as_deref().unwrap_or("factorai could not read its Linear key."))
		}
	};
	let Identity { workspace_id, workspace_key, workspace_name, .. } = connection.identity;
	if let Some(other) = named.workspace.filter(|w| !w.eq_ignore_ascii_case(&workspace_key)) {
		return refused(&elsewhere(&other, &workspace_name));
	}
	let issue = match client.issue(&key, &named.key).await {
		Ok(Some(issue)) => issue.into_issue(&workspace_id, now),
		Ok(None) => return refused(&format!("{workspace_name} has no issue {}.", named.key)),
		Err(e) => {
			let (_, message) = failed(client, &e);
			return refused(message.as_deref().unwrap_or("Linear did not answer."));
		}
	};
	off_main(move || {
		db.with_mut(|conn| {
			if stored(conn)?.map(|c| c.identity.workspace_id) != Some(workspace_id) {
				return refused("The human changed the Linear connection while you asked.");
			}
			let Some(id) = session() else {
				return refused("This session has ended.");
			};
			if issues::link(conn, &id, &issue, IssueSource::Agent, now)? {
				return Ok(AgentLink::Linked(issue));
			}
			Ok(if issues::is_dismissed(conn, &id, &issue)? {
				AgentLink::Dismissed(issue)
			} else {
				AgentLink::Already(issue)
			})
		})
	})
	.await
}

/// Find issues to link. Stores nothing.
pub async fn search(
	db: Db,
	secrets: Arc<SecretStore>,
	client: &Client,
	text: &str,
	now: i64,
) -> AppResult<IssueAnswer> {
	let (connection, key) = match open(&db, secrets, client, false).await? {
		Opened::Key(connection, key) => (connection, key),
		Opened::Not(_, state, message) => return Ok(answer(state, message, Vec::new())),
	};
	let Identity { workspace_id, workspace_key, workspace_name, .. } = &connection.identity;
	let text = text.trim();
	let found = match reference(text) {
		Some(Reference { workspace: Some(other), .. })
			if !other.eq_ignore_ascii_case(workspace_key) =>
		{
			let message = Some(elsewhere(&other, workspace_name));
			return Ok(answer(LinearState::Connected, message, Vec::new()));
		}
		Some(named) => match client.issue(&key, &named.key).await {
			Ok(Some(issue)) => Ok(vec![issue]),
			// Shaped like a key and not one, `UTF-8` say: a word to look for.
			Ok(None) if named.workspace.is_none() => client.find(&key, text).await,
			Ok(None) => Ok(Vec::new()),
			Err(e) => Err(e),
		},
		None if text.is_empty() => client.assigned(&key).await,
		None => client.find(&key, text).await,
	};
	Ok(match found {
		Ok(found) => {
			let found = found.into_iter().map(|issue| issue.into_issue(workspace_id, now));
			answer(LinearState::Connected, None, found.collect())
		}
		Err(e) => {
			let (state, message) = failed(client, &e);
			answer(state, message, Vec::new())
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
	let (name, kept) = (account(&identity.workspace_id), key.clone());
	let status = off_main(move || {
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
	.await?;
	if status.state == LinearState::Connected {
		client.remember(name, Ok(kept));
	}
	Ok(status)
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

	/// The body Linear sent for `issue(id: "XYZ-1")` on 2026-12-21.
	#[test]
	fn an_unknown_issue_is_not_an_outage() {
		let body = r#"{"errors":[{"message":"Entity not found: Issue",
			"extensions":{"type":"invalid input","code":"INPUT_ERROR","statusCode":400}}],"data":null}"#;
		assert_eq!(read(200, body), Err(LinearError::NotFound));
	}

	#[test]
	fn a_key_and_an_issue_url_name_an_issue() {
		let named = |text: &str| reference(text).map(|r| (r.key, r.workspace));
		let acme = Some("acme".to_owned());
		assert_eq!(named(" bil-142 "), Some(("BIL-142".into(), None)));
		assert_eq!(named("UTF-8"), Some(("UTF-8".into(), None)));
		for url in [
			"https://linear.app/acme/issue/BIL-142/rounding-is-off-by-a-cent",
			"https://linear.app/acme/issue/BIL-142",
			"linear.app/acme/issue/bil-142?x=1",
			"https://linear.app/acme/issue/BIL-142#comment-1",
		] {
			assert_eq!(named(url), Some(("BIL-142".into(), acme.clone())), "{url}");
		}
		for text in [
			"",
			"rounding",
			"BIL-",
			"-142",
			"142-142",
			"BIL-142 rounding",
			"https://linear.app/acme/project/BIL-142",
			"https://example.com/?u=linear.app/acme/issue/BIL-142",
		] {
			assert_eq!(named(text), None, "{text}");
		}
	}

	#[test]
	fn an_excerpt_is_plain_text_on_one_line() {
		let markdown = "## Steps\n\n1. Open **Billing**\n- see [the `total`](https://x.test)\n\n\
			![shot](https://x.test/a.png) [ ] left [as is]\n> off by a cent";
		assert_eq!(
			excerpt(markdown),
			"Steps Open Billing see the total [ ] left [as is] off by a cent"
		);
		let long = excerpt(&"é".repeat(500));
		assert_eq!(long.chars().count(), EXCERPT_CHARS + 1);
		assert!(long.ends_with('…'));
		assert_eq!(excerpt(""), "");
	}

	#[test]
	fn a_keychain_error_reads_as_a_sentence() {
		assert_eq!(
			in_words(&SecretError::Refused("it is locked".into())),
			"The keychain refused: it is locked."
		);
	}
}
