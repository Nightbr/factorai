//! Conversation windows for F3. The index locates the file. A byte boundary
//! stays put while the agent appends, unlike a count from the end.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::ide::{protocol::Mention, scope};
use crate::agents::codex;
use crate::error::{AppError, AppResult};

const WINDOW: u64 = 1024 * 1024;
const PAGE: usize = 24;
const TEXT: usize = 16 * 1024;

/// One verified step in a human answer (F3, ADR-0102). No arbitrary keys.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum QuestionInput {
	Choice(u8),
	Down,
	Confirm,
	Text(String),
}

impl QuestionInput {
	pub fn bytes(&self) -> AppResult<Vec<u8>> {
		match self {
			Self::Choice(n @ 1..=9) => Ok(vec![b'0' + *n]),
			Self::Down => Ok(b"\x1b[B".to_vec()),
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
	pub fn ends_with_question(&self, call_id: &str, rollout: bool) -> bool {
		let tool = if rollout { "request_user_input" } else { "AskUserQuestion" };
		!call_id.is_empty()
			&& self.rows.last().is_some_and(|row| {
				row.kind == Kind::Call
					&& !row.truncated
					&& row.name.as_deref() == Some(tool)
					&& row.call_id.as_deref() == Some(call_id)
			})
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
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatRow {
	key: String,
	kind: Kind,
	timestamp: Option<String>,
	text: String,
	name: Option<String>,
	call_id: Option<String>,
	failed: bool,
	truncated: bool,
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

// Only visible message blocks belong in Chat. Unknown blocks may carry
// private reasoning in a field that also happens to be called "text".
fn visible_text(content: &Value) -> String {
	let Some(blocks) = content.as_array() else {
		return content.as_str().unwrap_or_default().into();
	};
	blocks
		.iter()
		.filter_map(|block| match block["type"].as_str() {
			Some("text" | "input_text" | "output_text") | None => block["text"].as_str(),
			Some("image" | "input_image" | "output_image") => Some("[Image]"),
			_ => None,
		})
		.collect::<Vec<_>>()
		.join("\n")
}

fn project(line: &[u8], offset: u64, rollout: bool) -> Vec<ChatRow> {
	let Ok(record) = serde_json::from_slice::<Value>(line) else { return vec![] };
	let mut rows = Vec::new();
	let mut add = |kind, text: String, name: &Value, id: &Value, failed| {
		let row = ChatRow {
			key: format!("{offset}:{}", rows.len()),
			kind,
			timestamp: record["timestamp"].as_str().map(|s| clipped(s.into(), 64)),
			truncated: text.len() > TEXT,
			text: clipped(text, TEXT),
			name: name.as_str().map(|s| clipped(s.into(), 128)),
			call_id: id.as_str().map(|s| clipped(s.into(), 256)),
			failed,
		};
		rows.push(row);
	};

	let msg = if rollout {
		if record["type"] != "response_item" {
			return rows;
		}
		let item = &record["payload"];
		match item["type"].as_str() {
			Some("message") => item,
			Some("function_call" | "custom_tool_call") => {
				let input = item.get("arguments").unwrap_or(&item["input"]);
				add(Kind::Call, detail(input), &item["name"], &item["call_id"], false);
				return rows;
			}
			Some("function_call_output" | "custom_tool_call_output") => {
				let output = &item["output"];
				let text = if output.is_array() { visible_text(output) } else { detail(output) };
				add(Kind::Result, text, &Value::Null, &item["call_id"], false);
				return rows;
			}
			_ => return rows,
		}
	} else {
		if record["isMeta"] == true
			|| record["isCompactSummary"] == true
			|| !matches!(record["type"].as_str(), Some("assistant" | "user"))
		{
			return rows;
		}
		&record["message"]
	};
	let kind = match msg["role"].as_str() {
		Some("user") => Kind::User,
		Some("assistant") => Kind::Assistant,
		_ => return rows,
	};
	let content = &msg["content"];
	let text = visible_text(content);
	if kind == Kind::User {
		if rollout && codex::is_injected_context(&text) {
			return rows;
		}
		if content.is_array()
			&& (matches!(
				text.as_str(),
				"[Request interrupted by user for tool use]" | "[Request interrupted by user]"
			) || (rollout && text.starts_with("<turn_aborted>")))
		{
			add(Kind::Notice, "Turn interrupted".into(), &Value::Null, &Value::Null, false);
			return rows;
		}
	}
	if !text.trim().is_empty() {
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
						visible_text(&block["content"]),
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
	let start = end.saturating_sub(WINDOW);
	file.seek(SeekFrom::Start(start))?;
	let mut buf = vec![0; (end - start) as usize];
	file.read_exact(&mut buf)?;
	let mut rows = Vec::new();
	let mut skipped = false;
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
		if !rows.is_empty() && rows.len() + batch.len() > PAGE {
			break;
		}
		if batch.len() > PAGE {
			batch.truncate(PAGE);
			skipped = true;
		}
		rows.extend(batch.into_iter().rev());
		cursor = offset.saturating_sub(1);
		if rows.len() == PAGE {
			break;
		}
	}
	rows.reverse();
	Ok(ChatPage { rows, before: (cursor > 0).then_some(cursor), skipped })
}

/// Build one F3 paste. Never allow a filename or pasted text to terminate
/// the bracket, emit a key sequence or introduce a second submit.
pub fn prompt(cwd: &Path, text: &str, mentions: &[Mention]) -> AppResult<String> {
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
		roots.extend(super::git::worktree_paths(&cwd.to_string_lossy()));
		for mention in mentions {
			let path = scope::resolve_within_any(&roots, &mention.path)?;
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
		assert!(page.ends_with_question("ask-1", false));
		assert!(!page.ends_with_question("old", false));
		assert!(!page.ends_with_question("ask-1", true));
		let result = json!({"type":"user","message":{"role":"user","content":[
			{"type":"tool_result","tool_use_id":"ask-1","content":"a"}
		]}});
		writeln!(file, "{result}")?;
		assert!(!read(file.path(), false, None)?.ends_with_question("ask-1", false));
		let call = json!({"type":"response_item","payload":{
			"type":"function_call","call_id":"c","name":"request_user_input","arguments":"{}"
		}});
		writeln!(file, "{call}")?;
		assert!(read(file.path(), true, None)?.ends_with_question("c", true));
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
			assert!(input.bytes().is_err());
		}
		assert_eq!(Choice(2).bytes()?, b"2");
		assert_eq!(Text("test".into()).bytes()?, b"\x1b[200~test\x1b[201~");
		Ok(())
	}

	#[test]
	fn a_draft_and_its_references_are_one_paste() -> AppResult<()> {
		let dir = tempfile::tempdir()?;
		let cwd = dunce::canonicalize(dir.path())?;
		let path = cwd.join("menu item.ts");
		std::fs::write(&path, "x")?;
		let mention =
			Mention { path: path.display().to_string(), line_start: Some(1), line_end: Some(3) };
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
		let mention = |path: &Path| Mention {
			path: path.display().to_string(),
			line_start: None,
			line_end: None,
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
			{"type":"image","source":{"data":"image data"}},
			{"type":"thinking","text":"private reasoning"},
			{"type":"unknown","text":"internal"},
		]));
		assert_eq!(rows[0].text, "Describe this\n[Image]");
		let interrupted =
			message(json!([{"type":"text","text":"[Request interrupted by user for tool use]"}]));
		assert_eq!(interrupted[0].kind, Kind::Notice);
		let summary = json!({"type":"user","isCompactSummary":true,"message":{"role":"user","content":"internal summary"}});
		assert!(project(summary.to_string().as_bytes(), 0, false).is_empty());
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
	fn oversized_records_do_not_trap_the_cursor_or_split_unicode() -> AppResult<()> {
		let mut file = tempfile::NamedTempFile::new()?;
		writeln!(
			file,
			"{}",
			json!({"type":"user","message":{"role":"user","content":"界".repeat(TEXT)}})
		)?;
		file.write_all(&vec![b'x'; WINDOW as usize * 2])?;
		let first = read(file.path(), false, None)?;
		assert!(first.skipped);
		let second = read(file.path(), false, first.before)?;
		let third = read(file.path(), false, second.before)?;
		assert!(third.rows[0].truncated);
		assert!(third.rows[0].text.len() <= TEXT);
		Ok(())
	}
}
