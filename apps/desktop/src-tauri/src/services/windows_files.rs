//! Native filesystem operations specific to Windows (ADR-0098).
use std::path::{Component, Path, Prefix};
use std::{fs, io};

/// Never probe a WSL UNC path during a background scan. Even a stat of
/// that path can start a stopped distribution.
pub(crate) fn is_wsl_share(path: &Path) -> bool {
	let Some(Component::Prefix(prefix)) = path.components().next() else { return false };
	let server = match prefix.kind() {
		Prefix::UNC(server, _) | Prefix::VerbatimUNC(server, _) => server,
		_ => return false,
	};
	server.eq_ignore_ascii_case("wsl.localhost") || server.eq_ignore_ascii_case("wsl$")
}

/// Create under a protected DACL granting full access only to the owner.
/// Never put lock tokens or file contents in a world-readable temp file.
pub(crate) fn private_tempfile(parent: &Path) -> io::Result<tempfile::NamedTempFile> {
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

	tempfile::Builder::new().make_in(parent, |candidate| {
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
	})
}

/// ReplaceFileW carries over the destination's access control list, unlike
/// renaming a sibling over it. Fail if Windows cannot preserve the ACL.
pub(crate) fn replace(target: &Path, temp: tempfile::NamedTempFile) -> io::Result<()> {
	use std::os::windows::ffi::OsStrExt;
	use std::ptr::null;
	use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;

	let temp = temp.into_temp_path();
	let wide = |path: &Path| path.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
	let target = wide(target);
	let replacement = wide(&temp);
	// SAFETY: both paths are terminated, valid until the call returns.
	if unsafe { ReplaceFileW(target.as_ptr(), replacement.as_ptr(), null(), 0, null(), null()) }
		== 0
	{
		return Err(io::Error::last_os_error());
	}
	Ok(())
}

/// Rename, failing when the new name is taken. `std::fs::rename` asks for the
/// replacement this leaves out.
pub(crate) fn rename_noreplace(from: &Path, to: &Path) -> io::Result<()> {
	use std::os::windows::ffi::OsStrExt;
	use windows_sys::Win32::Storage::FileSystem::MoveFileExW;

	let wide = |path: &Path| path.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
	let (from, to) = (wide(from), wide(to));
	// SAFETY: both paths are terminated, valid until the call returns.
	if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
		return Err(io::Error::last_os_error());
	}
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;

	fn permissions(file: &Path) -> String {
		let icacls = crate::services::shell_path::windows_dir().join(r"System32\icacls.exe");
		let output = std::process::Command::new(icacls).arg(file).output().expect("icacls");
		assert!(output.status.success());
		String::from_utf8_lossy(&output.stdout).into_owned()
	}

	#[test]
	fn windows_save_keeps_existing_permissions_and_writes_the_new_text() {
		let root = tempfile::tempdir().expect("scratch");
		let path = root.path().join("file with spaces.txt");
		fs::write(&path, "before").expect("save");
		// icacls /reset makes this a genuinely inherited DACL. A fresh file
		// in an older directory can start with explicit copies of the parent
		// grants, then gain inherited copies on the first ACL operation.
		let icacls = crate::services::shell_path::windows_dir().join(r"System32\icacls.exe");
		let reset =
			std::process::Command::new(icacls).arg(&path).arg("/reset").output().expect("icacls");
		assert!(reset.status.success());
		let acl = permissions(&path);
		let private = private_tempfile(root.path()).expect("create private file").into_temp_path();
		let protection = permissions(&private);
		assert!(!protection.contains("(I)"), "private file inherited an ACL");
		for (file, before) in [(path.as_path(), acl), (private.as_ref(), protection)] {
			crate::services::files::write_file(file.to_str().expect("path"), "after")
				.expect("atomic save");
			assert_eq!(permissions(file), before);
			assert_eq!(fs::read_to_string(file).expect("read"), "after");
		}
	}
}
