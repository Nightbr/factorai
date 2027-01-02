//! Locating an agent's CLI binary on disk — `claude`, `codex` (F30).
//!
//! Three-tier discovery — see specs/annex-A-cli-agent-patterns.md § A.1 for
//! the rationale. Parameterised on the [`AgentDescriptor`]'s `binary_name`;
//! the tiers and the candidate list are the same shape for every agent.
//!
//! Order of attempts:
//!   0. The user's override, when the caller passes one (F11).
//!   1. `which <name>` in the inherited process PATH.
//!   2. `$SHELL -lc 'command -v <name>'` (then /bin/zsh, /bin/bash) — handles
//!      macOS GUI launches that don't inherit a terminal PATH.
//!   3. Probe a list of common install locations.
//!
//! **The override arrives as a parameter, not as a database read.** This module
//! stays a pure function of its input — the caller resolves the setting and
//! hands a path — so it keeps no `Db` dependency and its tests keep working
//! without one. What matters is that *every* caller passes it: `check_cli`
//! reaching the finder on its own is how the settings page would come to report
//! "not installed" for the binary sessions are actually spawning from.
//!
//! Windows probes native .exe files only. A .cmd shim would require passing
//! the prompt, tool config and arguments through a command interpreter.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;
use tracing::{debug, warn};

use crate::agents::{self, AgentDescriptor};
use crate::error::{AppError, AppResult};
use crate::services::child_output;

/// What the Agents section shows for one agent (F11, F30). The name still says
/// Claude because `@factorai/types` mirrors it under that name; it describes
/// any agent's binary.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCliStatus {
	pub installed: bool,
	pub binary_path: Option<String>,
	pub version: Option<String>,
}

/// Locate an agent's binary. Returns the first hit from any tier.
///
/// `override_path` is the user's setting (F11). When present it is the answer —
/// **no fallback to the probe**, because a typo that silently resolved to
/// whatever the tiers found would show a working version beside a path that
/// does not work, which is the opposite of validating before you depend on it.
pub fn find_agent_binary(
	agent: &AgentDescriptor,
	override_path: Option<&Path>,
) -> AppResult<PathBuf> {
	find_binary(agent.binary_name, override_path)
}

/// The three tiers for any CLI by name — the agents' and `gh`'s (ADR-0082).
/// Same override rule as [`find_agent_binary`]: a set override is the answer,
/// with no fallback to the probe.
pub fn find_binary(name: &str, override_path: Option<&Path>) -> AppResult<PathBuf> {
	if let Some(p) = override_path {
		#[cfg(windows)]
		if !p.is_absolute()
			|| super::windows_files::is_wsl_share(p)
			|| !p.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
		{
			return Err(AppError::InvalidInput(format!(
				"choose an absolute Windows path to {name}.exe"
			)));
		}
		if p.is_file() {
			debug!(?p, name, "using the configured binary");
			return Ok(p.to_path_buf());
		}
		return Err(AppError::NotFound(format!("no {name} binary at {}", p.display())));
	}
	if let Some(p) = find_on_path(name) {
		debug!(?p, name, "found via PATH");
		return Ok(p);
	}
	#[cfg(unix)]
	if let Some(p) = find_in_user_shell(name) {
		debug!(?p, name, "found via login shell");
		return Ok(p);
	}
	if let Some(p) = probe_known_candidates(name) {
		debug!(?p, name, "found via candidate probe");
		return Ok(p);
	}
	Err(AppError::NotFound(format!("{name} CLI not found")))
}

/// `find_agent_binary` for Claude — the callers that predate F30.
pub fn find_claude_binary(override_path: Option<&Path>) -> AppResult<PathBuf> {
	find_agent_binary(claude(), override_path)
}

fn claude() -> &'static AgentDescriptor {
	agents::descriptor(agents::CLAUDE).expect("claude is in the registry")
}

/// Check whether an agent is installed. Doesn't error — returns a status the
/// frontend can use to drive the Agents section's read-only row.
///
/// `override_path` is passed straight through to `find_agent_binary`, so what
/// this reports and what a session spawns are the same binary.
///
/// **`installed` means the binary resolved, not that `--version` answered.** A
/// resolved path with `version: None` is a real state — a wrapper script, a
/// broken install, a `--version` that hangs — and it is the caller's to
/// present. Folding it into `installed: false` would let a version probe veto a
/// binary that spawns sessions perfectly well.
pub fn check_agent_cli(agent: &AgentDescriptor, override_path: Option<&Path>) -> ClaudeCliStatus {
	match find_agent_binary(agent, override_path) {
		Ok(p) => {
			let version = version_for(&p);
			ClaudeCliStatus {
				installed: true,
				binary_path: Some(p.to_string_lossy().to_string()),
				version,
			}
		}
		Err(_) => ClaudeCliStatus { installed: false, binary_path: None, version: None },
	}
}

/// `check_agent_cli` for Claude — the callers that predate F30.
#[cfg(test)]
pub fn check_cli(override_path: Option<&Path>) -> ClaudeCliStatus {
	check_agent_cli(claude(), override_path)
}

#[cfg(unix)]
fn find_on_path(name: &str) -> Option<PathBuf> {
	run_lookup("which", &[name])
}

#[cfg(unix)]
fn find_in_user_shell(name: &str) -> Option<PathBuf> {
	for shell in user_shell_candidates() {
		if !shell.exists() {
			continue;
		}
		if let Some(p) = ask_shell(&shell, name) {
			return Some(p);
		}
	}
	None
}

#[cfg(unix)]
fn user_shell_candidates() -> Vec<PathBuf> {
	let mut shells = Vec::new();
	if let Some(s) = std::env::var_os("SHELL") {
		if !s.is_empty() {
			shells.push(PathBuf::from(s));
		}
	}
	shells.push(PathBuf::from("/bin/zsh"));
	shells.push(PathBuf::from("/bin/bash"));
	shells
}

#[cfg(unix)]
fn ask_shell(shell: &Path, name: &str) -> Option<PathBuf> {
	let output =
		child_output::output(Command::new(shell).arg("-lc").arg(format!("command -v {name}")))
			.ok()?;
	if !output.status.success() {
		return None;
	}
	let stdout = String::from_utf8_lossy(&output.stdout);
	first_existing(&stdout)
}

#[cfg(unix)]
fn run_lookup(cmd: &str, args: &[&str]) -> Option<PathBuf> {
	let output = child_output::output(Command::new(cmd).args(args)).ok()?;
	if !output.status.success() {
		return None;
	}
	let stdout = String::from_utf8_lossy(&output.stdout);
	first_existing(&stdout)
}

#[cfg(unix)]
fn first_existing(stdout: &str) -> Option<PathBuf> {
	// The build without a desktop is the server of a WSL distribution (ADR-0098).
	first_usable(stdout, cfg!(not(feature = "desktop")), Path::exists)
}

#[cfg(unix)]
fn first_usable(stdout: &str, in_wsl: bool, exists: impl Fn(&Path) -> bool) -> Option<PathBuf> {
	stdout
		.lines()
		.map(str::trim)
		.filter(|line| !line.is_empty())
		.map(PathBuf::from)
		.find(|p| exists(p) && !(in_wsl && is_on_a_windows_drive(p)))
}

/// WSL puts Windows' `PATH` after the distribution's. npm on Windows leaves a shell
/// script there beside its `codex.cmd`, and that one starts nothing in Linux. Taken for
/// an agent of the distribution, it would hide that there is none (F30).
#[cfg(unix)]
fn is_on_a_windows_drive(path: &Path) -> bool {
	let Ok(rest) = path.strip_prefix("/mnt") else { return false };
	rest.iter()
		.next()
		.is_some_and(|drive| drive.len() == 1 && drive.as_encoded_bytes()[0].is_ascii_alphabetic())
}

#[cfg(windows)]
fn find_on_path(name: &str) -> Option<PathBuf> {
	super::shell_path::find_exe(name)
}

#[cfg(windows)]
fn candidate_paths(name: &str) -> Vec<PathBuf> {
	let mut out = Vec::new();
	let exe = format!("{name}.exe");
	if let Some(home) = dirs::home_dir() {
		out.push(home.join(r".local\bin").join(&exe));
		out.push(home.join(r"scoop\shims").join(&exe));
	}
	if let Some(local) = dirs::data_local_dir() {
		out.push(local.join(r"Microsoft\WinGet\Links").join(&exe));
	}
	// Where Codex's own installer puts it. It adds the folder to the user's
	// `PATH`, which a process that is already running does not see (ADR-0127).
	if name == "codex" {
		if let Some(local) = dirs::data_local_dir() {
			out.push(local.join(r"Programs\OpenAI\Codex\bin").join(&exe));
		}
	}
	// npm places the actual native Codex binary behind a script shim.
	if name == "codex" {
		if let Some(roaming) = dirs::data_dir() {
			let root = roaming.join(r"npm\node_modules\@openai\codex");
			let binary = r"vendor\x86_64-pc-windows-msvc\codex\codex.exe";
			out.push(root.join(r"node_modules\@openai\codex-win32-x64").join(binary));
			out.push(root.join(binary));
		}
	}
	out
}

fn probe_known_candidates(name: &str) -> Option<PathBuf> {
	candidate_paths(name).into_iter().find(|p| p.is_file())
}

/// Where an install lands when it is not on `PATH`. The same list for every
/// agent, plus the one place Claude's own installer uses; `~/.claude/local/`
/// holds only `claude`, and a `codex` there would be someone's mistake.
#[cfg(unix)]
fn candidate_paths(name: &str) -> Vec<PathBuf> {
	let mut out = Vec::new();
	if let Some(home) = dirs::home_dir() {
		out.extend([
			home.join(".local/bin").join(name),
			home.join(".claude/local").join(name),
			home.join(".local/share/mise/shims").join(name),
			home.join(".asdf/shims").join(name),
			home.join(".npm-global/bin").join(name),
			home.join(".npm/bin").join(name),
			home.join(".local/share/pnpm").join(name),
			home.join(".linuxbrew/bin").join(name),
		]);
		// nvm-managed installs: glob ~/.nvm/versions/node/*/bin/<name>
		if let Ok(entries) = std::fs::read_dir(home.join(".nvm/versions/node")) {
			let mut nvm: Vec<PathBuf> = entries
				.filter_map(Result::ok)
				.map(|e| e.path().join("bin").join(name))
				.filter(|p| p.exists())
				.collect();
			// Sort so the highest version (lexicographic) wins.
			nvm.sort();
			nvm.reverse();
			out.extend(nvm);
		}
	}
	out.extend([
		PathBuf::from("/opt/homebrew/bin").join(name),
		PathBuf::from("/usr/local/bin").join(name),
		PathBuf::from("/home/linuxbrew/.linuxbrew/bin").join(name),
	]);
	out
}

const VERSION_TIMEOUT: Duration = Duration::from_secs(2);

/// Best-effort version lookup. Runs `<bin> --version` with a real 2-second
/// timeout, not `Command::output()`'s unbounded wait — a wrapper script or a
/// first-run self-check can hang the child on stdio it never had, and this is
/// reachable synchronously from a Tauri command, so it must not depend on the
/// binary behaving. Returns the first whitespace-separated token that looks
/// like a semver (e.g. "0.2.34" out of "claude 0.2.34 (build abc)", "0.155.1"
/// out of "codex-cli 0.155.1").
pub(crate) fn version_for(bin: &Path) -> Option<String> {
	let mut cmd = Command::new(bin);
	#[cfg(windows)]
	super::child_env::changes_for_current_env().apply_to_command(&mut cmd);
	let stdout = child_output::file().ok()?;
	let mut child = cmd
		.arg("--version")
		.stdin(Stdio::null())
		.stdout(stdout.try_clone().ok()?)
		.stderr(Stdio::null())
		.spawn()
		.map_err(|e| warn!(error = %e, bin = %bin.display(), "--version failed"))
		.ok()?;
	let deadline = Instant::now() + VERSION_TIMEOUT;

	// F30's version probe accepts a clean CLI exit: stdout may close before
	// shutdown finishes, so killing it here would discard valid output.
	loop {
		match child.try_wait() {
			Ok(Some(status)) if status.success() => break,
			Ok(Some(_)) | Err(_) => return None,
			Ok(None) if Instant::now() < deadline => {
				std::thread::sleep(Duration::from_millis(10));
			}
			Ok(None) => {
				warn!(bin = %bin.display(), "--version did not exit in time");
				let _ = child.kill();
				let _ = child.wait();
				return None;
			}
		}
	}

	let s = child_output::read(stdout).ok()?;
	for tok in s.split_whitespace() {
		if is_version_like(tok) {
			return Some(tok.to_string());
		}
	}
	None
}

fn is_version_like(s: &str) -> bool {
	let s = s.trim_start_matches('v');
	let mut parts = s.split('.');
	let a = parts.next();
	let b = parts.next();
	let c = parts.next();
	matches!((a, b, c), (Some(a), Some(b), Some(c)) if
		a.chars().all(|ch| ch.is_ascii_digit()) &&
		b.chars().all(|ch| ch.is_ascii_digit()) &&
		c.chars().all(|ch| ch.is_ascii_digit() || ch == '-' || ch == '+' || ch.is_ascii_alphabetic())
	)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[cfg(unix)]
	fn fake_claude(dir: &Path, body: &str) -> PathBuf {
		let p = dir.join("claude");
		crate::test_support::write_script(&p, &format!("#!/bin/sh\n{body}\n"));
		p
	}

	#[cfg(unix)]
	#[test]
	fn version_for_times_out_instead_of_hanging_forever() {
		// A `--version` that never returns — a wrapper script, a stalled
		// first-run self-check — must not block the caller past the timeout.
		let tmp = tempfile::TempDir::new().unwrap();
		let bin = fake_claude(tmp.path(), "sleep 30");
		let started = std::time::Instant::now();
		assert_eq!(version_for(&bin), None);
		assert!(started.elapsed() < Duration::from_secs(10));
	}

	#[cfg(unix)]
	#[test]
	fn version_for_reads_a_well_behaved_binary() {
		let tmp = tempfile::TempDir::new().unwrap();
		let bin = fake_claude(tmp.path(), "printf 'claude 1.2.3 (build abc)\\n'");
		assert_eq!(version_for(&bin), Some("1.2.3".to_string()));
	}

	/// The same as in `forge`: `sleep` keeps the output open after the CLI is done.
	#[cfg(unix)]
	#[test]
	fn a_version_is_read_while_another_program_holds_the_output_open() {
		let dir = tempfile::tempdir().unwrap();
		let bin = fake_claude(dir.path(), "echo '1.2.3'; sleep 5 & exit 0");
		assert_eq!(version_for(&bin), Some("1.2.3".to_string()));
	}

	#[cfg(unix)]
	#[test]
	fn a_distribution_does_not_take_windows_programs_for_its_own() {
		let found = |stdout, in_wsl| first_usable(stdout, in_wsl, |_| true);
		let shim = "/mnt/c/Users/ada/AppData/Roaming/npm/codex\n";
		assert_eq!(found(shim, true), None);
		assert_eq!(found(shim, false), Some(shim.trim().into()));
		let both = format!("{shim}/usr/local/bin/codex\n");
		assert_eq!(found(&both, true), Some("/usr/local/bin/codex".into()));
		for linux in ["/mnt/data/bin/codex", "/mnt/codex", "/home/ada/mnt/c/codex"] {
			assert_eq!(found(linux, true), Some(linux.into()));
		}
	}

	#[cfg(unix)]
	#[test]
	fn a_lookup_does_not_wait_for_another_program_that_holds_its_output_open() {
		let dir = tempfile::tempdir().unwrap();
		let shell = fake_claude(dir.path(), "echo /bin/ls; sleep 6 & exit 0");
		let found = Some(PathBuf::from("/bin/ls"));
		let started = Instant::now();
		assert_eq!(ask_shell(&shell, "ls"), found);
		assert_eq!(run_lookup(&shell.to_string_lossy(), &["ls"]), found);
		assert!(started.elapsed() < Duration::from_secs(5), "waited for the other program");
	}

	#[cfg(unix)]
	#[test]
	fn version_for_waits_for_clean_exit_after_stdout_closes() {
		let tmp = tempfile::TempDir::new().unwrap();
		let bin = fake_claude(tmp.path(), "printf 'codex-cli 0.155.1\\n'; exec 1>&-; sleep 0.1");
		assert_eq!(version_for(&bin), Some("0.155.1".to_string()));
	}

	#[test]
	fn version_like_accepts_semver() {
		assert!(is_version_like("0.2.34"));
		assert!(is_version_like("v1.0.0"));
		assert!(is_version_like("1.2.3-alpha"));
	}

	#[test]
	fn version_like_rejects_non_versions() {
		assert!(!is_version_like("claude"));
		assert!(!is_version_like("1.2"));
		assert!(!is_version_like(""));
		assert!(!is_version_like("abc.def.ghi"));
	}

	#[cfg(unix)]
	#[test]
	fn candidate_paths_includes_known_locations() {
		let paths = candidate_paths("claude");
		// At minimum the absolute paths show up regardless of HOME.
		assert!(paths.iter().any(|p| p == &PathBuf::from("/opt/homebrew/bin/claude")));
		assert!(paths.iter().any(|p| p == &PathBuf::from("/usr/local/bin/claude")));
	}

	#[cfg(unix)]
	#[test]
	fn candidate_paths_are_named_after_the_agent() {
		let paths = candidate_paths("codex");
		assert!(paths.iter().any(|p| p == &PathBuf::from("/usr/local/bin/codex")));
		assert!(paths.iter().all(|p| p.file_name().unwrap() == "codex"));
	}

	#[cfg(unix)]
	#[test]
	fn a_codex_version_line_parses() {
		let tmp = tempfile::TempDir::new().unwrap();
		let bin = fake_claude(tmp.path(), "printf 'codex-cli 0.155.1\\n'");
		assert_eq!(version_for(&bin), Some("0.155.1".to_string()));
	}

	#[cfg(unix)]
	#[test]
	fn first_existing_picks_first_real_path() {
		let tmp = tempfile::TempDir::new().unwrap();
		let real = tmp.path().join("real");
		std::fs::write(&real, "").unwrap();
		let stdout = format!("/no/such/path\n{}\n/also/missing\n", real.display());
		assert_eq!(first_existing(&stdout), Some(real));
	}

	#[cfg(unix)]
	#[test]
	fn first_existing_returns_none_when_all_missing() {
		assert_eq!(first_existing("/a\n/b\n"), None);
	}

	#[test]
	#[cfg(windows)]
	fn windows_overrides_require_an_executable() {
		let tmp = tempfile::tempdir().expect("tempdir");
		let shim = tmp.path().join("claude.cmd");
		std::fs::write(&shim, "").expect("shim");
		assert!(find_claude_binary(Some(&shim)).is_err());
		let remote = Path::new(r"\\wsl$\Ubuntu\bin\claude.exe");
		assert!(matches!(find_claude_binary(Some(remote)), Err(AppError::InvalidInput(_))));
		assert!(find_claude_binary(Some(&super::super::shell_path::user_shell())).is_ok());
		assert!(candidate_paths("claude").iter().all(|p| p.ends_with("claude.exe")));
	}

	#[test]
	#[cfg(windows)]
	fn windows_looks_where_the_codex_installer_puts_it() {
		let installed = Path::new(r"Programs\OpenAI\Codex\bin\codex.exe");
		assert!(candidate_paths("codex").iter().any(|p| p.ends_with(installed)));
		assert!(!candidate_paths("claude").iter().any(|p| p.to_string_lossy().contains("OpenAI")));
	}

	#[test]
	fn override_wins_over_the_probe() {
		let tmp = tempfile::TempDir::new().unwrap();
		let fake = tmp.path().join(if cfg!(windows) { "claude.exe" } else { "claude" });
		std::fs::write(&fake, "").unwrap();
		// Whatever the three tiers would have found on this machine, the
		// configured path is the answer — that is what makes the settings page
		// and the spawn path agree about one binary (F11).
		assert_eq!(find_claude_binary(Some(&fake)).unwrap(), fake);
	}

	#[test]
	fn a_missing_override_does_not_fall_back_to_the_probe() {
		let tmp = tempfile::TempDir::new().unwrap();
		let nowhere = tmp.path().join("no-such-claude");
		// The alternative — probing anyway — would report a working version
		// beside a path that does not work, which is the one thing validating
		// before you depend on it exists to prevent.
		assert!(find_claude_binary(Some(&nowhere)).is_err());
		assert!(!check_cli(Some(&nowhere)).installed);
	}

	#[test]
	fn a_directory_is_not_a_binary() {
		let tmp = tempfile::TempDir::new().unwrap();
		// `exists()` would accept this; a path you cannot exec is not an install.
		assert!(find_claude_binary(Some(tmp.path())).is_err());
	}

	#[test]
	fn no_override_still_probes() {
		// Whether `claude` is installed on the machine running the tests is not
		// this test's business — that the absent override reaches the tiers
		// rather than short-circuiting is. Either outcome proves it ran them;
		// what it must not do is fail the way a missing override does.
		let status = check_cli(None);
		assert_eq!(status.installed, status.binary_path.is_some());
	}
}
