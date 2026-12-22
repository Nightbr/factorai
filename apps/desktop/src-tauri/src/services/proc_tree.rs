//! Whether an idle Claude session is waiting on a script it started.
//!
//! The terminal title says `✳` both when Claude is idle at the prompt and when
//! it has started a command with `run_in_background` and ended its turn; it will
//! wake itself when that command exits, so the second case is not "your move".
//! The title cannot tell them apart (ADR-0015 reads one glyph), so this module
//! asks the second source ADR-0077 adds: **the PTY's own process tree**.
//!
//! The rule, applied while the title reads idle, and on the reports path once
//! a turn is over (`specs/05-features.md` § F10, ADR-0089):
//!
//! - **Only direct Bash tool children count.** The wrapper sources
//!   `…/shell-snapshots/snapshot-…`. A command replacing it with `exec` can
//!   retain a descriptor pointing to Claude's task output (ADR-0090).
//! - **A shell whose subtree holds a listening TCP socket is a server, not
//!   work.** A dev server the agent started in the background is nothing it is
//!   waiting on. The whole subtree is walked, because the listener is usually a
//!   grandchild of `turbo`, `pnpm` or `node`.
//! - At [`AGE_CAP`] only a task Claude still reports by ID can count. A
//!   listener is still a server regardless of age (ADR-0091).
//!
//! **Every doubt resolves to "not waiting on a process"** — an unreadable age,
//! a process that vanished mid-walk, an unsupported platform — which turns the
//! dot back to amber. A false calm mark hides a session that is blocked on you;
//! a false amber costs one look.
//!
//! The classifier is pure over [`ProcSource`], so the rule is tested against
//! fixture trees on every platform; [`ProcFs`] (Linux) and `Libproc` (macOS)
//! are the two readers behind it.

use std::collections::{HashSet, VecDeque};
#[cfg(any(unix, test))]
use std::path::Path;
use std::time::Duration;

/// Age limit without a matching report (F10, ADR-0077 and ADR-0091).
pub const AGE_CAP: Duration = Duration::from_secs(30 * 60);

/// What the Bash tool's shell sources first. Matched as a substring, because
/// the directory around it is the session's config dir — `~/.claude` or a
/// profile's (F25) — and the file name carries the shell and a random suffix.
const SNAPSHOT_MARKER: &str = "/shell-snapshots/snapshot-";

/// A cap on how many processes one subtree walk visits. A background script's
/// tree is a handful of processes; this only bounds a pathological one.
const MAX_SUBTREE: usize = 4096;

/// Read access to a process tree. Every method answers "nothing" for a process
/// that is gone or unreadable, which the classifier treats as not counting.
pub trait ProcSource {
	/// The direct children of `pid`.
	fn children(&self, pid: u32) -> Vec<u32>;
	/// `pid`'s argument vector, `argv[0]` first.
	fn argv(&self, pid: u32) -> Vec<String>;
	/// The Bash task ID on stdout or stderr, if identifiable.
	fn task_output(&self, pid: u32) -> Option<ShellTask>;
	/// How long `pid` has been running. `None` when that cannot be read.
	fn age(&self, pid: u32) -> Option<Duration>;
	/// Whether any of `pids` holds a TCP socket in the `LISTEN` state.
	fn any_listening(&self, pids: &[u32]) -> bool;
}

/// Whether `argv` is the shell Claude Code's Bash tool runs a command in.
pub fn is_tool_shell(argv: &[String]) -> bool {
	let Some(first) = argv.first() else {
		return false;
	};
	let name = first.rsplit('/').next().unwrap_or(first);
	name.ends_with("sh") && argv[1..].iter().any(|a| a.contains(SNAPSHOT_MARKER))
}

/// A bounded Bash task ID. Compare only within this PTY (ADR-0091).
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub struct ShellTask([u8; 9]);

impl ShellTask {
	pub(super) fn parse(id: &str) -> Option<Self> {
		let bytes: [u8; 9] = id.as_bytes().try_into().ok()?;
		(bytes[0] == b'b'
			&& bytes[1..].iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
		.then_some(Self(bytes))
	}
}

/// Match only the observed suffix, since the temporary root varies by
/// platform. Never open the target or record its path.
#[cfg(any(unix, test))]
fn task_from_path(path: &Path) -> Option<ShellTask> {
	let mut parts = path.iter().rev().map(|p| p.to_str().unwrap_or_default());
	let task = ShellTask::parse(parts.next()?.strip_suffix(".output")?)?;
	let dir = parts.next()?;
	let session = parts.next()?;
	let project = parts.next()?;
	let uid = parts.next()?.strip_prefix("claude-")?;
	(dir == "tasks"
		&& session.len() == 36
		&& uuid::Uuid::try_parse(session).is_ok()
		&& !project.is_empty()
		&& !uid.is_empty()
		&& uid.bytes().all(|b| b.is_ascii_digit()))
	.then_some(task)
}

/// What the Bash tool's shells under `claude` amount to (F10, ADR-0077,
/// ADR-0089). Ordered by precedence: one shell that is work outweighs any
/// number of servers or stale shells beside it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Background {
	/// No Bash-tool shell, or none whose age could be read.
	#[default]
	None,
	/// Only expired shells with no matching report.
	Stale,
	/// A shell whose subtree listens on a TCP port, and no work beside it.
	Server,
	/// A qualifying Bash task with no listener.
	Work,
}

/// Classify the shells under `root`, the `claude` process.
///
/// `servers` remembers the shells already found listening, so a dev server is
/// classified once rather than on every re-check; on macOS that check is a
/// process spawn. Entries for shells that have exited are dropped here, which
/// also keeps a recycled pid from inheriting the verdict for long.
pub fn classify_background(
	src: &impl ProcSource,
	root: u32,
	cap: Duration,
	servers: &mut HashSet<u32>,
	reported: &[ShellTask],
) -> Background {
	let children = src.children(root);
	servers.retain(|pid| children.contains(pid));
	let mut found = Background::None;
	for shell in children {
		found = found.max(classify(src, shell, cap, servers, reported));
		if found == Background::Work {
			break;
		}
	}
	found
}

fn classify(
	src: &impl ProcSource,
	shell: u32,
	cap: Duration,
	servers: &mut HashSet<u32>,
	reported: &[ShellTask],
) -> Background {
	if servers.contains(&shell) {
		return Background::Server;
	}
	// Only query descriptors for a replacement or to corroborate a
	// reported task past the cap. On macOS this lookup runs lsof.
	let task = std::cell::LazyCell::new(|| src.task_output(shell));
	if !is_tool_shell(&src.argv(shell)) && task.is_none() {
		return Background::None;
	}
	let Some(age) = src.age(shell) else { return Background::None };
	if age >= cap && (reported.is_empty() || !task.is_some_and(|id| reported.contains(&id))) {
		return Background::Stale;
	}
	if src.any_listening(&subtree(src, shell)) {
		servers.insert(shell);
		return Background::Server;
	}
	Background::Work
}

/// `pid` and every descendant, breadth first. Bounded by [`MAX_SUBTREE`] and
/// guarded against a cycle a racing pid reuse could fake.
fn subtree(src: &impl ProcSource, pid: u32) -> Vec<u32> {
	let mut seen = HashSet::from([pid]);
	let mut order = vec![pid];
	let mut queue = VecDeque::from([pid]);
	while let Some(next) = queue.pop_front() {
		for child in src.children(next) {
			if order.len() >= MAX_SUBTREE {
				return order;
			}
			if seen.insert(child) {
				order.push(child);
				queue.push_back(child);
			}
		}
	}
	order
}

/// The check against the live system, for the platform this runs on.
#[cfg(target_os = "linux")]
pub fn classify_background_now(
	root: u32,
	servers: &mut HashSet<u32>,
	reported: &[ShellTask],
) -> Background {
	classify_background(&ProcFs::system(), root, AGE_CAP, servers, reported)
}

/// The check against the live system, for the platform this runs on.
#[cfg(target_os = "macos")]
pub fn classify_background_now(
	root: u32,
	servers: &mut HashSet<u32>,
	reported: &[ShellTask],
) -> Background {
	classify_background(&mac::Libproc, root, AGE_CAP, servers, reported)
}

/// No reader for this platform: never calm, always amber.
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn classify_background_now(
	_root: u32,
	_servers: &mut HashSet<u32>,
	_reported: &[ShellTask],
) -> Background {
	Background::None
}

// ── Linux (and WSL, which is the same /proc) ─────────────────────────────────

/// A [`ProcSource`] over a `/proc` tree. The root is a parameter so the tests
/// can point it at a fixture directory instead of the live system.
#[cfg(any(target_os = "linux", test))]
pub struct ProcFs {
	root: std::path::PathBuf,
	/// Clock ticks per second, the unit of `stat`'s start time.
	hz: f64,
	/// Inodes of every listening TCP socket, read on first use: one reading of
	/// `net/tcp{,6}` per check, and none at all when no shell is a candidate.
	listening: std::cell::OnceCell<HashSet<u64>>,
}

#[cfg(any(target_os = "linux", test))]
impl ProcFs {
	pub fn new(root: impl Into<std::path::PathBuf>, hz: f64) -> Self {
		Self { root: root.into(), hz, listening: std::cell::OnceCell::new() }
	}

	#[cfg(target_os = "linux")]
	pub(crate) fn system() -> Self {
		// SAFETY: `sysconf` reads a constant and has no preconditions.
		let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
		Self::new("/proc", if hz > 0 { hz as f64 } else { 100.0 })
	}

	fn read(&self, rel: &str) -> Option<String> {
		std::fs::read_to_string(self.root.join(rel)).ok()
	}

	fn listening_inodes(&self) -> &HashSet<u64> {
		self.listening.get_or_init(|| {
			["net/tcp", "net/tcp6"]
				.iter()
				.filter_map(|t| self.read(t))
				.flat_map(|table| parse_listening_inodes(&table))
				.collect()
		})
	}
}

#[cfg(any(target_os = "linux", test))]
impl ProcSource for ProcFs {
	/// Read from every thread's `children` file: `claude` is a multi-threaded
	/// node process, and a child is listed under the thread that forked it.
	fn children(&self, pid: u32) -> Vec<u32> {
		let Ok(tasks) = std::fs::read_dir(self.root.join(format!("{pid}/task"))) else {
			return Vec::new();
		};
		let mut out = Vec::new();
		for task in tasks.flatten() {
			if let Ok(text) = std::fs::read_to_string(task.path().join("children")) {
				out.extend(text.split_whitespace().filter_map(|p| p.parse::<u32>().ok()));
			}
		}
		out
	}

	fn argv(&self, pid: u32) -> Vec<String> {
		let Ok(bytes) = std::fs::read(self.root.join(format!("{pid}/cmdline"))) else {
			return Vec::new();
		};
		bytes
			.split(|b| *b == 0)
			.filter(|a| !a.is_empty())
			.map(|a| String::from_utf8_lossy(a).into_owned())
			.collect()
	}

	fn task_output(&self, pid: u32) -> Option<ShellTask> {
		[1, 2].into_iter().find_map(|fd| {
			std::fs::read_link(self.root.join(format!("{pid}/fd/{fd}")))
				.ok()
				.and_then(|path| task_from_path(&path))
		})
	}

	fn age(&self, pid: u32) -> Option<Duration> {
		let start_ticks = parse_stat_start(&self.read(&format!("{pid}/stat"))?)?;
		let uptime: f64 = self.read("uptime")?.split_whitespace().next()?.parse().ok()?;
		let age = uptime - start_ticks as f64 / self.hz;
		(age >= 0.0).then(|| Duration::from_secs_f64(age))
	}

	fn any_listening(&self, pids: &[u32]) -> bool {
		pids.iter().any(|pid| {
			let Ok(fds) = std::fs::read_dir(self.root.join(format!("{pid}/fd"))) else {
				return false;
			};
			fds.flatten().any(|fd| {
				std::fs::read_link(fd.path())
					.ok()
					.and_then(|target| socket_inode(&target.to_string_lossy()))
					.is_some_and(|inode| self.listening_inodes().contains(&inode))
			})
		})
	}
}

/// Field 22 of `/proc/<pid>/stat`, the start time in clock ticks since boot.
///
/// Counted from the **last** `)`, because field 2 is the command name in
/// parentheses and a name may itself contain spaces and parentheses.
#[cfg(any(target_os = "linux", test))]
fn parse_stat_start(stat: &str) -> Option<u64> {
	let rest = &stat[stat.rfind(')')? + 1..];
	// `rest` starts at field 3, so field 22 is the 20th token.
	rest.split_whitespace().nth(19)?.parse().ok()
}

/// The inodes of the `LISTEN` (state `0A`) rows of a `net/tcp{,6}` table.
#[cfg(any(target_os = "linux", test))]
fn parse_listening_inodes(table: &str) -> Vec<u64> {
	table
		.lines()
		.skip(1)
		.filter_map(|line| {
			let cols: Vec<&str> = line.split_whitespace().collect();
			(cols.get(3) == Some(&"0A")).then(|| cols.get(9)?.parse().ok()).flatten()
		})
		.collect()
}

/// The inode of an fd link that names a socket: `socket:[12345]`.
#[cfg(any(target_os = "linux", test))]
fn socket_inode(link: &str) -> Option<u64> {
	link.strip_prefix("socket:[")?.strip_suffix(']')?.parse().ok()
}

// ── macOS ────────────────────────────────────────────────────────────────────

/// The argument vector out of a `KERN_PROCARGS2` buffer: a native-endian
/// `argc`, the executable path, NUL padding, then `argc` NUL-terminated
/// strings (and the environment after them, which is never read).
#[cfg(any(target_os = "macos", test))]
fn parse_procargs2(buf: &[u8]) -> Vec<String> {
	let Some((argc, rest)) = buf.split_first_chunk::<4>() else {
		return Vec::new();
	};
	let argc = i32::from_ne_bytes(*argc).max(0) as usize;
	// Skip the executable path, then the padding after it.
	let Some(path_end) = rest.iter().position(|b| *b == 0) else {
		return Vec::new();
	};
	let rest = &rest[path_end..];
	let Some(args_start) = rest.iter().position(|b| *b != 0) else {
		return Vec::new();
	};
	rest[args_start..]
		.split(|b| *b == 0)
		.take(argc)
		.map(|a| String::from_utf8_lossy(a).into_owned())
		.collect()
}

/// Whether `lsof -F p` output names any process: one `p<pid>` line per process
/// that matched every selection.
#[cfg(any(target_os = "macos", test))]
fn lsof_names_a_process(out: &str) -> bool {
	out.lines().any(|l| l.starts_with('p'))
}

#[cfg(target_os = "macos")]
mod mac {
	use super::{
		lsof_names_a_process, parse_procargs2, task_from_path, Path, ProcSource, ShellTask,
	};
	use std::mem::size_of;
	use std::process::{Command, Stdio};
	use std::time::{Duration, SystemTime, UNIX_EPOCH};

	/// A [`ProcSource`] over libproc and `sysctl`, with `lsof` for sockets.
	///
	/// `lsof` rather than `proc_pidfdinfo(PROC_PIDFDSOCKETINFO)` because the
	/// `socket_fdinfo` layout is not in the `libc` crate, and a hand-written
	/// copy of a kernel union is a silent misread waiting for an SDK change.
	/// The spawn is paid only for a candidate shell under the age cap, and a
	/// server is remembered once found (see `classify_background`).
	pub struct Libproc;

	impl ProcSource for Libproc {
		fn children(&self, pid: u32) -> Vec<u32> {
			let mut buf = vec![0 as libc::pid_t; 1024];
			let bytes = (buf.len() * size_of::<libc::pid_t>()) as libc::c_int;
			// SAFETY: the buffer is valid for `bytes` bytes and outlives the call.
			let n = unsafe {
				libc::proc_listchildpids(pid as libc::pid_t, buf.as_mut_ptr().cast(), bytes)
			};
			if n <= 0 {
				return Vec::new();
			}
			buf.truncate((n as usize).min(buf.len()));
			buf.into_iter().filter(|p| *p > 0).map(|p| p as u32).collect()
		}

		fn argv(&self, pid: u32) -> Vec<String> {
			let mut argmax: libc::c_int = 0;
			let mut size = size_of::<libc::c_int>();
			let mut mib = [libc::CTL_KERN, libc::KERN_ARGMAX];
			// SAFETY: `argmax` is valid for `size` bytes.
			let ok = unsafe {
				libc::sysctl(
					mib.as_mut_ptr(),
					2,
					(&mut argmax as *mut libc::c_int).cast(),
					&mut size,
					std::ptr::null_mut(),
					0,
				)
			};
			if ok != 0 || argmax <= 0 {
				return Vec::new();
			}
			let mut buf = vec![0u8; argmax as usize];
			let mut size = buf.len();
			let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid as libc::c_int];
			// SAFETY: `buf` is valid for `size` bytes, and the kernel writes back
			// how many it filled.
			let ok = unsafe {
				libc::sysctl(
					mib.as_mut_ptr(),
					3,
					buf.as_mut_ptr().cast(),
					&mut size,
					std::ptr::null_mut(),
					0,
				)
			};
			if ok != 0 {
				return Vec::new();
			}
			buf.truncate(size);
			parse_procargs2(&buf)
		}

		fn task_output(&self, pid: u32) -> Option<ShellTask> {
			// The Bash tool starts a new session. Skip the usual MCP/LSP
			// helpers before paying for lsof (ADR-0090).
			// SAFETY: getsid takes only a process ID and returns -1 on failure.
			if unsafe { libc::getsid(pid as libc::pid_t) } != pid as libc::pid_t {
				return None;
			}
			Command::new("/usr/sbin/lsof")
				.args(["-nP", "-b", "-w", "-a", "-p", &pid.to_string(), "-d", "1,2", "-Fn0"])
				.stdin(Stdio::null())
				.stderr(Stdio::null())
				.output()
				.ok()
				.and_then(|out| {
					out.stdout.split(|b| *b == 0).find_map(|field| {
						field.strip_prefix(b"n").and_then(|name| {
							use std::os::unix::ffi::OsStrExt;
							task_from_path(Path::new(std::ffi::OsStr::from_bytes(name)))
						})
					})
				})
		}

		fn age(&self, pid: u32) -> Option<Duration> {
			// SAFETY: an all-zero `proc_bsdinfo` is a valid value of a plain C
			// struct, and the kernel fills at most `size` bytes of it.
			let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
			let size = size_of::<libc::proc_bsdinfo>() as libc::c_int;
			// SAFETY: `info` is valid for `size` bytes and outlives the call.
			let got = unsafe {
				libc::proc_pidinfo(
					pid as libc::c_int,
					libc::PROC_PIDTBSDINFO,
					0,
					(&mut info as *mut libc::proc_bsdinfo).cast(),
					size,
				)
			};
			if got != size {
				return None;
			}
			let start = UNIX_EPOCH
				+ Duration::from_secs(info.pbi_start_tvsec)
				+ Duration::from_micros(info.pbi_start_tvusec);
			SystemTime::now().duration_since(start).ok()
		}

		fn any_listening(&self, pids: &[u32]) -> bool {
			let list = pids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
			// `-a` ANDs the selections; `-b` and `-w` keep `lsof` from blocking
			// on, and warning about, a network mount it would otherwise stat.
			Command::new("/usr/sbin/lsof")
				.args(["-nP", "-b", "-w", "-a", "-p", &list, "-iTCP", "-sTCP:LISTEN", "-Fp"])
				.stdin(Stdio::null())
				.stderr(Stdio::null())
				.output()
				.is_ok_and(|out| lsof_names_a_process(&String::from_utf8_lossy(&out.stdout)))
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::collections::HashMap;

	const SHELL: &str = "/bin/bash";

	fn tool_shell_argv(command: &str) -> Vec<String> {
		vec![
			SHELL.into(),
			"-c".into(),
			format!(
				"source /home/u/.claude/shell-snapshots/snapshot-bash-abc.sh 2>/dev/null || true && eval '{command}' < /dev/null && pwd -P >| /tmp/claude-cwd"
			),
		]
	}

	#[derive(Default)]
	struct Fake {
		children: HashMap<u32, Vec<u32>>,
		argv: HashMap<u32, Vec<String>>,
		age: HashMap<u32, Duration>,
		listening: HashSet<u32>,
		listen_calls: std::cell::Cell<usize>,
	}

	impl Fake {
		fn proc(mut self, parent: u32, pid: u32, argv: Vec<String>, age_secs: u64) -> Self {
			self.children.entry(parent).or_default().push(pid);
			self.argv.insert(pid, argv);
			self.age.insert(pid, Duration::from_secs(age_secs));
			self
		}
		fn listens(mut self, pid: u32) -> Self {
			self.listening.insert(pid);
			self
		}
	}

	impl ProcSource for Fake {
		fn children(&self, pid: u32) -> Vec<u32> {
			self.children.get(&pid).cloned().unwrap_or_default()
		}
		fn argv(&self, pid: u32) -> Vec<String> {
			self.argv.get(&pid).cloned().unwrap_or_default()
		}
		fn task_output(&self, _pid: u32) -> Option<ShellTask> {
			None
		}
		fn age(&self, pid: u32) -> Option<Duration> {
			self.age.get(&pid).copied()
		}
		fn any_listening(&self, pids: &[u32]) -> bool {
			self.listen_calls.set(self.listen_calls.get() + 1);
			pids.iter().any(|p| self.listening.contains(p))
		}
	}

	const CLAUDE: u32 = 100;

	fn check(src: &Fake) -> Background {
		classify_background(src, CLAUDE, AGE_CAP, &mut HashSet::new(), &[])
	}

	fn argv(words: &[&str]) -> Vec<String> {
		words.iter().map(|w| w.to_string()).collect()
	}

	#[test]
	fn a_background_sleep_counts() {
		let src = Fake::default().proc(CLAUDE, 200, tool_shell_argv("sleep 60"), 5).proc(
			200,
			201,
			argv(&["sleep", "60"]),
			5,
		);
		assert_eq!(check(&src), Background::Work);
	}

	#[test]
	fn idle_with_only_mcp_servers_and_an_lsp_does_not_count() {
		// Observed: `npm exec @playwright/mcp` → `sh -c playwright-mcp`. A shell,
		// but not the Bash tool's.
		let src = Fake::default()
			.proc(CLAUDE, 200, argv(&["npm", "exec", "@playwright/mcp"]), 5)
			.proc(200, 201, argv(&["sh", "-c", "playwright-mcp"]), 5)
			.proc(
				CLAUDE,
				300,
				argv(&["/usr/bin/sh", "-c", "typescript-language-server --stdio"]),
				5,
			);
		assert_eq!(check(&src), Background::None);
	}

	#[test]
	fn a_tool_shell_under_another_child_does_not_count() {
		let src = Fake::default().proc(CLAUDE, 200, argv(&["node", "mcp-server.js"]), 5).proc(
			200,
			201,
			tool_shell_argv("sleep 60"),
			5,
		);
		assert_eq!(check(&src), Background::None);
	}

	#[test]
	fn a_dev_server_listening_several_levels_down_does_not_count_and_is_remembered() {
		// Observed: a Bash-tool shell running `mise run dev`, with the listener a
		// `node` under `turbo` under `pnpm`.
		let src = Fake::default()
			.proc(CLAUDE, 200, tool_shell_argv("mise run dev"), 5)
			.proc(200, 201, argv(&["mise", "run", "dev"]), 5)
			.proc(201, 202, argv(&["pnpm", "dev"]), 5)
			.proc(202, 203, argv(&["turbo", "dev"]), 5)
			.proc(203, 204, argv(&["node", "vite"]), 5)
			.listens(204);
		let mut servers = HashSet::new();
		assert_eq!(
			classify_background(&src, CLAUDE, AGE_CAP, &mut servers, &[]),
			Background::Server
		);
		assert_eq!(servers, HashSet::from([200]));
		// The second check trusts the memo and does not walk again.
		assert_eq!(
			classify_background(&src, CLAUDE, AGE_CAP, &mut servers, &[]),
			Background::Server
		);
		assert_eq!(src.listen_calls.get(), 1);
	}

	#[test]
	fn a_server_beside_a_real_background_job_still_counts() {
		let src = Fake::default()
			.proc(CLAUDE, 200, tool_shell_argv("pnpm dev"), 5)
			.listens(200)
			.proc(CLAUDE, 300, tool_shell_argv("sleep 60"), 5);
		assert_eq!(check(&src), Background::Work);
	}

	#[test]
	fn a_server_outranks_a_stale_shell_and_work_outranks_both() {
		let stale = Fake::default()
			.proc(CLAUDE, 200, tool_shell_argv("tsc --watch"), AGE_CAP.as_secs())
			.proc(CLAUDE, 300, tool_shell_argv("pnpm dev"), 5)
			.listens(300);
		assert_eq!(check(&stale), Background::Server);
		let work = stale.proc(CLAUDE, 400, tool_shell_argv("sleep 60"), 5);
		assert_eq!(check(&work), Background::Work);
	}

	#[test]
	fn a_shell_past_the_age_cap_does_not_count() {
		let src =
			Fake::default().proc(CLAUDE, 200, tool_shell_argv("tsc --watch"), AGE_CAP.as_secs());
		assert_eq!(check(&src), Background::Stale);
		let young = Fake::default().proc(
			CLAUDE,
			200,
			tool_shell_argv("tsc --watch"),
			AGE_CAP.as_secs() - 1,
		);
		assert_eq!(check(&young), Background::Work);
	}

	#[test]
	fn an_unreadable_age_does_not_count() {
		let mut src = Fake::default().proc(CLAUDE, 200, tool_shell_argv("sleep 60"), 5);
		src.age.clear();
		assert_eq!(check(&src), Background::None);
	}

	#[test]
	fn no_children_does_not_count() {
		assert_eq!(check(&Fake::default()), Background::None);
	}

	#[test]
	fn the_memo_forgets_a_shell_that_exited() {
		let mut servers = HashSet::from([200, 999]);
		let src = Fake::default().proc(CLAUDE, 200, tool_shell_argv("pnpm dev"), 5).listens(200);
		classify_background(&src, CLAUDE, AGE_CAP, &mut servers, &[]);
		assert_eq!(servers, HashSet::from([200]));
	}

	#[test]
	fn the_tool_shell_is_recognised_under_any_config_dir_and_shell() {
		assert!(is_tool_shell(&tool_shell_argv("ls")));
		assert!(is_tool_shell(&argv(&[
			"/bin/zsh",
			"-c",
			"source /home/u/.factorai/profiles/work/shell-snapshots/snapshot-zsh-x.sh && ls",
		])));
		assert!(!is_tool_shell(&argv(&["node", "/x/shell-snapshots/snapshot-bash-1.sh"])));
		assert!(!is_tool_shell(&argv(&["/bin/bash", "-c", "ls"])));
		assert!(!is_tool_shell(&[]));
	}

	// ── The Linux reader, against a fixture /proc ────────────────────────────

	/// A fake `/proc`: `uptime`, per-pid `task/<pid>/children`, `cmdline`,
	/// `stat` and `fd/`, and `net/tcp{,6}`.
	struct FixtureProc(tempfile::TempDir);

	impl FixtureProc {
		fn new(uptime_secs: f64) -> Self {
			let dir = tempfile::tempdir().expect("tempdir");
			std::fs::create_dir_all(dir.path().join("net")).expect("net dir");
			std::fs::write(dir.path().join("uptime"), format!("{uptime_secs:.2} 1234.00\n"))
				.expect("uptime");
			for t in ["net/tcp", "net/tcp6"] {
				std::fs::write(dir.path().join(t), TCP_HEADER).expect("tcp table");
			}
			Self(dir)
		}

		/// A process that started at `start_secs` after boot (hz = 100).
		fn proc(&self, pid: u32, children: &[u32], argv: &[&str], start_secs: u64) {
			let base = self.0.path().join(pid.to_string());
			std::fs::create_dir_all(base.join(format!("task/{pid}"))).expect("task dir");
			std::fs::create_dir_all(base.join("fd")).expect("fd dir");
			let kids = children.iter().map(u32::to_string).collect::<Vec<_>>().join(" ");
			std::fs::write(base.join(format!("task/{pid}/children")), kids).expect("children");
			let mut cmdline = argv.join("\0");
			cmdline.push('\0');
			std::fs::write(base.join("cmdline"), cmdline).expect("cmdline");
			// A comm with a space and a `)` in it, which is what the last-`)`
			// rule is for.
			let ticks = start_secs * 100;
			std::fs::write(
				base.join("stat"),
				format!(
					"{pid} (we ird) x) S 1 {pid} {pid} 0 -1 4194304 1 0 0 0 0 0 0 0 20 0 1 0 {ticks} 1 1 18446744073709551615\n"
				),
			)
			.expect("stat");
		}

		#[cfg(unix)]
		fn socket(&self, pid: u32, fd: u32, inode: u64) {
			let link = self.0.path().join(format!("{pid}/fd/{fd}"));
			std::os::unix::fs::symlink(format!("socket:[{inode}]"), link).expect("fd link");
		}

		#[cfg(unix)]
		fn tcp6_row(&self, inode: u64, state: &str) {
			let path = self.0.path().join("net/tcp6");
			let mut table = std::fs::read_to_string(&path).expect("tcp6");
			table.push_str(&format!(
				"   0: 00000000000000000000000001000000:0BB8 00000000000000000000000000000000:0000 {state} 00000000:00000000 00:00000000 00000000  1000        0 {inode} 1 0000000000000000 100 0 0 10 0\n"
			));
			std::fs::write(path, table).expect("tcp6 row");
		}

		fn source(&self) -> ProcFs {
			ProcFs::new(self.0.path(), 100.0)
		}
	}

	const TCP_HEADER: &str = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";

	const TOOL_SHELL: [&str; 3] = [
		"/bin/bash",
		"-c",
		"source /home/u/.claude/shell-snapshots/snapshot-bash-abc.sh && eval 'sleep 60' && pwd -P",
	];

	#[test]
	fn procfs_reads_children_argv_and_age() {
		let fx = FixtureProc::new(1000.0);
		fx.proc(CLAUDE, &[200], &["claude"], 10);
		fx.proc(200, &[], &TOOL_SHELL, 940);
		let src = fx.source();
		assert_eq!(src.children(CLAUDE), vec![200]);
		assert_eq!(src.argv(200), TOOL_SHELL.map(String::from).to_vec());
		assert_eq!(src.age(200), Some(Duration::from_secs(60)));
		assert_eq!(src.age(4242), None);
		assert_eq!(
			classify_background(&src, CLAUDE, AGE_CAP, &mut HashSet::new(), &[]),
			Background::Work
		);
	}

	const TASK: &str =
		"claude-501/-project/7d595e1f-b9b2-4632-889b-420b73ea07a5/tasks/b123abc45.output";

	#[test]
	fn a_task_basename_alone_does_not_identify_a_command() {
		assert_eq!(
			task_from_path(Path::new(&format!("/private/tmp/{TASK}"))),
			ShellTask::parse("b123abc45")
		);
		for invalid in [
			"/tmp/tasks/b123abc45.output".to_owned(),
			TASK.replace("501", "other"),
			TASK.replace("7d595e1f", "session"),
			TASK.replace("tasks", "logs"),
			TASK.replace("b123abc45", "a123abc45"),
			format!("{TASK}.bak"),
		] {
			assert!(task_from_path(Path::new(&invalid)).is_none());
		}
	}

	#[test]
	#[cfg(unix)]
	fn only_the_reported_task_outlives_the_cap_and_a_server_never_does() {
		use crate::services::osc_status::{ClaudeStatus, Source, State};
		use crate::services::terminal::TerminalStatus;
		let fx = FixtureProc::new(2000.0);
		fx.proc(CLAUDE, &[200], &["claude"], 10);
		fx.proc(200, &[201], &TOOL_SHELL, 200); // Exactly 30 minutes old.
		fx.proc(201, &[], &["poll"], 201);
		let mut reader = ClaudeStatus::default();
		let mut feed = |s: &str| {
			reader.push(format!("\x1b]7501;{s}\x1b\\").as_bytes(), |_| true).expect("report")
		};
		let classify = |source: &Source| {
			classify_background(
				&fx.source(),
				CLAUDE,
				AGE_CAP,
				&mut HashSet::new(),
				source.reported_shells(),
			)
		};
		assert_eq!(classify(&Source::Title(TerminalStatus::WaitingInput)), Background::Stale);
		feed("?");
		feed("state=working:app=claude-code");
		let unrelated = feed("state=working:app=claude-code:id=b00000000");
		let matching = feed("state=working:app=claude-code:id=b123abc45");
		assert_ne!(unrelated, matching);
		assert_eq!(classify(&matching), Background::Stale); // No matching output.
		std::os::unix::fs::symlink(format!("/tmp/{TASK}"), fx.0.path().join("200/fd/1"))
			.expect("stdout");
		assert_eq!(classify(&unrelated), Background::Stale);
		assert_eq!(classify(&matching), Background::Work);
		assert_eq!(matching.execution(classify(&matching), false), TerminalStatus::AwaitingProcess);
		assert_eq!(matching.execution(classify(&matching), true), TerminalStatus::Working);
		let blocked = feed("state=blocked:kind=permission:app=claude-code");
		assert!(matches!(blocked, Source::Reports { root: Some(State::Blocked(_)), .. }));
		assert_eq!(blocked.execution(classify(&blocked), false), TerminalStatus::AwaitingProcess);
		assert_eq!(classify(&feed("state=clear:id=b123abc45")), Background::Stale);
		// The same rule holds after exec, well past the threshold.
		fx.proc(200, &[201], &["poll"], 100);
		assert_eq!(classify(&unrelated), Background::Stale);
		assert_eq!(classify(&matching), Background::Work);
		// First sample of a listener can itself come after the cap.
		fx.socket(201, 5, 245);
		fx.tcp6_row(245, "0A");
		assert_eq!(classify(&matching), Background::Server);
		assert_eq!(matching.execution(classify(&matching), false), TerminalStatus::WaitingInput);
	}

	#[test]
	#[cfg(unix)]
	fn only_direct_replacements_count_and_listeners_still_win() {
		let fx = FixtureProc::new(1000.0);
		fx.proc(CLAUDE, &[200], &["claude"], 10);
		fx.proc(200, &[201], &["python3", "task.py"], 940);
		fx.proc(201, &[], &["worker"], 944);
		let target = format!("/tmp/{TASK}");
		let classify =
			|| classify_background(&fx.source(), CLAUDE, AGE_CAP, &mut HashSet::new(), &[]);
		// The descendant alone is insufficient. Neither a pipe nor an
		// unrelated log counts. Targets need not exist to be recognised.
		std::os::unix::fs::symlink(&target, fx.0.path().join("201/fd/1")).expect("worker");
		std::os::unix::fs::symlink("pipe:[42]", fx.0.path().join("200/fd/1")).expect("pipe");
		assert_eq!(classify(), Background::None);
		std::os::unix::fs::symlink(&target, fx.0.path().join("200/fd/2")).expect("stderr");
		assert_eq!(classify(), Background::Work);
		fx.socket(201, 5, 245);
		fx.tcp6_row(245, "0A");
		assert_eq!(classify(), Background::Server);
	}

	#[test]
	#[cfg(unix)]
	fn procfs_ignores_a_shell_whose_grandchild_listens() {
		let fx = FixtureProc::new(1000.0);
		fx.proc(CLAUDE, &[200], &["claude"], 10);
		fx.proc(200, &[201], &TOOL_SHELL, 990);
		fx.proc(201, &[], &["node", "server.js"], 990);
		fx.socket(201, 21, 5555);
		// Established, not listening: still counts.
		fx.tcp6_row(5555, "01");
		let classify =
			|| classify_background(&fx.source(), CLAUDE, AGE_CAP, &mut HashSet::new(), &[]);
		assert_eq!(classify(), Background::Work);
		fx.tcp6_row(5555, "0A");
		assert_eq!(classify(), Background::Server);
	}

	#[test]
	fn procfs_applies_the_age_cap() {
		let fx = FixtureProc::new(10_000.0);
		fx.proc(CLAUDE, &[200], &["claude"], 10);
		fx.proc(200, &[], &TOOL_SHELL, 10);
		assert_eq!(
			classify_background(&fx.source(), CLAUDE, AGE_CAP, &mut HashSet::new(), &[]),
			Background::Stale
		);
	}

	#[test]
	fn stat_start_survives_a_comm_with_parentheses() {
		let stat = "42 (a) b) S 1 42 42 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 777 0 0";
		assert_eq!(parse_stat_start(stat), Some(777));
		assert_eq!(parse_stat_start("garbage"), None);
	}

	#[test]
	fn only_listen_rows_are_read_from_the_tcp_table() {
		let table = format!(
			"{TCP_HEADER}   0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0 100 0 0 10 0\n   1: 0100007F:0BB9 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1000        0 222 1 0 100 0 0 10 0\n"
		);
		assert_eq!(parse_listening_inodes(&table), vec![111]);
		assert_eq!(socket_inode("socket:[123]"), Some(123));
		assert_eq!(socket_inode("pipe:[123]"), None);
	}

	// ── The macOS reader's parsers ───────────────────────────────────────────

	#[test]
	fn procargs2_yields_argv_and_skips_the_exec_path() {
		let mut buf = 3i32.to_ne_bytes().to_vec();
		buf.extend_from_slice(b"/bin/bash\0\0\0\0");
		buf.extend_from_slice(b"bash\0-c\0source x/shell-snapshots/snapshot-bash-1.sh\0HOME=/u\0");
		assert_eq!(
			parse_procargs2(&buf),
			vec!["bash", "-c", "source x/shell-snapshots/snapshot-bash-1.sh"]
		);
		assert!(parse_procargs2(&[1, 0]).is_empty());
	}

	#[test]
	fn lsof_output_is_read_as_any_process_line() {
		assert!(lsof_names_a_process("p4321\nf12\n"));
		assert!(!lsof_names_a_process(""));
	}

	// ── The live system ──────────────────────────────────────────────────────

	// Run both probes together so a parallel test never classifies the
	// other test's child. Closing stdin lets the child exit without a timer.
	#[cfg(any(target_os = "linux", target_os = "macos"))]
	#[test]
	fn live_wrapper_and_replacement_count_until_they_exit() {
		use std::os::unix::process::CommandExt;
		let dir = tempfile::tempdir().expect("task root");
		let path = dir.path().join(TASK);
		std::fs::create_dir_all(path.parent().expect("tasks")).expect("task directory");
		let mut wrapper = std::process::Command::new("/bin/sh");
		wrapper.args(["-c", "read line # /tmp/shell-snapshots/snapshot-sh-live.sh"]);
		let mut replacement = std::process::Command::new("/bin/sh");
		replacement.args(["-c", "exec /bin/cat"]).stdout(std::fs::File::create(path).expect("log"));
		// SAFETY: setsid is async-signal-safe and has no pointer arguments.
		unsafe {
			replacement.pre_exec(|| {
				if libc::setsid() < 0 {
					return Err(std::io::Error::last_os_error());
				}
				Ok(())
			});
		}
		let me = std::process::id();
		for mut command in [wrapper, replacement] {
			let mut child = command.stdin(std::process::Stdio::piped()).spawn().expect("spawn");
			let mut servers = HashSet::new();
			let deadline = std::time::Instant::now() + Duration::from_secs(5);
			let seen = loop {
				if classify_background_now(me, &mut servers, &[]) == Background::Work {
					break true;
				}
				if std::time::Instant::now() >= deadline {
					break false;
				}
				std::thread::sleep(Duration::from_millis(20));
			};
			child.wait().expect("close stdin and reap");
			assert!(seen, "the live command was never seen");
			assert_eq!(classify_background_now(me, &mut servers, &[]), Background::None);
		}
	}
}
