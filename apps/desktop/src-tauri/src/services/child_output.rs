//! What a program we start prints (03-backend § "What a child prints").
//!
//! Not from a pipe of the standard library. A pipe ends when the last program that
//! holds it is gone, and that is not always the one we started: it can have started
//! another, and macOS makes a pipe and keeps it from other children in two steps, so
//! one spawned in between holds it too. A whole answer then waits for a program that
//! has nothing to do with it.
//!
//! [`output`] and [`file`] keep it in a temporary file, which has all that was written
//! once the program has exited, and is never full. The file goes away by itself: it has
//! no name on macOS and Linux, and Windows deletes it with its last handle.
//!
//! [`output_in_memory`] is for what must never be on the disk.

use std::fs::File;
use std::io::{self, PipeReader, PipeWriter, Read, Write};
use std::path::Path;
use std::process::{Command, Output, Stdio};

use tracing::warn;

/// [`Command::output`] that waits for this program only. It gets no input.
pub(crate) fn output(cmd: &mut Command) -> io::Result<Output> {
	let (stdout, stderr) = (file()?, file()?);
	cmd.stdin(Stdio::null()).stdout(stdout.try_clone()?).stderr(stderr.try_clone()?);
	let status = cmd.status()?;
	Ok(Output { status, stdout: bytes(stdout)?, stderr: bytes(stderr)? })
}

/// [`Command::output`] for a secret: `input` goes to the program and its answer comes
/// back through memory. No program started at the same moment can hold these pipes, but
/// one that this program starts and leaves running can.
pub(crate) fn output_in_memory(mut cmd: Command, input: &[u8]) -> io::Result<Output> {
	let (stdin, mut to_child) = pipe()?;
	let (mut from_child, stdout) = pipe()?;
	let (mut complaints, stderr) = pipe()?;
	let mut child = cmd.stdin(stdin).stdout(stdout).stderr(stderr).spawn()?;
	// It holds the child's ends, and no pipe would end before it.
	drop(cmd);

	let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
	// All at once: a child that waits on one pipe never gets to the others.
	let (sent, read) = std::thread::scope(|threads| {
		let sent = threads.spawn(move || to_child.write_all(input));
		let complained = threads.spawn(|| complaints.read_to_end(&mut stderr));
		let read = from_child.read_to_end(&mut stdout);
		(joined(sent), read.and(joined(complained)))
	});
	let status = child.wait()?;
	read?;
	// A child that failed says why itself, better than "broken pipe" does.
	if status.success() {
		sent?;
	}
	Ok(Output { status, stdout, stderr })
}

fn joined<T>(thread: std::thread::ScopedJoinHandle<'_, io::Result<T>>) -> io::Result<T> {
	thread.join().unwrap_or_else(|_| Err(io::Error::other("a pipe's thread stopped")))
}

/// A pipe that no other child inherits, not even one spawned as it is made.
#[cfg(not(target_os = "macos"))]
fn pipe() -> io::Result<(PipeReader, PipeWriter)> {
	io::pipe()
}

/// A pipe that no other child inherits, not even one spawned as it is made. Opening a
/// named pipe keeps it from them in the same step, which macOS has for no other pipe.
/// What goes through it stays in memory, and the name is gone before anything does.
#[cfg(target_os = "macos")]
fn pipe() -> io::Result<(PipeReader, PipeWriter)> {
	pipe_in(&std::env::temp_dir())
}

#[cfg(target_os = "macos")]
fn pipe_in(dir: &Path) -> io::Result<(PipeReader, PipeWriter)> {
	use rustix::fs::{fcntl_getfl, fcntl_setfl, OFlags};
	use std::ffi::CString;
	use std::os::fd::OwnedFd;
	use std::os::unix::ffi::OsStrExt;
	use std::os::unix::fs::OpenOptionsExt;

	let make = |path: &Path| {
		let path = CString::new(path.as_os_str().as_bytes())?;
		// SAFETY: `path` is a string that ends in a nul and outlives the call.
		match unsafe { libc::mkfifo(path.as_ptr(), 0o600) } {
			0 => Ok(()),
			_ => Err(io::Error::last_os_error()),
		}
	};
	let named =
		tempfile::Builder::new().make_in(dir, make).map_err(|e| explained("pipe", dir, &e))?;
	// Without `NONBLOCK`, opening the first end waits for the second.
	let reader = File::options()
		.read(true)
		.custom_flags(OFlags::NONBLOCK.bits() as i32)
		.open(named.path())?;
	let writer = File::options().write(true).open(named.path())?;
	fcntl_setfl(&reader, fcntl_getfl(&reader)? - OFlags::NONBLOCK)?;
	Ok((OwnedFd::from(reader).into(), OwnedFd::from(writer).into()))
}

/// A file for one stream. Give the child a `try_clone` and keep this one.
pub(crate) fn file() -> io::Result<File> {
	file_in(&std::env::temp_dir())
}

fn file_in(dir: &Path) -> io::Result<File> {
	tempfile::tempfile_in(dir).map_err(|e| explained("file", dir, &e))
}

/// The error with what it is about: on its own, "No such file or directory" reads as if
/// the program we start was missing.
fn explained(what: &str, dir: &Path, e: &io::Error) -> io::Error {
	let message = format!("could not make a temporary {what} in {}: {e}", dir.display());
	warn!("{message}");
	io::Error::new(e.kind(), message)
}

/// All that was written until now, for a child that has exited. A program it left
/// running can still write, at a position it shares with us, so this does not move it.
#[cfg(unix)]
pub(crate) fn bytes(file: File) -> io::Result<Vec<u8>> {
	use std::os::unix::fs::FileExt;

	let mut bytes = vec![0; file.metadata()?.len() as usize];
	file.read_exact_at(&mut bytes, 0)?;
	Ok(bytes)
}

/// All that was written, for a child that has exited. Windows has no read that leaves
/// the shared position alone, so a program that still writes can write over the start.
#[cfg(windows)]
pub(crate) fn bytes(mut file: File) -> io::Result<Vec<u8>> {
	use std::io::Seek;

	let mut bytes = Vec::new();
	file.rewind()?;
	file.read_to_end(&mut bytes)?;
	Ok(bytes)
}

/// [`bytes`], as text.
pub(crate) fn read(file: File) -> io::Result<String> {
	Ok(String::from_utf8_lossy(&bytes(file)?).into_owned())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_file_that_cannot_be_made_is_not_read_as_a_missing_program() {
		let tmp = tempfile::tempdir().expect("temp dir");
		let gone = tmp.path().join("gone");

		let error = file_in(&gone).expect_err("no such folder");

		assert_eq!(error.kind(), io::ErrorKind::NotFound);
		assert!(error.to_string().contains("could not make a temporary file in"), "{error}");
		assert!(error.to_string().contains("gone"), "{error}");
	}

	#[cfg(unix)]
	fn sh(script: &str) -> Command {
		let mut cmd = Command::new("/bin/sh");
		cmd.args(["-c", script]);
		cmd
	}

	#[cfg(unix)]
	#[test]
	fn an_output_does_not_wait_for_a_program_the_child_left_running() {
		let started = std::time::Instant::now();
		let out = output(&mut sh("echo answer; echo reason >&2; sleep 5 & exit 3")).expect("run");

		assert_eq!(
			(out.stdout.as_slice(), out.stderr.as_slice()),
			(&b"answer\n"[..], &b"reason\n"[..])
		);
		assert_eq!(out.status.code(), Some(3));
		assert!(started.elapsed() < std::time::Duration::from_secs(4), "waited for it");
	}

	/// It writes where the child stopped, and we must not move that place.
	#[cfg(unix)]
	#[test]
	fn an_output_is_whole_while_a_program_left_running_goes_on_printing() {
		// It ends by itself, soon after the last of these.
		let noisy =
			"echo answer; (i=0; while [ $i -lt 1000 ]; do echo noise; i=$((i+1)); done) & exit 0";
		for _ in 0..12 {
			let out = output(&mut sh(noisy)).expect("run");
			assert!(
				out.stdout.starts_with(b"answer\n"),
				"{}",
				String::from_utf8_lossy(&out.stdout)
			);
		}
	}

	/// More than a pipe holds, each way at the same time.
	#[cfg(unix)]
	#[test]
	fn a_secret_larger_than_a_pipe_goes_there_and_back_whole() {
		let secret = "0123456789abcdef".repeat(20_000);
		let out = output_in_memory(sh("tee /dev/stderr"), secret.as_bytes()).expect("run");

		assert!(out.status.success());
		assert!(out.stdout == secret.as_bytes(), "{} bytes came back", out.stdout.len());
		assert!(out.stderr == secret.as_bytes(), "{} bytes came back", out.stderr.len());
	}

	#[cfg(unix)]
	#[test]
	fn a_child_that_fails_before_it_reads_its_input_says_why() {
		let secret = vec![b'x'; 300_000];
		let out = output_in_memory(sh("echo 'no key' >&2; exit 128"), &secret).expect("run");
		assert_eq!(out.status.code(), Some(128));
		assert_eq!(out.stderr, b"no key\n");

		let unread = output_in_memory(sh("exit 0"), &secret).expect_err("it did not read it");
		assert_eq!(unread.kind(), io::ErrorKind::BrokenPipe);
	}

	#[cfg(target_os = "macos")]
	#[test]
	fn a_pipe_leaves_no_name_and_carries_what_is_written() {
		let tmp = tempfile::tempdir().expect("temp dir");
		let (mut reader, mut writer) = pipe_in(tmp.path()).expect("pipe");
		assert_eq!(std::fs::read_dir(tmp.path()).expect("list").count(), 0);

		writer.write_all(b"secret").expect("write");
		drop(writer);
		assert_eq!(io::read_to_string(&mut reader).expect("read"), "secret");
	}
}
