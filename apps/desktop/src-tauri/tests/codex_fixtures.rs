//! F30. Replay the isolated CLI 0.179.0 store and PTY captures without starting Codex.
use std::path::{Path, PathBuf};

use factorai_lib::agents::codex;
use factorai_lib::services::jsonl::{flatten_message_text, tool_use_paths};
use factorai_lib::services::osc_status::{Attention, CodexStatus, Signal, Source};
use factorai_lib::services::proc_tree::Background;
use factorai_lib::services::terminal::TerminalStatus;

fn store() -> PathBuf {
	Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures/codex/0.179.0")
}

fn hidden_rollout(folder: &str) -> anyhow::Result<PathBuf> {
	for entry in std::fs::read_dir(store().join(folder))? {
		let path = entry?.path();
		if codex::session_id_of(&path).is_some() {
			return Ok(path);
		}
	}
	anyhow::bail!("missing rollout in {folder}")
}

#[test]
fn the_renamed_thread_keeps_both_turns_and_stale_index_entries_stay_hidden() -> anyhow::Result<()> {
	let root = store();
	let names = codex::thread_names(&root);
	assert_eq!(names.len(), 3);
	let files = codex::rollouts(&root);
	assert_eq!(files.len(), 1);
	let id = codex::session_id_of(&files[0]).expect("active rollout");
	assert_eq!(names[&id], "Cedar Echo");

	for (folder, turns) in [("archived_sessions", 2), ("trashed", 1)] {
		let path = hidden_rollout(folder)?;
		let hidden = codex::session_id_of(&path).expect("hidden thread id");
		assert!(names.contains_key(&hidden));
		assert!(codex::transcript_path(&root, &hidden).is_none());
		let events = codex::RolloutIter::open_at(&path, 0)?;
		assert_eq!(events.filter(|e| e.event_type == "turn").count(), turns);
	}

	let events: Vec<_> = codex::RolloutIter::open_at(&files[0], 0)?.collect();
	assert_eq!(events.iter().filter(|e| e.event_type == "turn").count(), 2);
	let messages: Vec<_> = events
		.iter()
		.filter_map(|e| e.message.as_ref())
		.map(|m| flatten_message_text(&m.content))
		.collect();
	assert_eq!(
		messages,
		[
			"Only reply with the word cedar. Do not use tools.",
			"cedar",
			"What tree was that? Reply with only that word in uppercase. Do not use tools.",
			"CEDAR",
		]
	);
	Ok(())
}

/// F21. Each recording drives a linked worktree from a cwd that never moves: one
/// through `exec` programs, one through direct calls. Both also read a file of
/// another worktree, and patch in a line that names it.
#[test]
fn a_recorded_session_names_the_worktree_it_worked_in_last() -> anyhow::Result<()> {
	let folder = store().join("worktrees");
	let mut seen = Vec::new();
	for entry in std::fs::read_dir(folder)? {
		let path = entry?.path();
		// The same session from a `legacy` history, which has no record of a finished
		// command, is read from its plain calls.
		let text = std::fs::read_to_string(&path)?;
		let legacy = tempfile::NamedTempFile::new()?;
		let kept: Vec<_> = text.lines().filter(|l| !l.contains("item_completed")).collect();
		std::fs::write(legacy.path(), kept.join("\n"))?;

		let read = |path: &Path| -> anyhow::Result<Vec<String>> {
			let mut rollout = codex::RolloutIter::open_at(path, 0)?;
			let cwds: Vec<_> = rollout.by_ref().filter_map(|e| e.cwd).collect();
			assert!(cwds.iter().all(|cwd| cwd == "/home/alice/code/trees"));
			let calls = rollout.take_tool_calls().into();
			Ok(tool_use_paths(&calls, Some(Path::new("/home/alice"))))
		};
		seen.push((read(&path)?, read(legacy.path())?));
	}
	seen.sort();
	let [(direct, direct_legacy), (program, program_legacy)] = seen.as_slice() else {
		anyhow::bail!("two recordings");
	};
	let trees = "/home/alice/code/trees";
	let cedar = "/home/alice/worktrees/cedar/README.md";
	let maple = "/home/alice/worktrees/maple";
	let edited = "/home/alice/worktrees/maple/README.md";
	assert_eq!(direct_legacy, &[maple, trees, cedar, maple, edited]);
	assert_eq!(
		direct,
		&[maple, trees, maple, trees, cedar, maple, cedar, maple, edited, edited],
		"the call, then the record of it"
	);
	let red = "/home/alice/worktrees/red maple";
	assert_eq!(
		program,
		&[
			"/home/alice/worktrees/red",
			red,
			trees,
			cedar,
			red,
			red,
			"/home/alice/worktrees/red maple/README.md",
		]
	);
	assert!(program_legacy.is_empty(), "a JavaScript program is not read");
	Ok(())
}

#[test]
fn approval_titles_keep_the_thread_prefix_and_depend_on_spinner() -> anyhow::Result<()> {
	let root = store();
	let archive = hidden_rollout("archived_sessions")?;
	let id = codex::session_id_of(&archive).expect("archived thread id");
	for (file, expected) in [
		("tool.jsonl", Source::Title(TerminalStatus::Working)),
		("spinner.jsonl", Source::CodexActionRequired),
	] {
		let mut prefix_seen = false;
		let mut transitions = Vec::new();
		let mut submitted = false;
		let mut approved = false;
		for line in std::fs::read_to_string(root.join(file))?.lines() {
			let row: serde_json::Value = serde_json::from_str(line)?;
			if let Some(title) = row["title"].as_str() {
				if let Some(prefix) = codex::thread_prefix_from_title(title) {
					assert_eq!(prefix, &id[..29]);
					prefix_seen = true;
				}
				if submitted && !title.is_empty() {
					let state = codex::classify_title(title).expect("known turn state");
					if transitions.last() != Some(&state) {
						transitions.push(state);
					}
				}
			} else if row["key"] == "submit" {
				submitted = true;
				assert!(prefix_seen, "{file} must identify the thread before input");
			} else if row["key"] == "allow" {
				assert!(submitted);
				assert_eq!(transitions.last(), Some(&expected), "{file}");
				approved = true;
			}
		}
		assert!(approved);
		// Repeated spinner frames and both blink phases represent one
		// decision. After Allow, work resumes before the prompt returns.
		let working = Source::Title(TerminalStatus::Working);
		let ready = Source::Title(TerminalStatus::WaitingInput);
		if expected == Source::CodexActionRequired {
			assert_eq!(transitions, [working.clone(), expected, working, ready]);
		} else {
			assert_eq!(transitions, [working, ready]);
		}
	}
	Ok(())
}

/// ADR-0099. What each captured checkpoint means, whatever the size of a read.
#[test]
fn captured_reports_say_when_and_why_codex_is_blocked() -> anyhow::Result<()> {
	use TerminalStatus::{WaitingInput, Working};
	let doc: serde_json::Value =
		serde_json::from_str(&std::fs::read_to_string(store().join("status.json"))?)?;
	let runs = doc["runs"].as_array().expect("runs");
	assert_eq!(runs.len(), 10);
	for run in runs {
		let case = run["case"].as_str().expect("case");
		for width in [1, 7, usize::MAX] {
			let mut reader = CodexStatus::default();
			let mut source = Source::Title(TerminalStatus::Unknown);
			let mut pending = Vec::new();
			let mut prefix = None;
			for event in run["events"].as_array().expect("events") {
				if event[1] == "out" {
					pending.extend_from_slice(event[2].as_str().expect("frame").as_bytes());
				}
				if event[1] != "check" {
					continue;
				}
				for chunk in pending.chunks(width) {
					let read = reader.push(chunk);
					source = read.source.unwrap_or(source);
					prefix =
						read.title.as_deref().and_then(codex::thread_prefix_from_title).or(prefix);
				}
				pending.clear();
				let label = event[2].as_str().expect("label");
				let expected = match label {
					"trust" | "hooks" | "permission" => {
						(WaitingInput, Some(Attention::Permission), None)
					}
					"question" => (WaitingInput, Some(Attention::Question), None),
					// Asked, and working on: the session is not stopped.
					"asked" => (Working, Some(Attention::Question), None),
					"turn" | "allowed" | "answered" => (Working, None, None),
					"ready" | "accepted" => (WaitingInput, None, Some(Signal::Idle)),
					"result" if case == "error" => (WaitingInput, None, Some(Signal::Error)),
					"result" => (WaitingInput, None, Some(Signal::Done)),
					other => anyhow::bail!("unexpected checkpoint {other}"),
				};
				assert_eq!(
					(
						source.execution(Background::None, false),
						source.attention(),
						source.signal()
					),
					expected,
					"{case} at {label} with reads of {width}"
				);
			}
			assert!(prefix.is_some(), "{case} must still identify its thread");
		}
	}
	Ok(())
}
