//! Native sessions inherit the Windows PATH (ADR-0089). The drive colon
//! belongs to a path, so none of the Unix login-shell parsing applies.
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;
use std::sync::OnceLock;

pub fn windows_dir() -> PathBuf {
	std::env::var_os("SystemRoot")
		.map(PathBuf::from)
		.unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
}

pub fn child_path() -> &'static OsStr {
	static PATH: OnceLock<OsString> = OnceLock::new();
	PATH.get_or_init(|| native_path(&std::env::var_os("PATH").unwrap_or_default()))
}

fn native_path(inherited: &OsStr) -> OsString {
	let entries = std::env::split_paths(inherited)
		.filter(|dir| dir.is_absolute() && !super::windows_files::is_wsl_share(dir));
	std::env::join_paths(entries).unwrap_or_default()
}

pub fn warm() {
	child_path();
}

pub fn find_exe(name: &str) -> Option<PathBuf> {
	std::env::split_paths(child_path())
		.filter(|dir| dir.is_absolute())
		.map(|dir| dir.join(format!("{name}.exe")))
		.find(|path| path.is_file())
}

pub fn user_shell() -> PathBuf {
	find_exe("pwsh")
		.unwrap_or_else(|| windows_dir().join(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
}

pub fn shell_name() -> String {
	user_shell().file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn windows_startup_path_never_probes_a_wsl_distribution() {
		let raw = r"C:\Program Files\bin;\\wsl$\Ubuntu\bin;.;\\wsl.localhost\Debian\bin;D:\tools";
		assert_eq!(native_path(OsStr::new(raw)), r"C:\Program Files\bin;D:\tools");
	}

	#[test]
	fn windows_shell_is_an_absolute_executable() {
		let shell = user_shell();
		assert!(shell.is_absolute() && shell.is_file(), "{shell:?}");
		assert!(matches!(shell_name().as_str(), "pwsh" | "powershell"));
	}
}
