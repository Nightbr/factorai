//! Do the real CLIs still list their skills the way `services::skills` asks?
//! (F3, ADR-0107.)
//!
//! Neither protocol is one we own, so nothing in CI can prove either holds.
//! `#[ignore]` because it needs both CLIs. It sends no prompt, needs no login
//! and costs nothing. Run it after a CLI upgrade and record the versions:
//!
//! ```bash
//! cargo test --test skills_conformance -- --ignored --nocapture
//! ```
//!
//! Last observed green against Claude Code **2.1.358** and Codex **0.180.0**.

use std::process::Command;

use factorai_lib::agents;
use factorai_lib::services::skills::{self, SkillSource};

fn lists_a_project_skill(agent: &str, folder: &str) {
	let agent = agents::descriptor(agent).expect("a known agent");
	let dir = tempfile::tempdir().expect("a folder");
	let project = dir.path().join("project").join(folder).join("skills/deploy");
	std::fs::create_dir_all(&project).unwrap();
	std::fs::write(
		project.join("SKILL.md"),
		"---\nname: deploy\ndescription: Ship it.\n---\nShip it.\n",
	)
	.unwrap();
	let by_hand = project.with_file_name("by-hand");
	std::fs::create_dir_all(&by_hand).unwrap();
	std::fs::write(
		by_hand.join("SKILL.md"),
		"---\nname: by-hand\ndescription: Mine.\ndisable-model-invocation: true\n---\nGo.\n",
	)
	.unwrap();
	let store = dir.path().join("store");
	std::fs::create_dir_all(&store).unwrap();
	let mut cmd = Command::new(agent.binary_name);
	cmd.env(agent.config_dir_env, &store);
	let list = skills::list(agent, cmd, &dir.path().join("project"), || false).expect("a list");
	println!("{}: {} skills", agent.display_name, list.len());
	let ours = list.iter().find(|s| s.name == "deploy").expect("the project's skill");
	assert_eq!((ours.description.as_str(), ours.source), ("Ship it.", SkillSource::Project));
	assert!(list.iter().any(|s| s.name == "by-hand"), "a skill only a person may call");
	assert!(list.iter().any(|s| s.source == SkillSource::Bundled), "bundled skills are listed");
	assert!(!list.iter().any(|s| s.name == "compact"), "a built-in command is not a skill");
}

#[test]
#[ignore = "needs the claude CLI"]
fn claude_lists_its_skills() {
	lists_a_project_skill(agents::CLAUDE, ".claude");
}

#[test]
#[ignore = "needs the codex CLI"]
fn codex_lists_its_skills() {
	lists_a_project_skill(agents::CODEX, ".agents");
}
