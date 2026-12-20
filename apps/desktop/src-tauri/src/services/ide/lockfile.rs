//! The handle factorai advertises itself with, at `~/.claude/ide/<port>.lock`
//! (F20, ADR-0017 §§ 1–2).
//!
//! **This is the only thing we ever write under `~/.claude/`**, and ADR-0017
//! amends ADR-0004 for exactly this file and nothing else. It is not session
//! data, not a transcript, not configuration Claude Code reads for its own
//! behaviour: it is a handle we create, own and delete. The rule ADR-0004 was
//! really about — never write anything the user or Claude Code would mistake
//! for their own data — is untouched.
//!
//! **The port lives in the filename**, which is why the file cannot be anywhere
//! else and why the directory is not configurable: the CLI enumerates a fixed
//! set of `.claude/ide` directories and parses the port off each entry's name.
//! `CLAUDE_CODE_SSE_PORT` selects among what it finds; it adds no search path.
//!
//! Field names are not guesses. They were read out of the shipped CLI
//! (**2.1.235**), whose parser destructures exactly `workspaceFolders`, `pid`,
//! `ideName`, `transport` (compared against the string `"ws"`),
//! `runningInWindows` and `authToken`.

use std::fs;
use std::io;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tracing::{debug, warn};
use uuid::Uuid;

use crate::error::{AppError, AppResult};

/// What we call ourselves. Honest rather than a masquerade, and ADR-0017 § 5
/// records why: the CLI's `ideKind` table drives process detection and terminal
/// sniffing, neither of which applies to us, so there is nothing to gain by
/// claiming to be VS Code and a working editor's worth of semantics to get
/// wrong if it believed us.
pub const IDE_NAME: &str = "factorai";

/// The CLI reads this as `transport === "ws"` and otherwise builds an
/// `http://…/sse` URL, which we do not serve. It is a constant because there is
/// no second correct value.
const TRANSPORT: &str = "ws";

/// The directory the CLI looks in, under Claude's config dir.
pub fn dir(claude_dir: &Path) -> PathBuf {
	claude_dir.join("ide")
}

/// Where this port's handle lives.
pub fn path_for(claude_dir: &Path, port: u16) -> PathBuf {
	dir(claude_dir).join(format!("{port}.lock"))
}

/// The JSON body. `camelCase` to match the CLI's parser, like every other
/// cross-boundary type in this codebase — all of them hand-mirrored rather
/// than generated.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lockfile {
	/// The project root this session runs in. The CLI marks a lockfile valid
	/// when the session's cwd is inside one of these, which is a second,
	/// independent reason for it to pick us besides the pinned port — worth
	/// having, because the port comparison happens between a parsed filename
	/// and an environment variable and we do not control that coercion.
	pub workspace_folders: Vec<String>,
	/// Ours, not the session's. The CLI uses it to tell a live editor from a
	/// crashed one, and it is what `sweep` matches on.
	pub pid: u32,
	pub ide_name: String,
	pub transport: String,
	/// The host running the agent and its loopback servers (ADR-0082).
	pub running_in_windows: bool,
	pub auth_token: String,
}

impl Lockfile {
	/// A handle for one session, with a freshly minted token.
	pub fn new(workspace_root: &str) -> Self {
		Self {
			workspace_folders: vec![workspace_root.to_string()],
			pid: std::process::id(),
			ide_name: IDE_NAME.to_string(),
			transport: TRANSPORT.to_string(),
			running_in_windows: cfg!(windows),
			auth_token: new_token(),
		}
	}

	/// Is this one of ours? `sweep` will not delete a file that isn't.
	pub fn is_ours(&self) -> bool {
		self.ide_name == IDE_NAME
	}
}

/// A per-session bearer token.
///
/// A v4 UUID: 122 bits from the OS CSPRNG through `getrandom`, which is the
/// same source a hand-rolled token would reach for. It is not the real boundary
/// — see [`super::scope`] — but it should still cost more than a guess.
fn new_token() -> String {
	Uuid::new_v4().simple().to_string()
}

/// Write the handle for `port`, replacing anything already there.
///
/// Mode `0600` **before** the content lands: created with the permission rather
/// than chmod'ed after, so the token is never briefly world-readable. Any other
/// local process running as this user can still read it, which is precisely why
/// the token is not what the design leans on.
pub fn write(claude_dir: &Path, port: u16, lock: &Lockfile) -> AppResult<()> {
	let dir = dir(claude_dir);
	fs::create_dir_all(&dir)
		.map_err(|e| AppError::Io(format!("creating {}: {e}", dir.display())))?;

	let path = path_for(claude_dir, port);
	let body =
		serde_json::to_vec(lock).map_err(|e| AppError::Io(format!("serialising lockfile: {e}")))?;

	write_private(&path, &body)
		.map_err(|e| AppError::Io(format!("writing {}: {e}", path.display())))?;
	debug!(%port, path = %path.display(), "wrote ide lockfile");
	Ok(())
}

#[cfg(unix)]
fn write_private(path: &Path, body: &[u8]) -> io::Result<()> {
	use std::io::Write;
	use std::os::unix::fs::OpenOptionsExt;

	let mut file =
		fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
	// `mode` only applies when the file is *created*, so an existing one keeps
	// whatever it had. Re-assert it rather than trusting the history of a file
	// we are about to put a token in.
	file.set_permissions(fs::Permissions::from_mode(0o600))?;
	file.write_all(body)?;
	file.sync_all()
}

/// Create a new file under a protected, owner-only DACL before writing
/// the token. Publishing by rename also replaces any stale permissive ACL.
#[cfg(windows)]
fn write_private(path: &Path, body: &[u8]) -> io::Result<()> {
	use std::io::Write;
	use std::os::windows::{ffi::OsStrExt, io::FromRawHandle};
	use std::ptr::null_mut;
	use windows_sys::Win32::Foundation::{LocalFree, GENERIC_WRITE, INVALID_HANDLE_VALUE};
	use windows_sys::Win32::Security::{
		Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1},
		SECURITY_ATTRIBUTES,
	};
	use windows_sys::Win32::Storage::FileSystem::{
		CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_DELETE,
	};

	let parent = path.parent().ok_or_else(|| io::Error::other("missing lock directory"))?;
	let mut file = tempfile::Builder::new().make_in(parent, |candidate| {
		let name: Vec<_> = candidate.as_os_str().encode_wide().chain([0]).collect();
		// SAFETY: both strings are terminated. CreateFileW copies the security
		// descriptor before LocalFree. The returned handle has a single owner.
		unsafe {
			let mut descriptor = null_mut();
			if ConvertStringSecurityDescriptorToSecurityDescriptorW(
				windows_sys::w!("D:P(A;;FA;;;OW)"),
				SDDL_REVISION_1,
				&mut descriptor,
				null_mut(),
			) == 0
			{
				return Err(io::Error::last_os_error());
			}
			let attrs = SECURITY_ATTRIBUTES {
				nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
				lpSecurityDescriptor: descriptor,
				bInheritHandle: 0,
			};
			let handle = CreateFileW(
				name.as_ptr(),
				GENERIC_WRITE,
				FILE_SHARE_DELETE,
				&attrs,
				CREATE_NEW,
				FILE_ATTRIBUTE_NORMAL,
				null_mut(),
			);
			let result = if handle == INVALID_HANDLE_VALUE {
				Err(io::Error::last_os_error())
			} else {
				Ok(fs::File::from_raw_handle(handle))
			};
			LocalFree(descriptor);
			result
		}
	})?;
	file.write_all(body)?;
	file.as_file().sync_all()?;
	file.persist(path).map_err(|e| e.error)?;
	Ok(())
}

/// Delete the handle for `port`. Missing is success: the caller is a teardown
/// path and the goal state is "no file", not "a file was removed".
pub fn remove(claude_dir: &Path, port: u16) {
	let path = path_for(claude_dir, port);
	match fs::remove_file(&path) {
		Ok(()) => debug!(%port, "removed ide lockfile"),
		Err(e) if e.kind() == io::ErrorKind::NotFound => {}
		Err(e) => warn!(%port, error = %e, "could not remove ide lockfile"),
	}
}

/// Read and parse one lockfile. `None` for anything unreadable or malformed —
/// another editor's file we cannot understand is not our problem and must not
/// stop the sweep.
pub fn read(path: &Path) -> Option<Lockfile> {
	let body = fs::read(path).ok()?;
	serde_json::from_slice(&body).ok()
}

/// Delete our own handles whose process is gone.
///
/// Necessary because a `SIGKILL` leaves a file behind, which is ADR-0005's
/// orphan problem on a new surface — the difference being that a stale lockfile
/// is inert rather than dangerous, since the CLI TCP-probes the port before
/// trusting it. So this degrades rather than breaks, and is still worth doing:
/// the CLI auto-connects only when exactly one candidate matches, and our own
/// litter is the easiest way to stop being that one.
///
/// **Only ours, and only dead ones.** A file from a running VS Code, or one
/// belonging to a second factorai that is very much alive, is left alone.
/// `is_alive` is injected so the decision is testable without spawning
/// processes.
pub fn sweep(claude_dir: &Path, is_alive: impl Fn(u32) -> bool) -> usize {
	let dir = dir(claude_dir);
	let Ok(entries) = fs::read_dir(&dir) else { return 0 };

	let mut removed = 0;
	for entry in entries.flatten() {
		let path = entry.path();
		if path.extension().and_then(|e| e.to_str()) != Some("lock") {
			continue;
		}
		let Some(lock) = read(&path) else { continue };
		if !lock.is_ours() || is_alive(lock.pid) {
			continue;
		}
		if fs::remove_file(&path).is_ok() {
			removed += 1;
			debug!(path = %path.display(), pid = lock.pid, "swept stale ide lockfile");
		}
	}
	if removed > 0 {
		debug!(removed, "swept stale ide lockfiles");
	}
	removed
}

#[cfg(windows)]
pub fn pid_is_alive(pid: u32) -> bool {
	use windows_sys::Win32::Foundation::{CloseHandle, ERROR_INVALID_PARAMETER, WAIT_OBJECT_0};
	use windows_sys::Win32::System::Threading::{
		OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
	};
	// SAFETY: only query process lifetime. Access denied is inconclusive,
	// so only remove a lock on definite absence or a signalled process.
	unsafe {
		let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
		if process.is_null() {
			return io::Error::last_os_error().raw_os_error()
				!= Some(ERROR_INVALID_PARAMETER as i32);
		}
		let stopped = WaitForSingleObject(process, 0) == WAIT_OBJECT_0;
		CloseHandle(process);
		!stopped
	}
}

/// Is a pid live? Signal 0 checks for existence without delivering anything.
///
/// It cannot distinguish "gone" from "alive but owned by someone else", and
/// that asymmetry is the safe way round: a pid we cannot signal reads as alive,
/// so the sweep leaves the file rather than deleting a stranger's.
#[cfg(unix)]
pub fn pid_is_alive(pid: u32) -> bool {
	// SAFETY: `kill` with signal 0 performs error checking only — it delivers no
	// signal and touches no memory of ours. The cast is to the platform's own
	// pid type, which is what `std::process::id` widened from.
	unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

#[cfg(test)]
mod tests {
	use super::*;
	use tempfile::tempdir;

	fn claude_dir() -> tempfile::TempDir {
		tempdir().unwrap()
	}

	#[test]
	fn the_port_is_the_filename_because_that_is_where_the_cli_reads_it() {
		let dir = claude_dir();
		assert_eq!(path_for(dir.path(), 51234).file_name().unwrap(), "51234.lock");
	}

	#[test]
	fn the_json_keys_are_the_ones_the_cli_parses() {
		// Read out of CLI 2.1.235, which destructures exactly these. A rename
		// here is a silent failure to be detected as an editor at all.
		let lock = Lockfile::new("/home/u/proj");
		let json: serde_json::Value = serde_json::to_value(&lock).unwrap();

		for key in
			["workspaceFolders", "pid", "ideName", "transport", "runningInWindows", "authToken"]
		{
			assert!(json.get(key).is_some(), "missing key {key}");
		}
		assert_eq!(json["transport"], "ws");
		assert_eq!(json["ideName"], IDE_NAME);
		assert_eq!(json["runningInWindows"], cfg!(windows));
		assert_eq!(json["workspaceFolders"], serde_json::json!(["/home/u/proj"]));
	}

	#[test]
	fn every_session_gets_its_own_token() {
		assert_ne!(Lockfile::new("/p").auth_token, Lockfile::new("/p").auth_token);
	}

	#[test]
	fn writing_creates_the_directory_and_a_private_file() {
		let dir = claude_dir();
		let lock = Lockfile::new("/home/u/proj");
		write(dir.path(), 51234, &lock).unwrap();

		let path = path_for(dir.path(), 51234);
		#[cfg(unix)]
		assert_eq!(fs::metadata(&path).expect("metadata").permissions().mode() & 0o777, 0o600);
		assert_eq!(read(&path).unwrap(), lock);
	}

	#[test]
	#[cfg(unix)]
	fn rewriting_re_asserts_the_mode_of_a_file_that_already_existed() {
		let dir = claude_dir();
		fs::create_dir_all(super::dir(dir.path())).unwrap();
		let path = path_for(dir.path(), 51234);
		fs::write(&path, b"{}").unwrap();
		fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();

		write(dir.path(), 51234, &Lockfile::new("/p")).unwrap();

		let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
		assert_eq!(mode, 0o600, "an inherited mode is not a reason to leak a token");
	}

	#[test]
	#[cfg(windows)]
	fn windows_lockfile_replaces_a_stale_one_and_reports_the_native_host() {
		let dir = claude_dir();
		let lock = Lockfile::new(r"C:\code");
		let path = path_for(dir.path(), 51234);
		write(dir.path(), 51234, &Lockfile::new("old")).expect("stale handle");
		write(dir.path(), 51234, &lock).expect("new handle");
		assert!(lock.running_in_windows);
		assert_eq!(read(&path), Some(lock));
		assert!(pid_is_alive(std::process::id()));
	}

	#[test]
	fn removing_a_handle_that_is_not_there_is_success() {
		let dir = claude_dir();
		remove(dir.path(), 51234);
		write(dir.path(), 51234, &Lockfile::new("/p")).unwrap();
		remove(dir.path(), 51234);
		assert!(!path_for(dir.path(), 51234).exists());
	}

	#[test]
	fn sweep_takes_our_dead_handles_and_nothing_else() {
		let dir = claude_dir();

		let mut ours_dead = Lockfile::new("/p");
		ours_dead.pid = 111;
		write(dir.path(), 1111, &ours_dead).unwrap();

		let mut ours_alive = Lockfile::new("/p");
		ours_alive.pid = 222;
		write(dir.path(), 2222, &ours_alive).unwrap();

		let mut theirs_dead = Lockfile::new("/p");
		theirs_dead.pid = 333;
		theirs_dead.ide_name = "vscode".into();
		write(dir.path(), 3333, &theirs_dead).unwrap();

		let removed = sweep(dir.path(), |pid| pid == 222);

		assert_eq!(removed, 1);
		assert!(!path_for(dir.path(), 1111).exists(), "our crashed session's handle goes");
		assert!(path_for(dir.path(), 2222).exists(), "a live one stays");
		assert!(
			path_for(dir.path(), 3333).exists(),
			"someone else's editor is not ours to tidy up, dead or not"
		);
	}

	#[test]
	fn sweep_steps_over_junk_rather_than_giving_up() {
		let dir = claude_dir();
		fs::create_dir_all(super::dir(dir.path())).unwrap();
		fs::write(super::dir(dir.path()).join("garbage.lock"), b"not json").unwrap();
		fs::write(super::dir(dir.path()).join("notes.txt"), b"ignored").unwrap();

		let mut ours = Lockfile::new("/p");
		ours.pid = 111;
		write(dir.path(), 1111, &ours).unwrap();

		assert_eq!(sweep(dir.path(), |_| false), 1);
		assert!(super::dir(dir.path()).join("garbage.lock").exists());
		assert!(super::dir(dir.path()).join("notes.txt").exists());
	}

	#[test]
	fn sweep_of_a_directory_that_was_never_created_is_zero() {
		let dir = claude_dir();
		assert_eq!(sweep(dir.path(), |_| false), 0);
	}

	#[test]
	fn our_own_process_reads_as_alive() {
		assert!(pid_is_alive(std::process::id()));
		// A pid that cannot exist: Linux caps at 2^22 by default and this is
		// past every platform's ceiling.
		assert!(!pid_is_alive(0x7FFF_FFFF));
	}
}
