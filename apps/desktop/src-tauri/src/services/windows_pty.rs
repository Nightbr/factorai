//! ConPTY with one kill-on-close Job Object per session (ADR-0095).
//!
//! portable-pty exposes a process handle only after the child has started.
//! At that point a launcher can already have started an untracked grandchild.
//! Pass both ConPTY and the job in the same CreateProcessW attribute list.
//! The child cannot start outside the job, even when the app is interrupted.

use std::ffi::{OsStr, OsString};
use std::io;
use std::os::windows::{
	ffi::OsStrExt,
	io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use std::ptr::{null, null_mut};

use portable_pty::{CommandBuilder, ExitStatus, PtySize};
use windows_sys::Win32::{
	Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0},
	System::{
		Console::{ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON},
		JobObjects::{
			CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
			JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
		},
		Threading::{
			CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
			InitializeProcThreadAttributeList, UpdateProcThreadAttribute, WaitForSingleObject,
			CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, INFINITE,
			PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_JOB_LIST,
			PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, STARTF_USESTDHANDLES, STARTUPINFOEXW,
		},
	},
};

fn dimensions(size: PtySize) -> COORD {
	COORD { X: size.cols.min(i16::MAX as u16) as i16, Y: size.rows.min(i16::MAX as u16) as i16 }
}

pub(super) struct Console(HPCON);

impl Console {
	pub(super) fn resize(&self, size: PtySize) -> io::Result<()> {
		// SAFETY: this is a live console for the duration of the call.
		let hr = unsafe { ResizePseudoConsole(self.0, dimensions(size)) };
		if hr < 0 {
			return Err(io::Error::from_raw_os_error(hr));
		}
		Ok(())
	}
}

impl Drop for Console {
	fn drop(&mut self) {
		// SAFETY: each successful CreatePseudoConsole has one owner.
		unsafe { ClosePseudoConsole(self.0) };
	}
}

/// Both Stop and the agent's natural exit drop the only job handle. An
/// application crash has the same effect via Windows handle cleanup.
pub(super) struct Job(Option<OwnedHandle>);

impl Job {
	pub(super) fn kill(&mut self) -> io::Result<()> {
		self.0.take();
		Ok(())
	}
}

pub(super) struct Process {
	pub(super) pid: u32,
	handle: OwnedHandle,
}

impl Process {
	pub(super) fn wait(&mut self) -> io::Result<ExitStatus> {
		let mut code = 0;
		let handle = self.handle.as_raw_handle();
		// SAFETY: the waiter exclusively owns the handle and the output buffer.
		unsafe {
			if WaitForSingleObject(handle, INFINITE) != WAIT_OBJECT_0
				|| GetExitCodeProcess(handle, &mut code) == 0
			{
				return Err(io::Error::last_os_error());
			}
		}
		Ok(ExitStatus::with_exit_code(code))
	}
}

fn new_job() -> io::Result<OwnedHandle> {
	// SAFETY: unnamed, non-inheritable job. Its configuration is copied on
	// success, and the handle is owned before any subsequent fallible work.
	unsafe {
		let handle = CreateJobObjectW(null(), null());
		if handle.is_null() {
			return Err(io::Error::last_os_error());
		}
		let job = OwnedHandle::from_raw_handle(handle);
		let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
		limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
		if SetInformationJobObject(
			handle,
			JobObjectExtendedLimitInformation,
			(&raw const limits).cast(),
			size_of_val(&limits) as u32,
		) == 0
		{
			return Err(io::Error::last_os_error());
		}
		Ok(job)
	}
}

fn wide(text: &OsStr) -> io::Result<Vec<u16>> {
	let mut out: Vec<_> = text.encode_wide().collect();
	if out.contains(&0) {
		return Err(io::Error::other("embedded NUL in command"));
	}
	out.push(0);
	Ok(out)
}

/// Windows receives one string. Quote every argument, doubling backslashes
/// only before quotes (including the closing quote) so inline MCP JSON,
/// empty prompts and trailing directory separators survive the CRT parser.
fn command_line(argv: &[OsString]) -> io::Result<Vec<u16>> {
	let mut text = String::new();
	for arg in argv {
		if !text.is_empty() {
			text.push(' ');
		}
		text.push('"');
		let mut slashes = 0;
		for ch in arg.to_string_lossy().chars() {
			if ch == '\\' {
				slashes += 1;
				continue;
			}
			let count = if ch == '"' { slashes * 2 + 1 } else { slashes };
			text.extend(std::iter::repeat_n('\\', count));
			text.push(ch);
			slashes = 0;
		}
		text.extend(std::iter::repeat_n('\\', slashes * 2));
		text.push('"');
	}
	wide(OsStr::new(&text))
}

struct Attributes(Vec<usize>);

impl Drop for Attributes {
	fn drop(&mut self) {
		// SAFETY: only constructed for an initialized list, storage still valid.
		unsafe { DeleteProcThreadAttributeList(self.0.as_mut_ptr().cast()) }
	}
}

fn launch(cmd: &CommandBuilder, console: &Console, job: &OwnedHandle) -> io::Result<Process> {
	let exe = wide(&cmd.get_argv()[0])?;
	let mut args = command_line(cmd.get_argv())?;
	let cwd = wide(cmd.get_cwd().ok_or_else(|| io::Error::other("missing cwd"))?)?;
	let mut env = Vec::new();
	for (key, value) in cmd.iter_full_env_as_str() {
		env.extend(wide(OsStr::new(&format!("{key}={value}")))?);
	}
	env.push(0);

	let job_handle = job.as_raw_handle();
	let mut bytes = 0;
	// SAFETY: query required storage, allocate aligned space, then keep the
	// attribute payloads, writable command line and terminated UTF-16 buffers
	// alive until the call completes. No handles are inherited.
	unsafe {
		InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes);
		let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
		if bytes == 0
			|| InitializeProcThreadAttributeList(storage.as_mut_ptr().cast(), 2, 0, &mut bytes) == 0
		{
			return Err(io::Error::last_os_error());
		}
		let mut attrs = Attributes(storage);
		let list = attrs.0.as_mut_ptr().cast();
		for (attr, value, len) in [
			(PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, console.0 as *const _, size_of::<HPCON>()),
			(PROC_THREAD_ATTRIBUTE_JOB_LIST, (&raw const job_handle).cast(), size_of::<HANDLE>()),
		] {
			if UpdateProcThreadAttribute(list, 0, attr as usize, value, len, null_mut(), null())
				== 0
			{
				return Err(io::Error::last_os_error());
			}
		}
		let mut startup = STARTUPINFOEXW::default();
		startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
		// Without explicit invalid handles a redirected parent (CLI, log
		// file, CI) can capture the child's I/O instead of ConPTY (ADR-0095).
		startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
		startup.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
		startup.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
		startup.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
		startup.lpAttributeList = list;
		let mut pi = PROCESS_INFORMATION::default();
		if CreateProcessW(
			exe.as_ptr(),
			args.as_mut_ptr(),
			null(),
			null(),
			0,
			EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
			env.as_ptr().cast(),
			cwd.as_ptr(),
			&startup.StartupInfo,
			&mut pi,
		) == 0
		{
			return Err(io::Error::last_os_error());
		}
		CloseHandle(pi.hThread);
		Ok(Process { pid: pi.dwProcessId, handle: OwnedHandle::from_raw_handle(pi.hProcess) })
	}
}

pub(super) struct Spawned {
	pub(super) master: Console,
	pub(super) child: Process,
	pub(super) killer: Job,
	pub(super) reader: io::PipeReader,
	pub(super) writer: io::PipeWriter,
}

pub(super) fn spawn(cmd: &CommandBuilder, size: PtySize) -> io::Result<Spawned> {
	let (input, writer) = io::pipe()?;
	let (reader, output) = io::pipe()?;
	let job = new_job()?;
	let mut console = 0;
	// SAFETY: both pipe handles are live and console is a writable output.
	let hr = unsafe {
		CreatePseudoConsole(
			dimensions(size),
			input.as_raw_handle(),
			output.as_raw_handle(),
			0,
			&mut console,
		)
	};
	if hr < 0 {
		return Err(io::Error::from_raw_os_error(hr));
	}
	let master = Console(console);
	let child = launch(cmd, &master, &job)?;
	Ok(Spawned { master, child, killer: Job(Some(job)), reader, writer })
}
