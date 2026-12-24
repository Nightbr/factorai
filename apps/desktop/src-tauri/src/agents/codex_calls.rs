//! What a Codex session's tool calls name, for the panel to follow
//! (specs/05-features.md § F21 and § F30).

use std::path::Path;

use serde_json::{json, Value};

const PATCH_START: &str = "*** Begin Patch";
const PATCH_END: &str = "*** End Patch";
const PATCH_FILES: [&str; 4] =
	["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "];

/// The commands, files and directories one rollout line names, in the shape of
/// the `tool_use` blocks that `jsonl::tool_use_paths` reads.
///
/// **Codex's record of a finished command is the one that matters.** The call
/// itself is often a JavaScript program (`custom_tool_call` / `exec`) that takes
/// its directory from a helper defined many calls earlier, while the record holds
/// the final command and the directory it ran in. The plain calls are read too,
/// because a `legacy` history has no such record.
///
/// `cwd` is the thread's folder at that line, where a call that names no directory
/// runs.
///
/// Like `tool_use_paths`, every step may find nothing: this is another program's
/// schema. What a tool answered is never read.
pub fn tool_calls(kind: &str, payload: &Value, cwd: Option<&str>) -> Vec<Value> {
	let ran_in = |directory: &Value| match directory {
		Value::Null => cwd.map(str::to_owned),
		named => named.as_str().and_then(local_path),
	};
	let mut calls = Calls::default();
	match (kind, payload["type"].as_str().unwrap_or_default()) {
		("event_msg", "item_completed") => {
			let item = &payload["item"];
			match item["type"].as_str() {
				Some("CommandExecution") => calls.command(&item["command"], ran_in(&item["cwd"])),
				Some("FileChange") => {
					for (path, change) in item["changes"].as_object().into_iter().flatten() {
						calls.file(path);
						change["move_path"].as_str().into_iter().for_each(|to| calls.file(to));
					}
				}
				_ => {}
			}
		}
		("response_item", "function_call") => {
			let arguments = payload["arguments"].as_str().unwrap_or_default();
			let arguments: Value = serde_json::from_str(arguments).unwrap_or_default();
			// By field and not every string: a message to a sub-agent names the
			// checkout that the sub-agent will work in.
			let command = arguments.get("cmd").unwrap_or(&arguments["command"]);
			calls.command(command, ran_in(&arguments["workdir"]));
			if payload["name"] == "apply_patch" {
				calls.patch(arguments["input"].as_str().unwrap_or_default());
			}
		}
		("response_item", "local_shell_call") => {
			let action = &payload["action"];
			calls.command(&action["command"], ran_in(&action["working_directory"]));
		}
		("response_item", "custom_tool_call") if payload["name"] == "apply_patch" => {
			calls.patch(payload["input"].as_str().unwrap_or_default());
		}
		_ => {}
	}
	calls.0
}

#[derive(Default)]
struct Calls(Vec<Value>);

impl Calls {
	/// The directory comes last, because the latest path in a linked checkout wins
	/// (F21): a session that works in one worktree and reads a file of another is
	/// still in the first.
	fn command(&mut self, command: &Value, directory: Option<String>) {
		match command {
			Value::String(script) => self.script(script),
			// The first word is the program, nearly always a shell.
			Value::Array(words) => {
				let words: Vec<&str> = words.iter().filter_map(Value::as_str).collect();
				for pair in words.windows(2) {
					self.word(pair[0], pair[1]);
				}
			}
			_ => return,
		}
		if let Some(directory) = directory {
			self.file(&directory);
		}
	}

	/// One word of an argument list. The one after a shell's `-c` is a script. Any
	/// other is literal: a path is the whole word, and a word that only holds one, as
	/// `--git-dir=/a` does, is quoted for a reader that expects a script.
	fn word(&mut self, previous: &str, word: &str) {
		if runs_script(previous) || word.contains(PATCH_START) {
			self.script(word);
		} else if runs_script(word) {
			// `cmd.exe /c` looks like a path and is not one.
		} else if Path::new(word).has_root() {
			self.file(word);
		} else {
			self.script(&format!("'{}'", word.replace('\'', r"'\''")));
		}
	}

	/// A shell command. One that applies a patch carries the text of the files it
	/// changes, which is not a place the session works in.
	fn script(&mut self, script: &str) {
		let patched = script
			.split_once(PATCH_START)
			.and_then(|(before, rest)| Some((before, rest.split_once(PATCH_END)?)));
		let Some((before, (patch, after))) = patched else {
			self.0.push(json!({ "type": "tool_use", "input": { "command": script } }));
			return;
		};
		self.script(before);
		self.patch(patch);
		// A quote that opened before the patch closes after it.
		let open = open_quote(before).map(String::from).unwrap_or_default();
		self.script(&format!("{open}{after}"));
	}

	/// The files a patch changes, by its header lines alone.
	fn patch(&mut self, patch: &str) {
		for line in patch.lines() {
			if let Some(path) = PATCH_FILES.iter().find_map(|header| line.strip_prefix(header)) {
				self.file(path.trim_end());
			}
		}
	}

	fn file(&mut self, path: &str) {
		self.0.push(json!({ "type": "tool_use", "input": { "file_path": path } }));
	}
}

/// Whether the word after this one is a script: `-c`, `-lc`, PowerShell's `-Command`
/// or `cmd.exe`'s `/c`.
fn runs_script(flag: &str) -> bool {
	// `git -C` takes a directory, so the case of a short flag counts.
	let short = flag.starts_with('-') && !flag.starts_with("--");
	short && flag.ends_with('c')
		|| flag.eq_ignore_ascii_case("-command")
		|| flag.eq_ignore_ascii_case("/c")
}

/// The quote a shell is still inside at the end of `script`.
fn open_quote(script: &str) -> Option<char> {
	let mut open = None;
	let mut chars = script.chars();
	while let Some(c) = chars.next() {
		match (open, c) {
			(Some('\''), '\'') | (Some('"'), '"') => open = None,
			(Some('\''), _) => {}
			(_, '\\') => {
				chars.next();
			}
			(None, '\'' | '"') => open = Some(c),
			_ => {}
		}
	}
	open
}

/// A directory as a path. Codex records the one a command ran in as a `file:` URI
/// and passes the one it asks for as it is.
fn local_path(directory: &str) -> Option<String> {
	if !directory.starts_with("file:") {
		return Some(directory.to_owned());
	}
	let path = reqwest::Url::parse(directory).ok()?.to_file_path().ok()?;
	path.to_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::services::jsonl::tool_use_paths;

	fn paths_in(cwd: Option<&str>, kind: &str, payload: Value) -> Vec<String> {
		tool_use_paths(&Value::Array(tool_calls(kind, &payload, cwd)), Some(Path::new("/home/me")))
	}

	fn paths(kind: &str, payload: Value) -> Vec<String> {
		paths_in(None, kind, payload)
	}

	fn finished(item: Value) -> Vec<String> {
		paths("event_msg", json!({ "type": "item_completed", "item": item }))
	}

	fn function(name: &str, arguments: Value) -> Vec<String> {
		let arguments = arguments.to_string();
		paths(
			"response_item",
			json!({ "type": "function_call", "name": name, "arguments": arguments }),
		)
	}

	#[test]
	fn a_finished_command_names_its_paths_and_then_its_directory() {
		assert_eq!(
			finished(json!({
				"type": "CommandExecution",
				"command": ["/bin/zsh", "-lc", "cat ~/b/x.md '/c d/y.md'"],
				"cwd": "file:///wt/a%20b",
				"parsed_cmd": [{ "type": "read", "path": "/parsed" }],
				"aggregated_output": "/printed/by/it",
			})),
			["/home/me/b/x.md", "/c", "/c d/y.md", "/wt/a b"]
		);
	}

	#[test]
	fn a_finished_patch_names_the_files_and_not_what_is_in_them() {
		assert_eq!(
			finished(json!({
				"type": "FileChange",
				"changes": { "/wt/a/x.md": { "type": "update", "unified_diff": "+see /wt/b/x.md" } },
				"stdout": "M /printed/x.md",
			})),
			["/wt/a/x.md"]
		);
		assert_eq!(
			finished(json!({
				"type": "FileChange",
				"changes": { "/wt/a/x.md": { "type": "update", "move_path": "/wt/b/x.md" } },
			})),
			["/wt/a/x.md", "/wt/b/x.md"]
		);
		assert!(finished(json!({ "type": "AgentMessage", "content": [{ "text": "/wt/a" }] }))
			.is_empty());
	}

	#[test]
	fn a_call_is_read_by_field() {
		let both = ["/wt/b/x", "/wt/a"];
		assert_eq!(
			function("exec_command", json!({ "cmd": "cat /wt/b/x", "workdir": "/wt/a" })),
			both
		);
		assert_eq!(
			function("shell_command", json!({ "command": "cat /wt/b/x", "workdir": "/wt/a" })),
			both
		);
		assert_eq!(
			function(
				"shell",
				json!({ "command": ["bash", "-lc", "cat /wt/b/x"], "workdir": "/wt/a" })
			),
			both
		);
		assert!(function("spawn_agent", json!({ "message": "work in /wt/b" })).is_empty());
		assert!(function("exec_command", json!({ "cmd": "ls", "workdir": "../b" })).is_empty());
	}

	/// `workdir` is optional, and without it the command runs in the thread's folder.
	#[test]
	fn a_call_that_names_no_directory_ran_in_the_threads() {
		let call = |name: &str, arguments: Value| {
			let arguments = arguments.to_string();
			let payload = json!({ "type": "function_call", "name": name, "arguments": arguments });
			paths_in(Some("/wt/a"), "response_item", payload)
		};
		assert_eq!(call("exec_command", json!({ "cmd": "cat /wt/b/x" })), ["/wt/b/x", "/wt/a"]);
		assert_eq!(
			call("exec_command", json!({ "cmd": "cat /wt/b/x", "workdir": "/wt/c" })),
			["/wt/b/x", "/wt/c"]
		);
		assert!(call("spawn_agent", json!({ "message": "work in /wt/b" })).is_empty());
		let shell =
			json!({ "type": "local_shell_call", "action": { "command": ["cat", "/wt/b/x"] } });
		assert_eq!(paths_in(Some("/wt/a"), "response_item", shell), ["/wt/b/x", "/wt/a"]);
	}

	/// A word of an argument list is literal, unless a shell is told to run it.
	#[test]
	fn a_word_is_one_path_and_a_script_is_many() {
		let command =
			|words: Value| finished(json!({ "type": "CommandExecution", "command": words }));
		assert_eq!(
			command(json!([
				"git",
				"-C",
				"/wt/red maple",
				"--work-tree=/wt/b",
				"add",
				"/wt/it's/x y"
			])),
			["/wt/red maple", "/wt/b", "/wt/it's/x y"]
		);
		assert!(command(json!(["ls", "~/wt/b"])).is_empty(), "no shell expands it");
		for run in [["bash", "-lc"], ["powershell.exe", "-Command"], ["cmd.exe", "/c"]] {
			assert_eq!(
				command(json!([run[0], run[1], "/wt/b/x.sh && cd ~/wt/a"])),
				["/wt/b/x.sh", "/home/me/wt/a"]
			);
		}
	}

	/// Written from `LocalShellAction` at `rust-v0.179.0`
	/// (`codex-rs/protocol/src/models.rs`): no bundled model offers the tool.
	#[test]
	fn a_local_shell_call_is_a_command_in_a_directory() {
		assert_eq!(
			paths(
				"response_item",
				json!({
					"type": "local_shell_call", "status": "completed", "call_id": "c",
					"action": {
						"type": "exec", "command": ["git", "-C", "/wt/b", "log"],
						"working_directory": "/wt/a",
					},
				})
			),
			["/wt/b", "/wt/a"]
		);
	}

	#[test]
	fn a_patch_is_read_by_its_headers_wherever_it_is() {
		let patch = "*** Begin Patch\n*** Add File: /wt/a/new file.md\n+/wt/b/in-text.md\n\
			*** Update File: /wt/a/old.md\n*** Move to: /wt/c/moved.md\n@@\n-/wt/b\n*** End Patch";
		let files = ["/wt/a/new file.md", "/wt/a/old.md", "/wt/c/moved.md"];
		let custom = json!({ "type": "custom_tool_call", "name": "apply_patch", "input": patch });
		assert_eq!(paths("response_item", custom), files);
		assert_eq!(function("apply_patch", json!({ "input": patch })), files);

		let script = format!("cd /wt/first && apply_patch <<'EOF'\n{patch}\nEOF\nls /wt/last");
		let mut around = vec!["/wt/first"];
		around.extend(files);
		around.push("/wt/last");
		assert_eq!(function("exec_command", json!({ "cmd": script })), around);
		assert_eq!(
			finished(json!({ "type": "CommandExecution", "command": ["apply_patch", patch] })),
			files
		);
	}

	#[test]
	fn a_patch_leaves_the_rest_of_its_script_as_it_was() {
		let patch = "*** Begin Patch\n*** Add File: /wt/a/x.md\n+it's in /wt/c\n*** End Patch";
		for script in [
			format!("apply_patch '{patch}\n' && cd ~/wt/b"),
			format!("apply_patch \"{patch}\" && cd ~/wt/b"),
			format!("apply_patch \"$(cat <<'EOF'\n{patch}\nEOF\n)\" && cd ~/wt/b"),
			format!("apply_patch <<'EOF'\n{patch}\nEOF\ncd ~/wt/b"),
		] {
			assert_eq!(
				function("exec_command", json!({ "cmd": script })),
				["/wt/a/x.md", "/home/me/wt/b"],
				"{script}"
			);
		}
		// Not a patch: Codex takes none without its last line.
		let search = json!({ "cmd": "rg '*** Begin Patch' /wt/b/src" });
		assert_eq!(function("exec_command", search), ["/wt/b/src"]);
	}

	#[test]
	fn what_a_tool_answered_and_what_is_unknown_name_nothing() {
		for payload in [
			json!({ "type": "function_call_output", "output": "/wt/b" }),
			json!({ "type": "custom_tool_call_output", "output": [{ "text": "/wt/b" }] }),
			json!({ "type": "custom_tool_call", "name": "exec", "input": "f('/wt/b')" }),
			json!({ "type": "function_call", "name": "exec_command", "arguments": "/wt/b" }),
			json!({ "type": "message", "content": [{ "text": "/wt/b" }] }),
			json!(null),
		] {
			assert!(paths("response_item", payload.clone()).is_empty(), "{payload}");
		}
		assert!(finished(json!({ "type": "CommandExecution", "cwd": "file://[" })).is_empty());
	}

	#[test]
	fn a_directory_uri_is_a_path_on_windows_too() {
		let (uri, path) = if cfg!(windows) {
			("file:///C:/wt/a%20b", r"C:\wt\a b")
		} else {
			("file:///wt/a%20b", "/wt/a b")
		};
		assert_eq!(local_path(uri).as_deref(), Some(path));
		assert_eq!(local_path(path).as_deref(), Some(path));
	}
}
