//! Whether an installed agent has a newer release, and how it is upgraded
//! (F30 § "An agent with a newer release", ADR-0128).
//!
//! Two questions, in this order. **What put the binary there** is read from its real
//! path. **What is the latest version** is asked of the feed that same upgrade would
//! install from, so factorai never announces a version the upgrade cannot reach. An
//! install whose owner has no such feed is not asked about.
//!
//! Nothing here changes an install. [`Inspected::update`] says what would: the
//! updater the vendor ships in the agent itself (ADR-0129).

use std::cmp::Ordering;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use anyhow::Context as _;
use semver::Version;
use serde::Serialize;
use serde_json::Value;
use tracing::debug;

use crate::agents::{self, AgentDescriptor};
use crate::services::agent_cli::ClaudeCliStatus;
use crate::services::{child_env, child_output};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const TIMEOUT: Duration = Duration::from_secs(15);

/// What put an agent's binary where it is. Mirrors `@factorai/types` `AgentOwner`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Owner {
	/// The vendor's own installer.
	Native,
	Npm,
	Pnpm,
	Bun,
	Homebrew,
	Winget,
	Apt,
	Dnf,
	Apk,
	Mise,
	Asdf,
	Unknown,
}

/// What a check found. Mirrors `@factorai/types` `AgentUpdateState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateState {
	/// `latest` names a newer version.
	Available,
	/// The installed version is the feed's.
	Current,
	/// The installed version is newer than the feed's: an upgrade would go back.
	Ahead,
	/// The organization does not allow the feed's version to start.
	Held,
	/// The feed did not answer, or not with a version.
	Unanswered,
	/// The agent's own settings turn updates off.
	Off,
	/// There is no feed to ask, or no version to compare with.
	Unchecked,
}

/// Whether factorai can run the agent's own updater. Mirrors `@factorai/types`
/// `AgentUpdater`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Updater {
	Ready,
	/// The installed version has no update command.
	TooOld,
	/// Its files are in a folder this user cannot write to.
	NotWritable,
}

/// Mirrors `@factorai/types` `AgentUpdateCheck`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUpdateCheck {
	/// The binary and its version, read for this check.
	pub status: ClaudeCliStatus,
	/// `None` when the agent is not installed.
	pub owner: Option<Owner>,
	/// What to type in a terminal to upgrade this install, when we know it.
	pub command: Option<String>,
	pub state: UpdateState,
	/// The newer version. `None` in every state but `Available`.
	pub latest: Option<String>,
	/// `None` when there is nothing to update to, or when the files are a package
	/// manager's.
	pub updater: Option<Updater>,
	/// The update also restarts the agent's background server.
	pub restarts_server: bool,
}

/// How to run an agent's own updater.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Update {
	pub agent: &'static AgentDescriptor,
	pub argv: Vec<String>,
	/// The store it runs under.
	pub config_dir: PathBuf,
	/// It also restarts the agent's background server.
	pub restarts_server: bool,
}

/// Claude Code's release channel. Its npm tags have the same names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Channel {
	Latest,
	Stable,
}

impl Channel {
	fn as_str(self) -> &'static str {
		match self {
			Channel::Latest => "latest",
			Channel::Stable => "stable",
		}
	}
}

/// Where a version is asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Feed {
	ClaudeRelease(Channel),
	CodexRelease,
	NpmTag { package: &'static str, tag: &'static str },
	Cask(&'static str),
}

/// The names one agent goes by with each package manager.
struct Names {
	package: &'static str,
	casks: &'static [&'static str],
	winget: &'static str,
	/// The folder under mise's `installs`, and what mise calls the tool.
	mise: &'static [(&'static str, &'static str)],
	/// The folders the vendor's installer keeps its versions in.
	versions: &'static [&'static str],
}

const CLAUDE: Names = Names {
	package: "@anthropic-ai/claude-code",
	casks: &["claude-code", "claude-code@latest"],
	winget: "Anthropic.ClaudeCode",
	mise: &[
		("claude", "claude"),
		("claude-code", "claude-code"),
		("npm-anthropic-ai-claude-code", "npm:@anthropic-ai/claude-code"),
	],
	versions: &["claude", "versions"],
};

const CODEX: Names = Names {
	package: "@openai/codex",
	casks: &["codex"],
	winget: "OpenAI.Codex",
	mise: &[("codex", "codex"), ("npm-openai-codex", "npm:@openai/codex")],
	versions: &["packages", "standalone", "releases"],
};

fn names(agent: &AgentDescriptor) -> &'static Names {
	match agent.id {
		agents::CODEX => &CODEX,
		_ => &CLAUDE,
	}
}

/// The places outside the binary's own path that a check reads.
#[derive(Debug, Clone)]
pub struct Places {
	/// The config directory of the agent's default profile, whose settings an
	/// update obeys.
	pub config_dir: PathBuf,
	/// Claude Code's settings for the whole machine, which win over a profile's.
	pub managed_settings: PathBuf,
	pub home: PathBuf,
	/// `/`, where a Linux package manager keeps its records.
	pub root: PathBuf,
}

impl Places {
	pub fn on_this_machine(config_dir: PathBuf) -> Self {
		let managed = if cfg!(target_os = "macos") {
			"/Library/Application Support/ClaudeCode/managed-settings.json"
		} else if cfg!(windows) {
			r"C:\Program Files\ClaudeCode\managed-settings.json"
		} else {
			"/etc/claude-code/managed-settings.json"
		};
		Places {
			config_dir,
			managed_settings: managed.into(),
			home: dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")),
			root: PathBuf::from("/"),
		}
	}
}

/// What is known about an install before anything is asked of the network.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Install {
	owner: Owner,
	command: Option<String>,
	feed: Option<Feed>,
}

impl Install {
	fn of(owner: Owner, command: impl Into<String>, feed: Option<Feed>) -> Self {
		Install { owner, command: Some(command.into()), feed }
	}

	/// The owner is known, and no one command upgrades it.
	fn without_command(owner: Owner) -> Self {
		Install { owner, command: None, feed: None }
	}
}

/// What put `bin` there. Its real path says it, except for a shim, which leads to
/// the version manager and not to the agent.
fn install_of(agent: &AgentDescriptor, bin: &Path, channel: Channel, places: &Places) -> Install {
	let names = names(agent);
	let real = dunce::canonicalize(bin).unwrap_or_else(|_| bin.to_owned());

	if let Some(install) = by_version_manager(names, bin, &real) {
		return install;
	}
	if let Some(install) = by_node_package_manager(names, bin, &real, channel) {
		return install;
	}
	if let Some(token) = after(&real, &["Caskroom"]) {
		return match names.casks.iter().find(|cask| **cask == token) {
			Some(cask) => Install::of(
				Owner::Homebrew,
				format!("brew upgrade --cask {cask}"),
				Some(Feed::Cask(cask)),
			),
			None => Install::without_command(Owner::Unknown),
		};
	}
	if [bin, &real].iter().any(|path| after(path, &["Microsoft", "WinGet"]).is_some()) {
		return Install::of(Owner::Winget, format!("winget upgrade {}", names.winget), None);
	}
	if is_native(agent, names, bin, &real, places) {
		let feed = match agent.id {
			agents::CODEX => Feed::CodexRelease,
			_ => Feed::ClaudeRelease(channel),
		};
		return Install::of(Owner::Native, format!("{} update", agent.binary_name), Some(feed));
	}
	by_system_packages(agent, &real, &places.root)
		.unwrap_or_else(|| Install::without_command(Owner::Unknown))
}

fn by_version_manager(names: &Names, bin: &Path, real: &Path) -> Option<Install> {
	let upgrade = |tool: &str| Install::of(Owner::Mise, format!("mise upgrade {tool}"), None);
	if after(bin, &["mise", "shims"]).is_some() {
		// Every shim is a link to mise itself. What it runs is one of mise's installs.
		let installs = bin.parent()?.parent()?.join("installs");
		let tool = names.mise.iter().find(|(folder, _)| installs.join(folder).is_dir());
		return Some(match tool {
			Some((_, tool)) => upgrade(tool),
			None => Install::without_command(Owner::Mise),
		});
	}
	if let Some(folder) = after(real, &["mise", "installs"]) {
		if let Some((_, tool)) = names.mise.iter().find(|(name, _)| *name == folder) {
			return Some(upgrade(tool));
		}
		// An npm package of a Node that mise installed is npm's.
		if after(real, &["node_modules"]).is_none() {
			return Some(Install::without_command(Owner::Mise));
		}
	}
	// asdf installs a version and then selects it, and how depends on its own version.
	if after(bin, &[".asdf", "shims"]).is_some() {
		return Some(Install::without_command(Owner::Asdf));
	}
	None
}

fn by_node_package_manager(
	names: &Names,
	bin: &Path,
	real: &Path,
	channel: Channel,
) -> Option<Install> {
	// Codex publishes no `stable` tag, and has no channel to choose.
	let tag = if names.package == CLAUDE.package { channel.as_str() } else { "latest" };
	let package = names.package;
	let install = |owner, run: &str| {
		Install::of(owner, format!("{run} {package}@{tag}"), Some(Feed::NpmTag { package, tag }))
	};
	let pnpm = || install(Owner::Pnpm, "pnpm add -g");

	// pnpm puts a script in its own folder, so the path ends there.
	let folder = bin.parent()?;
	let folder = if named(folder, "bin") { folder.parent()? } else { folder };
	if named(folder, "pnpm") && after(real, &["node_modules"]).is_none() {
		return Some(pnpm());
	}

	let parts = parts(real);
	let at = parts.iter().position(|part| part.eq_ignore_ascii_case("node_modules"))?;
	let installed = format!("{}/{}", parts.get(at + 1)?, parts.get(at + 2)?);
	// The binary itself can be in a package for its platform, named after this one.
	if !installed.strip_prefix(package).is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
	{
		return None;
	}
	let holder = at.checked_sub(1).and_then(|i| parts.get(i)).map(String::as_str);
	Some(if after(real, &[".bun", "install", "global"]).is_some() {
		install(Owner::Bun, "bun install -g")
	} else if after(real, &["pnpm", "global"]).is_some() {
		pnpm()
	} else if matches!(holder, Some("lib" | "npm" | "nodejs")) {
		install(Owner::Npm, "npm install -g")
	} else {
		// Yarn, a project's own `node_modules`, Claude Code's old local install.
		Install::without_command(Owner::Unknown)
	})
}

fn is_native(
	agent: &AgentDescriptor,
	names: &Names,
	bin: &Path,
	real: &Path,
	places: &Places,
) -> bool {
	// Claude Code's Windows installer puts the program itself on the path.
	if cfg!(windows)
		&& agent.id == agents::CLAUDE
		&& bin == places.home.join(r".local\bin\claude.exe")
	{
		return true;
	}
	// A path that names one version stays on it, whatever the update installs.
	after(real, names.versions).is_some() && after(bin, names.versions).is_none()
}

/// Claude Code has an apt, a dnf and an apk repository. Codex has none.
fn by_system_packages(agent: &AgentDescriptor, real: &Path, root: &Path) -> Option<Install> {
	if agent.id != agents::CLAUDE || !real.starts_with(root.join("usr/bin")) {
		return None;
	}
	let apk = || std::fs::read_to_string(root.join("lib/apk/db/installed"));
	if root.join("var/lib/dpkg/info/claude-code.list").is_file() {
		let command = "sudo apt update && sudo apt upgrade claude-code";
		Some(Install::of(Owner::Apt, command, None))
	} else if apk().is_ok_and(|db| db.lines().any(|line| line == "P:claude-code")) {
		Some(Install::of(Owner::Apk, "apk update && apk upgrade claude-code", None))
	} else if root.join("usr/bin/dnf").exists()
		&& rpm_package(real, root).is_some_and(|name| name == "claude-code")
	{
		Some(Install::of(Owner::Dnf, "sudo dnf upgrade claude-code", None))
	} else {
		None
	}
}

/// The package rpm says a file came with.
fn rpm_package(file: &Path, root: &Path) -> Option<String> {
	let mut rpm = Command::new(root.join("usr/bin/rpm"));
	rpm.args(["-qf", "--queryformat", "%{NAME}"]).arg(file);
	child_env::changes_for_current_env().apply_to_command(&mut rpm);
	let out = child_output::output(&mut rpm).ok()?;
	out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

fn parts(path: &Path) -> Vec<String> {
	path.components().map(|part| part.as_os_str().to_string_lossy().into_owned()).collect()
}

fn named(path: &Path, name: &str) -> bool {
	path.file_name().is_some_and(|last| last.eq_ignore_ascii_case(name))
}

/// Where in `parts` a path goes through these folders.
fn through(parts: &[String], folders: &[&str]) -> Option<usize> {
	parts.windows(folders.len()).position(|window| {
		window.iter().zip(folders).all(|(part, folder)| part.eq_ignore_ascii_case(folder))
	})
}

/// The part of `path` that follows these folders, when it goes through them.
fn after(path: &Path, folders: &[&str]) -> Option<String> {
	let parts = parts(path);
	parts.get(through(&parts, folders)? + folders.len()).cloned()
}

/// The folder that these folders are in, when `path` goes through them.
fn holder(path: &Path, folders: &[&str]) -> Option<PathBuf> {
	let at = through(&parts(path), folders)?;
	Some(path.components().take(at).collect())
}

/// The first Codex with `codex update`. An older one takes the word for a prompt.
const CODEX_UPDATE: Version = Version::new(0, 126, 0);

/// An install that the agent's own updater replaces.
#[derive(Debug)]
struct Native {
	updater: Updater,
	config_dir: PathBuf,
	restarts_server: bool,
}

impl Native {
	fn of(
		agent: &AgentDescriptor,
		bin: &Path,
		version: Option<&Version>,
		places: &Places,
	) -> Option<Self> {
		let real = dunce::canonicalize(bin).ok()?;
		let codex = agent.id == agents::CODEX;
		// Codex knows its install only under the home that holds it, which is not
		// always the default profile's.
		let config_dir =
			if codex { holder(&real, CODEX.versions)? } else { places.config_dir.clone() };
		// The folder of the versions, and the one with the command that leads to them.
		// Codex also has a link to the version in use, which it switches first.
		let mut written = vec![places.home.join(".local").join("bin")];
		if codex {
			let standalone = config_dir.join("packages").join("standalone");
			written.extend([standalone.join("releases"), standalone]);
		} else {
			written.push(real.parent()?.to_owned());
		}
		Some(Native {
			// One that does not say its version can be that old.
			updater: if codex && version.is_none_or(|version| *version < CODEX_UPDATE) {
				Updater::TooOld
			} else if written.iter().all(|dir| !dir.exists() || can_write(dir)) {
				Updater::Ready
			} else {
				Updater::NotWritable
			},
			restarts_server: codex && has_background_server(&config_dir),
			config_dir,
		})
	}
}

/// `codex update` as a terminal needs it: with the home that holds the install, unless
/// that is the one Codex looks in by itself.
fn codex_update_in(home: &Path, places: &Places) -> String {
	let own = places.home.join(".codex");
	if dunce::canonicalize(&own).unwrap_or(own) == home {
		return "codex update".into();
	}
	let home = home.to_string_lossy();
	if cfg!(windows) {
		format!("$env:CODEX_HOME='{}'; codex update", home.replace('\'', "''"))
	} else {
		format!("CODEX_HOME='{}' codex update", home.replace('\'', r"'\''"))
	}
}

/// Whether this user may put a file in `dir`, as far as the system says without one.
#[cfg(unix)]
fn can_write(dir: &Path) -> bool {
	use std::os::unix::ffi::OsStrExt as _;
	let Ok(path) = std::ffi::CString::new(dir.as_os_str().as_bytes()) else { return false };
	// SAFETY: `path` is a C string that lives through the call, which only reads it.
	unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
}

/// Windows has no such question that is not answered by writing. An update that is
/// refused there says so in its output.
#[cfg(windows)]
fn can_write(_dir: &Path) -> bool {
	true
}

/// Whether `codex update` also updates a background server in this home, which
/// restarts one that runs. Codex leaves it alone when its automatic updates are off.
fn has_background_server(home: &Path) -> bool {
	let state = home.join("app-server-daemon");
	let package = home.join("packages").join("app-server-daemon").join("current");
	if !state.is_dir() && !package.exists() {
		return false;
	}
	let settings = std::fs::read(state.join("settings.json")).ok();
	let settings = settings.and_then(|text| serde_json::from_slice::<Value>(&text).ok());
	let automatic = settings.as_ref().and_then(|json| json.pointer("/updater/autoUpdateEnabled"));
	automatic != Some(&Value::Bool(false))
}

/// What Claude Code's settings say about updates.
#[derive(Debug, PartialEq, Eq)]
struct ClaudeSettings {
	channel: Channel,
	off: bool,
	/// The newest version the organization allows to start.
	ceiling: Option<Version>,
}

impl ClaudeSettings {
	/// The machine's settings first, then the profile's, then the environment the CLI
	/// would inherit: the order Claude Code itself uses. A policy it gets from a server,
	/// a macOS profile or the Windows registry is not seen (ADR-0128).
	fn read(places: &Places, inherited: Option<String>) -> Self {
		let read = |path: &PathBuf| -> Option<Value> {
			serde_json::from_slice(&std::fs::read(path).ok()?).ok()
		};
		let managed: Vec<Value> =
			managed_files(&places.managed_settings).iter().filter_map(read).collect();
		let profile = read(&places.config_dir.join("settings.json"));
		let first =
			|pointer: &str| managed.iter().chain(&profile).find_map(|file| file.pointer(pointer));
		ClaudeSettings {
			channel: match first("/autoUpdatesChannel").and_then(Value::as_str) {
				Some("stable") => Channel::Stable,
				_ => Channel::Latest,
			},
			off: match first("/env/DISABLE_UPDATES") {
				Some(Value::String(text)) => is_on(text),
				Some(Value::Bool(on)) => *on,
				Some(Value::Number(number)) => number.as_f64() != Some(0.0),
				_ => inherited.is_some_and(|text| is_on(&text)),
			},
			// Claude Code reads it nowhere else, and ignores one that is not a version.
			ceiling: managed
				.iter()
				.find_map(|file| file.pointer("/requiredMaximumVersion"))
				.and_then(Value::as_str)
				.and_then(version_of),
		}
	}
}

/// `managed-settings.json` and the parts in the folder beside it, the one that wins
/// first. Claude Code merges the parts over the file, in the order of their names.
fn managed_files(base: &Path) -> Vec<PathBuf> {
	let mut files: Vec<PathBuf> = std::fs::read_dir(base.with_extension("d"))
		.into_iter()
		.flatten()
		.filter_map(|entry| Some(entry.ok()?.path()))
		.filter(|path| path.extension().is_some_and(|extension| extension == "json"))
		.collect();
	files.sort();
	files.reverse();
	files.push(base.to_owned());
	files
}

fn is_on(text: &str) -> bool {
	matches!(text.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on")
}

/// The four servers a version is asked of. A request says nothing about the machine,
/// the account or the version installed (ADR-0128).
#[derive(Debug, Clone)]
pub struct Feeds {
	claude: String,
	codex: String,
	npm: String,
	homebrew: String,
}

impl Default for Feeds {
	fn default() -> Self {
		Feeds {
			claude: "https://downloads.claude.ai/claude-code-releases".into(),
			codex: "https://api.github.com/repos/openai/codex/releases".into(),
			npm: "https://registry.npmjs.org/-/package".into(),
			homebrew: "https://formulae.brew.sh/api/cask".into(),
		}
	}
}

impl Feeds {
	/// All four on one server, for a test.
	pub fn on(server: &str) -> Self {
		Feeds {
			claude: format!("{server}/claude"),
			codex: format!("{server}/codex"),
			npm: format!("{server}/npm"),
			homebrew: format!("{server}/homebrew"),
		}
	}

	/// The real ones. A debug build can be pointed at a stub, to show an update that
	/// does not exist.
	pub fn from_env() -> Self {
		#[cfg(debug_assertions)]
		if let Ok(server) = std::env::var("FACTORAI_AGENT_FEEDS") {
			return Self::on(&server);
		}
		Self::default()
	}

	async fn latest(&self, feed: &Feed) -> anyhow::Result<Version> {
		let url = match feed {
			Feed::ClaudeRelease(channel) => format!("{}/{}", self.claude, channel.as_str()),
			Feed::CodexRelease => format!("{}/latest", self.codex),
			Feed::NpmTag { package, .. } => format!("{}/{package}/dist-tags", self.npm),
			Feed::Cask(cask) => format!("{}/{cask}.json", self.homebrew),
		};
		// reqwest has no TLS provider of its own here (see `linear`).
		if rustls::crypto::CryptoProvider::get_default().is_none() {
			let _ = rustls::crypto::ring::default_provider().install_default();
		}
		let body = reqwest::Client::builder()
			// GitHub refuses a request with no name. Ours has no version in it.
			.user_agent("factorai")
			.connect_timeout(CONNECT_TIMEOUT)
			.timeout(TIMEOUT)
			.build()?
			.get(url)
			.send()
			.await?
			.error_for_status()?
			.text()
			.await?;
		version_in(feed, &body)
	}
}

/// The version in a feed's answer.
fn version_in(feed: &Feed, body: &str) -> anyhow::Result<Version> {
	let field = |pointer: &str| -> anyhow::Result<String> {
		let json: Value = serde_json::from_str(body)?;
		let text = json.pointer(pointer).and_then(Value::as_str);
		Ok(text.with_context(|| format!("no {pointer} in the answer"))?.to_owned())
	};
	let text = match feed {
		Feed::ClaudeRelease(_) => body.trim().to_owned(),
		Feed::CodexRelease => field("/tag_name")?.trim_start_matches("rust-v").to_owned(),
		Feed::NpmTag { tag, .. } => field(&format!("/{tag}"))?,
		// Homebrew adds its own revision after a comma.
		Feed::Cask(_) => field("/version")?.split(',').next().unwrap_or_default().to_owned(),
	};
	Version::parse(&text).with_context(|| format!("{text:?} is not a version"))
}

/// An install as the disk describes it. What is left is to ask its feed.
pub struct Inspected {
	agent: &'static AgentDescriptor,
	status: ClaudeCliStatus,
	/// `None` when the agent is not installed.
	install: Option<Install>,
	/// `None` when a package manager or nobody known owns the files.
	native: Option<Native>,
	off: bool,
	ceiling: Option<Version>,
}

/// Find what owns `status`, an agent just probed, and what its settings say about
/// updates. Reads files and can start a program, so it is for a blocking thread.
pub fn inspect(
	agent: &'static AgentDescriptor,
	status: ClaudeCliStatus,
	places: &Places,
) -> Inspected {
	let settings = (agent.id == agents::CLAUDE)
		.then(|| ClaudeSettings::read(places, std::env::var("DISABLE_UPDATES").ok()));
	let channel = settings.as_ref().map_or(Channel::Latest, |s| s.channel);
	let bin = status.binary_path.as_deref().map(Path::new);
	let mut install = bin.map(|bin| install_of(agent, bin, channel, places));
	let native = bin
		.filter(|_| install.as_ref().is_some_and(|install| install.owner == Owner::Native))
		.and_then(|bin| {
			let version = status.version.as_deref().and_then(version_of);
			Native::of(agent, bin, version.as_ref(), places)
		});
	if let (agents::CODEX, Some(install), Some(native)) = (agent.id, &mut install, &native) {
		install.command = Some(match native.updater {
			// What its later versions run for `update`.
			Updater::TooOld => agent.installer.command().into(),
			_ => codex_update_in(&native.config_dir, places),
		});
	}
	Inspected {
		agent,
		install,
		native,
		off: settings.as_ref().is_some_and(|s| s.off),
		ceiling: settings.and_then(|s| s.ceiling),
		status,
	}
}

impl Inspected {
	/// The run that updates this install. `None` when factorai must not run one: the
	/// files are not the agent's own to replace, or its settings turn updates off.
	pub fn update(&self) -> Option<Update> {
		let native = self.native.as_ref().filter(|native| native.updater == Updater::Ready)?;
		let bin = self.status.binary_path.clone().filter(|_| !self.off)?;
		Some(Update {
			agent: self.agent,
			argv: vec![bin, "update".into()],
			config_dir: native.config_dir.clone(),
			restarts_server: native.restarts_server,
		})
	}

	/// Ask whether there is a newer release. A feed that fails is a state of the answer:
	/// nobody is told that a background check went wrong.
	pub async fn ask(self, feeds: &Feeds) -> AgentUpdateCheck {
		let Inspected { agent, status, install, native, off, ceiling } = self;
		let Some(install) = install else {
			return AgentUpdateCheck {
				status,
				owner: None,
				command: None,
				state: UpdateState::Unchecked,
				latest: None,
				updater: None,
				restarts_server: false,
			};
		};
		let installed = status.version.as_deref().and_then(version_of);
		let (state, latest) = match (&install.feed, installed) {
			_ if off => (UpdateState::Off, None),
			(Some(feed), Some(installed)) => match feeds.latest(feed).await {
				Ok(latest) => compare(&installed, latest, ceiling.as_ref()),
				Err(error) => {
					debug!(agent = agent.id, %error, "no answer about the latest version");
					(UpdateState::Unanswered, None)
				}
			},
			_ => (UpdateState::Unchecked, None),
		};
		// A command is shown only when it leads to a version that is wanted. Under a
		// ceiling that takes an answer, since it installs whatever is the latest.
		let wanted = match state {
			UpdateState::Off | UpdateState::Ahead | UpdateState::Held => false,
			UpdateState::Available | UpdateState::Current => true,
			UpdateState::Unanswered | UpdateState::Unchecked => ceiling.is_none(),
		};
		let native = native.filter(|_| state == UpdateState::Available);
		AgentUpdateCheck {
			status,
			updater: native.as_ref().map(|native| native.updater),
			restarts_server: native.is_some_and(|native| native.restarts_server),
			owner: Some(install.owner),
			command: install.command.filter(|_| wanted),
			state,
			latest,
		}
	}
}

fn compare(
	installed: &Version,
	latest: Version,
	ceiling: Option<&Version>,
) -> (UpdateState, Option<String>) {
	match latest.cmp_precedence(installed) {
		Ordering::Less => (UpdateState::Ahead, None),
		Ordering::Equal => (UpdateState::Current, None),
		Ordering::Greater if ceiling.is_some_and(|ceiling| latest > *ceiling) => {
			(UpdateState::Held, None)
		}
		Ordering::Greater => (UpdateState::Available, Some(latest.to_string())),
	}
}

fn version_of(text: &str) -> Option<Version> {
	Version::parse(text.trim_start_matches('v')).ok()
}

#[cfg(test)]
mod tests {
	use super::*;
	use tempfile::TempDir;

	/// A home folder and a root to put installs in. The root is a real path: macOS
	/// has its temp folder behind a link.
	struct Machine {
		_tmp: TempDir,
		places: Places,
	}

	impl Machine {
		fn new() -> Self {
			let tmp = TempDir::new().expect("tempdir");
			let root = dunce::canonicalize(tmp.path()).expect("real path");
			let home = root.join("home");
			std::fs::create_dir_all(&home).expect("home");
			let places = Places {
				config_dir: home.join(".claude"),
				managed_settings: root.join("etc/managed-settings.json"),
				home,
				root,
			};
			Machine { _tmp: tmp, places }
		}

		fn file(&self, path: impl AsRef<Path>, text: &str) -> PathBuf {
			let path = self.places.root.join(path);
			std::fs::create_dir_all(path.parent().expect("parent")).expect("folder");
			std::fs::write(&path, text).expect("write");
			path
		}

		#[cfg(unix)]
		fn link(&self, from: &str, to: &str) -> PathBuf {
			let target = self.file(to, "");
			let link = self.places.root.join(from);
			std::fs::create_dir_all(link.parent().expect("parent")).expect("folder");
			std::os::unix::fs::symlink(target, &link).expect("link");
			link
		}

		fn claude(&self, bin: &Path) -> Install {
			self.install(agents::CLAUDE, bin, Channel::Latest)
		}

		fn codex(&self, bin: &Path) -> Install {
			self.install(agents::CODEX, bin, Channel::Latest)
		}

		fn install(&self, agent: &str, bin: &Path, channel: Channel) -> Install {
			install_of(agents::descriptor(agent).expect("agent"), bin, channel, &self.places)
		}

		fn settings(&self, inherited: Option<&str>) -> ClaudeSettings {
			ClaudeSettings::read(&self.places, inherited.map(str::to_owned))
		}
	}

	fn unknown() -> Install {
		Install::without_command(Owner::Unknown)
	}

	#[cfg(unix)]
	fn npm(package: &'static str, tag: &'static str) -> Option<Feed> {
		Some(Feed::NpmTag { package, tag })
	}

	#[cfg(unix)]
	#[test]
	fn the_vendors_own_install_updates_itself() {
		let m = Machine::new();
		let claude = m.link("home/.local/bin/claude", "home/.local/share/claude/versions/2.1.0");
		assert_eq!(
			m.install(agents::CLAUDE, &claude, Channel::Stable),
			Install::of(Owner::Native, "claude update", Some(Feed::ClaudeRelease(Channel::Stable)))
		);
		let codex = m.link(
			"home/.local/bin/codex",
			"home/.codex/packages/standalone/releases/0.180.0-aarch64-apple-darwin/bin/codex",
		);
		assert_eq!(
			m.codex(&codex),
			Install::of(Owner::Native, "codex update", Some(Feed::CodexRelease))
		);
	}

	/// An update would install beside it, and the path would still name this one.
	#[test]
	fn a_path_to_one_version_is_not_offered_another() {
		let m = Machine::new();
		let claude = m.file("home/.local/share/claude/versions/2.1.0", "");
		assert_eq!(m.claude(&claude), unknown());
		let codex = m.file("home/.codex/packages/standalone/releases/0.180.0-x/bin/codex", "");
		assert_eq!(m.codex(&codex), unknown());
	}

	/// The installer leaves a launcher of your own in place, and updates do not reach it.
	#[test]
	fn a_launcher_of_your_own_is_not_the_vendors_install() {
		let m = Machine::new();
		let own = m.file("home/.local/bin/claude", "#!/bin/sh\n");
		if cfg!(unix) {
			assert_eq!(m.claude(&own), unknown());
		}
	}

	#[cfg(windows)]
	#[test]
	fn the_windows_installer_puts_the_program_itself_on_the_path() {
		let m = Machine::new();
		let bin = m.file(r"home\.local\bin\claude.exe", "");
		assert_eq!(m.claude(&bin).owner, Owner::Native);
		let links = m.file(r"home\AppData\Local\Microsoft\WinGet\Links\codex.exe", "");
		assert_eq!(
			m.codex(&links),
			Install::of(Owner::Winget, "winget upgrade OpenAI.Codex", None)
		);
	}

	#[cfg(unix)]
	#[test]
	fn homebrew_is_asked_about_the_cask_that_is_installed() {
		let m = Machine::new();
		for (link, cask) in
			[("opt/bin/claude", "claude-code"), ("opt/bin/claude-latest", "claude-code@latest")]
		{
			let bin = m.link(link, &format!("opt/Caskroom/{cask}/2.1.0/claude"));
			assert_eq!(
				m.claude(&bin),
				Install::of(
					Owner::Homebrew,
					format!("brew upgrade --cask {cask}"),
					Some(Feed::Cask(cask))
				)
			);
		}
		let codex = m.link("opt/bin/codex", "opt/Caskroom/codex/0.180.0/bin/codex");
		assert_eq!(m.codex(&codex).command.as_deref(), Some("brew upgrade --cask codex"));
		let other = m.link("opt/bin/other", "opt/Caskroom/someone-elses-claude/1.0.0/claude");
		assert_eq!(m.claude(&other), unknown());
	}

	#[cfg(unix)]
	#[test]
	fn npm_installs_the_tag_it_is_asked_about() {
		let m = Machine::new();
		let claude = m.link(
			"home/.nvm/versions/node/v22.1.0/bin/claude",
			"home/.nvm/versions/node/v22.1.0/lib/node_modules/@anthropic-ai/claude-code/cli.js",
		);
		let package = "@anthropic-ai/claude-code";
		assert_eq!(
			m.install(agents::CLAUDE, &claude, Channel::Stable),
			Install::of(
				Owner::Npm,
				"npm install -g @anthropic-ai/claude-code@stable",
				npm(package, "stable")
			)
		);
		let codex = m.link("usr/bin/codex", "usr/lib/node_modules/@openai/codex/bin/codex.js");
		assert_eq!(
			m.install(agents::CODEX, &codex, Channel::Stable),
			Install::of(
				Owner::Npm,
				"npm install -g @openai/codex@latest",
				npm("@openai/codex", "latest")
			)
		);
	}

	/// The program npm links to can be in the package of its platform.
	#[test]
	fn a_package_for_one_platform_is_the_agents() {
		let m = Machine::new();
		let bin = m.file(
			"npm/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex.exe",
			"",
		);
		assert_eq!(m.codex(&bin).owner, Owner::Npm);
		let other = m.file("npm/node_modules/@openai/codexes/codex.exe", "");
		assert_eq!(m.codex(&other), unknown());
	}

	#[cfg(unix)]
	#[test]
	fn bun_and_pnpm_are_told_from_npm() {
		let m = Machine::new();
		let bun = m.link(
			"home/.bun/bin/codex",
			"home/.bun/install/global/node_modules/@openai/codex/bin/codex.js",
		);
		assert_eq!(m.codex(&bun).command.as_deref(), Some("bun install -g @openai/codex@latest"));
		// A script, where the others make a link. Newer versions have a `bin` of their own.
		for path in ["home/Library/pnpm/claude", "home/.local/share/pnpm/bin/claude"] {
			let pnpm = m.claude(&m.file(path, "#!/bin/sh\n"));
			assert_eq!(pnpm.owner, Owner::Pnpm);
			assert_eq!(
				pnpm.command.as_deref(),
				Some("pnpm add -g @anthropic-ai/claude-code@latest")
			);
		}
	}

	#[test]
	fn a_package_installed_some_other_way_is_not_npms_global_one() {
		let m = Machine::new();
		for path in [
			"home/work/node_modules/@anthropic-ai/claude-code/cli.js",
			"home/.claude/local/node_modules/@anthropic-ai/claude-code/cli.js",
			"home/.config/yarn/global/node_modules/@anthropic-ai/claude-code/cli.js",
		] {
			assert_eq!(m.claude(&m.file(path, "")), unknown(), "{path}");
		}
	}

	/// A shim is a link to mise, which Homebrew may have installed.
	#[cfg(unix)]
	#[test]
	fn a_shim_belongs_to_the_version_manager() {
		let m = Machine::new();
		let shim = m.link("home/.local/share/mise/shims/claude", "opt/Cellar/mise/1/bin/mise");
		assert_eq!(m.claude(&shim), Install::without_command(Owner::Mise));

		std::fs::create_dir_all(
			m.places.home.join(".local/share/mise/installs/npm-anthropic-ai-claude-code"),
		)
		.expect("install");
		assert_eq!(
			m.claude(&shim),
			Install::of(Owner::Mise, "mise upgrade npm:@anthropic-ai/claude-code", None)
		);

		let direct = m.file("home/.local/share/mise/installs/codex/0.180.0/codex", "");
		assert_eq!(m.codex(&direct), Install::of(Owner::Mise, "mise upgrade codex", None));

		let asdf = m.file("home/.asdf/shims/claude", "#!/bin/sh\n");
		assert_eq!(m.claude(&asdf), Install::without_command(Owner::Asdf));
	}

	#[test]
	fn an_npm_package_of_a_node_from_mise_is_npms() {
		let m = Machine::new();
		let bin = m.file(
			"home/.local/share/mise/installs/node/22.1.0/lib/node_modules/@openai/codex/bin/codex.js",
			"",
		);
		assert_eq!(m.codex(&bin).owner, Owner::Npm);
	}

	#[test]
	fn a_system_package_is_told_from_the_systems_records() {
		let m = Machine::new();
		let bin = m.file("usr/bin/claude", "");
		assert_eq!(m.claude(&bin), unknown());

		m.file("lib/apk/db/installed", "P:bash\nV:5\n\nP:claude-code\nV:2\n");
		assert_eq!(m.claude(&bin).owner, Owner::Apk);

		m.file("var/lib/dpkg/info/claude-code.list", "/usr/bin/claude\n");
		assert_eq!(m.claude(&bin).owner, Owner::Apt);
		assert_eq!(m.claude(&bin).feed, None);

		assert_eq!(m.codex(&m.file("usr/bin/codex", "")), unknown());
	}

	/// A file put there by hand has no package, and rpm says so by failing.
	#[cfg(unix)]
	#[test]
	fn dnf_owns_what_rpm_says_came_with_the_package() {
		let m = Machine::new();
		let bin = m.file("usr/bin/claude", "");
		m.file("usr/bin/dnf", "");
		for (rpm, expected) in [
			("printf claude-code", Some("sudo dnf upgrade claude-code")),
			("printf another-package", None),
			("echo 'file is not owned by any package'; exit 1", None),
		] {
			let program = m.places.root.join("usr/bin/rpm");
			crate::test_support::write_script(&program, &format!("#!/bin/sh\n{rpm}\n"));
			assert_eq!(m.claude(&bin).command.as_deref(), expected, "{rpm}");
		}
	}

	#[test]
	fn the_parts_of_a_policy_win_over_its_file_and_the_last_one_over_the_others() {
		let m = Machine::new();
		m.file("etc/managed-settings.json", r#"{"autoUpdatesChannel":"latest"}"#);
		m.file("etc/managed-settings.d/10-channel.json", r#"{"autoUpdatesChannel":"stable"}"#);
		m.file("etc/managed-settings.d/20-pin.json", r#"{"env":{"DISABLE_UPDATES":"1"}}"#);
		m.file("etc/managed-settings.d/notes.txt", r#"{"autoUpdatesChannel":"latest"}"#);
		let settings = m.settings(None);
		assert_eq!((settings.channel, settings.off), (Channel::Stable, true));
		m.file("etc/managed-settings.d/30-again.json", r#"{"env":{"DISABLE_UPDATES":"0"}}"#);
		assert!(!m.settings(None).off);
	}

	#[test]
	fn only_the_organization_sets_a_ceiling() {
		let m = Machine::new();
		m.file("home/.claude/settings.json", r#"{"requiredMaximumVersion":"2.1.150"}"#);
		assert_eq!(m.settings(None).ceiling, None);
		m.file("etc/managed-settings.json", r#"{"requiredMaximumVersion":"2.1.150"}"#);
		assert_eq!(m.settings(None).ceiling, version_of("2.1.150"));
		m.file("etc/managed-settings.json", r#"{"requiredMaximumVersion":"the newest"}"#);
		assert_eq!(m.settings(None).ceiling, None);
	}

	#[test]
	fn the_channel_is_the_profiles_and_latest_when_unset() {
		let m = Machine::new();
		assert_eq!(
			m.settings(None),
			ClaudeSettings { channel: Channel::Latest, off: false, ceiling: None }
		);
		m.file("home/.claude/settings.json", r#"{"autoUpdatesChannel":"stable"}"#);
		assert_eq!(m.settings(None).channel, Channel::Stable);
		m.file("etc/managed-settings.json", r#"{"autoUpdatesChannel":"latest"}"#);
		assert_eq!(m.settings(None).channel, Channel::Latest);
		m.file("etc/managed-settings.json", "{ half a file");
		assert_eq!(m.settings(None).channel, Channel::Stable);
	}

	#[test]
	fn updates_are_off_wherever_claude_code_reads_it() {
		let m = Machine::new();
		assert!(m.settings(Some("1")).off);
		assert!(!m.settings(Some("0")).off);
		m.file("home/.claude/settings.json", r#"{"env":{"DISABLE_UPDATES":"true"}}"#);
		assert!(m.settings(None).off);
		m.file("etc/managed-settings.json", r#"{"env":{"DISABLE_UPDATES":"0"}}"#);
		assert!(!m.settings(Some("1")).off, "the machine's settings win");
		// Turning off the background check leaves `claude update` working.
		m.file("etc/managed-settings.json", r#"{"env":{"DISABLE_AUTOUPDATER":"1"}}"#);
		m.file("home/.claude/settings.json", "{}");
		assert!(!m.settings(None).off);
	}

	#[test]
	fn each_feed_says_its_version_in_its_own_way() {
		let read = |feed: Feed, body: &str| version_in(&feed, body).map(|v| v.to_string()).ok();
		let claude = || Feed::ClaudeRelease(Channel::Latest);
		assert_eq!(read(claude(), "2.1.358\n").as_deref(), Some("2.1.358"));
		assert_eq!(read(claude(), "<html>sign in to this network</html>"), None);
		assert_eq!(
			read(Feed::CodexRelease, r#"{"tag_name":"rust-v0.180.0"}"#).as_deref(),
			Some("0.180.0")
		);
		assert_eq!(read(Feed::CodexRelease, r#"{"message":"rate limit"}"#), None);
		let tag = Feed::NpmTag { package: "p", tag: "stable" };
		let tags = r#"{"stable":"2.1.352","latest":"2.1.358"}"#;
		assert_eq!(read(tag, tags).as_deref(), Some("2.1.352"));
		assert_eq!(
			read(Feed::Cask("codex"), r#"{"version":"0.180.0,1"}"#).as_deref(),
			Some("0.180.0")
		);
	}

	/// What the probe says of a program at `bin`.
	#[cfg(unix)]
	fn found(bin: &Path, version: &str) -> ClaudeCliStatus {
		ClaudeCliStatus {
			installed: true,
			binary_path: Some(bin.to_string_lossy().into_owned()),
			version: Some(version.into()),
		}
	}

	#[cfg(unix)]
	impl Machine {
		fn native_claude(&self) -> PathBuf {
			self.link("home/.local/bin/claude", "home/.local/share/claude/versions/2.1.0")
		}

		/// Codex as its installer leaves it, in a home that is not the default profile's.
		fn native_codex(&self) -> (PathBuf, PathBuf) {
			let release = "work/packages/standalone/releases/0.180.0-x/bin/codex";
			(self.link("home/.local/bin/codex", release), self.places.root.join("work"))
		}

		fn inspect(&self, agent: &str, bin: &Path, version: &str) -> Inspected {
			inspect(agents::descriptor(agent).expect("agent"), found(bin, version), &self.places)
		}
	}

	#[cfg(unix)]
	#[test]
	fn an_update_runs_the_binary_that_was_found_under_the_store_it_needs() {
		let m = Machine::new();
		let claude = m.native_claude();
		let update = m.inspect(agents::CLAUDE, &claude, "2.1.0").update().expect("claude");
		assert_eq!(update.argv, [claude.to_string_lossy().as_ref(), "update"]);
		assert_eq!(update.config_dir, m.places.config_dir);
		// Codex does not recognise its install under any other home.
		let (codex, home) = m.native_codex();
		let update = m.inspect(agents::CODEX, &codex, "0.180.0").update().expect("codex");
		assert_eq!(update.argv, [codex.to_string_lossy().as_ref(), "update"]);
		assert_eq!(update.config_dir, home);
	}

	#[cfg(unix)]
	#[test]
	fn a_package_managers_files_are_its_own_to_update() {
		let m = Machine::new();
		let brew = m.link("opt/bin/claude", "opt/Caskroom/claude-code/2.1.0/claude");
		let brew = m.inspect(agents::CLAUDE, &brew, "2.1.0");
		assert!(brew.native.is_none());
		assert_eq!(brew.update(), None);
	}

	#[cfg(unix)]
	#[test]
	fn updates_turned_off_are_not_run_either() {
		let m = Machine::new();
		let claude = m.native_claude();
		m.file("etc/managed-settings.json", r#"{"env":{"DISABLE_UPDATES":"1"}}"#);
		assert_eq!(m.inspect(agents::CLAUDE, &claude, "2.1.0").update(), None);
	}

	/// It would start a session with the prompt "update".
	#[cfg(unix)]
	#[test]
	fn a_codex_without_an_update_command_gets_the_installers() {
		let m = Machine::new();
		let (codex, _) = m.native_codex();
		let old = m.inspect(agents::CODEX, &codex, "0.125.0");
		assert_eq!(old.native.as_ref().map(|native| native.updater), Some(Updater::TooOld));
		assert_eq!(old.update(), None);
		let installer = agents::descriptor(agents::CODEX).expect("agent").installer;
		let command = old.install.and_then(|install| install.command);
		assert_eq!(command.as_deref(), Some(installer.command()));

		assert!(m.inspect(agents::CODEX, &codex, "0.126.0").update().is_some());
		// One that did not say its version in time can be that old.
		assert_eq!(m.inspect(agents::CODEX, &codex, "").update(), None);
	}

	/// Typed without its home, Codex's command does not find the install.
	#[cfg(unix)]
	#[test]
	fn the_command_to_copy_names_a_home_that_is_not_codexs_own() {
		let m = Machine::new();
		let command = |bin: &Path| {
			m.inspect(agents::CODEX, bin, "0.180.0").install.and_then(|install| install.command)
		};
		let (elsewhere, home) = m.native_codex();
		let named = format!("CODEX_HOME='{}' codex update", home.display());
		assert_eq!(command(&elsewhere), Some(named));
		// Its own home, also when that is a link to where it is kept.
		let release = "dotfiles/codex/packages/standalone/releases/0.180.0-x/bin/codex";
		m.file(m.places.root.join(release), "");
		let kept = m.places.root.join("dotfiles/codex");
		std::os::unix::fs::symlink(kept, m.places.home.join(".codex")).expect("link");
		let own = m.places.home.join(".local/bin/own");
		std::os::unix::fs::symlink(m.places.root.join(release), &own).expect("link");
		assert_eq!(command(&own).as_deref(), Some("codex update"));
	}

	#[cfg(unix)]
	#[test]
	fn a_folder_that_cannot_be_written_is_said_before_the_run() {
		use std::os::unix::fs::PermissionsExt as _;
		let m = Machine::new();
		let claude = m.native_claude();
		let (codex, home) = m.native_codex();
		for (agent, bin, version, dir) in [
			(agents::CLAUDE, &claude, "2.1.0", m.places.home.join(".local/share/claude/versions")),
			(agents::CLAUDE, &claude, "2.1.0", m.places.home.join(".local/bin")),
			(agents::CODEX, &codex, "0.180.0", home.join("packages/standalone/releases")),
			(agents::CODEX, &codex, "0.180.0", home.join("packages/standalone")),
			(agents::CODEX, &codex, "0.180.0", m.places.home.join(".local/bin")),
		] {
			let allow = |mode| {
				let mode = std::fs::Permissions::from_mode(mode);
				std::fs::set_permissions(&dir, mode).expect("permissions");
			};
			allow(0o555);
			let found = m.inspect(agent, bin, version);
			allow(0o755);
			let updater = found.native.as_ref().map(|native| native.updater);
			assert_eq!(updater, Some(Updater::NotWritable), "{}", dir.display());
			assert_eq!(found.update(), None);
		}
	}

	#[cfg(unix)]
	#[test]
	fn a_background_server_restarts_unless_its_own_updates_are_off() {
		let m = Machine::new();
		let (codex, _) = m.native_codex();
		let restarts = || {
			let update = m.inspect(agents::CODEX, &codex, "0.180.0").update();
			update.expect("update").restarts_server
		};
		assert!(!restarts());
		let settings = "work/app-server-daemon/settings.json";
		m.file(settings, r#"{"remoteControlEnabled":true}"#);
		assert!(restarts());
		m.file(settings, r#"{"updater":{"autoUpdateEnabled":false}}"#);
		assert!(!restarts());
	}
}
