//! Which pull requests a transcript links to its session (F33, ADR-0101).
//!
//! **Not every URL in it.** Agents list, read and quote pull requests they have
//! nothing to do with, and those outnumber the ones they make. Two things count:
//!
//! - what `gh pr create` or `glab mr create` printed, for any agent;
//! - Claude Code's own `pr-link` event, which it writes for a pull request that
//!   the session created or worked on. Undocumented, so its absence is no error.
//!
//! Neither counts when it names `owner/repo`, as a CLI's help does.

use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead as _, BufReader, Read as _};
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::Reference;
use crate::models::SessionEvent;
use crate::services::jsonl::flatten_message_text;

/// Whether a command runs `gh pr create`, `glab mr create` or their `new`, also with
/// the repository named in between.
fn creates(command: &str) -> bool {
	let words: Vec<&str> = command.split_whitespace().filter(|word| *word != "\\").collect();
	(0..words.len()).any(|at| {
		// `$(gh`, `/usr/bin/gh`.
		let word = words[at];
		let start = word.rfind(|c: char| !c.is_ascii_alphanumeric()).map_or(0, |i| i + 1);
		let kind = match word.get(start..) {
			Some("gh") => "pr",
			Some("glab") => "mr",
			_ => return false,
		};
		// Right after a quote it is what the command looks for or says, unless it is
		// a shell's script: `sh -c 'gh pr create'`.
		let is_script = |flag: &&str| flag.starts_with('-') && flag.ends_with('c');
		let quoted = word[..start].ends_with(['\'', '"']);
		if quoted && !at.checked_sub(1).is_some_and(|before| is_script(&words[before])) {
			return false;
		}
		let mut rest = words[at + 1..].iter();
		let mut next = || loop {
			match *rest.next()? {
				"-R" | "--repo" => _ = rest.next(),
				flag if flag.starts_with("--repo=") || flag.starts_with("-R=") => {}
				word => return Some(word.trim_end_matches(|c: char| !c.is_ascii_alphanumeric())),
			}
		};
		next() == Some(kind) && matches!(next(), Some("create" | "new"))
	})
}

/// The pull requests a command printed **alone on a line**, which is how both
/// CLIs print the one they made. A command that also lists others that way, as
/// `--jq .url` does, links them all (ADR-0101).
fn printed(output: &str) -> impl Iterator<Item = Reference> + '_ {
	output.lines().map(str::trim).filter(|line| line.contains("://")).filter_map(Reference::parse)
}

/// Whether this is the example of a CLI's help and not a repository. Claude Code
/// writes a `pr-link` for the first URL that a `gh` command printed, so
/// `gh stack link --help` gives one for `https://github.com/owner/repo/pull/123`.
fn is_example(reference: &Reference) -> bool {
	reference.path.eq_ignore_ascii_case("owner/repo")
}

/// One that was found, and when its line was written.
pub struct Found {
	pub reference: Reference,
	pub at: Option<String>,
}

/// Reads one transcript, a line at a time, for the pull requests it links.
#[derive(Default)]
pub struct Finder {
	/// The calls that create one, whose answers are still to come.
	creating: HashSet<String>,
	found: Vec<Found>,
	/// What an earlier read had already taken: the file, and up to where.
	before: Option<(PathBuf, u64)>,
}

impl Finder {
	/// For a read that starts at `offset`, as the incremental index does (PERF-03).
	pub fn starting_at(path: &Path, offset: u64) -> Self {
		let before = (offset > 0).then(|| (path.to_owned(), offset));
		Self { before, ..Self::default() }
	}

	/// The ones found since this was last asked.
	pub fn take(&mut self) -> Vec<Found> {
		std::mem::take(&mut self.found)
	}

	pub fn read_claude(&mut self, event: &SessionEvent) {
		let at = event.timestamp.as_deref();
		if event.event_type == "pr-link" {
			let url = event.extra.get("prUrl").and_then(Value::as_str);
			self.keep(url.and_then(Reference::parse), at);
		}
		let blocks = event.message.as_ref().and_then(|m| m.content.as_array());
		for block in blocks.into_iter().flatten() {
			self.read(block, at);
		}
	}

	/// The payload of one rollout line.
	///
	/// Codex writes a record of each finished command, with what it printed. An
	/// older one has only the call and its answer, as Claude Code does. A call that
	/// is a program (`custom_tool_call`) is not read: its commands have records.
	pub fn read_codex(&mut self, payload: &Value, at: Option<&str>) {
		if payload["type"] != "item_completed" {
			return self.read(payload, at);
		}
		let item = &payload["item"];
		if item["type"] != "CommandExecution" {
			return;
		}
		if script(&item["command"]).is_some_and(|command| creates(&command)) {
			self.keep(printed(item["aggregated_output"].as_str().unwrap_or_default()), at);
		}
	}

	fn read(&mut self, block: &Value, at: Option<&str>) {
		if let Some((id, command)) = call(block) {
			if creates(&command) {
				self.creating.insert(id.to_owned());
			}
		}
		let Some((id, output)) = answer(block) else { return };
		let output = flatten_message_text(output);
		// The URLs first: an answer with none is nearly every answer, and looking
		// for its call can mean reading the file.
		if printed(&output).next().is_some() && (self.creating.remove(id) || self.called_before(id))
		{
			self.keep(printed(&output), at);
		}
	}

	fn keep(&mut self, found: impl IntoIterator<Item = Reference>, at: Option<&str>) {
		let found = found.into_iter().filter(|reference| !is_example(reference));
		self.found.extend(found.map(|reference| Found { reference, at: at.map(str::to_owned) }));
	}

	/// Whether the call this answers is one that creates, in the part of the
	/// transcript an earlier read took. A pull request takes seconds to create, so
	/// a live session's call and answer are nearly always read apart.
	fn called_before(&self, id: &str) -> bool {
		let Some((path, until)) = &self.before else { return false };
		let Ok(file) = File::open(path) else { return false };
		let mut lines = BufReader::new(file.take(*until));
		let mut line = Vec::new();
		while lines.read_until(b'\n', &mut line).is_ok_and(|read| read > 0) {
			let text = String::from_utf8_lossy(&line);
			if text.contains(id) && is_creating(&text, id) {
				return true;
			}
			line.clear();
		}
		false
	}
}

/// Whether a line of either agent's transcript holds that call, creating one.
fn is_creating(line: &str, id: &str) -> bool {
	let Ok(line) = serde_json::from_str::<Value>(line) else { return false };
	let blocks = line["message"]["content"].as_array().into_iter().flatten();
	let mut calls = blocks.chain(std::iter::once(&line["payload"])).filter_map(call);
	calls.any(|(of, command)| of == id && creates(&command))
}

/// A command an agent ran: the call's id, and the command.
fn call(block: &Value) -> Option<(&str, String)> {
	match block["type"].as_str()? {
		"tool_use" => Some((block["id"].as_str()?, script(&block["input"]["command"])?)),
		"function_call" => {
			let arguments = serde_json::from_str::<Value>(block["arguments"].as_str()?).ok()?;
			let command = arguments.get("cmd").unwrap_or(&arguments["command"]);
			Some((block["call_id"].as_str()?, script(command)?))
		}
		_ => None,
	}
}

/// A command as text, which an agent can also give as an argument list.
fn script(command: &Value) -> Option<String> {
	match command {
		Value::String(script) => Some(script.clone()),
		Value::Array(words) => {
			Some(words.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
		}
		_ => None,
	}
}

/// What a call gave: the call's id, and what it printed.
fn answer(block: &Value) -> Option<(&str, &Value)> {
	match block["type"].as_str()? {
		"tool_result" => Some((block["tool_use_id"].as_str()?, &block["content"])),
		"function_call_output" => Some((block["call_id"].as_str()?, &block["output"])),
		_ => None,
	}
}

#[cfg(test)]
mod tests {
	use std::io::Write as _;

	use serde_json::json;

	use super::*;

	const URL: &str = "https://github.com/octo/billing/pull/42";

	fn claude(finder: &mut Finder, event: Value) -> Vec<String> {
		finder.read_claude(&serde_json::from_value(event).expect("event"));
		finder.take().into_iter().map(|found| found.reference.name()).collect()
	}

	fn bash(id: &str, command: &str) -> Value {
		let input = json!({ "command": command });
		let block = json!({ "type": "tool_use", "id": id, "name": "Bash", "input": input });
		json!({ "type": "assistant", "message": { "role": "assistant", "content": [block] } })
	}

	fn result(id: &str, content: Value) -> Value {
		let block = json!({ "type": "tool_result", "tool_use_id": id, "content": content });
		json!({ "type": "user", "message": { "role": "user", "content": [block] } })
	}

	#[test]
	fn what_a_create_command_prints_is_linked() {
		let mut finder = Finder::default();
		let command = "git push -u origin feat/x && gh pr create --fill";
		assert!(claude(&mut finder, bash("t1", command)).is_empty());
		let printed = format!(
			"remote: https://github.com/octo/billing/pull/new/feat/x\n{URL}\n\
			 see also https://github.com/octo/billing/pull/7\n[{{\"url\":\"{URL}1\"}}]"
		);
		assert_eq!(claude(&mut finder, result("t1", json!(printed))), ["octo/billing#42"]);

		claude(&mut finder, bash("t2", "glab mr create -f"));
		let printed = "!7 Retry (feat/x)\n https://gitlab.com/octo/billing/-/merge_requests/7\n";
		let blocks = json!([{ "type": "text", "text": printed }]);
		assert_eq!(claude(&mut finder, result("t2", blocks)), ["octo/billing!7"]);
	}

	#[test]
	fn a_command_creates_when_it_runs_the_cli() {
		for command in [
			"gh pr create --fill",
			"cd /x && GH_TOKEN=y /opt/homebrew/bin/gh pr new",
			"URL=$(gh pr create --fill); echo $URL",
			"gh pr -R octo/web create",
			"gh -R octo/web pr create",
			"gh pr --repo=octo/web \\\n  create",
			"bash -lc \"gh pr create\"",
			"glab mr create -f",
			"(glab mr new)",
		] {
			assert!(creates(command), "{command}");
		}
		for command in [
			"grep -rn 'gh pr create' docs; gh pr list --json url --jq '.[].url'",
			"rg \"gh pr create\"",
			"gh pr view 42 --json url",
			"gh mr create",
			"glab pr create",
			"laugh pr create",
			"gh pr",
			"",
		] {
			assert!(!creates(command), "{command}");
		}
	}

	#[test]
	fn a_url_that_is_only_mentioned_is_not() {
		let mut finder = Finder::default();
		claude(&mut finder, bash("t1", "gh pr list --json url --jq '.[].url'"));
		assert!(claude(&mut finder, result("t1", json!(URL))).is_empty());
		// An answer to a call nobody saw, and with nothing before it to look in.
		assert!(claude(&mut finder, result("t9", json!(URL))).is_empty());
		for role in ["user", "assistant"] {
			let said = json!({ "type": role, "message": { "role": role, "content": URL } });
			assert!(claude(&mut finder, said).is_empty(), "{role}");
			let block = json!({ "type": "text", "text": format!("gh pr create\n{URL}") });
			let said = json!({ "type": role, "message": { "role": role, "content": [block] } });
			assert!(claude(&mut finder, said).is_empty(), "{role}");
		}
	}

	#[test]
	fn claude_codes_own_event_is_a_link() {
		let mut finder = Finder::default();
		let event = json!({ "type": "pr-link", "sessionId": "s", "prNumber": 42, "prUrl": URL });
		assert_eq!(claude(&mut finder, event), ["octo/billing#42"]);
		assert!(claude(&mut finder, json!({ "type": "pr-link", "prNumber": 42 })).is_empty());
	}

	#[test]
	fn the_example_in_a_clis_help_is_not_a_link() {
		let mut finder = Finder::default();
		for url in
			["https://github.com/owner/repo/pull/123", "https://github.com/OWNER/REPO/pull/1"]
		{
			let event = json!({ "type": "pr-link", "prNumber": 123, "prUrl": url });
			assert!(claude(&mut finder, event).is_empty(), "{url}");
			claude(&mut finder, bash("t1", "gh pr create --help; gh pr create --fill"));
			let printed = json!(format!("{url}\n{URL}"));
			assert_eq!(claude(&mut finder, result("t1", printed)), ["octo/billing#42"], "{url}");
		}
		let event = json!({ "type": "pr-link", "prUrl": "https://github.com/owner/repo-2/pull/1" });
		assert_eq!(claude(&mut finder, event), ["owner/repo-2#1"]);
	}

	#[test]
	fn a_codex_command_is_read_from_its_record_or_from_its_call() {
		let codex = |finder: &mut Finder, payload: Value| -> Vec<String> {
			finder.read_codex(&payload, None);
			finder.take().into_iter().map(|found| found.reference.name()).collect()
		};
		let ran = |command: Value| {
			let item = json!({ "type": "CommandExecution", "command": command,
				"aggregated_output": format!("{URL}\n"), "exit_code": 0 });
			json!({ "type": "item_completed", "item": item })
		};
		let mut finder = Finder::default();
		let command = json!(["/bin/zsh", "-lc", "gh pr create --draft"]);
		assert_eq!(codex(&mut finder, ran(command)), ["octo/billing#42"]);
		assert!(codex(&mut finder, ran(json!(["gh", "pr", "view"]))).is_empty());
		// As an argument list, with no shell.
		assert_eq!(codex(&mut finder, ran(json!(["gh", "pr", "create"]))), ["octo/billing#42"]);

		for arguments in [
			json!({ "cmd": "gh pr create --fill" }),
			json!({ "command": ["bash", "-lc", "gh pr create --fill"] }),
		] {
			let arguments = arguments.to_string();
			let call = json!({ "type": "function_call", "call_id": "c1", "arguments": arguments });
			assert!(codex(&mut finder, call).is_empty());
			let answer = json!({ "type": "function_call_output", "call_id": "c1", "output": URL });
			assert_eq!(codex(&mut finder, answer), ["octo/billing#42"]);
		}
	}

	#[test]
	fn an_answer_finds_its_call_in_the_part_already_read() {
		let mut file = tempfile::NamedTempFile::new().expect("file");
		for event in [bash("t1", "gh pr create --fill"), bash("t2", "gh pr list")] {
			writeln!(file, "{event}").expect("write");
		}
		let read = file.as_file().metadata().expect("size").len();
		let mut finder = Finder::starting_at(file.path(), read);
		assert_eq!(claude(&mut finder, result("t1", json!(URL))), ["octo/billing#42"]);
		assert!(claude(&mut finder, result("t2", json!(URL))).is_empty());
		// And not past where it was read to.
		let mut finder = Finder::starting_at(file.path(), 1);
		assert!(claude(&mut finder, result("t1", json!(URL))).is_empty());
	}
}
