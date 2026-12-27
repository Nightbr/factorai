//! Do the real CLIs still say how much is used the way `services::usage` asks?
//! (F36, ADR-0112.)
//!
//! Neither protocol is one we own, so nothing in CI can prove either holds.
//! `#[ignore]` because it needs both CLIs, and the second pair needs the default
//! profile of each to be signed in to a plan. No prompt is sent and nothing is
//! spent. Run it after a CLI upgrade and record the versions:
//!
//! ```bash
//! cargo test --test usage_conformance -- --ignored --nocapture
//! ```
//!
//! `CLAUDE_CONFIG_DIR` and `CODEX_HOME` choose another signed-in store.
//! Last observed green against Claude Code **2.1.358** and Codex **0.180.0**.

use std::process::Command;

use factorai_lib::agents;
use factorai_lib::services::usage::{self, AgentUsage};

fn ask(agent: &str, store: Option<&std::path::Path>) -> AgentUsage {
	let agent = agents::descriptor(agent).expect("a known agent");
	let empty = tempfile::tempdir().expect("a folder");
	let mut cmd = Command::new(agent.binary_name);
	if let Some(store) = store {
		cmd.env(agent.config_dir_env, store);
		cmd.env_remove("ANTHROPIC_API_KEY").env_remove("OPENAI_API_KEY");
	}
	let answer = usage::read(agent, cmd, empty.path(), || false).expect("an answer");
	let left = std::fs::read_dir(empty.path()).unwrap().count();
	assert_eq!(left, 0, "the folder it ran in stays empty");
	answer
}

fn is_signed_out_in_a_new_store(agent: &str) {
	let store = tempfile::tempdir().expect("a store");
	assert_eq!(ask(agent, Some(store.path())), AgentUsage::SignedOut);
}

fn has_limits_when_signed_in(agent: &str) {
	let AgentUsage::Limits { limits } = ask(agent, None) else {
		panic!("the default profile of {agent} is not signed in to a plan");
	};
	for limit in &limits {
		println!("{agent}: {limit:?}");
		assert!(limit.window_minutes.is_some(), "a limit without its length");
	}
	assert!(limits.iter().any(|l| l.scope.is_none()), "no limit for the whole plan");
}

#[test]
#[ignore = "needs the claude CLI"]
fn claude_says_a_new_store_is_signed_out() {
	is_signed_out_in_a_new_store(agents::CLAUDE);
}

#[test]
#[ignore = "needs the codex CLI"]
fn codex_says_a_new_store_is_signed_out() {
	is_signed_out_in_a_new_store(agents::CODEX);
}

#[test]
#[ignore = "needs the claude CLI, signed in"]
fn claude_says_how_much_is_used() {
	has_limits_when_signed_in(agents::CLAUDE);
}

#[test]
#[ignore = "needs the codex CLI, signed in"]
fn codex_says_how_much_is_used() {
	has_limits_when_signed_in(agents::CODEX);
}
