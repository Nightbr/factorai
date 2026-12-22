//! Where factorai keeps a credential it has to hold itself (ADR-0094).
//!
//! The login keychain on macOS, Credential Manager on Windows and the Secret
//! Service (GNOME Keyring, KWallet) on Linux. Linux can lack a keychain, as in
//! WSL 2 or a bare window manager. There the secret goes to a file only the user
//! can read, and the caller is told so it can say so.
//!
//! **Only an absent keychain falls back.** One that is there and says no (it is
//! locked, or the human dismissed its prompt) is an error: writing the secret in
//! the clear right after someone declined to unlock would be a downgrade nobody
//! asked for. Windows and macOS have no fallback.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use parking_lot::{Mutex, MutexGuard};
#[cfg(unix)]
use tracing::warn;

use crate::models::SecretHome;

/// Why a secret could not be stored, read or removed. The text is shown to the
/// human, and none of it ever contains the secret.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum SecretError {
	/// There is no keychain on this system. The reason is D-Bus's and goes to
	/// the log, not to the human.
	#[error("this system has no keychain factorai can use")]
	NoKeychain(String),
	/// There is one, and it did not do what was asked.
	#[error("the keychain refused: {0}")]
	Refused(String),
	/// The private file standing in for a keychain failed.
	#[error("the private key file failed: {0}")]
	File(String),
}

/// A system keychain, one item per account. A trait so that the fallback, which
/// is the part with rules, is tested without a desktop session.
pub trait Keychain: Send + Sync {
	fn set(&self, account: &str, label: &str, secret: &str) -> Result<(), SecretError>;
	fn get(&self, account: &str) -> Result<Option<String>, SecretError>;
	/// Removing what is not there is not an error.
	fn delete(&self, account: &str) -> Result<(), SecretError>;
}

/// Credentials by account, in the keychain or the file that stands in for it.
///
/// Building one touches nothing: the keychain is opened by a `save`, a `read` or
/// a `delete`, so a launch never makes the system ask to unlock it.
pub struct SecretStore {
	keychain: Arc<dyn Keychain>,
	/// The directory of the fallback files, or `None` where there is no fallback.
	files: Option<PathBuf>,
	writing: Mutex<()>,
}

impl SecretStore {
	pub fn new(keychain: Arc<dyn Keychain>, files: Option<PathBuf>) -> Self {
		Self { keychain, files, writing: Mutex::new(()) }
	}

	/// Held across a change to a secret and to the row that says where it is, so
	/// that two of them cannot leave one pointing at what the other removed.
	/// Never by a read: one waiting on an unlock prompt must not stop a
	/// disconnect.
	pub fn writing(&self) -> MutexGuard<'_, ()> {
		self.writing.lock()
	}

	/// The store this system uses. `service` names the app in the keychain: the
	/// bundle identifier, so a dev build and the release beside it do not
	/// overwrite each other's keys.
	pub fn for_system(service: &str, data_dir: &Path) -> Self {
		let files = cfg!(target_os = "linux").then(|| data_dir.join("credentials"));
		Self::new(Arc::new(platform::System::new(service)), files)
	}

	/// Store one secret, replacing what the account had. Says where it went, and
	/// leaves a copy in the other home for [`SecretStore::tidy`] to remove once
	/// the caller has recorded the answer.
	pub fn save(
		&self,
		account: &str,
		label: &str,
		secret: &str,
	) -> Result<SecretHome, SecretError> {
		match (self.keychain.set(account, label, secret), &self.files) {
			(Ok(()), _) => Ok(SecretHome::Keychain),
			#[cfg(unix)]
			(Err(SecretError::NoKeychain(why)), Some(dir)) => {
				warn!(%why, account, "no keychain, storing the key in a private file");
				files::write_file(dir, account, secret)?;
				Ok(SecretHome::File)
			}
			(Err(e), _) => Err(e),
		}
	}

	/// Read one secret from where `save` said it went. `None` means it is gone:
	/// removed from the keychain, or the file deleted.
	pub fn read(&self, account: &str, home: SecretHome) -> Result<Option<String>, SecretError> {
		match home {
			SecretHome::Keychain => self.keychain.get(account),
			#[cfg(unix)]
			SecretHome::File => files::read_file(self.dir()?, account),
			#[cfg(windows)]
			SecretHome::File => Err(SecretError::File("there is none on this system".into())),
		}
	}

	/// Remove the plaintext copy of a secret that is now in the keychain.
	#[cfg(unix)]
	pub fn tidy(&self, account: &str, home: SecretHome) {
		if let (SecretHome::Keychain, Some(dir)) = (home, &self.files) {
			if let Err(e) = files::remove_file(dir, account) {
				warn!(error = %e, account, "an old private key file is still there");
			}
		}
	}

	#[cfg(windows)]
	pub fn tidy(&self, _account: &str, _home: SecretHome) {}

	#[cfg(windows)]
	pub fn delete(&self, account: &str, _home: SecretHome) -> Result<(), SecretError> {
		self.keychain.delete(account)
	}

	/// Remove a secret from both homes. A keychain that was away when the key was
	/// replaced still has the older one, and forgetting means that one too.
	#[cfg(unix)]
	pub fn delete(&self, account: &str, home: SecretHome) -> Result<(), SecretError> {
		let keychain = match (self.keychain.delete(account), home) {
			// No keychain now, and none was used: there is nothing in one.
			(Err(SecretError::NoKeychain(_)), SecretHome::File) => Ok(()),
			(result, _) => result,
		};
		let file = self.files.as_deref().map_or(Ok(()), |dir| files::remove_file(dir, account));
		keychain.and(file)
	}

	#[cfg(unix)]
	fn dir(&self) -> Result<&Path, SecretError> {
		self.files
			.as_deref()
			.ok_or_else(|| SecretError::File("there is none on this system".into()))
	}
}

#[cfg(unix)]
mod files {
	use std::io::Write as _;
	use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
	use std::path::{Path, PathBuf};

	use super::{warn, SecretError};

	fn file_error(e: impl std::fmt::Display) -> SecretError {
		SecretError::File(e.to_string())
	}

	/// The file for one account. Part of an account comes from a tracker's answer,
	/// so anything that could leave the directory is refused.
	fn file_path(dir: &Path, account: &str) -> Result<PathBuf, SecretError> {
		let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
		if account.is_empty() || !account.chars().all(plain) {
			return Err(SecretError::File("unexpected account name".into()));
		}
		Ok(dir.join(account))
	}

	/// Write through a temp file and a rename, so a crash leaves the old key or the
	/// new one. Owner-only from the moment it exists, not fixed up afterwards.
	pub(super) fn write_file(dir: &Path, account: &str, secret: &str) -> Result<(), SecretError> {
		let path = file_path(dir, account)?;
		std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir).map_err(file_error)?;
		sweep(dir);
		let mut temp = tempfile::Builder::new()
			.prefix(PENDING)
			.permissions(std::fs::Permissions::from_mode(0o600))
			.tempfile_in(dir)
			.map_err(file_error)?;
		temp.write_all(secret.as_bytes()).map_err(file_error)?;
		temp.as_file().sync_all().map_err(file_error)?;
		temp.persist(&path).map_err(|e| file_error(e.error))?;
		Ok(())
	}

	pub(super) fn read_file(dir: &Path, account: &str) -> Result<Option<String>, SecretError> {
		match std::fs::read_to_string(file_path(dir, account)?) {
			Ok(secret) => Ok(Some(secret)),
			Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
			Err(e) => Err(file_error(e)),
		}
	}

	/// How the name of a file still being written starts.
	const PENDING: &str = ".pending-";

	/// Remove what a crash between a write and its rename left behind: a file with a
	/// key in it that no account names.
	fn sweep(dir: &Path) {
		let Ok(entries) = std::fs::read_dir(dir) else { return };
		for entry in entries.flatten() {
			if entry.file_name().to_string_lossy().starts_with(PENDING) {
				if let Err(e) = std::fs::remove_file(entry.path()) {
					warn!(error = %e, "an unfinished private key file is still there");
				}
			}
		}
	}

	pub(super) fn remove_file(dir: &Path, account: &str) -> Result<(), SecretError> {
		sweep(dir);
		match std::fs::remove_file(file_path(dir, account)?) {
			Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(file_error(e)),
			_ => Ok(()),
		}
	}
}

#[cfg(target_os = "linux")]
mod platform {
	//! The Secret Service over D-Bus.

	use std::collections::HashMap;

	use std::time::Duration;

	use secret_service::blocking::SecretService;
	use secret_service::{EncryptionType, Error};
	use zbus::fdo;

	use super::{Keychain, SecretError};

	pub struct System {
		service: String,
	}

	impl System {
		pub fn new(service: &str) -> Self {
			Self { service: service.to_owned() }
		}

		fn attributes<'a>(&'a self, account: &'a str) -> HashMap<&'a str, &'a str> {
			HashMap::from([("service", self.service.as_str()), ("account", account)])
		}
	}

	/// How long one call may take, D-Bus's own usual limit. Without it a daemon
	/// that accepts a call and never answers holds it for ever. It does not hurry
	/// the human: an unlock prompt's answer is a signal, not a reply.
	const CALL_TIMEOUT: Duration = Duration::from_secs(25);

	/// A session with the keychain, opened per call: one that was started, or
	/// unlocked, since the last call is found without restarting factorai.
	fn open() -> Result<SecretService<'static>, SecretError> {
		let bus = zbus::connection::Builder::session().method_timeout(CALL_TIMEOUT).build();
		let bus =
			crate::runtime::async_runtime::block_on(bus).map_err(|e| unopened(Error::Zbus(e)))?;
		SecretService::connect_with_existing(EncryptionType::Dh, bus).map_err(unopened)
	}

	/// Why no session could be opened. **Absent is a list, and everything else is
	/// a refusal**: a keychain that is installed and timed out, crashed or denied
	/// us is not one we may write around in the clear.
	pub(super) fn unopened(e: Error) -> SecretError {
		use std::io::ErrorKind::{ConnectionRefused, NotFound};
		let absent = match &e {
			// No bus, or no address for one.
			Error::Unavailable | Error::Zbus(zbus::Error::Address(_)) => true,
			Error::Zbus(zbus::Error::Connection(io, _)) => {
				matches!(io.kind(), NotFound | ConnectionRefused)
			}
			// A bus on which nothing is the Secret Service, or could be started
			// as it.
			Error::Zbus(zbus::Error::FDO(e)) => nobody(e),
			Error::ZbusFdo(e) => nobody(e),
			_ => false,
		};
		if absent {
			SecretError::NoKeychain(e.to_string())
		} else {
			refused(e)
		}
	}

	fn nobody(e: &fdo::Error) -> bool {
		matches!(e, fdo::Error::ServiceUnknown(_) | fdo::Error::NameHasNoOwner(_))
	}

	fn refused(e: Error) -> SecretError {
		SecretError::Refused(match e {
			Error::Locked => "it is locked".into(),
			Error::Prompt => "its prompt was dismissed".into(),
			other => other.to_string(),
		})
	}

	impl Keychain for System {
		fn set(&self, account: &str, label: &str, secret: &str) -> Result<(), SecretError> {
			let service = open()?;
			let collection = service.get_default_collection().map_err(|e| match e {
				// A daemon that runs with no keyring to put anything in.
				Error::NoResult => SecretError::NoKeychain("it has no default keyring".into()),
				other => refused(other),
			})?;
			if collection.is_locked().map_err(refused)? {
				collection.unlock().map_err(refused)?;
			}
			collection
				.create_item(label, self.attributes(account), secret.as_bytes(), true, "text/plain")
				.map_err(refused)?;
			Ok(())
		}

		fn get(&self, account: &str) -> Result<Option<String>, SecretError> {
			let service = open()?;
			let found = service.search_items(self.attributes(account)).map_err(refused)?;
			let Some(item) = found.unlocked.first().or(found.locked.first()) else {
				return Ok(None);
			};
			if item.is_locked().map_err(refused)? {
				item.unlock().map_err(refused)?;
			}
			let secret = item.get_secret().map_err(refused)?;
			String::from_utf8(secret)
				.map(Some)
				.map_err(|_| SecretError::Refused("the stored key is not text".into()))
		}

		fn delete(&self, account: &str) -> Result<(), SecretError> {
			let service = open()?;
			let found = service.search_items(self.attributes(account)).map_err(refused)?;
			for item in found.unlocked.iter().chain(&found.locked) {
				if item.is_locked().map_err(refused)? {
					item.unlock().map_err(refused)?;
				}
				item.delete().map_err(refused)?;
			}
			Ok(())
		}
	}
}

#[cfg(target_os = "macos")]
mod platform {
	//! The login keychain, as generic passwords.

	use security_framework::base::Error;
	use security_framework::passwords::{
		delete_generic_password, generic_password, set_generic_password, PasswordOptions,
	};

	use super::{Keychain, SecretError};

	/// `errSecItemNotFound`.
	const NOT_FOUND: i32 = -25300;

	pub struct System {
		service: String,
	}

	impl System {
		pub fn new(service: &str) -> Self {
			Self { service: service.to_owned() }
		}
	}

	fn refused(e: Error) -> SecretError {
		SecretError::Refused(e.to_string())
	}

	impl Keychain for System {
		/// The label is the service here: Keychain Access names an item by it.
		fn set(&self, account: &str, _label: &str, secret: &str) -> Result<(), SecretError> {
			set_generic_password(&self.service, account, secret.as_bytes()).map_err(refused)
		}

		fn get(&self, account: &str) -> Result<Option<String>, SecretError> {
			let options = PasswordOptions::new_generic_password(&self.service, account);
			match generic_password(options) {
				Ok(secret) => String::from_utf8(secret)
					.map(Some)
					.map_err(|_| SecretError::Refused("the stored key is not text".into())),
				Err(e) if e.code() == NOT_FOUND => Ok(None),
				Err(e) => Err(refused(e)),
			}
		}

		fn delete(&self, account: &str) -> Result<(), SecretError> {
			match delete_generic_password(&self.service, account) {
				Err(e) if e.code() != NOT_FOUND => Err(refused(e)),
				_ => Ok(()),
			}
		}
	}
}

#[cfg(windows)]
mod platform {
	//! Credential Manager, in the current user's store on this machine.

	use std::fmt::Write as _;
	use std::io;

	use windows_sys::Win32::Foundation::ERROR_NOT_FOUND;
	use windows_sys::Win32::Security::Credentials::{
		CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_MAX_CREDENTIAL_BLOB_SIZE,
		CRED_MAX_GENERIC_TARGET_NAME_LENGTH, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
	};

	use super::{Keychain, SecretError};

	pub struct System {
		service: String,
	}

	impl System {
		pub fn new(service: &str) -> Self {
			Self { service: service.to_owned() }
		}

		/// Windows compares targets without regard to case. Encode the account
		/// bytes as hex so distinct workspace IDs stay distinct. The prefix is
		/// the app's bundle identifier (ADR-0024).
		fn target(&self, account: &str) -> Result<Vec<u16>, SecretError> {
			if self.service.is_empty()
				|| self.service.contains('\0')
				|| account.is_empty()
				|| account.contains('\0')
			{
				return Err(SecretError::Refused("invalid credential name".into()));
			}
			let mut name = format!("{}/", self.service);
			for byte in account.bytes() {
				write!(name, "{byte:02x}").expect("writing to a String");
			}
			let mut target: Vec<_> = name.encode_utf16().collect();
			if target.len() > CRED_MAX_GENERIC_TARGET_NAME_LENGTH as usize {
				return Err(SecretError::Refused("the credential name is too long".into()));
			}
			target.push(0);
			Ok(target)
		}
	}

	/// Only a missing item is harmless. In particular a logon without a
	/// credential store is a refusal, with no plaintext fallback (ADR-0094).
	fn missing_or_refused() -> Result<(), SecretError> {
		let error = io::Error::last_os_error();
		if error.raw_os_error() == Some(ERROR_NOT_FOUND as i32) {
			Ok(())
		} else {
			Err(SecretError::Refused(error.to_string()))
		}
	}

	struct Credential(*mut CREDENTIALW);

	impl Drop for Credential {
		fn drop(&mut self) {
			// SAFETY: CredReadW returned this single allocation, including the blob.
			unsafe { CredFree(self.0.cast()) }
		}
	}

	impl Keychain for System {
		fn set(&self, account: &str, _label: &str, secret: &str) -> Result<(), SecretError> {
			if secret.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
				return Err(SecretError::Refused(
					"the key is too long for Credential Manager".into(),
				));
			}
			let mut target = self.target(account)?;
			let mut user: Vec<_> = account.encode_utf16().chain([0]).collect();
			let credential = CREDENTIALW {
				Type: CRED_TYPE_GENERIC,
				TargetName: target.as_mut_ptr(),
				UserName: user.as_mut_ptr(),
				Persist: CRED_PERSIST_LOCAL_MACHINE,
				CredentialBlobSize: secret.len() as u32,
				CredentialBlob: secret.as_ptr().cast_mut(),
				..Default::default()
			};
			// SAFETY: CredWriteW only reads these buffers during the call. Both
			// names are terminated and the generic blob is exactly secret.len() bytes.
			if unsafe { CredWriteW(&credential, 0) } == 0 {
				return Err(SecretError::Refused(io::Error::last_os_error().to_string()));
			}
			Ok(())
		}

		fn get(&self, account: &str) -> Result<Option<String>, SecretError> {
			let target = self.target(account)?;
			let mut raw = std::ptr::null_mut();
			// SAFETY: target is terminated and raw is the out pointer for this call.
			if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) } == 0 {
				return missing_or_refused().map(|()| None);
			}
			let credential = Credential(raw);
			// SAFETY: a successful read owns a CREDENTIALW until CredFree.
			let item = unsafe { &*credential.0 };
			if item.CredentialBlobSize == 0 {
				return Ok(Some(String::new()));
			}
			// SAFETY: the nonempty blob is part of the same allocation and has
			// exactly CredentialBlobSize bytes. Copy before the guard drops.
			let bytes = unsafe {
				std::slice::from_raw_parts(item.CredentialBlob, item.CredentialBlobSize as usize)
			};
			std::str::from_utf8(bytes)
				.map(|text| Some(text.to_owned()))
				.map_err(|_| SecretError::Refused("the stored key is not text".into()))
		}

		fn delete(&self, account: &str) -> Result<(), SecretError> {
			let target = self.target(account)?;
			// SAFETY: target remains a terminated UTF-16 string through the call.
			if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
				return missing_or_refused();
			}
			Ok(())
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::collections::HashMap;
	#[cfg(unix)]
	use std::os::unix::fs::PermissionsExt as _;
	use tempfile::TempDir;

	/// A keychain in memory that can be missing or refusing.
	#[derive(Default)]
	struct Fake {
		items: Mutex<HashMap<String, String>>,
		fails: Mutex<Option<SecretError>>,
	}

	impl Fake {
		fn check(&self) -> Result<(), SecretError> {
			self.fails.lock().clone().map_or(Ok(()), Err)
		}
	}

	impl Keychain for Fake {
		fn set(&self, account: &str, _label: &str, secret: &str) -> Result<(), SecretError> {
			self.check()?;
			self.items.lock().insert(account.into(), secret.into());
			Ok(())
		}
		fn get(&self, account: &str) -> Result<Option<String>, SecretError> {
			self.check()?;
			Ok(self.items.lock().get(account).cloned())
		}
		fn delete(&self, account: &str) -> Result<(), SecretError> {
			self.check()?;
			self.items.lock().remove(account);
			Ok(())
		}
	}

	fn store() -> (TempDir, Arc<Fake>, SecretStore) {
		let tmp = TempDir::new().expect("tempdir");
		let keychain = Arc::new(Fake::default());
		let store = SecretStore::new(keychain.clone(), Some(tmp.path().join("credentials")));
		(tmp, keychain, store)
	}

	fn missing() -> Option<SecretError> {
		Some(SecretError::NoKeychain("nothing answered".into()))
	}

	#[test]
	fn a_keychain_takes_the_secret_and_no_file_is_written() {
		let (tmp, _keychain, store) = store();
		assert_eq!(store.save("linear-w1", "Linear", "s3cret"), Ok(SecretHome::Keychain));
		assert_eq!(store.read("linear-w1", SecretHome::Keychain), Ok(Some("s3cret".into())));
		assert!(!tmp.path().join("credentials").exists());
	}

	#[cfg(unix)]
	#[test]
	fn no_keychain_means_a_file_only_the_user_can_read() {
		let (tmp, keychain, store) = store();
		*keychain.fails.lock() = missing();
		assert_eq!(store.save("linear-w1", "Linear", "s3cret"), Ok(SecretHome::File));
		assert_eq!(store.read("linear-w1", SecretHome::File), Ok(Some("s3cret".into())));

		let mode = |p: &Path| std::fs::metadata(p).expect("metadata").permissions().mode() & 0o777;
		let dir = tmp.path().join("credentials");
		assert_eq!(mode(&dir), 0o700);
		assert_eq!(mode(&dir.join("linear-w1")), 0o600);
		// The temp file was renamed, not left beside it.
		assert_eq!(std::fs::read_dir(&dir).expect("read_dir").count(), 1);
	}

	#[test]
	fn a_keychain_that_refuses_never_falls_back_to_the_file() {
		let (tmp, keychain, store) = store();
		let refusal = SecretError::Refused("its prompt was dismissed".into());
		*keychain.fails.lock() = Some(refusal.clone());
		assert_eq!(store.save("linear-w1", "Linear", "s3cret"), Err(refusal));
		assert!(!tmp.path().join("credentials").exists());
	}

	#[test]
	fn without_a_fallback_a_missing_keychain_is_an_error() {
		let keychain = Arc::new(Fake::default());
		*keychain.fails.lock() = missing();
		let store = SecretStore::new(keychain, None);
		assert_eq!(store.save("linear-w1", "Linear", "s3cret"), Err(missing().expect("error")));
	}

	#[cfg(unix)]
	#[test]
	fn a_keychain_that_arrives_later_takes_the_secret_out_of_the_file() {
		let (tmp, keychain, store) = store();
		*keychain.fails.lock() = missing();
		store.save("linear-w1", "Linear", "old").expect("save");
		*keychain.fails.lock() = None;
		assert_eq!(store.save("linear-w1", "Linear", "new"), Ok(SecretHome::Keychain));
		store.tidy("linear-w1", SecretHome::Keychain);
		assert!(!tmp.path().join("credentials").join("linear-w1").exists());
	}

	/// The keychain was away when the key was replaced, and came back.
	#[cfg(unix)]
	#[test]
	fn deleting_from_the_file_also_deletes_the_older_key_in_the_keychain() {
		let (_tmp, keychain, store) = store();
		store.save("linear-w1", "Linear", "old").expect("save");
		*keychain.fails.lock() = missing();
		assert_eq!(store.save("linear-w1", "Linear", "new"), Ok(SecretHome::File));
		*keychain.fails.lock() = None;
		store.delete("linear-w1", SecretHome::File).expect("delete");
		assert!(keychain.items.lock().is_empty());
	}

	#[cfg(unix)]
	#[test]
	fn a_key_a_crash_left_half_written_is_swept() {
		let (tmp, keychain, store) = store();
		*keychain.fails.lock() = missing();
		store.save("linear-w1", "Linear", "s3cret").expect("save");
		let left = tmp.path().join("credentials").join(".pending-x1");
		std::fs::write(&left, "s3cret").expect("write");
		store.delete("linear-w1", SecretHome::File).expect("delete");
		assert!(!left.exists());
	}

	/// Only these fall back to the file, so only these may read as absent.
	#[cfg(target_os = "linux")]
	#[test]
	fn a_keychain_that_failed_is_not_one_that_is_absent() {
		use secret_service::Error;
		use zbus::fdo;
		let bus = |e: fdo::Error| Error::Zbus(zbus::Error::FDO(Box::new(e)));
		let io = |kind: std::io::ErrorKind| {
			let address = "unix:path=/nowhere".parse().expect("address");
			let error = Arc::new(std::io::Error::from(kind));
			Error::Zbus(zbus::Error::Connection(error, Box::new(address)))
		};
		for e in [
			Error::Unavailable,
			io(std::io::ErrorKind::NotFound),
			io(std::io::ErrorKind::ConnectionRefused),
			bus(fdo::Error::ServiceUnknown("no".into())),
			bus(fdo::Error::NameHasNoOwner("no".into())),
		] {
			assert!(matches!(platform::unopened(e), SecretError::NoKeychain(_)));
		}
		for e in [
			io(std::io::ErrorKind::TimedOut),
			bus(fdo::Error::AccessDenied("no".into())),
			bus(fdo::Error::NoReply("no".into())),
			bus(fdo::Error::SpawnExecFailed("no".into())),
			Error::Crypto("bad reply"),
		] {
			assert!(matches!(platform::unopened(e), SecretError::Refused(_)));
		}
	}

	#[cfg(unix)]
	#[test]
	fn deleting_forgets_and_deleting_twice_is_fine() {
		let (_tmp, keychain, store) = store();
		*keychain.fails.lock() = missing();
		store.save("linear-w1", "Linear", "s3cret").expect("save");
		store.delete("linear-w1", SecretHome::File).expect("delete");
		store.delete("linear-w1", SecretHome::File).expect("delete again");
		assert_eq!(store.read("linear-w1", SecretHome::File), Ok(None));
	}

	#[cfg(unix)]
	#[test]
	fn an_account_cannot_name_a_path() {
		let (_tmp, keychain, store) = store();
		*keychain.fails.lock() = missing();
		for account in ["../escape", "a/b", "", "."] {
			assert!(store.save(account, "Linear", "s3cret").is_err(), "{account:?}");
		}
	}

	#[cfg(windows)]
	#[test]
	fn windows_never_uses_a_private_file_even_if_a_directory_was_supplied() {
		let (tmp, keychain, store) = store();
		*keychain.fails.lock() = missing();
		assert_eq!(store.save("linear-w1", "Linear", "one"), Err(missing().expect("error")));
		assert!(!tmp.path().join("credentials").exists());
		*keychain.fails.lock() = None;
		let dir = tmp.path().join("credentials");
		std::fs::create_dir(&dir).expect("mkdir");
		let path = dir.join("linear-w1");
		std::fs::write(&path, "other").expect("write");
		assert!(matches!(store.read("linear-w1", SecretHome::File), Err(SecretError::File(_))));
		store.tidy("linear-w1", SecretHome::Keychain);
		store.delete("linear-w1", SecretHome::Keychain).expect("delete");
		assert!(path.exists());
	}

	#[cfg(windows)]
	#[test]
	fn windows_rejects_truncated_names_and_oversized_keys() {
		use windows_sys::Win32::Security::Credentials::CRED_MAX_CREDENTIAL_BLOB_SIZE;

		let service = format!("dev.factorai-test-{}", uuid::Uuid::new_v4());
		let keychain = platform::System::new(&service);
		assert!(matches!(keychain.get("name\0suffix"), Err(SecretError::Refused(_))));
		let secret = "x".repeat(CRED_MAX_CREDENTIAL_BLOB_SIZE as usize + 1);
		assert!(matches!(keychain.set("test", "test", &secret), Err(SecretError::Refused(_))));
	}

	/// Against the desktop session running it: `cargo test --lib system_keychain -- --ignored`.
	#[test]
	#[ignore = "writes to the real keychain of this desktop session"]
	fn system_keychain_round_trip() {
		struct Cleanup<'a>(&'a dyn Keychain, &'a str);
		impl Drop for Cleanup<'_> {
			fn drop(&mut self) {
				let _ = self.0.delete(self.1);
			}
		}

		// In the headless host the blocking worker inherits the server runtime.
		#[cfg(all(target_os = "linux", not(feature = "desktop")))]
		let runtime = tokio::runtime::Runtime::new().expect("test runtime");
		#[cfg(all(target_os = "linux", not(feature = "desktop")))]
		let _entered = runtime.enter();
		let service = format!("dev.factorai-test-{}", uuid::Uuid::new_v4());
		let keychain = platform::System::new(&service);
		let account = "round-trip";
		assert!(keychain.get(account).expect("before set").is_none());
		let _cleanup = Cleanup(&keychain, account);
		keychain.set(account, "factorai test", "one").expect("set");
		assert!(keychain.get(account).expect("get").as_deref() == Some("one"));
		let other = platform::System::new(&format!("{service}.dev"));
		assert!(other.get(account).expect("different service").is_none());
		assert!(keychain.get("other").expect("different account").is_none());
		#[cfg(windows)]
		assert!(keychain.get("ROUND-TRIP").expect("different case").is_none());
		let replacement = "deux\0clé";
		keychain.set(account, "factorai test", replacement).expect("replace");
		assert!(keychain.get(account).expect("get replacement").as_deref() == Some(replacement));
		keychain.delete(account).expect("delete");
		assert!(keychain.get(account).expect("after delete").is_none());
		keychain.delete(account).expect("delete twice");
	}
}
