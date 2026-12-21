//! Sample the actual F10 process rule for scripts/qa/osc-status.py (ADR-0077).
//! This runs separately from the desktop app and emits no command lines or paths.
use std::collections::HashSet;

use factorai_lib::services::proc_tree::{classify_background_now, Background};

fn main() -> anyhow::Result<()> {
	let pid = std::env::args().nth(1).ok_or_else(|| anyhow::anyhow!("expected Claude PID"))?;
	let found = classify_background_now(pid.parse()?, &mut HashSet::new(), &[]);
	println!("{}", found == Background::Work);
	Ok(())
}
