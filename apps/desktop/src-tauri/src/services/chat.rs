//! Conversation windows for F3. The index locates the file. A byte boundary
//! stays put while the agent appends, unlike a count from the end.
use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write as _};
use std::path::{Component, Path};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::ide::scope;
use super::jsonl::{tag_inner, title_display};
use super::reply_images::{self, Places};
use crate::agents::codex;
use crate::error::{AppError, AppResult};

const WINDOW: u64 = 1024 * 1024;
/// How far a window may widen to fill its page. Claude Code writes a tool's
/// image twice in one record, so a screenshot can be longer than `WINDOW` (F3).
const RECORD: u64 = 16 * WINDOW;
/// Messages on a page. Each one is parsed as Markdown.
const PAGE: usize = 24;
/// Rows on a page, tool calls included. Chat folds those into a line per run,
/// so a page cut at 24 rows of tools was a page with nothing to read (F3).
const ROWS: usize = 96;
/// Rows a page may reach so that it starts at a message. A run of tools cut in
/// two reads as two runs (F3).
const RUN: usize = 2 * ROWS;
const TEXT: usize = 16 * 1024;
const MAX_IMAGE: u64 = 8 * 1024 * 1024;
/// Where pasted images wait to be sent, in the app's data directory.
pub const PASTED_IMAGES: &str = "pasted-images";

/// A reference as the composer holds it. Unlike `ide::protocol::Mention` it
/// keeps whether a human picked it from outside the checkout (ADR-0121).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMention {
	pub path: String,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub line_start: Option<u32>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub line_end: Option<u32>,
	/// The alias reads a message queued before ADR-0121.
	#[serde(default, alias = "externalImage", skip_serializing_if = "std::ops::Not::not")]
	pub external: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatImage {
	path: String,
	external: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatImageBatch {
	images: Vec<ChatImage>,
	text: String,
	mentions: Vec<ChatMention>,
	pub staged: usize,
}

impl ChatImageBatch {
	pub fn submitting(&self) -> bool {
		self.staged == self.images.len()
	}

	/// An attachment paste is an entire quoted path. Revalidate the whole
	/// turn before each step so a bad later file cannot start a send (ADR-0104).
	pub fn step(&self, cwd: &Path) -> AppResult<String> {
		if !(1..=4).contains(&self.images.len())
			|| self.staged > self.images.len()
			|| self.mentions.len() + self.images.len() > 32
		{
			return Err(AppError::InvalidInput(
				"Attach up to four images and 32 items total.".into(),
			));
		}
		let submit = if self.text.trim().is_empty() && self.mentions.is_empty() {
			"\r".to_owned()
		} else {
			prompt(cwd, &self.text, &self.mentions)?
		};
		let mut roots = vec![cwd.to_path_buf()];
		if self.images.iter().any(|img| !img.external) {
			roots.extend(super::git::worktree_paths(&cwd.to_string_lossy()));
		}
		let mut step = submit;
		for (index, image) in self.images.iter().enumerate() {
			let invalid = || {
				AppError::InvalidInput("Choose a local PNG, JPEG or WebP image up to 8 MiB.".into())
			};
			let original = Path::new(&image.path);
			if !names_itself(original) {
				return Err(invalid());
			}
			let path = if image.external {
				dunce::canonicalize(original)?
			} else {
				scope::resolve_within_any(&roots, &image.path)?
			};
			let mime = match path
				.extension()
				.and_then(|e| e.to_str())
				.map(str::to_ascii_lowercase)
				.as_deref()
			{
				Some("png") => "image/png",
				Some("jpg" | "jpeg") => "image/jpeg",
				Some("webp") => "image/webp",
				_ => return Err(invalid()),
			};
			let name = path.to_str().ok_or_else(invalid)?;
			let metadata = path.metadata()?;
			if name.contains('"')
				|| name.chars().any(char::is_control)
				|| !metadata.is_file()
				|| metadata.len() > MAX_IMAGE
			{
				return Err(invalid());
			}
			let mut head = Vec::new();
			File::open(&path)?.take(16).read_to_end(&mut head)?;
			if super::files::sniff_image_mime(&head) != Some(mime) {
				return Err(invalid());
			}
			if index == self.staged {
				step = format!("\x1b[200~\"{name}\"\x1b[201~");
			}
		}
		Ok(step)
	}
}

/// What a send would refuse, asked before a message is left to wait for its turn
/// (ADR-0116). Images are told from files as `lib/chatImages.ts` tells them.
pub fn check(cwd: &Path, text: &str, items: &[ChatMention]) -> AppResult<()> {
	let is_image = |item: &&ChatMention| {
		let extension = Path::new(&item.path).extension().and_then(|e| e.to_str());
		item.line_start.is_none()
			&& item.line_end.is_none()
			&& extension.is_some_and(|e| {
				["png", "jpg", "jpeg", "webp"].iter().any(|known| e.eq_ignore_ascii_case(known))
			})
	};
	let (images, files): (Vec<_>, Vec<_>) = items.iter().partition(is_image);
	let mentions: Vec<_> = files.into_iter().cloned().collect();
	if images.is_empty() {
		return prompt(cwd, text, &mentions).map(drop);
	}
	let images = images
		.into_iter()
		.map(|item| ChatImage { path: item.path.clone(), external: item.external })
		.collect();
	ChatImageBatch { images, text: text.to_owned(), mentions, staged: 0 }.step(cwd).map(drop)
}

/// Give an image from the clipboard the file both CLIs need (ADR-0109).
/// Readable by this user alone, as a screenshot can show anything.
pub fn save_pasted_image(dir: &Path, base64: &str) -> AppResult<String> {
	let invalid = || AppError::InvalidInput("Paste a PNG, JPEG or WebP image up to 8 MiB.".into());
	if base64.len() as u64 > MAX_IMAGE.div_ceil(3) * 4 {
		return Err(invalid());
	}
	let bytes = B64.decode(base64).map_err(|_| invalid())?;
	let suffix = match super::files::sniff_image_mime(&bytes) {
		Some("image/png") => ".png",
		Some("image/jpeg") => ".jpg",
		Some("image/webp") => ".webp",
		_ => return Err(invalid()),
	};
	if bytes.len() as u64 > MAX_IMAGE {
		return Err(invalid());
	}
	std::fs::create_dir_all(dir)?;
	let mut file = tempfile::Builder::new().prefix("pasted-").suffix(suffix).tempfile_in(dir)?;
	file.write_all(&bytes)?;
	let (_, path) = file.keep().map_err(|e| AppError::Io(e.to_string()))?;
	path.into_os_string().into_string().map_err(|_| invalid())
}

/// Remove pasted images over a day old. A draft lives in the window, which can
/// outlast this process on a remote host, so a recent one may still be staged
/// (ADR-0109). One a queued message refers to stays (ADR-0116).
pub fn sweep_pasted_images(dir: &Path, queued: &HashSet<String>) {
	const DAY: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);
	for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
		let age = entry.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
		let path = entry.path();
		if age.is_some_and(|age| age > DAY) && !path.to_str().is_some_and(|p| queued.contains(p)) {
			let _ = std::fs::remove_file(path);
		}
	}
}

/// One verified step in a human answer (F3, ADR-0103). No arbitrary keys.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum QuestionInput {
	Choice(u8),
	Down,
	/// To the question before or after this one (ADR-0108).
	Previous,
	Next,
	/// Remove a custom answer that was given before (ADR-0108).
	Clear,
	Confirm,
	Text(String),
}

impl QuestionInput {
	pub fn bytes(&self, rollout: bool) -> AppResult<Vec<u8>> {
		match self {
			Self::Choice(n @ 1..=9) => Ok(vec![b'0' + *n]),
			Self::Down => Ok(b"\x1b[B".to_vec()),
			Self::Previous => Ok(b"\x1b[D".to_vec()),
			Self::Next => Ok(b"\x1b[C".to_vec()),
			// Codex has a key for its notes. Claude Code edits a line of text.
			Self::Clear => Ok(vec![if rollout { b'\t' } else { 0x15 }]),
			Self::Confirm => Ok(vec![b'\r']),
			Self::Text(text)
				if !text.trim().is_empty()
					&& text.len() <= 1024
					&& !text.chars().any(char::is_control) =>
			{
				Ok(format!("\x1b[200~{text}\x1b[201~").into_bytes())
			}
			_ => Err(AppError::InvalidInput("Check the selected answer.".into())),
		}
	}
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPage {
	rows: Vec<ChatRow>,
	before: Option<u64>,
	skipped: bool,
}

impl ChatPage {
	/// Say which images each reply names, of those that are there to show, so
	/// their frames join the page with it (F3, ADR-0125).
	pub fn find_images(&mut self, places: &Places) {
		let mut scope = None;
		for row in self.rows.iter_mut().filter(|row| row.kind == Kind::Assistant) {
			for (index, path) in reply_images::named(&row.text).into_iter().enumerate() {
				if scope.get_or_insert_with(|| places.scope()).find(&path).is_some() {
					row.images.push(ReplyImage { index, path });
				}
			}
		}
	}

	/// Whether an answer to this call is still wanted (ADR-0103). Claude Code
	/// can show a question before it records the call. That one has no ID, and
	/// only while the transcript does not end in a question (ADR-0106).
	pub fn takes_answer(&self, call_id: Option<&str>, rollout: bool) -> bool {
		let tool = if rollout { "request_user_input" } else { "AskUserQuestion" };
		let asked = self
			.rows
			.last()
			.filter(|row| row.kind == Kind::Call && row.name.as_deref() == Some(tool));
		match (call_id, asked) {
			(Some(id), Some(row)) => {
				!id.is_empty() && !row.truncated && row.call_id.as_deref() == Some(id)
			}
			(None, None) => !rollout,
			_ => false,
		}
	}
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
	User,
	Assistant,
	Call,
	Result,
	Notice,
	/// Where a turn ended. Nothing to read: it says when the rows before it
	/// stopped being work in progress (F3, ADR-0111).
	End,
}

/// How the background task in a notice ended. `Update` is news of one that has
/// not, so it never claims success (F3).
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Task {
	Completed,
	Failed,
	Stopped,
	Update,
}

impl Task {
	fn of(notification: &str) -> Self {
		let inner = |tag| tag_inner(notification, tag).unwrap_or_default().trim();
		match inner("status") {
			// A sub-agent that pauses for its own tasks is reported as completed.
			"completed" if inner("summary").ends_with("is waiting on its own background work") => {
				Self::Update
			}
			"completed" => Self::Completed,
			"failed" => Self::Failed,
			"killed" | "stopped" => Self::Stopped,
			_ => Self::Update,
		}
	}
}

/// An image a reply names (ADR-0125): its place among them, which `read_image`
/// takes, and its path as the agent wrote it.
#[derive(Debug, Serialize, PartialEq)]
struct ReplyImage {
	index: usize,
	path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatRow {
	key: String,
	kind: Kind,
	#[serde(skip_serializing_if = "Option::is_none")]
	image_count: Option<usize>,
	/// Only on an agent's reply, and only once `find_images` looked.
	#[serde(skip_serializing_if = "Vec::is_empty")]
	images: Vec<ReplyImage>,
	timestamp: Option<String>,
	text: String,
	name: Option<String>,
	call_id: Option<String>,
	failed: bool,
	truncated: bool,
	/// What an edit changed, as unified diff hunks. Only on its result.
	#[serde(skip_serializing_if = "Option::is_none")]
	patch: Option<String>,
	/// Only on the notice of a background task.
	#[serde(skip_serializing_if = "Option::is_none")]
	task: Option<Task>,
	/// How long the turn took, as its CLI counted it. Only on an end.
	#[serde(skip_serializing_if = "Option::is_none")]
	duration_ms: Option<u64>,
	/// The human stopped the turn. Only on an end.
	#[serde(skip_serializing_if = "std::ops::Not::not")]
	interrupted: bool,
}

fn clipped(mut text: String, limit: usize) -> String {
	text.truncate(text.floor_char_boundary(limit));
	text
}

fn detail(value: &Value) -> String {
	match value {
		Value::String(s) => s.clone(),
		Value::Null => String::new(),
		other => other.to_string(),
	}
}

/// A tool's input cut to size, still JSON when it was JSON. Cutting the encoded
/// object loses every field after a long one, and a `Write` can name its file
/// after the contents. Shorten the long fields instead.
fn short_input(text: String) -> String {
	const LONG: usize = 1024;
	if text.len() <= TEXT {
		return text;
	}
	if let Ok(Value::Object(mut fields)) = serde_json::from_str(&text) {
		let long = |v: &Value| v.as_str().is_some_and(|s| s.len() > LONG);
		// Half the budget, because a line break takes two bytes in JSON.
		let share = TEXT / 2 / fields.values().filter(|v| long(v)).count().max(1);
		for field in fields.values_mut().filter(|v| long(v)) {
			*field = clipped(detail(field), share).into();
		}
		let short = Value::Object(fields).to_string();
		if short.len() <= TEXT {
			return short;
		}
	}
	clipped(text, TEXT)
}

/// The hunks Claude Code records beside an applied edit. They carry the line
/// numbers and the context that the call's own strings do not.
fn applied_patch(result: &Value) -> Option<String> {
	let hunks = result["structuredPatch"].as_array().filter(|h| !h.is_empty())?;
	let mut patch = String::new();
	for hunk in hunks {
		let n = |key: &str| hunk[key].as_u64().unwrap_or_default();
		let (old, new) = (n("oldStart"), n("newStart"));
		writeln!(patch, "@@ -{old},{} +{new},{} @@", n("oldLines"), n("newLines")).ok()?;
		for line in hunk["lines"].as_array()? {
			writeln!(patch, "{}", line.as_str()?).ok()?;
		}
	}
	Some(patch)
}

/// Codex records no failure flag. It opens the output with what happened.
fn codex_failed(output: &str) -> bool {
	let head = output.split("Output:").next().unwrap_or_default();
	head.starts_with("Script failed")
		|| head.lines().take(6).any(|line| {
			["Exit code: ", "Process exited with code "]
				.iter()
				.filter_map(|label| line.strip_prefix(label))
				.any(|code| code.trim() != "0")
		})
}

/// What answered the call `id`: text, or blocks that can hold images.
fn output_of<'a>(record: &'a Value, rollout: bool, id: &Value) -> &'a Value {
	if rollout {
		return &record["payload"]["output"];
	}
	let blocks = record["message"]["content"].as_array();
	blocks
		.into_iter()
		.flatten()
		.find(|b| b["type"] == "tool_result" && b["tool_use_id"] == *id)
		.map_or(&Value::Null, |b| &b["content"])
}

/// The base64 of an image the transcript itself holds. A remote one has none,
/// and Chat never fetches it (F3).
fn embedded(block: &Value) -> Option<&str> {
	match block["type"].as_str()? {
		"image" => block["source"]["data"].as_str(),
		"input_image" | "output_image" => {
			let (head, data) = block["image_url"].as_str()?.split_once(";base64,")?;
			head.starts_with("data:").then_some(data)
		}
		_ => None,
	}
}

fn images(content: &Value) -> impl Iterator<Item = &str> {
	content.as_array().into_iter().flatten().filter_map(embedded)
}

/// What reaches Claude Code while it works is an attachment and never becomes
/// a turn. `isMeta` marks what other agents and the CLI itself put there.
fn queued(record: &Value, rollout: bool) -> Option<&Value> {
	Some(&record["attachment"]).filter(|a| {
		!rollout
			&& record["type"] == "attachment"
			&& a["type"] == "queued_command"
			&& a["isMeta"] != true
			&& matches!(a["origin"]["kind"].as_str(), Some("human" | "task-notification"))
	})
}

/// What a message says: text, or blocks that can hold images.
fn content_of(record: &Value, rollout: bool) -> &Value {
	let message = &record[if rollout { "payload" } else { "message" }]["content"];
	queued(record, rollout).map_or(message, |a| &a["prompt"])
}

// Only visible message blocks belong in Chat. Unknown blocks may carry
// private reasoning in a field that also happens to be called "text".
// `pictured` content has its images shown beside it, so only one that cannot
// be shown keeps a placeholder.
fn visible_text(content: &Value, pictured: bool) -> String {
	let Some(blocks) = content.as_array() else {
		return content.as_str().unwrap_or_default().into();
	};
	// Both CLIs include their own image labels in the prompt. Codex also
	// wraps each image in separate tags naming a temporary clipboard file.
	let labelled = blocks.iter().any(|b| {
		matches!(b["type"].as_str(), Some("text" | "input_text"))
			&& b["text"]
				.as_str()
				.is_some_and(|s| !s.starts_with("<image ") && s.contains("[Image #"))
	});
	blocks
		.iter()
		.enumerate()
		.filter_map(|(i, block)| match block["type"].as_str() {
			Some("input_text")
				if block["text"].as_str().is_some_and(|s| {
					(s.starts_with("<image ")
						&& s.ends_with('>')
						&& blocks.get(i + 1).is_some_and(|b| b["type"] == "input_image"))
						|| (s == "</image>" && i > 0 && blocks[i - 1]["type"] == "input_image")
				}) =>
			{
				None
			}
			Some("text" | "input_text" | "output_text") | None => block["text"].as_str(),
			Some("image" | "input_image" | "output_image")
				if !labelled && !(pictured && embedded(block).is_some()) =>
			{
				Some("[Image]")
			}
			_ => None,
		})
		.collect::<Vec<_>>()
		.join("\n")
}

/// Claude Code keeps its own messages, and the commands the human ran with what
/// they printed, as user turns in marker tags. Say what each one is (F3).
/// `None` means the human typed the text as it stands.
fn marked_turn(text: &str, origin: &Value) -> Option<(Kind, String)> {
	let inner = |tag| {
		let raw = tag_inner(text, tag).unwrap_or_default().trim();
		raw.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
	};
	let output = |out, err| {
		let printed = [inner(out), inner(err)];
		let printed: Vec<_> = printed.into_iter().filter(|s| !s.is_empty()).collect();
		Some((Kind::Result, printed.join("\n")))
	};
	let (tag, _) = text.strip_prefix('<')?.split_once('>')?;
	match tag {
		"command-name" | "command-message" | "bash-input" => {
			title_display(text).map(|typed| (Kind::User, typed))
		}
		// Newer transcripts say who sent a turn. A human can paste any of these.
		_ if origin["kind"] == "human" => None,
		"task-notification" => {
			let summary = inner("summary");
			let known = !summary.is_empty();
			Some((Kind::Notice, if known { summary } else { "Background task update".into() }))
		}
		"bash-stdout" | "bash-stderr" => output("bash-stdout", "bash-stderr"),
		"local-command-stdout" | "local-command-stderr" => {
			output("local-command-stdout", "local-command-stderr")
		}
		_ => None,
	}
}

fn project(line: &[u8], offset: u64, rollout: bool) -> Vec<ChatRow> {
	let Ok(record) = serde_json::from_slice::<Value>(line) else { return vec![] };
	let msg = &record[if rollout { "payload" } else { "message" }];
	let queued = queued(&record, rollout);
	let content = content_of(&record, rollout);
	let mut rows = Vec::new();
	let mut add = |kind, text: String, name: &Value, id: &Value, failed| {
		let image_count = match kind {
			Kind::User => images(content).count(),
			Kind::Result => images(output_of(&record, rollout, id)).count(),
			_ => 0,
		};
		let patch =
			(kind == Kind::Result).then(|| applied_patch(&record["toolUseResult"])).flatten();
		let truncated = text.len() > TEXT || patch.as_ref().is_some_and(|p| p.len() > TEXT);
		let text = if kind == Kind::Call { short_input(text) } else { clipped(text, TEXT) };
		let row = ChatRow {
			key: format!("{offset}:{}", rows.len()),
			kind,
			image_count: (image_count > 0).then_some(image_count),
			images: vec![],
			timestamp: record["timestamp"].as_str().map(|s| clipped(s.into(), 64)),
			truncated,
			text,
			patch: patch.map(|p| clipped(p, TEXT)),
			name: name.as_str().map(|s| clipped(s.into(), 128)),
			call_id: id.as_str().map(|s| clipped(s.into(), 256)),
			failed,
			task: None,
			duration_ms: None,
			interrupted: false,
		};
		rows.push(row);
	};
	// Each CLI writes one record when a turn is over, with the time it counted
	// when it counted one. Codex writes another when the human stops a turn.
	// Its count is not read: an interruption is timed alike for both CLIs
	// (ADR-0111).
	let ended = if rollout {
		// A turn inside another one names a root that is not itself.
		let root = &msg["root_turn_id"];
		let whole = record["type"] == "event_msg" && (root.is_null() || *root == msg["turn_id"]);
		match msg["type"].as_str() {
			Some("task_complete") if whole => Some((msg["duration_ms"].as_u64(), false)),
			Some("turn_aborted") if whole && msg["reason"] == "interrupted" => Some((None, true)),
			_ => None,
		}
	} else {
		(record["type"] == "system" && record["subtype"] == "turn_duration")
			.then(|| (record["durationMs"].as_u64(), false))
	};
	if let Some((duration, interrupted)) = ended {
		add(Kind::End, String::new(), &Value::Null, &Value::Null, false);
		if let Some(row) = rows.last_mut() {
			row.duration_ms = duration;
			row.interrupted = interrupted;
		}
		return rows;
	}

	if rollout {
		if record["type"] != "response_item" {
			return rows;
		}
		let item = msg;
		match item["type"].as_str() {
			Some("message") => (),
			Some("function_call" | "custom_tool_call") => {
				let input = item.get("arguments").unwrap_or(&item["input"]);
				add(Kind::Call, detail(input), &item["name"], &item["call_id"], false);
				return rows;
			}
			Some("function_call_output" | "custom_tool_call_output") => {
				let output = &item["output"];
				let text =
					if output.is_array() { visible_text(output, true) } else { detail(output) };
				let failed = codex_failed(&text);
				add(Kind::Result, text, &Value::Null, &item["call_id"], failed);
				return rows;
			}
			_ => return rows,
		}
	} else if record["isMeta"] == true
		|| record["isCompactSummary"] == true
		|| !(queued.is_some() || matches!(record["type"].as_str(), Some("assistant" | "user")))
	{
		return rows;
	}
	// Codex marks an interruption in a message: the developer's under its
	// multi-agent runtime, the user's otherwise.
	let aborted = |text: &str| rollout && content.is_array() && text.starts_with("<turn_aborted>");
	let kind = match msg["role"].as_str() {
		Some("user") => Kind::User,
		Some("assistant") => Kind::Assistant,
		_ if queued.is_some() => Kind::User,
		Some("developer") if aborted(&visible_text(content, true)) => Kind::Notice,
		_ => return rows,
	};
	let user = kind == Kind::User;
	let text = visible_text(content, user);
	if kind == Kind::Notice || (user && aborted(&text)) {
		// The turn ends in an event of its own, which Codex writes whether or
		// not it writes this marker.
		add(Kind::Notice, "Turn interrupted".into(), &Value::Null, &Value::Null, false);
		return rows;
	}
	if user {
		if rollout && codex::is_injected_context(&text) {
			return rows;
		}
		if content.is_array()
			&& matches!(
				text.as_str(),
				"[Request interrupted by user for tool use]" | "[Request interrupted by user]"
			) {
			add(Kind::Notice, "Turn interrupted".into(), &Value::Null, &Value::Null, false);
			add(Kind::End, String::new(), &Value::Null, &Value::Null, false);
			if let Some(row) = rows.last_mut() {
				row.interrupted = true;
			}
			return rows;
		}
		let origin = &queued.unwrap_or(&record)["origin"];
		if let Some((kind, said)) = (!rollout).then(|| marked_turn(&text, origin)).flatten() {
			let task = (kind == Kind::Notice).then(|| Task::of(&text));
			if !said.is_empty() {
				add(kind, said, &Value::Null, &Value::Null, false);
			}
			if let Some(row) = rows.last_mut() {
				row.task = task;
			}
			return rows;
		}
	}
	if !text.trim().is_empty() || (user && images(content).next().is_some()) {
		add(kind, text, &Value::Null, &Value::Null, false);
	}
	if let Some(blocks) = content.as_array() {
		for block in blocks {
			match block["type"].as_str() {
				Some("tool_use") => {
					add(Kind::Call, detail(&block["input"]), &block["name"], &block["id"], false);
				}
				Some("tool_result") => {
					add(
						Kind::Result,
						visible_text(&block["content"], true),
						&Value::Null,
						&block["tool_use_id"],
						block["is_error"] == true,
					);
				}
				_ => continue,
			}
		}
	}
	rows
}

pub fn read(path: &Path, rollout: bool, before: Option<u64>) -> AppResult<ChatPage> {
	let mut file = File::open(path)?;
	let length = file.metadata()?.len();
	let end = before.unwrap_or(length).min(length);
	let mut window = WINDOW;
	loop {
		let (page, full) = read_window(&mut file, rollout, end, window)?;
		if full || page.before.is_none() || window >= RECORD {
			return Ok(page);
		}
		window *= 4;
	}
}

/// The page that ends at `end`, and whether it stopped because it was full and
/// not because the window ran out.
fn read_window(
	file: &mut File,
	rollout: bool,
	end: u64,
	window: u64,
) -> AppResult<(ChatPage, bool)> {
	let start = end.saturating_sub(window);
	file.seek(SeekFrom::Start(start))?;
	let mut buf = vec![0; (end - start) as usize];
	file.read_exact(&mut buf)?;
	let mut rows = Vec::new();
	let mut messages = 0;
	let mut skipped = false;
	let mut full = false;
	let mut cursor = end;
	for line in buf.rsplit(|b| *b == b'\n') {
		let offset = cursor - line.len() as u64;
		// Defer the partial record to the previous window. Make progress even
		// when a single base64 image spans the entire read budget.
		if offset == start && start > 0 {
			if cursor == end {
				cursor = start;
				skipped = true;
			}
			break;
		}
		let mut batch = project(line, offset, rollout);
		if !rows.is_empty() && rows.len() + batch.len() > RUN {
			full = true;
			break;
		}
		if batch.len() > RUN {
			batch.truncate(RUN);
			skipped = true;
		}
		// A record holds one message at most, and it comes before its calls. The
		// end of a turn is no message: it stays with the rows it ends.
		let message =
			batch.first().is_some_and(|r| !matches!(r.kind, Kind::Call | Kind::Result | Kind::End));
		messages += usize::from(message);
		rows.extend(batch.into_iter().rev());
		cursor = offset.saturating_sub(1);
		if message && (messages == PAGE || rows.len() >= ROWS) {
			full = true;
			break;
		}
	}
	rows.reverse();
	Ok((ChatPage { rows, before: (cursor > 0).then_some(cursor), skipped }, full))
}

/// One image of a message or a tool's result, as a `data:` URL. The page holds
/// none of them, so each is read on its own (F3). `key` is the row's. What the
/// human sent and a tool returned is in the transcript. What a reply names is
/// on the disk, and only a path the reply itself has is ever read (ADR-0125).
pub fn read_image(
	path: &Path,
	rollout: bool,
	key: &str,
	index: usize,
	places: &Places,
) -> AppResult<String> {
	let missing = || AppError::NotFound("this image in the transcript".into());
	let offset =
		key.split_once(':').and_then(|(offset, _)| offset.parse().ok()).ok_or_else(missing)?;
	let mut file = File::open(path)?;
	file.seek(SeekFrom::Start(offset))?;
	let mut line = Vec::new();
	BufReader::new(file).take(RECORD).read_until(b'\n', &mut line)?;
	let row = project(&line, offset, rollout)
		.into_iter()
		.find(|row| {
			matches!(row.kind, Kind::User | Kind::Assistant | Kind::Result) && row.key == key
		})
		.ok_or_else(missing)?;
	if row.kind == Kind::Assistant {
		let named = reply_images::named(&row.text).into_iter().nth(index).ok_or_else(missing)?;
		let file = places.scope().find(&named).ok_or_else(missing)?;
		let file = file.to_str().ok_or_else(missing)?;
		let image = super::files::read_image(file, Some(MAX_IMAGE as usize))?;
		return Ok(format!("data:{};base64,{}", image.mime, image.base64));
	}
	let record: Value = serde_json::from_slice(&line)?;
	let content = if row.kind == Kind::User {
		content_of(&record, rollout)
	} else {
		output_of(&record, rollout, &row.call_id.into())
	};
	let data = images(content).nth(index).ok_or_else(missing)?;
	// The bytes name the format, not the label beside them. 24 characters hold
	// every signature.
	let head = data.get(..24).and_then(|head| B64.decode(head).ok()).unwrap_or_default();
	let mime = super::files::sniff_image_mime(&head)
		.ok_or_else(|| AppError::InvalidInput("not a displayable image".into()))?;
	Ok(format!("data:{mime};base64,{data}"))
}

/// Whether a path chosen outside the checkout says plainly what it is: no step
/// up, and no link that could lead elsewhere (ADR-0104).
fn names_itself(path: &Path) -> bool {
	path.is_absolute()
		&& !path.components().any(|c| c == Component::ParentDir)
		&& !path.is_symlink()
}

/// Build one F3 paste. Never allow a filename or pasted text to terminate
/// the bracket, emit a key sequence or introduce a second submit.
pub fn prompt(cwd: &Path, text: &str, mentions: &[ChatMention]) -> AppResult<String> {
	if mentions.len() > 32 {
		return Err(AppError::InvalidInput("Attach at most 32 items.".into()));
	}
	let mut body = text.replace("\r\n", "\n");
	if body.trim().is_empty() && mentions.is_empty() {
		return Err(AppError::InvalidInput("Write a message or attach a file.".into()));
	}
	if body.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
		return Err(AppError::InvalidInput("Remove control characters from the message.".into()));
	}
	if !mentions.is_empty() {
		let mut roots = vec![cwd.to_path_buf()];
		if mentions.iter().any(|item| !item.external) {
			roots.extend(super::git::worktree_paths(&cwd.to_string_lossy()));
		}
		for mention in mentions {
			// Only the native picker and a native drop set `external` (ADR-0121).
			let path = if mention.external {
				let refused = || AppError::InvalidInput(format!("Cannot attach {}", mention.path));
				let original = Path::new(&mention.path);
				if !names_itself(original) {
					return Err(refused());
				}
				dunce::canonicalize(original).map_err(|_| refused())?
			} else {
				scope::resolve_within_any(&roots, &mention.path)?
			};
			let range = match (mention.line_start, mention.line_end) {
				(None, None) => String::new(),
				(Some(a), Some(b)) if a > 0 && b >= a && path.is_file() => {
					if a == b {
						format!("#L{a}")
					} else {
						format!("#L{a}-{b}")
					}
				}
				_ => {
					return Err(AppError::InvalidInput("Check the selected file and lines.".into()))
				}
			};
			if !path.is_file() && !path.is_dir() {
				return Err(AppError::InvalidInput(format!("Cannot attach {}", path.display())));
			}
			let relative = path.strip_prefix(cwd).unwrap_or(&path);
			let name = relative.to_str().ok_or_else(|| {
				AppError::InvalidInput("The attachment path is not UTF-8.".into())
			})?;
			if name.chars().any(char::is_control) {
				return Err(AppError::InvalidInput(
					"The attachment path contains control characters.".into(),
				));
			}
			if !body.is_empty() {
				body.push('\n');
			}
			body.push('@');
			if name.contains([' ', '"']) {
				body.push_str(&serde_json::to_string(name)?);
			} else {
				body.push_str(if name.is_empty() { "." } else { name });
			}
			body.push_str(&range);
		}
	}
	if body.len() > 64 * 1024 {
		return Err(AppError::InvalidInput(
			"Shorten the message and attachments to 64 KiB.".into(),
		));
	}
	Ok(format!("\x1b[200~{body}\x1b[201~\r"))
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;
	use std::io::Write;
	#[test]
	fn only_the_latest_unanswered_question_is_current() -> AppResult<()> {
		let mut file = tempfile::NamedTempFile::new()?;
		let call = json!({"type":"assistant","message":{"role":"assistant","content":[
			{"type":"tool_use","id":"ask-1","name":"AskUserQuestion","input":{"questions":[]}}
		]}});
		writeln!(file, "{call}")?;
		let page = read(file.path(), false, None)?;
		assert!(page.takes_answer(Some("ask-1"), false));
		assert!(!page.takes_answer(Some("old"), false));
		assert!(!page.takes_answer(Some("ask-1"), true));
		// A recorded question always needs its ID.
		assert!(!page.takes_answer(None, false));
		let result = json!({"type":"user","message":{"role":"user","content":[
			{"type":"tool_result","tool_use_id":"ask-1","content":"a"}
		]}});
		writeln!(file, "{result}")?;
		let page = read(file.path(), false, None)?;
		assert!(!page.takes_answer(Some("ask-1"), false));
		// The next one can be on screen with nothing written (ADR-0106).
		assert!(page.takes_answer(None, false));
		let call = json!({"type":"response_item","payload":{
			"type":"function_call","call_id":"c","name":"request_user_input","arguments":"{}"
		}});
		writeln!(file, "{call}")?;
		let page = read(file.path(), true, None)?;
		assert!(page.takes_answer(Some("c"), true));
		assert!(!page.takes_answer(None, true));
		Ok(())
	}

	#[test]
	fn question_text_cannot_submit_or_escape() -> AppResult<()> {
		use QuestionInput::*;
		for input in [
			Choice(0),
			Choice(10),
			Text("  ".into()),
			Text("one\rtwo".into()),
			Text("a\nb".into()),
			Text("\x1b[201~".into()),
			Text("x".repeat(1025)),
		] {
			assert!(input.bytes(false).is_err());
		}
		assert_eq!(Choice(2).bytes(false)?, b"2");
		assert_eq!(Text("test".into()).bytes(false)?, b"\x1b[200~test\x1b[201~");
		assert_eq!(Previous.bytes(true)?, b"\x1b[D");
		assert_eq!(Next.bytes(true)?, b"\x1b[C");
		assert_eq!(Clear.bytes(false)?, b"\x15");
		assert_eq!(Clear.bytes(true)?, b"\t");
		Ok(())
	}

	#[test]
	fn image_turn_quotes_paths_separately_and_only_submits_once() -> AppResult<()> {
		let dir = tempfile::tempdir()?;
		let cwd = dunce::canonicalize(dir.path())?;
		let local = cwd.join("with spaces.PNG");
		let second = cwd.join("detail.jpg");
		std::fs::write(&local, b"\x89PNG\r\n\x1a\n")?;
		std::fs::write(&second, b"\xff\xd8\xff")?;
		let mut batch = ChatImageBatch {
			images: vec![
				ChatImage { path: local.display().to_string(), external: false },
				ChatImage { path: second.display().to_string(), external: false },
			],
			text: "Compare".into(),
			mentions: vec![],
			staged: 0,
		};
		for (i, path) in [local, second].iter().enumerate() {
			batch.staged = i;
			assert_eq!(batch.step(&cwd)?, format!("\x1b[200~\"{}\"\x1b[201~", path.display()));
			assert!(!batch.submitting());
		}
		batch.staged = 2;
		assert!(batch.submitting());
		assert_eq!(batch.step(&cwd)?, "\x1b[200~Compare\x1b[201~\r");
		batch.text.clear();
		assert_eq!(batch.step(&cwd)?, "\r");
		batch.staged = 3;
		assert!(batch.step(&cwd).is_err());
		Ok(())
	}

	#[test]
	fn image_turn_refuses_unsafe_or_missing_files_before_the_first_paste() -> AppResult<()> {
		let dir = tempfile::tempdir()?;
		let cwd = dir.path().join("repo");
		std::fs::create_dir(&cwd)?;
		let outside = dir.path().join("ui.png");
		let first = cwd.join("report.webp");
		std::fs::write(&first, b"RIFF1234WEBP")?;
		let mut batch = ChatImageBatch {
			images: vec![
				ChatImage { path: first.display().to_string(), external: false },
				ChatImage { path: outside.display().to_string(), external: true },
			],
			text: "Review".into(),
			mentions: vec![],
			staged: 0,
		};
		for contents in [b"not an image".as_slice(), b"\xff\xd8\xff"] {
			std::fs::write(&outside, contents)?;
			assert!(batch.step(&cwd).is_err());
		}
		std::fs::write(&outside, b"\x89PNG\r\n\x1a\n")?;
		batch.step(&cwd)?;
		batch.images[1].external = false;
		assert!(batch.step(&cwd).is_err());
		batch.images[1].external = true;
		batch.text = "Review\x1b[201~".into();
		assert!(batch.step(&cwd).is_err());
		batch.text.clear();
		batch.mentions.push(ChatMention {
			path: outside.display().to_string(),
			line_start: None,
			line_end: None,
			external: false,
		});
		assert!(batch.step(&cwd).is_err());
		batch.mentions.clear();
		#[cfg(unix)]
		{
			let link = cwd.join("fake.png");
			std::os::unix::fs::symlink(&outside, &link)?;
			batch.images[1].path = link.display().to_string();
			assert!(batch.step(&cwd).is_err());
			batch.images[1].path = outside.display().to_string();
		}
		std::fs::OpenOptions::new().write(true).open(&outside)?.set_len(MAX_IMAGE + 1)?;
		assert!(batch.step(&cwd).is_err());
		std::fs::remove_file(outside)?;
		assert!(batch.step(&cwd).is_err());
		Ok(())
	}

	#[test]
	fn a_message_that_cannot_be_sent_is_refused_before_it_waits() -> AppResult<()> {
		let dir = tempfile::tempdir()?;
		let cwd = dunce::canonicalize(dir.path())?;
		std::fs::write(cwd.join("notes.md"), "x")?;
		std::fs::write(cwd.join("shot.PNG"), b"\x89PNG\r\n\x1a\n")?;
		let item = |name: &str| ChatMention {
			path: cwd.join(name).display().to_string(),
			line_start: None,
			line_end: None,
			external: false,
		};
		check(&cwd, "Read this", &[item("notes.md"), item("shot.PNG")])?;
		check(&cwd, "", &[item("shot.PNG")])?;
		for text in ["  ", "Red \x1b[31mlog", "x".repeat(64 * 1024 + 1).as_str()] {
			assert!(check(&cwd, text, &[]).is_err());
		}
		assert!(check(&cwd, "Read", &[item("gone.md")]).is_err());
		assert!(check(&cwd, "Look", &[item("gone.png")]).is_err());
		assert!(check(&cwd, "Look", &vec![item("shot.PNG"); 5]).is_err());
		assert!(check(&cwd, "Read", &vec![item("notes.md"); 33]).is_err());
		Ok(())
	}

	#[test]
	fn a_draft_and_its_references_are_one_paste() -> AppResult<()> {
		let dir = tempfile::tempdir()?;
		let cwd = dunce::canonicalize(dir.path())?;
		let path = cwd.join("menu item.ts");
		std::fs::write(&path, "x")?;
		let mention = ChatMention {
			path: path.display().to_string(),
			line_start: Some(1),
			line_end: Some(3),
			external: false,
		};
		assert_eq!(
			prompt(&cwd, "Read\r\nthis", &[mention])?,
			"\x1b[200~Read\nthis\n@\"menu item.ts\"#L1-3\x1b[201~\r"
		);
		for text in ["  ", "paste\x1b[201~", "one\rtwo", "\u{009b}201~", &"x".repeat(65537)] {
			assert!(prompt(&cwd, text, &[]).is_err());
		}
		Ok(())
	}

	#[test]
	fn removed_and_outside_files_refuse_the_whole_draft() -> AppResult<()> {
		let dir = tempfile::tempdir()?;
		let cwd = dir.path().join("repo");
		std::fs::create_dir(&cwd)?;
		let outside = dir.path().join("outside");
		std::fs::write(&outside, "x")?;
		let mention = |path: &Path| ChatMention {
			path: path.display().to_string(),
			line_start: None,
			line_end: None,
			external: false,
		};
		assert!(prompt(&cwd, "Review", &[mention(&cwd), mention(&outside)]).is_err());
		assert!(prompt(&cwd, "Review", &[mention(&cwd.join("gone"))]).is_err());
		#[cfg(unix)]
		{
			let link = cwd.join("link");
			std::os::unix::fs::symlink(&outside, &link)?;
			assert!(prompt(&cwd, "Review", &[mention(&link)]).is_err());
		}
		Ok(())
	}

	#[test]
	fn a_file_the_human_chose_outside_the_checkout_is_sent_by_its_full_path() -> AppResult<()> {
		let dir = tempfile::tempdir()?;
		let dir = dunce::canonicalize(dir.path())?;
		let cwd = dir.join("repo");
		std::fs::create_dir(&cwd)?;
		std::fs::write(cwd.join("README.md"), "x")?;
		let file = dir.join("statement.csv");
		std::fs::write(&file, "x")?;
		let item = |path: &Path, external| ChatMention {
			path: path.display().to_string(),
			line_start: None,
			line_end: None,
			external,
		};
		let mixed = [item(&file, true), item(&cwd.join("README.md"), false)];
		assert_eq!(
			prompt(&cwd, "Compare", &mixed)?,
			format!("\x1b[200~Compare\n@{}\n@README.md\x1b[201~\r", file.display())
		);
		check(&cwd, "Compare", &mixed)?;
		prompt(&cwd, "List it", &[item(&dir, true)])?;
		let up = cwd.join("..").join("statement.csv");
		for path in [Path::new("statement.csv"), &up, &dir.join("gone.csv")] {
			assert!(prompt(&cwd, "Read", &[item(path, true)]).is_err(), "{}", path.display());
		}
		#[cfg(unix)]
		{
			let link = dir.join("link.csv");
			std::os::unix::fs::symlink(&file, &link)?;
			assert!(prompt(&cwd, "Read", &[item(&link, true)]).is_err());
		}
		Ok(())
	}

	#[test]
	fn claude_separates_tools_from_the_human_and_discards_reasoning() {
		let record = json!({"type":"assistant","message":{"role":"assistant","content":[
			{"type":"thinking","thinking":"private"},
			{"type":"text","text":"Checking"},
			{"type":"tool_use","id":"c","name":"Read","input":{"file_path":"a.rs"}}
		]}});
		let rows = project(record.to_string().as_bytes(), 5, false);
		assert_eq!(rows.len(), 2);
		assert_eq!(rows[0].text, "Checking");
		assert_eq!(rows[1].name.as_deref(), Some("Read"));
		let result = json!({"type":"user","message":{"role":"user","content":[
			{"type":"tool_result","tool_use_id":"c","content":[{"type":"text","text":"missing"}],"is_error":true}
		]}});
		let outputs = project(result.to_string().as_bytes(), 6, false);
		assert_eq!(outputs.len(), 1);
		assert!(outputs[0].failed);
		assert_eq!(outputs[0].text, "missing");
		assert_eq!(rows[1].call_id, outputs[0].call_id);
	}

	#[test]
	fn only_public_message_text_and_placeholders_reach_the_reader() {
		let message = |content: Value| {
			let record = json!({"type":"user","message":{"role":"user","content":content}});
			project(record.to_string().as_bytes(), 0, false)
		};
		let rows = message(json!([
			{"type":"input_text","text":"Describe this"},
			{"type":"image","source":{"type":"url","url":"https://invalid.test/a.png"}},
			{"type":"thinking","text":"private reasoning"},
			{"type":"unknown","text":"internal"},
		]));
		assert_eq!(rows[0].text, "Describe this\n[Image]");
		let labelled = message(json!([
			{"type":"input_text","text":"<image name=[Image #1] path=\"/tmp/clipboard.png\">"},
			{"type":"input_image","image_url":"data:image/png;base64,private"},
			{"type":"input_text","text":"</image>"},
			{"type":"input_text","text":"[Image #1] Describe this"}
		]));
		assert_eq!(labelled[0].text, "[Image #1] Describe this");
		assert_eq!(labelled[0].image_count, Some(1));
		let plain = message(json!("[Image #1] in plain text"));
		assert_eq!(plain[0].image_count, None);
		let paired = message(json!([
			{"type":"text","text":"[Image #2] Which setting?"},
			{"type":"image","source":{"data":"private"}}
		]));
		assert_eq!(paired[0].text, "[Image #2] Which setting?");
		let interrupted =
			message(json!([{"type":"text","text":"[Request interrupted by user for tool use]"}]));
		assert_eq!(interrupted[0].kind, Kind::Notice);
		let summary = json!({"type":"user","isCompactSummary":true,"message":{"role":"user","content":"internal summary"}});
		assert!(project(summary.to_string().as_bytes(), 0, false).is_empty());
	}

	#[test]
	fn a_turn_claude_code_marked_up_is_not_shown_as_typed() {
		let turn = |origin: &str, content: &str| {
			let record = json!({"type":"user","origin":{"kind":origin},
				"message":{"role":"user","content":content}});
			project(record.to_string().as_bytes(), 0, false)
				.into_iter()
				.map(|row| (row.kind, row.text))
				.collect::<Vec<_>>()
		};
		let finished = "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n\
			<summary>Background command \"a &amp;&amp; b &gt; c\" completed (exit code 0)</summary>\n\
			<result>for the agent</result>\n</task-notification>";
		assert_eq!(
			turn("task-notification", finished),
			[(Kind::Notice, "Background command \"a && b > c\" completed (exit code 0)".into())]
		);
		assert_eq!(
			turn("task-notification", "<task-notification>\n</task-notification>"),
			[(Kind::Notice, "Background task update".into())]
		);
		// The human can paste one, and then it is what they said.
		assert_eq!(turn("human", finished), [(Kind::User, finished.into())]);

		for (marked, typed) in [
			("<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>", "/compact"),
			("<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>#12\nbriefly</command-args>", "/review #12\nbriefly"),
			("<bash-input>git pull && ls</bash-input>", "!git pull && ls"),
		] {
			assert_eq!(turn("human", marked), [(Kind::User, typed.into())]);
		}
		assert_eq!(
			turn("", "<bash-stdout>1 &lt; 2\n</bash-stdout><bash-stderr>warning</bash-stderr>"),
			[(Kind::Result, "1 < 2\nwarning".into())]
		);
		assert_eq!(
			turn("", "<local-command-stdout>Compacted</local-command-stdout>"),
			[(Kind::Result, "Compacted".into())]
		);
		assert_eq!(turn("", "<bash-stdout></bash-stdout><bash-stderr></bash-stderr>"), []);
		for prose in ["<div> is not closed", "Why <bash-input>ls</bash-input>?"] {
			assert_eq!(turn("human", prose), [(Kind::User, prose.into())]);
		}
	}

	#[test]
	fn what_arrives_while_claude_works_is_in_the_conversation() {
		let arrive = |origin: &str, meta: bool, prompt: &str| {
			let record = json!({"type":"attachment","attachment":{"type":"queued_command",
				"prompt":prompt,"isMeta":meta,"origin":{"kind":origin}}});
			project(record.to_string().as_bytes(), 0, false)
				.into_iter()
				.map(|row| (row.kind, row.task, row.text))
				.collect::<Vec<_>>()
		};
		let task = |status: &str, summary: &str| {
			let prompt = format!(
				"<task-notification>\n{status}<summary>{summary}</summary>\n</task-notification>"
			);
			arrive("task-notification", false, &prompt)
		};
		for (status, summary, state) in [
			("<status>completed</status>", "Agent \"Review\" finished", Task::Completed),
			("<status>failed</status>", "Background command \"x\" failed", Task::Failed),
			("<status>killed</status>", "Background command \"x\" was stopped", Task::Stopped),
			("<status>stopped</status>", "The command did not finish", Task::Stopped),
			("", "Monitor event: \"build\"", Task::Update),
			// Claude Code calls this one completed too.
			(
				"<status>completed</status>",
				"Agent \"Review\" is waiting on its own background work",
				Task::Update,
			),
		] {
			assert_eq!(task(status, summary), [(Kind::Notice, Some(state), summary.into())]);
		}
		assert_eq!(
			arrive("human", false, "Use port 3000"),
			[(Kind::User, None, "Use port 3000".into())]
		);
		// Messages between agents, and the CLI's own reminders.
		assert_eq!(arrive("peer", true, "<agent-message>Done</agent-message>"), []);
		assert_eq!(arrive("human", true, "internal"), []);
		assert_eq!(arrive("unclassified", false, "internal"), []);
		let other = json!({"type":"attachment","attachment":{"type":"nested_memory",
			"prompt":"internal","origin":{"kind":"human"}}});
		assert!(project(other.to_string().as_bytes(), 0, false).is_empty());
	}

	#[test]
	fn codex_skips_duplicate_events_and_context_but_keeps_calls() {
		let rows = |item: Value| {
			let line = json!({"type":"response_item","payload":item});
			project(line.to_string().as_bytes(), 0, true)
		};
		assert!(rows(
			json!({"type":"message","role":"user","content":[{"text":"<environment_context>"}]})
		)
		.is_empty());
		assert!(project(br#"{"type":"event_msg","payload":{"type":"user_message"}}"#, 0, true)
			.is_empty());
		assert_eq!(
			rows(json!({"type":"message","role":"assistant","content":[{"text":"Hello"}]}))[0].text,
			"Hello"
		);
		assert_eq!(
			rows(json!({"type":"function_call","arguments":"ls","name":"exec_command"}))[0].text,
			"ls"
		);
		assert_eq!(
			rows(json!({"type":"custom_tool_call_output","output":"ok"}))[0].kind,
			Kind::Result
		);
	}

	#[test]
	fn a_codex_call_fails_by_the_head_of_its_output() {
		let failed = |output: Value| {
			let item = json!({"type":"custom_tool_call_output","call_id":"c","output":output});
			let line = json!({"type":"response_item","payload":item});
			project(line.to_string().as_bytes(), 0, true)[0].failed
		};
		assert!(failed(json!([{"type":"input_text","text":"Script failed\nWall time 1 seconds"}])));
		assert!(failed(json!("Exit code: 1\nWall time: 1 seconds\nOutput:\nno")));
		assert!(failed(json!("Wall time: 1\nProcess exited with code 2\nOutput:\nno")));
		assert!(!failed(json!("Exit code: 0\nOutput:\nExit code: 1")));
		assert!(!failed(json!([{"type":"input_text","text":"Script completed\nOutput:"}])));
		assert!(!failed(json!("The tests say Script failed")));
	}

	#[test]
	fn the_end_of_a_turn_is_a_row_with_the_time_the_cli_counted() {
		let claude = json!({"type":"system","subtype":"turn_duration","durationMs":137_000,
			"timestamp":"2026-01-01T10:02:17Z"});
		let rows = project(claude.to_string().as_bytes(), 9, false);
		assert_eq!(rows.len(), 1);
		assert_eq!(
			(&rows[0].kind, rows[0].duration_ms, rows[0].interrupted),
			(&Kind::End, Some(137_000), false)
		);
		assert_eq!(rows[0].timestamp.as_deref(), Some("2026-01-01T10:02:17Z"));
		let other = json!({"type":"system","subtype":"stop_hook_summary"});
		assert!(project(other.to_string().as_bytes(), 0, false).is_empty());

		let codex = |payload: Value| {
			let line = json!({"type":"event_msg","payload":payload});
			project(line.to_string().as_bytes(), 0, true)
		};
		let done = codex(
			json!({"type":"task_complete","turn_id":"a","root_turn_id":"a","duration_ms":4200}),
		);
		assert_eq!((&done[0].kind, done[0].duration_ms), (&Kind::End, Some(4200)));
		// Older rollouts name no root turn.
		assert_eq!(codex(json!({"type":"task_complete","turn_id":"a"})).len(), 1);
		// A turn inside another one does not end the one the human reads.
		assert!(codex(json!({"type":"task_complete","turn_id":"b","root_turn_id":"a"})).is_empty());
	}

	#[test]
	fn an_interruption_ends_the_turn_without_a_time() {
		let claude = json!({"type":"user","message":{"role":"user","content":[
			{"type":"text","text":"[Request interrupted by user]"}
		]}});
		let rows = project(claude.to_string().as_bytes(), 0, false);
		let ends: Vec<_> = rows.iter().map(|r| (&r.kind, r.interrupted, r.duration_ms)).collect();
		assert_eq!(ends, [(&Kind::Notice, false, None), (&Kind::End, true, None)]);
	}

	#[test]
	fn codex_marks_an_interruption_in_a_message_and_ends_the_turn_in_an_event() {
		let rows = |record: Value| -> Vec<_> {
			project(record.to_string().as_bytes(), 0, true)
				.into_iter()
				.map(|r| (r.kind, r.interrupted, r.duration_ms))
				.collect()
		};
		let said = |role: &str, text: &str| {
			rows(json!({"type":"response_item","payload":{"type":"message","role":role,
				"content":[{"type":"input_text","text":text}]}}))
		};
		// The marker is the developer's under the multi-agent runtime and the
		// user's otherwise. It never ends the turn, so one that has both the
		// marker and the event is not ended twice.
		for role in ["developer", "user"] {
			let marker = said(role, "<turn_aborted>\nThe user interrupted the previous turn.");
			assert_eq!(marker, [(Kind::Notice, false, None)]);
		}
		assert!(said("developer", "<permissions instructions>").is_empty());

		let event = |payload: Value| rows(json!({"type":"event_msg","payload":payload}));
		// Its own count is not read: both CLIs time an interruption alike.
		let counted = json!({"type":"turn_aborted","turn_id":"a","reason":"interrupted",
			"duration_ms":900});
		assert_eq!(event(counted), [(Kind::End, true, None)]);
		let rooted = json!({"type":"turn_aborted","turn_id":"a","root_turn_id":"a",
			"reason":"interrupted"});
		assert_eq!(event(rooted), [(Kind::End, true, None)]);
		let inner = json!({"type":"turn_aborted","turn_id":"b","root_turn_id":"a",
			"reason":"interrupted"});
		assert!(event(inner).is_empty());
		// The message that replaced a turn closes it.
		let replaced = json!({"type":"turn_aborted","turn_id":"a","reason":"replaced"});
		assert!(event(replaced).is_empty());
	}

	/// A row as far as the end of a turn goes: its kind, whether the turn was
	/// interrupted there, and the time the CLI counted.
	type Ended = (Kind, bool, Option<u64>);

	fn plain(kind: Kind) -> Ended {
		(kind, false, None)
	}

	fn recorded(fixture: &str, rollout: bool) -> AppResult<Vec<Ended>> {
		let path =
			Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures").join(fixture);
		let page = read(&path, rollout, None)?;
		Ok(page.rows.into_iter().map(|r| (r.kind, r.interrupted, r.duration_ms)).collect())
	}

	#[test]
	fn a_recorded_claude_session_ends_each_turn_as_it_was_left() -> AppResult<()> {
		let rows = recorded("claude/2.1.358/4b88319c-0459-45ea-8d89-7db28824da16.jsonl", false)?;
		let expected = [
			// It completed, and Claude Code counted it.
			plain(Kind::User),
			plain(Kind::Assistant),
			(Kind::End, false, Some(1028)),
			// Escape while the reply streamed.
			plain(Kind::User),
			plain(Kind::Assistant),
			plain(Kind::Notice),
			(Kind::End, true, None),
			// Escape while a command ran.
			plain(Kind::User),
			plain(Kind::Call),
			plain(Kind::Result),
			plain(Kind::Notice),
			(Kind::End, true, None),
			plain(Kind::User),
			plain(Kind::Assistant),
			(Kind::End, false, Some(1017)),
		];
		assert_eq!(rows, expected);
		Ok(())
	}

	#[test]
	fn a_recorded_rollout_ends_each_turn_as_it_was_left() -> AppResult<()> {
		// Codex 0.180.0: Escape during the first turn, then a turn that completed.
		let rows = recorded(
			"codex/0.180.0/sessions/2026/12/27/rollout-2026-12-27T17-15-07-01a2b848-ca9e-7422-ae02-c19999d6d91f.jsonl",
			true,
		)?;
		let expected = [
			plain(Kind::User),
			plain(Kind::Notice),
			(Kind::End, true, None),
			plain(Kind::User),
			plain(Kind::Assistant),
			(Kind::End, false, Some(1029)),
		];
		assert_eq!(rows, expected);

		// The 0.179.0 recording was stripped of its counts. Each turn still ends.
		let rows = recorded(
			"codex/0.179.0/sessions/2026/12/21/rollout-2026-12-21T21-44-51-01a29a59-93f0-7561-b8be-73e0fcf7e654.jsonl",
			true,
		)?;
		let turn = || [plain(Kind::User), plain(Kind::Assistant), plain(Kind::End)];
		assert_eq!(rows, turn().into_iter().chain(turn()).collect::<Vec<_>>());
		Ok(())
	}

	#[test]
	fn a_page_does_not_start_at_the_end_of_a_turn() -> AppResult<()> {
		let mut file = tempfile::NamedTempFile::new()?;
		let said =
			|role: &str, text: String| json!({"type":role,"message":{"role":role,"content":text}});
		writeln!(file, "{}", said("user", "Before".into()))?;
		writeln!(file, "{}", said("assistant", "Answer".into()))?;
		writeln!(file, "{}", json!({"type":"system","subtype":"turn_duration","durationMs":5}))?;
		for n in 1..PAGE {
			writeln!(file, "{}", said("user", n.to_string()))?;
		}
		let page = read(file.path(), false, None)?;
		assert_eq!(page.rows[0].text, "Answer");
		assert_eq!(page.rows[1].kind, Kind::End);
		assert_eq!(page.rows.len(), PAGE + 1);
		Ok(())
	}

	#[test]
	fn paging_survives_appends_and_incomplete_tails() -> AppResult<()> {
		let mut file = tempfile::NamedTempFile::new()?;
		for n in 0..PAGE + 3 {
			writeln!(
				file,
				"{}",
				json!({"type":"user","message":{"role":"user","content":n.to_string()}})
			)?;
		}
		write!(file, "{{")?;
		let latest = read(file.path(), false, None)?;
		assert_eq!(latest.rows.len(), PAGE);
		assert_eq!(latest.rows[0].text, "3");
		writeln!(file, "}}")?;
		let earlier = read(file.path(), false, latest.before)?;
		assert_eq!(earlier.rows.len(), 3);
		assert_eq!(earlier.rows[2].text, "2");
		assert_eq!(earlier.before, None);
		Ok(())
	}

	#[test]
	fn tool_calls_do_not_use_up_the_messages_of_a_page() -> AppResult<()> {
		let mut file = tempfile::NamedTempFile::new()?;
		let call = json!({"type":"assistant","message":{"role":"assistant","content":[
			{"type":"tool_use","id":"c","name":"Bash","input":{"command":"ls"}}
		]}});
		let said = |text: &str| json!({"type":"user","message":{"role":"user","content":text}});
		writeln!(file, "{}", said("Before"))?;
		writeln!(file, "{}", said("Go"))?;
		for _ in 0..ROWS {
			writeln!(file, "{call}")?;
		}
		// The run is longer than a page, and still starts at its message.
		let page = read(file.path(), false, None)?;
		assert_eq!(page.rows.len(), ROWS + 1);
		assert_eq!(page.rows[0].text, "Go");
		let earlier = read(file.path(), false, page.before)?;
		assert_eq!(earlier.rows.len(), 1);
		assert_eq!(earlier.rows[0].text, "Before");
		for _ in 0..ROWS {
			writeln!(file, "{call}")?;
		}
		let page = read(file.path(), false, None)?;
		assert_eq!(page.rows.len(), RUN);
		assert!(page.before.is_some());
		Ok(())
	}

	#[test]
	fn a_few_large_records_do_not_end_a_page_early() -> AppResult<()> {
		let data = B64.encode(b"\x89PNG\r\n\x1a\n".repeat(WINDOW as usize / 16));
		let mut file = tempfile::NamedTempFile::new()?;
		for n in 0..6 {
			let content = json!([
				{"type":"text","text":n.to_string()},
				{"type":"image","source":{"type":"base64","data":data}}
			]);
			writeln!(
				file,
				"{}",
				json!({"type":"user","message":{"role":"user","content":content}})
			)?;
		}
		assert!(file.as_file().metadata()?.len() > 3 * WINDOW);
		let page = read(file.path(), false, None)?;
		assert_eq!(page.rows.len(), 6);
		assert_eq!(page.before, None);
		assert!(!page.skipped);
		Ok(())
	}

	#[test]
	fn a_long_input_stays_json_and_keeps_its_short_fields() -> AppResult<()> {
		let rows = |input: Value| {
			let record = json!({"type":"assistant","message":{"role":"assistant","content":[
				{"type":"tool_use","id":"c","name":"Write","input":input}
			]}});
			project(record.to_string().as_bytes(), 0, false)
		};
		let long = "é\n".repeat(TEXT);
		let row = &rows(json!({"content": long, "file_path": "/repo/a.md"}))[0];
		assert!(row.truncated && row.text.len() <= TEXT);
		let input: Value = serde_json::from_str(&row.text)?;
		assert_eq!(input["file_path"], "/repo/a.md");
		assert!(input["content"].as_str().is_some_and(|s| long.starts_with(s) && s.len() > 4096));
		let nested = &rows(json!({"edits": [{"new_string": long}]}))[0];
		assert!(nested.truncated && nested.text.len() <= TEXT);
		Ok(())
	}

	#[test]
	fn an_applied_edit_carries_its_hunks_with_line_numbers() {
		let result = |outcome: Value| {
			let record = json!({"type":"user","toolUseResult":outcome,"message":{"role":"user",
				"content":[{"type":"tool_result","tool_use_id":"c","content":"Updated"}]}});
			project(record.to_string().as_bytes(), 0, false).remove(0)
		};
		let hunk = json!({"oldStart":4,"oldLines":2,"newStart":4,"newLines":2,
			"lines":[" a","-old","+new"]});
		let row = result(json!({"originalFile":"private","structuredPatch":[hunk]}));
		assert_eq!(row.patch.as_deref(), Some("@@ -4,2 +4,2 @@\n a\n-old\n+new\n"));
		assert_eq!(row.text, "Updated");
		assert!(!row.truncated);
		for none in [json!({"structuredPatch":[]}), json!("Error"), Value::Null] {
			assert_eq!(result(none).patch, None);
		}
	}

	#[test]
	fn an_image_a_tool_returned_is_counted_and_read_on_its_own() -> AppResult<()> {
		// The first bytes are enough to name the format.
		let png = B64.encode(b"\x89PNG\r\n\x1a\n0123456789");
		let jpeg = B64.encode(b"\xff\xd8\xff\xe00123456789abcdef");
		let image = |data: &str| json!({"type":"image","source":{"type":"base64","data":data}});
		let result = |id: &str, content: Value| json!({"type":"tool_result","tool_use_id":id,"content":content});
		let mut file = tempfile::NamedTempFile::new()?;
		writeln!(file, "{}", json!({"type":"user","message":{"role":"user","content":"Look"}}))?;
		let record = json!({"type":"user","message":{"role":"user","content":[
			result("a", json!([image(&png)])),
			result("b", json!([
				{"type":"text","text":"Two shots"},
				image(&png),
				{"type":"image","source":{"type":"url","url":"https://invalid.test/a.png"}},
				image(&jpeg),
				image("bm90IGFuIGltYWdlLCBub3QgYXQgYWxs"),
			])),
		]}});
		writeln!(file, "{record}")?;
		let rows = read(file.path(), false, None)?.rows;
		assert_eq!((rows[1].text.as_str(), rows[1].image_count), ("", Some(1)));
		// A remote image is never fetched, so its placeholder stays.
		assert_eq!((rows[2].text.as_str(), rows[2].image_count), ("Two shots\n[Image]", Some(3)));
		let places = Places::default();
		let image = |row: &ChatRow, index| read_image(file.path(), false, &row.key, index, &places);
		assert_eq!(image(&rows[1], 0)?, format!("data:image/png;base64,{png}"));
		assert_eq!(image(&rows[2], 1)?, format!("data:image/jpeg;base64,{jpeg}"));
		assert!(matches!(image(&rows[2], 2), Err(AppError::InvalidInput(_))));
		assert!(matches!(image(&rows[1], 1), Err(AppError::NotFound(_))));
		assert!(matches!(image(&rows[0], 0), Err(AppError::NotFound(_))));
		for key in ["", "x:0", "3:0", "99999:0"] {
			assert!(read_image(file.path(), false, key, 0, &places).is_err());
		}

		let mut rollout = tempfile::NamedTempFile::new()?;
		let shot = format!("data:image/png;base64,{png}");
		let output = json!({"type":"custom_tool_call_output","call_id":"c","output":[
			{"type":"input_text","text":"Script completed"},
			{"type":"input_image","image_url":"https://invalid.test/a.png"},
			{"type":"input_image","image_url":shot},
		]});
		writeln!(rollout, "{}", json!({"type":"response_item","payload":output}))?;
		let rows = read(rollout.path(), true, None)?.rows;
		assert_eq!(rows[0].text, "Script completed\n[Image]");
		assert_eq!(rows[0].image_count, Some(1));
		assert_eq!(read_image(rollout.path(), true, &rows[0].key, 0, &places)?, shot);
		Ok(())
	}

	#[test]
	fn an_image_the_human_sent_is_counted_and_read_on_its_own() -> AppResult<()> {
		let png = B64.encode(b"\x89PNG\r\n\x1a\n0123456789");
		let jpeg = B64.encode(b"\xff\xd8\xff\xe00123456789abcdef");
		let image = |data: &str| json!({"type":"image","source":{"type":"base64","data":data}});
		let text = |text: &str| json!({"type":"text","text":text});
		let user =
			|content: Value| json!({"type":"user","message":{"role":"user","content":content}});
		let mut file = tempfile::NamedTempFile::new()?;
		for record in [
			user(json!([text("Like this [Image #1] or [Image #2]"), image(&png), image(&jpeg)])),
			user(json!([image(&png)])),
			json!({"type":"attachment","attachment":{"type":"queued_command",
				"origin":{"kind":"human"},"prompt":[text("And this [Image #3]"), image(&jpeg)]}}),
			user(json!([text("<command-name>/review</command-name>"), image(&png)])),
		] {
			writeln!(file, "{record}")?;
		}
		let rows = read(file.path(), false, None)?.rows;
		let seen: Vec<_> = rows.iter().map(|r| (&r.kind, r.text.as_str(), r.image_count)).collect();
		assert_eq!(
			seen,
			[
				(&Kind::User, "Like this [Image #1] or [Image #2]", Some(2)),
				(&Kind::User, "", Some(1)),
				(&Kind::User, "And this [Image #3]", Some(1)),
				(&Kind::User, "/review", Some(1)),
			]
		);
		let png = format!("data:image/png;base64,{png}");
		let jpeg = format!("data:image/jpeg;base64,{jpeg}");
		let places = Places::default();
		for (row, index, url) in
			[(0, 0, &png), (0, 1, &jpeg), (1, 0, &png), (2, 0, &jpeg), (3, 0, &png)]
		{
			assert_eq!(&read_image(file.path(), false, &rows[row].key, index, &places)?, url);
		}
		assert!(matches!(
			read_image(file.path(), false, &rows[1].key, 1, &places),
			Err(AppError::NotFound(_))
		));

		let mut rollout = tempfile::NamedTempFile::new()?;
		let message = json!({"type":"message","role":"user","content":[
			{"type":"input_text","text":"<image name=[Image #1] path=\"/tmp/clipboard.png\">"},
			{"type":"input_image","image_url":png},
			{"type":"input_text","text":"</image>"},
			{"type":"input_text","text":"[Image #1] Describe this"}
		]});
		writeln!(rollout, "{}", json!({"type":"response_item","payload":message}))?;
		let rows = read(rollout.path(), true, None)?.rows;
		assert_eq!(
			(rows[0].text.as_str(), rows[0].image_count),
			("[Image #1] Describe this", Some(1))
		);
		assert_eq!(read_image(rollout.path(), true, &rows[0].key, 0, &places)?, png);
		Ok(())
	}

	#[test]
	fn an_image_a_reply_names_is_found_with_the_page_and_read_from_the_disk() -> AppResult<()> {
		let repo = tempfile::tempdir()?;
		let png = b"\x89PNG\r\n\x1a\n0123456789";
		std::fs::write(repo.path().join("plot.png"), png)?;
		std::fs::write(repo.path().join("fake.png"), "not an image")?;
		let mut large = png.to_vec();
		large.resize(MAX_IMAGE as usize + 1, 0);
		std::fs::write(repo.path().join("large.png"), large)?;
		let places = Places { cwd: Some(repo.path().display().to_string()), ..Default::default() };
		let named = "`gone.png`, `plot.png`, `fake.png` and `large.png`";
		let url = format!("data:image/png;base64,{}", B64.encode(png));

		let claude = |role: &str| json!({"type":role,"message":{"role":role,"content":named}});
		let codex = json!({"type":"response_item","payload":{"type":"message","role":"assistant",
			"content":[{"type":"output_text","text":named}]}});
		for (records, rollout) in
			[(vec![claude("user"), claude("assistant")], false), (vec![codex], true)]
		{
			let mut file = tempfile::NamedTempFile::new()?;
			for record in records {
				writeln!(file, "{record}")?;
			}
			let mut page = read(file.path(), rollout, None)?;
			assert!(page.rows.iter().all(|row| row.images.is_empty()));
			page.find_images(&places);
			let Some((reply, asked)) = page.rows.split_last() else { panic!("no rows") };
			// The one that is gone keeps its place, so the others keep theirs.
			let found: Vec<_> = reply.images.iter().map(|i| (i.index, i.path.as_str())).collect();
			assert_eq!(found, [(1, "plot.png"), (2, "fake.png"), (3, "large.png")]);
			// The human's own words show nothing.
			assert!(asked.iter().all(|row| row.images.is_empty()));

			let image = |index| read_image(file.path(), rollout, &reply.key, index, &places);
			assert_eq!(image(1)?, url);
			for (index, there) in [(0, false), (2, true), (3, true), (4, false)] {
				let refused = image(index);
				assert!(match there {
					true => matches!(refused, Err(AppError::InvalidInput(_))),
					false => matches!(refused, Err(AppError::NotFound(_))),
				});
			}
			let elsewhere = Places::default();
			let refused = read_image(file.path(), rollout, &reply.key, 1, &elsewhere);
			assert!(matches!(refused, Err(AppError::NotFound(_))));
		}
		Ok(())
	}

	#[test]
	fn a_pasted_image_becomes_a_file_the_cli_can_load() -> AppResult<()> {
		let data = tempfile::tempdir()?;
		let dir = data.path().join(PASTED_IMAGES);
		let png = b"\x89PNG\r\n\x1a\n0123456789";
		let first = save_pasted_image(&dir, &B64.encode(png))?;
		assert_eq!(std::fs::read(&first)?, png);
		assert!(first.ends_with(".png"));
		#[cfg(unix)]
		{
			use std::os::unix::fs::PermissionsExt;
			assert_eq!(std::fs::metadata(&first)?.permissions().mode() & 0o777, 0o600);
		}
		// The same picture pasted twice is two attachments.
		let second = save_pasted_image(&dir, &B64.encode(png))?;
		assert_ne!(first, second);
		let batch = ChatImageBatch {
			images: vec![ChatImage { path: first.clone(), external: true }],
			text: String::new(),
			mentions: vec![],
			staged: 0,
		};
		assert!(batch.step(data.path())?.starts_with("\x1b[200~\""));

		let mut large = png.to_vec();
		large.resize(MAX_IMAGE as usize, 0);
		save_pasted_image(&dir, &B64.encode(&large))?;
		large.push(0);
		for refused in [B64.encode(&large), B64.encode(b"GIF89a"), "not base64".into()] {
			assert!(matches!(save_pasted_image(&dir, &refused), Err(AppError::InvalidInput(_))));
		}
		assert_eq!(std::fs::read_dir(&dir)?.count(), 3);

		let old = std::time::SystemTime::now() - std::time::Duration::from_secs(25 * 60 * 60);
		File::options().write(true).open(&first)?.set_modified(old)?;
		sweep_pasted_images(&dir, &HashSet::from([first.clone()]));
		assert!(Path::new(&first).exists(), "a queued message still needs it");
		sweep_pasted_images(&dir, &HashSet::new());
		assert!(!Path::new(&first).exists());
		assert!(Path::new(&second).exists());
		sweep_pasted_images(&data.path().join("missing"), &HashSet::new());
		Ok(())
	}

	#[test]
	fn a_record_longer_than_the_window_still_shows() -> AppResult<()> {
		let data = B64.encode(b"\x89PNG\r\n\x1a\n".repeat(WINDOW as usize / 6));
		let mut file = tempfile::NamedTempFile::new()?;
		writeln!(file, "{}", json!({"type":"user","message":{"role":"user","content":"Look"}}))?;
		let record = json!({"type":"user","message":{"role":"user","content":[
			{"type":"tool_result","tool_use_id":"a","content":[
				{"type":"image","source":{"type":"base64","data":data}}
			]}
		]}});
		writeln!(file, "{record}")?;
		// Claude Code follows a result with records Chat does not show.
		writeln!(file, "{}", json!({"type":"last-prompt"}))?;
		let page = read(file.path(), false, None)?;
		assert!(!page.skipped);
		let row = page.rows.last().ok_or_else(|| AppError::NotFound("row".into()))?;
		assert_eq!(row.image_count, Some(1));
		assert!(read_image(file.path(), false, &row.key, 0, &Places::default())?.ends_with(&data));
		Ok(())
	}

	#[test]
	fn oversized_records_do_not_trap_the_cursor_or_split_unicode() -> AppResult<()> {
		let mut file = tempfile::NamedTempFile::new()?;
		writeln!(
			file,
			"{}",
			json!({"type":"user","message":{"role":"user","content":"界".repeat(TEXT)}})
		)?;
		file.write_all(&vec![b'x'; RECORD as usize * 2])?;
		let first = read(file.path(), false, None)?;
		assert!(first.skipped);
		let second = read(file.path(), false, first.before)?;
		let third = read(file.path(), false, second.before)?;
		assert!(third.rows[0].truncated);
		assert!(third.rows[0].text.len() <= TEXT);
		Ok(())
	}
}
