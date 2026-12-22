//! Conversation windows for F3. The index locates the file. A byte boundary
//! stays put while the agent appends, unlike a count from the end.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use crate::agents::codex;
use crate::error::AppResult;
use crate::services::jsonl::flatten_message_text;

const WINDOW: u64 = 1024 * 1024;
const PAGE: usize = 24;
const TEXT: usize = 16 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPage {
	rows: Vec<ChatRow>,
	before: Option<u64>,
	skipped: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
	User,
	Assistant,
	Call,
	Result,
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
				add(Kind::Result, detail(&item["output"]), &Value::Null, &item["call_id"], false);
				return rows;
			}
			_ => return rows,
		}
	} else {
		if record["isMeta"] == true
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
	let text = flatten_message_text(content);
	if rollout && kind == Kind::User && codex::is_injected_context(&text) {
		return rows;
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
						flatten_message_text(&block["content"]),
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

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;
	use std::io::Write;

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
