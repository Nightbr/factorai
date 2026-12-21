//! Pin the F10 counterfactual against the shipped scanner. The process bit at
//! each checkpoint came from ADR-0077's reader against that live Claude PID.
use std::path::Path;

use anyhow::Context;
use factorai_lib::services::osc_status::{Attention, Children, ClaudeStatus, Source, State};
use factorai_lib::services::proc_tree::Background;
use factorai_lib::services::{osc_title::TitleScanner, terminal::TerminalStatus};
use serde_json::Value;

#[test]
fn captured_osc_status_versus_the_title_and_process_rule() -> anyhow::Result<()> {
	let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures/osc-7501");
	let mut captures = 0;
	for file in std::fs::read_dir(fixtures)? {
		let path = file?.path();
		if path.extension().is_none_or(|ext| ext != "json") {
			continue;
		}
		let doc: Value = serde_json::from_slice(&std::fs::read(&path)?)?;
		for run in doc["runs"].as_array().context("missing runs")? {
			captures += 1;
			for width in [1, 7, usize::MAX] {
				let mut scanner = TitleScanner::default();
				let mut reader = ClaudeStatus::default();
				let mut observed = Source::Title(TerminalStatus::Working);
				let mut replies = Vec::new();
				let mut expected = Vec::new();
				let mut title = TerminalStatus::Working;
				let mut pending = Vec::new();
				for event in run["events"].as_array().context("missing events")? {
					match event[1].as_str() {
						Some("out") => {
							pending.extend_from_slice(
								event[2].as_str().context("missing frame")?.as_bytes(),
							);
						}
						Some("in") => {
							expected.push(event[2].as_str().context("missing reply")?.as_bytes())
						}
						Some("check") => {
							for chunk in pending.chunks(width) {
								if let Some(next) = reader.push(chunk, |bytes| {
									if run["answer"] == true {
										replies.push(bytes.to_vec());
										return true;
									}
									false
								}) {
									observed = next;
								}
								if let Some(next) = scanner.push(chunk) {
									title = next;
								}
							}
							pending.clear();
							assert_eq!(replies, expected);
							if expected.is_empty() {
								assert_eq!(observed, Source::Title(title));
							} else {
								let root = match event[5].as_str() {
									Some("working") => State::Working,
									Some("idle") => State::Idle,
									Some("done") => State::Done,
									Some("blocked:permission") => {
										State::Blocked(Attention::Permission)
									}
									Some("blocked:question") => State::Blocked(Attention::Question),
									other => anyhow::bail!("unexpected captured state {other:?}"),
								};
								// The captures replace child IDs with pseudonyms, so every
								// child is of an unknown kind here.
								let other = event[6]
									.as_object()
									.context("missing children")?
									.values()
									.any(|v| v == "working");
								let children = Children { other, ..Children::default() };
								assert_eq!(
									observed,
									Source::Reports { root: Some(root), children }
								);
							}
							let background =
								event[3].as_bool().context("missing process sample")?;
							let verdict = if title == TerminalStatus::WaitingInput && background {
								TerminalStatus::AwaitingProcess
							} else {
								title
							};
							let (execution, attention) = if expected.is_empty() {
								(verdict, None)
							} else {
								let execution = match (event[2].as_str(), run["case"].as_str()) {
									_ if background => TerminalStatus::AwaitingProcess,
									// The server case ends its turn with root working
									// and only a listener left: amber (ADR-0089).
									(Some("turn"), _)
									| (Some("dismissed"), Some("finish-first")) => TerminalStatus::Working,
									_ => TerminalStatus::WaitingInput,
								};
								let attention = match event[2].as_str() {
									Some("permission" | "finished-before-dismiss") => {
										Some(Attention::Permission)
									}
									Some("question") => Some(Attention::Question),
									_ => None,
								};
								(execution, attention)
							};
							// The bit is ADR-0077's verdict. Without it, only the server
							// fixture's shell holds a listener. A checkpoint after the
							// turn sees a quiet PTY.
							let tree = match (background, run["case"].as_str()) {
								(true, _) => Background::Work,
								(false, Some("server")) => Background::Server,
								_ => Background::None,
							};
							let busy = event[2] == "turn";
							assert_eq!(
								(observed.execution(tree, busy), observed.attention()),
								(execution, attention),
								"{} {} at {}",
								path.display(),
								run["case"],
								event[2]
							);
							assert_eq!(
								serde_json::to_value(verdict)?,
								event[4],
								"{} {} answer={} at {} with reads of {width}",
								path.display(),
								run["case"],
								run["answer"],
								event[2]
							);
						}
						// No terminal input or human action is output from the CLI.
						_ => {}
					}
				}
			}
		}
	}
	assert!(captures >= 50);
	Ok(())
}
