use std::fs::File;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::Path;

use tracing::warn;

use crate::error::AppResult;
use crate::models::SessionEvent;
use crate::services::shell_words::{path_starts, read_path};

/// Streaming line-by-line parser. Malformed lines are logged and skipped —
/// the schema is undocumented and we'd rather keep going than fail a whole
/// session because of one bad line.
///
/// It also counts the bytes it has consumed **as whole lines**, which is what
/// makes indexing a transcript's tail possible (PERF-03,
/// `specs/10-performance.md`). See [`EventIter::complete_bytes`] for why a
/// trailing partial line is deliberately not counted.
pub struct EventIter {
	reader: BufReader<File>,
	line_buf: String,
	complete: u64,
}

impl EventIter {
	pub fn open(path: &Path) -> AppResult<Self> {
		Self::open_at(path, 0)
	}

	/// Read from `offset`, which must be a whole-line boundary — the value a
	/// previous run got from [`EventIter::complete_bytes`].
	pub fn open_at(path: &Path, offset: u64) -> AppResult<Self> {
		let mut file = File::open(path)?;
		if offset > 0 {
			file.seek(SeekFrom::Start(offset))?;
		}
		Ok(Self {
			reader: BufReader::with_capacity(64 * 1024, file),
			line_buf: String::with_capacity(4096),
			complete: offset,
		})
	}

	/// Skip `n` events without turning any of them into a `SessionEvent`.
	///
	/// `Iterator::skip` would deserialise each one only to drop it, and that is
	/// the part of reading a transcript's tail that grows with the transcript
	/// (PERF-07). The bytes still have to be read — a JSONL file has no index —
	/// but a line is only counted here, not parsed.
	///
	/// Counting matches what `next` yields: a blank line is not an event, and a
	/// line that will not parse is not one either. That second case means a
	/// malformed line is skipped by both and the count stays aligned.
	pub fn skip_events(mut self, n: usize) -> Self {
		let mut seen = 0;
		while seen < n {
			self.line_buf.clear();
			match self.reader.read_line(&mut self.line_buf) {
				Ok(0) => break,
				Ok(bytes) => {
					let whole = self.line_buf.ends_with('\n');
					let trimmed = self.line_buf.trim();
					if trimmed.is_empty() {
						if whole {
							self.complete += bytes as u64;
						}
						continue;
					}
					// The cheapest question that distinguishes an event from a line
					// `next` would have skipped, without building one.
					if serde_json::from_str::<serde::de::IgnoredAny>(trimmed).is_ok() {
						seen += 1;
						self.complete += bytes as u64;
					} else if whole {
						self.complete += bytes as u64;
					}
				}
				Err(e) => {
					warn!(error = %e, "jsonl read error");
					break;
				}
			}
		}
		self
	}

	/// The offset just past everything this iterator has finished with — every
	/// line whose event it yielded, and every whole line it permanently skipped.
	///
	/// **The one thing it never includes is a trailing line that failed to
	/// parse**, and that is the whole point. Claude Code appends to a transcript
	/// while the watcher is firing, so a read can land mid-line; a truncated line
	/// fails to parse and is skipped, and a next run that resumed from the file's
	/// *size* would skip the rest of it forever — one event lost, silently, on
	/// the only sessions anyone is watching. Resuming from here re-reads it once
	/// it is whole.
	///
	/// A line that parsed without a trailing newline **is** included: the JSON
	/// object was complete, the event has been taken, and re-reading it would
	/// double-count it. The newline that arrives later reads back as an empty
	/// line and is skipped.
	pub fn complete_bytes(&self) -> u64 {
		self.complete
	}
}

/// Does `offset` sit on a line boundary in `path`?
///
/// The resume point for an incremental index is a byte count, and a byte count
/// only means anything if the bytes before it are still the bytes we read
/// (PERF-03). A transcript that was rewritten rather than appended to — same
/// size or larger, different content — would otherwise resume in the middle of
/// a line and quietly index nothing at all.
///
/// One line is enough to tell: at a real boundary the next line parses, or is
/// blank, or there is nothing there yet. Anything else and the caller should
/// read the file from the start. A genuinely corrupt line in the middle of a
/// good transcript lands here too and costs one full parse, which is the right
/// price for not being sure.
pub fn is_line_boundary(path: &Path, offset: u64) -> AppResult<bool> {
	let mut file = File::open(path)?;
	file.seek(SeekFrom::Start(offset))?;
	let mut reader = BufReader::with_capacity(8 * 1024, file);
	let mut line = String::new();
	if reader.read_line(&mut line)? == 0 {
		return Ok(true);
	}
	let trimmed = line.trim();
	Ok(trimmed.is_empty() || serde_json::from_str::<SessionEvent>(trimmed).is_ok())
}

impl Iterator for EventIter {
	type Item = SessionEvent;

	fn next(&mut self) -> Option<Self::Item> {
		loop {
			self.line_buf.clear();
			match self.reader.read_line(&mut self.line_buf) {
				Ok(0) => return None,
				Ok(n) => {
					let whole = self.line_buf.ends_with('\n');
					let trimmed = self.line_buf.trim();
					if trimmed.is_empty() {
						if whole {
							self.complete += n as u64;
						}
						continue;
					}
					match serde_json::from_str::<SessionEvent>(trimmed) {
						Ok(ev) => {
							// Taken, so consumed — with or without its newline.
							self.complete += n as u64;
							return Some(ev);
						}
						Err(e) => {
							// A whole line that will not parse is skipped for good, so
							// it counts. A trailing one is most likely half-written, so
							// it does not: it is re-read when the rest of it lands.
							if whole {
								self.complete += n as u64;
							}
							warn!(error = %e, whole, "skipping malformed jsonl line");
							continue;
						}
					}
				}
				Err(e) => {
					warn!(error = %e, "jsonl read error");
					return None;
				}
			}
		}
	}
}

/// Flatten a message body into a plain-text string for FTS indexing. Handles
/// both `content: "..."` and `content: [{type:'text', text:'...'}]` shapes.
pub fn flatten_message_text(content: &serde_json::Value) -> String {
	match content {
		serde_json::Value::String(s) => s.clone(),
		serde_json::Value::Array(arr) => {
			let mut out = String::new();
			for block in arr {
				if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
					if !out.is_empty() {
						out.push('\n');
					}
					out.push_str(text);
				}
			}
			out
		}
		_ => String::new(),
	}
}

/// The absolute paths a message's `tool_use` blocks name, in order.
///
/// **This is deliberately a guess at another program's internal schema** (F21,
/// migrations 0009 and 0010), so every step of it is allowed to find nothing: a
/// block that is not a `tool_use`, an `input` that is not an object, a key we do
/// not know, or a relative path all yield nothing rather than an error. The
/// schema is undocumented and will change; when it does, this quietly stops
/// contributing and the two cwd signals carry the feature exactly as they did
/// before it existed.
///
/// **Relative paths are dropped rather than joined to the session's cwd.** A
/// tool's path is relative to wherever *that call* ran, which is not something
/// the transcript states, and the whole use of this value is deciding which of
/// two checkouts a path is inside. A wrong answer there is worse than no answer.
///
/// **A shell command's own paths count too**, and on the evidence they are the
/// ones that matter: the session that prompted this had 44 `Bash` calls and not
/// one `Read`, `Write` or `Edit`, so a harvest of file-tool keys alone found
/// nothing at all. See [`command_paths`] for how a command string is read, and
/// why reading it loosely is safe.
///
/// `home` is where `~/` and `$HOME/` lead on the host that wrote the transcript.
/// Without one they are skipped.
pub fn tool_use_paths(content: &serde_json::Value, home: Option<&Path>) -> Vec<String> {
	let home = home.and_then(Path::to_str);
	let serde_json::Value::Array(blocks) = content else {
		return Vec::new();
	};
	blocks
		.iter()
		.filter(|b| b.get("type").and_then(|v| v.as_str()) == Some("tool_use"))
		.filter_map(|b| b.get("input"))
		.flat_map(|input| {
			// `file_path` covers Read, Write and Edit; `notebook_path` is NotebookEdit's
			// name for the same thing. Both are checked because a session that only ever
			// edits notebooks is not a session we should be blind to.
			let named = ["file_path", "notebook_path"]
				.iter()
				.find_map(|key| input.get(key).and_then(|v| v.as_str()))
				.filter(|path| path.starts_with('/') || starts_drive_path(path.as_bytes()))
				.map(str::to_owned);
			// `command` is `Bash`'s only input, and the one an agent driving another
			// checkout by `git -C` and `cd` leaves its evidence in.
			let commanded = input
				.get("command")
				.and_then(|v| v.as_str())
				.map(|command| command_paths(command, home))
				.unwrap_or_default();
			named.into_iter().chain(commanded)
		})
		.collect()
}

/// Every absolute-path-shaped token in a shell command, in order.
///
/// **This is a scan, not a parse, and it does not need to be exact.** A command
/// line is not a path list — it holds redirects, `sed` expressions, globs, flags
/// and quoting, and resolving it properly would mean implementing a shell. It
/// does not have to be resolved properly, because the only consumer compares
/// every candidate against the repository's real checkouts and keeps the last
/// one that lands in a *linked* one. `/dev/null`, `/usr/bin/env` and a `sed`
/// script's slashes all resolve to no checkout and cost nothing; a stray token
/// that resolves to the main checkout is discarded by the same rule that
/// discards a config file read from there. That is why loose is safe here and
/// would not be safe if a single candidate were kept.
///
/// Two boundaries are all the precision it needs:
///
/// - A `/` starts a token only after whitespace, a quote, `=`, `,`, `:` or an
///   opening bracket — never after a word character, which is what keeps
///   `e2e/playwright.config.ts` from contributing a bogus `/playwright.config.ts`
///   and `sed -n 's/a/b/'` from contributing anything at all.
/// - A token ends at the first shell metacharacter or whitespace, so
///   `"$(cat /wt/a.ts)"` yields `/wt/a.ts` rather than `/wt/a.ts)"`.
///
/// A redirect's `>` is deliberately *not* a start boundary: `2>/dev/null` is
/// noise, and while the containment check would drop it anyway, a scan that
/// does not collect it cannot spend one of the kept slots on it.
///
/// **`~/`, `$HOME/` and `${HOME}/` are read as `home`, and only where the shell
/// would expand them.** That needs the quoting, which [`path_starts`] follows. An
/// absolute path stays loose: it is the same path in any quotes.
///
/// **A path the shell would read past that end is added whole, right after**, as
/// `/a b/c` after `/a` for `"/a b/c"`. After, because the latest path that lands
/// in a checkout wins. Added, because a quoted string that starts with a path is
/// more often a command or a sentence, and those have to keep what they gave.
fn command_paths(command: &str, home: Option<&str>) -> Vec<String> {
	let bytes = command.as_bytes();
	let mut out = Vec::new();
	let home = home.map(|home| home.trim_end_matches('/'));
	let mut starts = path_starts(command).into_iter().peekable();
	let mut i = 0;
	while i < bytes.len() {
		// A token can run over a start, as `/a:/b` does over its second.
		while starts.next_if(|start| start.at < i).is_some() {}
		let start = starts.next_if(|start| start.at == i);
		let in_home = home.filter(|_| start.is_some_and(|start| start.is_in_home()));
		let drive = starts_drive_path(&bytes[i..]);
		if in_home.is_none() && ((!drive && bytes[i] != b'/') || !starts_path(bytes, i)) {
			i += 1;
			continue;
		}
		let root = in_home.unwrap_or_default();
		i = start.map_or(i, |start| start.text);
		let text = i;
		while i < bytes.len() && (!ends_path(bytes[i]) || (drive && bytes[i] == b'\\')) {
			i += 1;
		}
		// Trailing punctuation is sentence noise rather than part of the name — a
		// path at the end of a `&&` chain or before a comma in prose.
		let token = trim_path(&command[text..i]);
		// `/` alone is the root, or home, which contains everything and so
		// distinguishes nothing. A token starting `//` is a URL's authority — `https://linear.app/…`
		// splits there, because `:` *is* a start boundary (`PATH=/a:/b`) — and a
		// session that links an issue tracker would otherwise spend two of the kept
		// slots on it.
		let names_something = |path: &str| path.len() > 1 && !path.starts_with("//");
		if names_something(token) {
			out.push(format!("{root}{token}"));
		}
		if let Some(whole) = start.map(|start| read_path(command, &start)) {
			let whole = trim_path(&whole);
			if whole != token && names_something(whole) {
				out.push(format!("{root}{whole}"));
			}
		}
	}
	out
}

/// A path without what a sentence or a chain of commands left at its end.
fn trim_path(path: &str) -> &str {
	path.trim_end_matches([',', ':', ';', '.', ' '])
}

pub(super) fn starts_drive_path(bytes: &[u8]) -> bool {
	matches!(bytes, [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
}

/// Can a `/` at `i` be the start of a path? Only at the start of the command or
/// after a character that separates words — see [`command_paths`].
pub(super) fn starts_path(bytes: &[u8], i: usize) -> bool {
	if i == 0 {
		return true;
	}
	matches!(
		bytes[i - 1],
		b' ' | b'\t'
			| b'\n'
			| b'\r'
			| b'\''
			| b'"'
			| b'`'
			| b'='
			| b','
			| b':'
			| b'('
			| b'{'
			| b'['
	)
}

/// Does a path token end at this byte? Whitespace and the shell metacharacters
/// that cannot appear in a path we would go on to compare.
pub(super) fn ends_path(byte: u8) -> bool {
	matches!(
		byte,
		b' ' | b'\t'
			| b'\n'
			| b'\r'
			| b'\''
			| b'"'
			| b'`'
			| b';'
			| b'|'
			| b'&'
			| b'<'
			| b'>'
			| b'$'
			| b'*'
			| b'?'
			| b'('
			| b')'
			| b'{'
			| b'}'
			| b'['
			| b']'
			| b'!'
			| b'='
			| b'#'
			| b'\\'
	)
}

/// Title derivation per specs/02-data-model.md § "Persistence implications".
/// `title_source` is the display form of the first user message that carried
/// intent — see [`title_display`], which the indexer applies while choosing it.
/// With none, the session UUID's prefix is the last resort.
pub fn derive_title(title_source: Option<&str>, session_id: &str) -> String {
	if let Some(text) = title_source {
		let trimmed = text.trim();
		if !trimmed.is_empty() {
			return trimmed.chars().take(60).collect();
		}
	}
	session_id.chars().take(8).collect()
}

/// The title text a single user message contributes, or `None` when it carries
/// nothing to title a session by.
///
/// Claude Code wraps what the user did in marker tags, and two kinds reach the
/// first user message wanting opposite treatment:
///
/// - **Commands** are intent worth a title, shown as they were typed with the
///   sigil kept: `<bash-input>git pull</bash-input>` → `!git pull`, and
///   `<command-name>/foo</command-name>` (+ optional `<command-args>`) →
///   `/foo args`.
/// - **Context** — the local-command caveat, a `<system-reminder>`, the IDE's
///   open-file note — is machinery, not something the user said. It is stripped;
///   whatever prose is left titles the session, and a message that was nothing
///   but context yields `None` so the next user message is tried instead.
///
/// The raw text still feeds FTS unchanged. See specs/02-data-model.md
/// § "Persistence implications".
pub fn title_display(text: &str) -> Option<String> {
	if let Some(cmd) = tag_inner(text, "bash-input").map(str::trim).filter(|c| !c.is_empty()) {
		return Some(format!("!{cmd}"));
	}
	if let Some(name) = tag_inner(text, "command-name")
		.map(|n| n.trim().trim_start_matches('/'))
		.filter(|n| !n.is_empty())
	{
		let mut out = format!("/{name}");
		if let Some(args) = tag_inner(text, "command-args").map(str::trim).filter(|a| !a.is_empty())
		{
			out.push(' ');
			out.push_str(args);
		}
		return Some(out);
	}
	// Older/argless slash shapes carry only the message; keep the command, sigilled.
	if let Some(msg) = tag_inner(text, "command-message")
		.map(|m| m.trim().trim_start_matches('/'))
		.filter(|m| !m.is_empty())
	{
		return Some(format!("/{msg}"));
	}
	let stripped = strip_image_markers(&strip_context_tags(text));
	let trimmed = stripped.trim();
	(!trimmed.is_empty()).then(|| trimmed.to_owned())
}

/// Codex flattens a pasted image to an opening marker, a closing tag, and an
/// adjacent image label before the user's words (specs/05-features.md § F30).
/// Leave incomplete markers and labels in ordinary prose alone.
pub fn strip_image_markers(text: &str) -> String {
	let mut out = text.to_owned();
	let mut removed = false;
	while let Some(start) = out.find("<image name=") {
		let Some(open_end) = out[start..].find('>').map(|offset| start + offset + 1) else {
			break;
		};
		let label = out[start + "<image name=".len()..open_end - 1]
			.split_once(" path=")
			.map(|(name, _)| name.to_owned())
			.filter(|name| name.starts_with("[Image #") && name.ends_with(']'));
		let mut end = open_end;
		if let Some(close_start) = out[open_end..].find("</image>").map(|offset| open_end + offset)
		{
			if out[open_end..close_start].trim().is_empty() {
				end = close_start + "</image>".len();
				if let Some(label) = label {
					let rest = out[end..].trim_start();
					if rest.starts_with(&label) {
						end = out.len() - rest.len() + label.len();
					}
				}
			}
		}
		out.replace_range(start..end, " ");
		removed = true;
	}
	if removed {
		out.split_whitespace().collect::<Vec<_>>().join(" ")
	} else {
		out
	}
}

/// The context-marker blocks Claude Code injects around a user message — the
/// paired `<tag>…</tag>` shapes that are machinery rather than user intent —
/// removed, so what the user actually wrote is left to title by. A tag with no
/// closing partner is left in place rather than swallowing the rest of the text.
fn strip_context_tags(text: &str) -> String {
	const CONTEXT_TAGS: [&str; 6] = [
		"local-command-caveat",
		"local-command-stdout",
		"local-command-stderr",
		"system-reminder",
		"ide_opened_file",
		"ide_selection",
	];
	let mut out = text.to_owned();
	for tag in CONTEXT_TAGS {
		let open = format!("<{tag}>");
		let close = format!("</{tag}>");
		while let Some(start) = out.find(&open) {
			let Some(rel) = out[start + open.len()..].find(&close) else {
				break;
			};
			let end = start + open.len() + rel + close.len();
			out.replace_range(start..end, "");
		}
	}
	out
}

/// The text between the first `<tag>` and its matching `</tag>`, if both appear.
fn tag_inner<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
	let start = text.find(&format!("<{tag}>"))? + tag.len() + 2;
	let end = start + text[start..].find(&format!("</{tag}>"))?;
	Some(&text[start..end])
}

#[cfg(test)]
mod tests {
	#[test]
	fn windows_file_and_shell_tools_report_native_absolute_paths() {
		let blocks = serde_json::json!([
		{ "type":"tool_use","input":{"file_path":r"C:\code\my checkout\main.rs"} },
		{ "type":"tool_use","input":{"command":r"git -C D:\other\checkout status && cd E:/other"} },
		{ "type":"tool_use","input":{"file_path":r"C:relative"} },
		]);
		assert_eq!(
			super::tool_use_paths(&blocks, None),
			[r"C:\code\my checkout\main.rs", r"D:\other\checkout", "E:/other"]
		);
	}

	use super::*;

	#[test]
	fn flatten_string_content() {
		let v = serde_json::json!("hello world");
		assert_eq!(flatten_message_text(&v), "hello world");
	}

	#[test]
	fn flatten_array_content() {
		let v = serde_json::json!([
			{"type": "text", "text": "first"},
			{"type": "tool_use", "name": "Read", "input": {}},
			{"type": "text", "text": "second"}
		]);
		assert_eq!(flatten_message_text(&v), "first\nsecond");
	}

	#[test]
	fn tool_use_paths_reads_the_shapes_claude_writes() {
		let v = serde_json::json!([
			{"type": "text", "text": "opening two files"},
			{"type": "tool_use", "name": "Read", "input": {"file_path": "/wt/feature-x/a.ts"}},
			{"type": "tool_use", "name": "NotebookEdit", "input": {"notebook_path": "/wt/feature-x/b.ipynb"}}
		]);
		assert_eq!(tool_use_paths(&v, None), vec!["/wt/feature-x/a.ts", "/wt/feature-x/b.ipynb"]);
	}

	/// Every way the guess can miss, in one place: a block that is not a
	/// `tool_use`, a tool with no path at all, and a path that is relative and so
	/// cannot be resolved against a checkout. None of them is an error, and none
	/// of them contributes.
	#[test]
	fn tool_use_paths_ignores_what_it_cannot_use() {
		let v = serde_json::json!([
			{"type": "text", "text": "thinking"},
			{"type": "tool_use", "name": "Bash", "input": {"command": "git -C ../wt status"}},
			{"type": "tool_use", "name": "Read", "input": {"file_path": "src/main.rs"}},
			{"type": "tool_result", "content": "ok"}
		]);
		assert!(tool_use_paths(&v, None).is_empty());
	}

	/// The shape that made the harvest read command lines at all: a session with
	/// no file-tool call in it, working in a worktree by `cd` and `git -C`.
	#[test]
	fn tool_use_paths_reads_a_shell_command() {
		let v = serde_json::json!([
			{"type": "tool_use", "name": "Bash", "input": {"command": "cd /wt/feature-x && pnpm lint"}},
			{"type": "tool_use", "name": "Bash", "input": {"command": "git -C /wt/feature-x log -1"}}
		]);
		assert_eq!(tool_use_paths(&v, None), vec!["/wt/feature-x", "/wt/feature-x"]);
	}

	/// Everything a loose scan of a command line must *not* turn into a path.
	/// None of it would survive the containment check either — this pins that the
	/// scan does not spend a kept slot on it in the first place.
	#[test]
	fn command_paths_skips_what_is_not_a_path() {
		assert!(command_paths("sed -n 's/foo/bar/' e2e/playwright.config.ts", None).is_empty());
		assert!(command_paths("pnpm test 2>/dev/null", None).is_empty());
		assert!(command_paths("echo a/b/c", None).is_empty());
		// The root contains everything and so distinguishes nothing.
		assert!(command_paths("ls /", None).is_empty());
		// A real one, from the session this was built from: `:` has to be a start
		// boundary for `PATH=/a:/b`, which makes a URL look like two paths.
		assert!(command_paths("gh issue view https://linear.app/x/issue/Y", None).is_empty());
	}

	/// The end boundary, in the two shapes that actually appear: a substitution
	/// and a quoted argument. A token that kept its trailing `)"` would match no
	/// checkout at all.
	#[test]
	fn command_paths_stops_at_shell_punctuation() {
		assert_eq!(
			command_paths(r#"cat "$(realpath /wt/feature-x/a.ts)""#, None),
			vec!["/wt/feature-x/a.ts"]
		);
		assert_eq!(command_paths("cd /wt/feature-x; ls", None), vec!["/wt/feature-x"]);
		assert_eq!(command_paths("rg -n foo /wt/feature-x/*.ts", None), vec!["/wt/feature-x/"]);
	}

	const HOME: Option<&str> = Some("/home/me");

	/// The sixth shape (F21): the same `cd` and `git -C`, spelled from home, so
	/// that a scan for a leading `/` found nothing at all.
	#[test]
	fn command_paths_expands_a_home_relative_path() {
		let wt = ["/home/me/code/wt"];
		assert_eq!(command_paths("cd ~/code/wt && git status", HOME), wt);
		assert_eq!(command_paths("git -C $HOME/code/wt log -1", HOME), wt);
		assert_eq!(command_paths(r#"git -C "${HOME}/code/wt" log"#, HOME), wt);
		assert_eq!(command_paths(r#"cd "$HOME"/code/wt; ls"#, HOME), wt);
		assert_eq!(command_paths("git worktree add -b feat/x ~/code/wt origin/main", HOME), wt);
		assert_eq!(command_paths("WT=~/code/wt", HOME), wt);
	}

	/// The latest path wins (F21), so an expanded one keeps its place in the
	/// command among the absolute ones.
	#[test]
	fn command_paths_keeps_the_order_of_a_chain() {
		assert_eq!(
			command_paths("cat /etc/hosts && cd ~/a && ls /wt/b; rm $HOME/c/*.log", HOME),
			["/etc/hosts", "/home/me/a", "/wt/b", "/home/me/c/"]
		);
	}

	#[test]
	fn command_paths_leaves_a_literal_home_alone() {
		assert!(command_paths(r#"echo '~/wt' "~/wt" '$HOME/wt' \~/wt"#, HOME).is_empty());
		assert!(command_paths("cd ../wt && ls $HOMEBREW/wt ~user/wt", HOME).is_empty());
		// Home itself holds every checkout under it and so distinguishes none.
		assert!(command_paths("ls ~/ $HOME/ ~", HOME).is_empty());
	}

	/// Quoting is read for home alone. An absolute path in quotes, a comment or a
	/// heredoc counted before, and an agent may well have meant it.
	#[test]
	fn command_paths_reads_absolute_paths_as_it_always_did() {
		for command in ["bash -c 'cd /wt/a'", "# see /wt/a", "cat <<'EOF'\n/wt/a\nEOF"] {
			assert_eq!(command_paths(command, HOME), ["/wt/a"], "{command}");
			assert_eq!(command_paths(command, None), ["/wt/a"], "{command}");
		}
	}

	/// A space the shell keeps in the path (#215). The cut path stays, and the
	/// whole one follows it, so that the whole one is the latest.
	#[test]
	fn command_paths_reads_a_quoted_or_escaped_space() {
		for command in [r#"cd "/a b/c" && ls"#, "cd '/a b/c' && ls", r"cd /a\ b/c && ls"] {
			assert_eq!(command_paths(command, HOME), ["/a", "/a b/c"], "{command}");
		}
		assert_eq!(command_paths(r#"X="/a b/c""#, HOME), ["/a", "/a b/c"]);
		assert_eq!(command_paths(r#"git "--git-dir=/a b/c""#, HOME), ["/a", "/a b/c"]);
		assert_eq!(command_paths(r#"cd "/a (old)/c""#, HOME), ["/a", "/a (old)/c"]);
		assert_eq!(command_paths(r#"cd "C:\a b\c""#, HOME), [r"C:\a", r"C:\a b\c"]);
		assert_eq!(command_paths("ls /a b/c", HOME), ["/a"]);
	}

	#[test]
	fn command_paths_reads_a_space_under_home() {
		let both = ["/home/me/a", "/home/me/a b/c"];
		assert_eq!(command_paths(r#"cd "$HOME/a b/c""#, HOME), both);
		assert_eq!(command_paths(r"cd ~/a\ b/c", HOME), both);
		// The `/c` after a closing quote was read before, and lands nowhere.
		assert_eq!(command_paths(r#"cd "$HOME"/'a b'/c"#, HOME), ["/home/me/a b/c", "/c"]);
		assert_eq!(command_paths(r#"cd ~/"a b"/c"#, HOME), ["/home/me/a b/c", "/c"]);
		assert_eq!(command_paths(r#"cd ~/"code/wt""#, HOME), ["/home/me/code/wt"]);
	}

	/// Most quoted strings that start with a path and hold a space are not one.
	/// Whatever they gave before, they still give, and the latest is the same.
	#[test]
	fn command_paths_still_reads_a_quoted_command_or_sentence() {
		assert_eq!(
			command_paths(r#"sh -c "/wt/a/run --dir /wt/b""#, HOME),
			["/wt/a/run", "/wt/a/run --dir /wt/b", "/wt/b"]
		);
		assert_eq!(
			command_paths(r#"sh -c "/wt/a/run --dir $HOME/b""#, HOME),
			["/wt/a/run", "/wt/a/run --dir", "/home/me/b"]
		);
		assert_eq!(command_paths(r#"echo "/wt/a is up""#, HOME), ["/wt/a", "/wt/a is up"]);
	}

	/// `/a:/b` is one token with two starts in it, and the second must not hold up
	/// the paths after it.
	#[test]
	fn command_paths_reads_a_space_after_a_list_of_paths() {
		assert_eq!(command_paths(r#"P=/a:/b; cd "/c d""#, HOME), ["/a:/b", "/c", "/c d"]);
	}

	#[test]
	fn command_paths_skips_a_url_with_an_escaped_space() {
		assert!(command_paths(r"curl https://example.com/a\ b", HOME).is_empty());
	}

	/// Inside a sentence, a script, a comment or a heredoc, no quote says where a
	/// path ends.
	#[test]
	fn command_paths_reads_up_to_the_space_where_no_quote_holds_the_path() {
		for command in [
			r#"echo "see /a b""#,
			"echo 'see /a b'",
			r#"bash -c 'cd "/a b"'"#,
			r#"ls # "/a b""#,
			"cat <<EOF\n\"/a b\"\nEOF",
		] {
			assert_eq!(command_paths(command, HOME), ["/a"], "{command}");
		}
	}

	#[test]
	fn a_home_that_cannot_be_named_expands_nothing() {
		assert!(command_paths("cd ~/wt", None).is_empty());
		assert_eq!(command_paths("cd ~/wt", Some("/")), ["/wt"]);
	}

	#[test]
	fn tool_use_paths_of_a_plain_string_body() {
		assert!(tool_use_paths(&serde_json::json!("just text"), None).is_empty());
	}

	#[test]
	fn flatten_other_shape() {
		let v = serde_json::json!({"role": "user"});
		assert_eq!(flatten_message_text(&v), "");
	}

	#[test]
	fn derive_title_from_user_text() {
		let title = derive_title(Some("Help me with this React hook"), "abc12345-rest");
		assert_eq!(title, "Help me with this React hook");
	}

	#[test]
	fn derive_title_caps_at_60_chars() {
		let long = "a".repeat(120);
		let title = derive_title(Some(&long), "abc12345-rest");
		assert_eq!(title.chars().count(), 60);
	}

	#[test]
	fn derive_title_falls_back_to_session_prefix() {
		let title = derive_title(None, "abc12345-rest");
		assert_eq!(title, "abc12345");
	}

	/// The 60-char cap counts the sigil too, so a long command is still bounded.
	#[test]
	fn derive_title_caps_a_long_source() {
		let long = format!("!{}", "a".repeat(120));
		let title = derive_title(Some(&long), "id");
		assert_eq!(title.chars().count(), 60);
		assert!(title.starts_with("!a"));
	}

	/// A `!`-command is titled by its command, sigil kept, not the wrapper tag —
	/// even when the transcript trails the captured stdout/stderr in the same text.
	#[test]
	fn title_display_unwraps_bash_input() {
		assert_eq!(
			title_display("<bash-input>git pull</bash-input>").as_deref(),
			Some("!git pull")
		);
		let with_output = "<bash-input>git status</bash-input>\n<bash-stdout>clean</bash-stdout>";
		assert_eq!(title_display(with_output).as_deref(), Some("!git status"));
	}

	/// A slash command keeps its `/`, normalises to exactly one, and appends args —
	/// whichever order the `command-*` tags appear in.
	#[test]
	fn title_display_unwraps_slash_command() {
		// A name already carrying its slash keeps exactly one.
		let named = "<command-message>foo</command-message><command-name>/foo</command-name>";
		assert_eq!(title_display(named).as_deref(), Some("/foo"));

		// A bare name gets a slash added, and args follow after a space.
		let with_args = "<command-name>foo</command-name><command-args>bar baz</command-args>";
		assert_eq!(title_display(with_args).as_deref(), Some("/foo bar baz"));

		// Message-only shape still reads as a slash command.
		assert_eq!(
			title_display("<command-message>foo</command-message>").as_deref(),
			Some("/foo")
		);
	}

	/// Injected context is stripped: a note the user did not type does not title a
	/// session, and one that only wraps context contributes nothing at all.
	#[test]
	fn title_display_strips_injected_context() {
		// Prose after an IDE note titles by the prose.
		let ide = "<ide_opened_file>The user opened /path/to/file in the IDE.</ide_opened_file>\nadd a test for this";
		assert_eq!(title_display(ide).as_deref(), Some("add a test for this"));

		// A message that is only context yields nothing, so the caller tries the next.
		let caveat = "<local-command-caveat>Caveat: messages below were generated while running local commands.</local-command-caveat>";
		assert_eq!(title_display(caveat), None);
		let reminder =
			"<system-reminder>\nThe user named this session \"my session\".\n</system-reminder>";
		assert_eq!(title_display(reminder), None);
	}

	/// Plain prose that merely mentions a tag name (no closing tag) is not a
	/// wrapper and passes through untouched.
	#[test]
	fn title_display_leaves_plain_prose_alone() {
		let prose = "how should a <bash-input> tag look in the title?";
		assert_eq!(title_display(prose).as_deref(), Some(prose));
	}

	#[test]
	fn title_display_skips_codex_image_marker() {
		let marker = "<image name=[Image #1] path=\"/tmp/codex-clipboard-VU2vYq.png\">";
		assert_eq!(
			title_display(&format!("{marker} </image> [Image #1] Fix the session title"))
				.as_deref(),
			Some("Fix the session title")
		);
		assert_eq!(title_display(&format!("{marker} </image> [Image #1]")), None);
		assert_eq!(
			title_display(&format!("{marker}\nFix the session title")).as_deref(),
			Some("Fix the session title")
		);
		assert_eq!(
			title_display(
				"Explain this <image name=[Image #2] path=\"/tmp/second.png\"> screenshot"
			)
			.as_deref(),
			Some("Explain this screenshot")
		);
		assert_eq!(
			title_display("Why does [Image #1] appear? ").as_deref(),
			Some("Why does [Image #1] appear?")
		);
	}

	// Real Claude events that the strict v1 parser was rejecting.
	#[test]
	fn parses_meta_events_without_uuid_or_timestamp() {
		use crate::models::SessionEvent;

		let mode = r#"{"type":"mode","mode":"normal","sessionId":"abc"}"#;
		let parsed: SessionEvent = serde_json::from_str(mode).expect("mode event must parse");
		assert_eq!(parsed.event_type, "mode");
		assert!(parsed.uuid.is_none());
		assert!(parsed.timestamp.is_none());

		let ai_title = r#"{"type":"ai-title","aiTitle":"Build factorai","sessionId":"abc"}"#;
		let parsed: SessionEvent = serde_json::from_str(ai_title).unwrap();
		assert_eq!(parsed.extra.get("aiTitle").and_then(|v| v.as_str()), Some("Build factorai"));

		let snapshot = r#"{"type":"file-history-snapshot","isSnapshotUpdate":true,"messageId":"m1","snapshot":{}}"#;
		let parsed: SessionEvent = serde_json::from_str(snapshot).unwrap();
		assert_eq!(parsed.event_type, "file-history-snapshot");
	}

	#[test]
	fn parses_conversational_event_with_full_shape() {
		use crate::models::SessionEvent;
		let line = r#"{"type":"user","uuid":"u1","parentUuid":null,"timestamp":"2026-01-01T00:00:00Z","sessionId":"s1","cwd":"/tmp","message":{"role":"user","content":"hello"}}"#;
		let ev: SessionEvent = serde_json::from_str(line).unwrap();
		assert_eq!(ev.event_type, "user");
		assert_eq!(ev.uuid.as_deref(), Some("u1"));
		assert_eq!(ev.cwd.as_deref(), Some("/tmp"));
		assert!(ev.message.is_some());
	}
}
