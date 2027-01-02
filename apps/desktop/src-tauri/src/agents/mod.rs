//! Agents — the CLIs factorai runs, and the places they keep their transcripts.
//!
//! A project is a folder in the workspace (`projects`); an agent store is a
//! **discovery source** we read to find out which folders an agent has worked
//! in. Two agents are known: Claude Code and Codex CLI. Each is an
//! [`AgentDescriptor`] plus five capabilities — spawn, discovery, transcripts,
//! status, usage — of which only spawn is required (ADR-0060, ADR-0112). A
//! capability an agent lacks is rendered as absent by the UI, never defaulted.
//!
//! Every agent's store is **read-only** to us. ADR-0004 says that of
//! `~/.claude/`; it generalises here.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub mod claude;
pub mod codex;
mod codex_calls;

/// The `discovered_projects.agent` / `profiles.agent` value for Claude Code.
/// One constant so the string is spelled once.
pub const CLAUDE: &str = "claude";
/// The same for Codex CLI (F30).
pub const CODEX: &str = "codex";

/// What an agent *is* to factorai before any capability is asked of it
/// (ADR-0060). Everything the settings card, the binary probe and the spawn
/// environment need to know, and nothing about how the agent behaves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgentDescriptor {
	/// The value every `agent` column holds. Stable; never renamed.
	pub id: &'static str,
	/// What the UI calls it.
	pub display_name: &'static str,
	/// What the three-tier probe looks for on `PATH` and in the candidate list.
	pub binary_name: &'static str,
	/// The variable the CLI reads its config directory from — a profile is a
	/// value for it, passed per spawn (ADR-0036).
	pub config_dir_env: &'static str,
	/// Whether the CLI refuses to start when that directory does not exist.
	/// Claude creates it on demand; Codex errors out
	/// (`codex-rs/utils/home-dir/src/lib.rs`), so `for_spawn` creates it first.
	pub config_dir_must_exist: bool,
	/// Who names a new session (ADR-0008 vs ADR-0062).
	pub id_source: IdSource,
	/// Status dialect, independent of who supplies the session ID (ADR-0082).
	pub status: Option<Status>,
	/// How to ask how much of the plan is used (F36, ADR-0112).
	pub usage: Option<Usage>,
	/// The vendor's own installer, for an agent that is not found (ADR-0127).
	pub installer: Installer,
}

/// The one command that installs an agent (F30 § "Installing an agent").
///
/// Fixed here and nowhere else: the dialog shows the string this holds and the
/// terminal manager runs the same one, so what the human confirmed is what runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Installer {
	/// For `bash`, on macOS and Linux.
	pub unix: &'static str,
	/// For Windows PowerShell.
	pub windows: &'static str,
	/// The site both come from, as the dialog names it.
	pub site: &'static str,
}

impl Installer {
	/// The command for the platform this was built for.
	pub fn command(&self) -> &'static str {
		if cfg!(windows) {
			self.windows
		} else {
			self.unix
		}
	}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Usage {
	Claude,
	Codex,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
	Claude,
	Codex,
}

/// Where a new session's id comes from (ADR-0062).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdSource {
	/// factorai mints it and hands it to the CLI (`claude --session-id`).
	Ours,
	/// The CLI mints it; factorai starts under a provisional id and adopts the
	/// agent's once it appears in the terminal title.
	Agent,
}

const REGISTRY: [AgentDescriptor; 2] = [
	AgentDescriptor {
		id: CLAUDE,
		display_name: "Claude Code",
		binary_name: "claude",
		config_dir_env: "CLAUDE_CONFIG_DIR",
		config_dir_must_exist: false,
		id_source: IdSource::Ours,
		status: Some(Status::Claude),
		usage: Some(Usage::Claude),
		installer: Installer {
			unix: "curl -fsSL https://claude.ai/install.sh | bash",
			windows: "irm https://claude.ai/install.ps1 | iex",
			site: "claude.ai",
		},
	},
	AgentDescriptor {
		id: CODEX,
		display_name: "Codex",
		binary_name: "codex",
		config_dir_env: "CODEX_HOME",
		config_dir_must_exist: true,
		id_source: IdSource::Agent,
		status: Some(Status::Codex),
		usage: Some(Usage::Codex),
		// In a terminal this installer asks whether to remove another Codex and
		// whether to start Codex now. Its own variable answers no to both.
		installer: Installer {
			unix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
			windows:
				"$env:CODEX_NON_INTERACTIVE=1; irm https://chatgpt.com/codex/install.ps1 | iex",
			site: "chatgpt.com",
		},
	},
];

/// Every agent factorai knows, in the order the Settings cards show them.
pub fn registry() -> &'static [AgentDescriptor] {
	&REGISTRY
}

/// The descriptor for an `agent` column value, or `None` for a string no
/// release of factorai ever wrote — which a caller treats as an error rather
/// than as Claude.
pub fn descriptor(id: &str) -> Option<&'static AgentDescriptor> {
	REGISTRY.iter().find(|d| d.id == id)
}

/// The id that survives an unknown or absent value: what a fresh install runs,
/// and what `agent.default` means when no row says otherwise (F30).
pub fn default_id() -> &'static str {
	CLAUDE
}

/// The directory an agent reads when no profile is passed: its own variable if
/// exported in the environment factorai was launched from, else its home
/// directory. For Claude that is `CLAUDE_CONFIG_DIR`, then `CLAUDE_HOME`, then
/// `~/.claude` (Q3); for Codex `CODEX_HOME`, then `~/.codex`.
pub fn ambient_dir(agent: &AgentDescriptor) -> PathBuf {
	ambient_override(agent, |key| std::env::var_os(key)).unwrap_or_else(|| home_store(agent))
}

/// The directory an agent reads when nothing names another one.
pub fn home_store(agent: &AgentDescriptor) -> PathBuf {
	let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
	match agent.id {
		CODEX => home.join(".codex"),
		_ => home.join(".claude"),
	}
}

fn ambient_override(
	agent: &AgentDescriptor,
	read: impl Fn(&str) -> Option<OsString>,
) -> Option<PathBuf> {
	let vars: &[&str] = match agent.id {
		CLAUDE => &["CLAUDE_CONFIG_DIR", "CLAUDE_HOME"],
		_ => &[agent.config_dir_env],
	};
	vars.iter().find_map(|var| {
		let path = PathBuf::from(read(var).filter(|v| !v.is_empty())?);
		// Seeding the default profile immediately arms a watcher. Never let a
		// Windows environment variable start a stopped distribution (ADR-0098).
		#[cfg(windows)]
		if crate::services::windows_files::is_wsl_share(&path) {
			return None;
		}
		Some(path)
	})
}

/// One directory an agent's store holds transcripts in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Discovered {
	/// Which agent's store this came from — [`CLAUDE`] or [`CODEX`].
	pub agent: &'static str,
	/// The agent's own name for the directory. Opaque to us: it is a foreign
	/// key into that agent's store, never an identity in ours.
	pub key: String,
	/// The working directory the transcripts belong to, when we could resolve
	/// it. `None` means we found a directory but never learned which folder it
	/// describes — unknown, which is not the same as gone.
	pub real_path: Option<String>,
}

/// Match a transcript's drive path to the folder returned by the picker
/// (ADR-0098). Windows tools can record forward slashes, different case or
/// a verbatim prefix. Only resolve drive paths, since probing a UNC share
/// could start a WSL distribution. Keep the agent's store key unchanged.
pub(crate) fn workspace_path(cwd: String) -> String {
	#[cfg(windows)]
	{
		use std::path::{Component, Prefix};
		let path = Path::new(&cwd);
		if let Some(Component::Prefix(prefix)) = path.components().next() {
			if path.is_absolute()
				&& matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
			{
				return dunce::canonicalize(path)
					.unwrap_or_else(|_| dunce::simplified(path).to_owned())
					.to_string_lossy()
					.into_owned();
			}
		}
	}
	cwd
}

/// What a folder is called in the UI: its last path component.
///
/// Falls back to the whole path for a root-level folder, which has no last
/// component but is still a thing you can point at.
pub fn display_name_for_path(real_path: &str) -> String {
	Path::new(real_path)
		.file_name()
		.map(|n| n.to_string_lossy().to_string())
		.unwrap_or_else(|| real_path.to_string())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[cfg(windows)]
	#[test]
	fn windows_ambient_stores_skip_wsl_without_probing_the_share() {
		let wsl = r"\\wsl.localhost\Ubuntu\home\alice";
		for agent in registry() {
			assert_eq!(ambient_override(agent, |_| Some(wsl.into())), None);
		}
		let claude = descriptor(CLAUDE).expect("Claude");
		let native = r"C:\Users\Alice\.claude";
		assert_eq!(
			ambient_override(claude, |key| Some(
				if key == "CLAUDE_HOME" { native } else { wsl }.into()
			)),
			Some(PathBuf::from(native))
		);
	}

	#[test]
	fn display_name_is_the_last_component() {
		assert_eq!(display_name_for_path("/home/alice/code/foo"), "foo");
	}

	#[test]
	fn display_name_falls_back_to_the_whole_path() {
		assert_eq!(display_name_for_path("/"), "/");
	}

	#[test]
	fn the_registry_names_both_agents_once() {
		let ids: Vec<&str> = registry().iter().map(|d| d.id).collect();
		assert_eq!(ids, vec![CLAUDE, CODEX]);
		assert_eq!(descriptor(CODEX).unwrap().binary_name, "codex");
		assert_eq!(descriptor("gemini"), None);
	}

	#[test]
	fn every_installer_is_the_vendors_own_over_https() {
		for agent in registry() {
			let Installer { unix, windows, site } = agent.installer;
			assert!(unix.starts_with(&format!("curl -fsSL https://{site}/")), "{unix}");
			assert!(unix.contains("/install.sh | "), "{unix}");
			assert!(windows.contains(&format!("irm https://{site}/")), "{windows}");
			assert!(windows.ends_with("/install.ps1 | iex"), "{windows}");
		}
	}

	#[test]
	fn the_codex_installer_never_stops_to_ask() {
		let Installer { unix, windows, .. } = descriptor(CODEX).unwrap().installer;
		// On the side of the pipe that runs the script, or `curl` gets it.
		assert!(unix.ends_with("| CODEX_NON_INTERACTIVE=1 sh"), "{unix}");
		assert!(windows.starts_with("$env:CODEX_NON_INTERACTIVE=1;"), "{windows}");
	}

	#[test]
	fn only_codex_needs_its_directory_to_exist_and_names_its_own_sessions() {
		let claude = descriptor(CLAUDE).unwrap();
		let codex = descriptor(CODEX).unwrap();
		assert!(!claude.config_dir_must_exist);
		assert!(codex.config_dir_must_exist);
		assert_eq!(claude.id_source, IdSource::Ours);
		assert_eq!(codex.id_source, IdSource::Agent);
	}
}
