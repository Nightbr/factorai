//! F30. Replay the isolated CLI 0.179.0 store and PTY captures without starting Codex.
use std::path::{Path, PathBuf};

use factorai_lib::agents::codex;
use factorai_lib::services::{
	jsonl::flatten_message_text, osc_status::Source, terminal::TerminalStatus,
};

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
