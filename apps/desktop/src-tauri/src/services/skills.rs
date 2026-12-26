//! The skills a session can run, as its own CLI lists them (F3, ADR-0107).
//!
//! Each CLI answers this without a prompt: Claude Code on the control channel
//! of its stream-json mode, Codex over `app-server`. One short-lived process
//! per question, and nothing here reads a `SKILL.md`.
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tracing::warn;

use crate::agents::{self, AgentDescriptor};
use crate::error::{AppError, AppResult};

/// Both answer in under two seconds here. A cold start on a loaded machine is
/// what the rest is for.
const TIMEOUT: Duration = Duration::from_secs(15);
/// How often a wait looks at the session it is for.
const POLL: Duration = Duration::from_millis(20);
/// What a CLI gets to leave by itself once its input closes.
const GRACE: Duration = Duration::from_secs(1);

/// Mirrored as `Skill` in `@factorai/types`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
	/// What the CLI answers to, without the `/` or `$` in front.
	pub name: String,
	pub description: String,
	pub argument_hint: Option<String>,
	pub aliases: Vec<String>,
	pub source: SkillSource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SkillSource {
	Project,
	User,
	Plugin,
	Synced,
	Bundled,
	/// A source this version does not know. The skill still runs.
	Other,
}

/// Ask `agent` for the skills it loads in `cwd`. `cmd` is its binary under the
/// session's environment. Stops early when `gone` says the session ended, so
/// the process never outlives the app (ADR-0005).
pub fn list(
	agent: &AgentDescriptor,
	mut cmd: Command,
	cwd: &Path,
	gone: impl Fn() -> bool,
) -> AppResult<Vec<Skill>> {
	let (args, requests, mut reader) = match agent.id {
		agents::CODEX => codex(cwd),
		_ => claude(),
	};
	cmd.args(args)
		.current_dir(cwd)
		.stdin(Stdio::piped())
		.stdout(Stdio::piped())
		.stderr(Stdio::null());
	let failed = |why: &str| {
		warn!(agent = agent.id, why, "could not list skills");
		AppError::Process(format!("{} {why}.", agent.display_name))
	};
	let mut child = cmd.spawn().map_err(|_| failed("did not start"))?;
	let answer = ask(&mut child, &requests, &mut reader, TIMEOUT, &gone);
	finish(child, &gone);
	answer.map(distinct).map_err(failed)
}

/// Codex can report one name from two folders. Both rows would insert the same
/// call, so keep the first.
fn distinct(mut skills: Vec<Skill>) -> Vec<Skill> {
	let mut seen = HashSet::new();
	skills.retain(|s| seen.insert(s.name.clone()));
	skills
}

fn ask(
	child: &mut Child,
	requests: &[Value],
	reader: &mut Reader,
	timeout: Duration,
	gone: &impl Fn() -> bool,
) -> Result<Vec<Skill>, &'static str> {
	const LEFT: &str = "stopped before it listed its skills";
	let deadline = Instant::now() + timeout;
	let (tx, lines) = mpsc::channel();
	let stdout = child.stdout.take().ok_or(LEFT)?;
	std::thread::spawn(move || {
		for line in BufReader::new(stdout).lines().map_while(Result::ok) {
			if tx.send(line).is_err() {
				break;
			}
		}
	});
	// Kept open until the answer is in: both CLIs leave when it closes.
	let stdin = child.stdin.as_mut().ok_or(LEFT)?;
	for request in requests {
		writeln!(stdin, "{request}").map_err(|_| LEFT)?;
	}
	stdin.flush().map_err(|_| LEFT)?;
	loop {
		match lines.recv_timeout(POLL) {
			Ok(line) => {
				let Ok(message) = serde_json::from_str(&line) else { continue };
				if let Some(answer) = reader.read(&message) {
					return answer;
				}
			}
			Err(RecvTimeoutError::Disconnected) => return Err(LEFT),
			Err(RecvTimeoutError::Timeout) => {}
		}
		if gone() {
			return Err("closed before it listed its skills");
		}
		if Instant::now() >= deadline {
			return Err("did not list its skills in time");
		}
	}
}

/// Close the input, which both CLIs take as the end, and make sure of it. A
/// session that ends takes the process with it at once: the app does not wait
/// long for its children when it quits.
fn finish(mut child: Child, gone: &impl Fn() -> bool) {
	drop(child.stdin.take());
	let deadline = Instant::now() + GRACE;
	while !gone() && Instant::now() < deadline {
		if !matches!(child.try_wait(), Ok(None)) {
			return;
		}
		std::thread::sleep(POLL);
	}
	let _ = child.kill();
	let _ = child.wait();
}

type Protocol = (Vec<&'static str>, Vec<Value>, Reader);

/// Hooks and MCP servers stay off: a list must not run what a session start
/// runs. **It still loads the project's settings without a trust dialog**, so
/// only an agent that is past its own may be asked (ADR-0107).
fn claude() -> Protocol {
	let request = |id: &str, subtype: &str| json!({ "type": "control_request", "request_id": id, "request": { "subtype": subtype } });
	(
		vec![
			"-p",
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--verbose",
			"--no-session-persistence",
			"--strict-mcp-config",
			"--settings",
			r#"{"disableAllHooks":true}"#,
		],
		vec![request(COMMANDS, "initialize"), request(SKILLS, "reload_skills")],
		Reader::Claude(None),
	)
}

fn codex(cwd: &Path) -> Protocol {
	(
		vec!["app-server"],
		vec![
			json!({ "id": COMMANDS, "method": "initialize", "params": { "clientInfo": {
				"name": "factorai", "title": "factorai", "version": env!("CARGO_PKG_VERSION"),
			} } }),
			json!({ "method": "initialized" }),
			json!({ "id": SKILLS, "method": "skills/list", "params": { "cwds": [cwd] } }),
		],
		Reader::Codex,
	)
}

/// The two requests that get an answer, by id.
const COMMANDS: &str = "commands";
const SKILLS: &str = "skills";
const REFUSED: &str = "does not list its skills. Update it and try again";
const UNREADABLE: &str = "changed how it lists skills. Check for a factorai update";

/// Turns a CLI's messages into its answer, once it has all of it.
enum Reader {
	/// Holds what a person can call, until the skills arrive.
	Claude(Option<Vec<ClaudeCommand>>),
	Codex,
}

/// What a person can call in Claude Code: its skills and its own commands.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeCommand {
	name: String,
	#[serde(default)]
	description: String,
	/// The source, as the CLI appends it to the description.
	#[serde(default)]
	description_ending: String,
	/// A bundled skill's one line. Its description is written for the model.
	menu_description: Option<String>,
	#[serde(default)]
	argument_hint: String,
	#[serde(default)]
	aliases: Vec<String>,
	source: Option<String>,
	/// It came with the CLI, as a command or as a skill.
	#[serde(default)]
	builtin: bool,
}

/// What the model can load.
#[derive(Debug, Deserialize)]
struct ClaudeSkill {
	name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodexSkill {
	name: String,
	#[serde(default)]
	description: String,
	short_description: Option<String>,
	interface: Option<CodexInterface>,
	#[serde(default)]
	scope: String,
	#[serde(default)]
	enabled: bool,
	plugin_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodexInterface {
	short_description: Option<String>,
}

impl Reader {
	fn read(&mut self, message: &Value) -> Option<Result<Vec<Skill>, &'static str>> {
		self.answer(message).transpose()
	}

	/// `None` until the message that completes the answer.
	fn answer(&mut self, message: &Value) -> Result<Option<Vec<Skill>>, &'static str> {
		match self {
			Self::Claude(commands) => {
				if message["type"] != "control_response" {
					return Ok(None);
				}
				let response = &message["response"];
				if response["subtype"] != "success" {
					return Err(REFUSED);
				}
				let body = &response["response"];
				if response["request_id"] == COMMANDS {
					*commands = Some(each(&body["commands"])?);
					return Ok(None);
				}
				let Some(commands) = commands.take() else { return Ok(None) };
				let loaded: HashSet<_> =
					each::<ClaudeSkill>(&body["skills"])?.into_iter().map(|s| s.name).collect();
				let skills = commands.into_iter().filter(|c| c.is_skill(&loaded));
				Ok(Some(skills.map(ClaudeCommand::shown).collect()))
			}
			Self::Codex => {
				if message.get("error").is_some() {
					return Err(REFUSED);
				}
				if message["id"] != SKILLS {
					return Ok(None);
				}
				let mut skills = Vec::new();
				for folder in message["result"]["data"].as_array().ok_or(UNREADABLE)? {
					skills.extend(each::<CodexSkill>(&folder["skills"])?);
				}
				Ok(Some(skills.into_iter().filter(|s| s.enabled).map(CodexSkill::shown).collect()))
			}
		}
	}
}

/// Every element that parses. One odd entry does not cost the others. None at
/// all means the CLI changed its answer, which is not the same as no skills.
fn each<'a, T: Deserialize<'a>>(list: &'a Value) -> Result<Vec<T>, &'static str> {
	let all = list.as_array().ok_or(UNREADABLE)?;
	let read: Vec<T> = all.iter().filter_map(|v| T::deserialize(v).ok()).collect();
	if read.is_empty() && !all.is_empty() {
		return Err(UNREADABLE);
	}
	Ok(read)
}

impl ClaudeCommand {
	/// Tells a bundled skill from the CLI's own commands. Those that the model
	/// can load are in its list. The others, which only a person may call, are
	/// the ones with a line written for the menu.
	fn is_skill(&self, loaded: &HashSet<String>) -> bool {
		if self.builtin {
			self.menu_description.is_some() || loaded.contains(&self.name)
		} else {
			self.source.as_deref() != Some("workflow")
		}
	}

	fn shown(self) -> Skill {
		let source = match self.source.as_deref() {
			_ if self.builtin => SkillSource::Bundled,
			Some("project") => SkillSource::Project,
			Some("user") => SkillSource::User,
			Some("synced") => SkillSource::Synced,
			// A plugin's skill names no source. Its name carries the plugin's.
			None if self.name.contains(':') => SkillSource::Plugin,
			_ => SkillSource::Other,
		};
		// The source has its own place in a row, so take it out of the text:
		// "Ship it. (project)", and a plugin's "(Datadog) Ship it."
		let mut text = self.description.as_str();
		text = text.strip_suffix(self.description_ending.as_str()).unwrap_or(text);
		if source == SkillSource::Plugin && text.starts_with('(') {
			text = text.split_once(") ").map_or(text, |(_, rest)| rest);
		}
		Skill {
			description: self.menu_description.as_deref().unwrap_or(text).trim().to_owned(),
			name: self.name,
			argument_hint: Some(self.argument_hint).filter(|hint| !hint.is_empty()),
			aliases: self.aliases,
			source,
		}
	}
}

impl CodexSkill {
	fn shown(self) -> Skill {
		let source = match self.scope.as_str() {
			_ if self.plugin_id.is_some() => SkillSource::Plugin,
			"repo" => SkillSource::Project,
			"user" => SkillSource::User,
			"system" => SkillSource::Bundled,
			_ => SkillSource::Other,
		};
		let short = self.interface.and_then(|i| i.short_description).or(self.short_description);
		Skill {
			name: self.name,
			description: short.unwrap_or(self.description),
			argument_hint: None,
			aliases: Vec::new(),
			source,
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn read(reader: &mut Reader, messages: &[Value]) -> Option<Result<Vec<Skill>, &'static str>> {
		messages.iter().find_map(|m| reader.read(m))
	}

	fn control(id: &str, body: Value) -> Value {
		json!({ "type": "control_response", "response": {
			"subtype": "success", "request_id": id, "response": body,
		} })
	}

	/// The shapes of Claude Code 2.1.358.
	#[test]
	fn claude_lists_the_skills_a_person_can_call() {
		let answer = read(
			&mut Reader::Claude(None),
			&[
				json!({ "type": "system", "subtype": "hook_started" }),
				control(
					COMMANDS,
					json!({ "commands": [
						{ "name": "deploy", "description": "Ship it. (project)", "argumentHint": "[env]",
						  "source": "project", "descriptionEnding": " (project)" },
						{ "name": "datadog:logs", "description": "(Datadog) Read logs.", "argumentHint": "",
						  "aliases": ["logs"] },
						{ "name": "code-review", "description": "Long.", "builtin": true,
						  "menuDescription": "Review the diff" },
						{ "name": "compact", "description": "Free up context.", "builtin": true },
						{ "name": "manual", "description": "By hand. (user)", "source": "user",
						  "descriptionEnding": " (user)" },
						{ "name": "debug", "description": "Long.", "builtin": true, "menuDescription": "Debug" },
						{ "name": "research", "description": "Fan out.", "source": "workflow" },
					] }),
				),
				control(
					SKILLS,
					json!({ "skills": [
						{ "name": "deploy", "description": "Ship it. (project)", "argumentHint": "[env]",
						  "source": "project" },
						{ "name": "datadog:logs", "description": "(Datadog) Read logs.", "argumentHint": "",
						  "aliases": ["logs"] },
						{ "name": "code-review", "description": "Long.", "argumentHint": "", "builtin": true },
						{ "name": "for-the-model", "description": "Hidden.", "argumentHint": "" },
						{ "description": "No name." },
					] }),
				),
			],
		);
		let skill = |name: &str, description: &str, source| Skill {
			name: name.into(),
			description: description.into(),
			argument_hint: None,
			aliases: Vec::new(),
			source,
		};
		let expected = vec![
			Skill {
				argument_hint: Some("[env]".into()),
				..skill("deploy", "Ship it.", SkillSource::Project)
			},
			Skill {
				aliases: vec!["logs".into()],
				..skill("datadog:logs", "Read logs.", SkillSource::Plugin)
			},
			skill("code-review", "Review the diff", SkillSource::Bundled),
			// Only a person may call these two, so `reload_skills` leaves them out.
			skill("manual", "By hand.", SkillSource::User),
			skill("debug", "Debug", SkillSource::Bundled),
		];
		assert_eq!(answer, Some(Ok(expected)));
	}

	/// The shapes of Codex 0.179.0.
	#[test]
	fn codex_lists_its_enabled_skills() {
		let answer = read(
			&mut Reader::Codex,
			&[
				json!({ "id": COMMANDS, "result": { "codexHome": "/home/alice/.codex" } }),
				json!({ "method": "remoteControl/status/changed", "params": {} }),
				json!({ "id": SKILLS, "result": { "data": [{ "cwd": "/repo", "errors": [], "skills": [
					{ "name": "deploy", "description": "Long.", "path": "/repo/.agents/skills/deploy/SKILL.md",
					  "scope": "repo", "enabled": true, "pluginId": null,
					  "interface": { "shortDescription": "Ship it", "iconSmallUrl": null, "iconLargeUrl": null } },
					{ "name": "imagegen", "description": "Draw.", "scope": "system", "enabled": true, "pluginId": null },
					{ "name": "deploy", "description": "Another.", "scope": "user", "enabled": true, "pluginId": null },
					{ "name": "off", "description": "Off.", "scope": "user", "enabled": false, "pluginId": null },
				] }] } }),
			],
		);
		let skills = distinct(answer.expect("an answer").expect("skills"));
		let seen: Vec<_> =
			skills.iter().map(|s| (s.name.as_str(), s.description.as_str(), s.source)).collect();
		assert_eq!(
			seen,
			[
				("deploy", "Ship it", SkillSource::Project),
				("imagegen", "Draw.", SkillSource::Bundled)
			]
		);
	}

	#[test]
	fn a_refusal_is_an_error_and_not_an_empty_list() {
		let refused = json!({ "type": "control_response", "response": {
			"subtype": "error", "request_id": SKILLS, "error": "Unsupported control request subtype",
		} });
		assert_eq!(Reader::Claude(None).read(&refused), Some(Err(REFUSED)));
		let refused = json!({ "id": SKILLS, "error": { "code": -32601, "message": "no" } });
		assert_eq!(Reader::Codex.read(&refused), Some(Err(REFUSED)));
	}

	#[test]
	fn an_answer_in_a_new_shape_is_an_error_and_not_an_empty_list() {
		let claude = |commands: Value, skills: Value| {
			read(&mut Reader::Claude(None), &[control(COMMANDS, commands), control(SKILLS, skills)])
		};
		let one = json!({ "commands": [{ "name": "deploy" }] });
		assert_eq!(claude(json!({}), json!({ "skills": [] })), Some(Err(UNREADABLE)));
		assert_eq!(claude(one.clone(), json!({})), Some(Err(UNREADABLE)));
		assert_eq!(claude(json!({ "commands": ["deploy"] }), json!({})), Some(Err(UNREADABLE)));
		assert_eq!(
			claude(json!({ "commands": [] }), json!({ "skills": [] })),
			Some(Ok(Vec::new()))
		);
		for result in [json!({}), json!({ "data": [{ "cwd": "/repo" }] })] {
			let answer = Reader::Codex.read(&json!({ "id": SKILLS, "result": result }));
			assert_eq!(answer, Some(Err(UNREADABLE)));
		}
	}

	#[cfg(unix)]
	fn run(script: &str, timeout: Duration, gone: bool) -> (Result<Vec<Skill>, &'static str>, u32) {
		let mut child = Command::new("/bin/sh")
			.args(["-c", script])
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.spawn()
			.expect("a shell");
		let pid = child.id();
		let answer = ask(&mut child, &[json!({ "id": 1 })], &mut Reader::Codex, timeout, &|| gone);
		finish(child, &|| gone);
		(answer, pid)
	}

	#[cfg(unix)]
	fn alive(pid: u32) -> bool {
		// SAFETY: signal 0 only asks whether the process is there.
		unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
	}

	#[test]
	#[cfg(unix)]
	fn the_process_answers_once_and_leaves() {
		let script = r#"read -r _; echo noise; echo '{"id":"skills","result":{"data":[]}}'; cat"#;
		let (answer, pid) = run(script, TIMEOUT, false);
		assert_eq!(answer, Ok(Vec::new()));
		assert!(!alive(pid));
	}

	#[test]
	#[cfg(unix)]
	fn a_process_that_never_answers_is_killed() {
		// Ignores the end of its input, like a CLI stuck on something else.
		let silent = "exec sleep 30";
		let (answer, pid) = run(silent, Duration::from_millis(60), false);
		assert_eq!(answer, Err("did not list its skills in time"));
		assert!(!alive(pid));
		// The app waits half a second for its children when it quits (ADR-0005).
		let started = Instant::now();
		let (answer, pid) = run(silent, TIMEOUT, true);
		assert!(started.elapsed() < Duration::from_millis(400), "{:?}", started.elapsed());
		assert_eq!(answer, Err("closed before it listed its skills"));
		assert!(!alive(pid));
		let (answer, _) = run("exit 0", TIMEOUT, false);
		assert_eq!(answer, Err("stopped before it listed its skills"));
	}
}
