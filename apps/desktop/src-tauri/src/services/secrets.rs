//! Where factorai keeps a credential it has to hold itself (ADR-0093).
//!
//! **The system keychain first**: the login keychain on macOS, the Secret
//! Service (GNOME Keyring, KWallet) on Linux. A Linux system can have neither,
//! WSL 2 and a bare window manager being the usual two. There the secret goes to
//! a file only the user can read, and the caller is told so it can say so.
//!
//! **Only an absent keychain falls back.** One that is there and says no (it is
//! locked, or the human dismissed its prompt) is an error: writing the secret in
//! the clear right after someone declined to unlock would be a downgrade nobody
//! asked for. macOS always has a keychain, so it has no fallback at all.

use std::io::Write as _;
use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;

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
}

impl SecretStore {
	pub fn new(keychain: Arc<dyn Keychain>, files: Option<PathBuf>) -> Self {
		Self { keychain, files }
	}

	/// The store this system uses. `service` names the app in the keychain: the
	/// bundle identifier, so a dev build and the release beside it do not
	/// overwrite each other's keys.
	pub fn for_system(service: &str, data_dir: &Path) -> Self {
		let files = cfg!(target_os = "linux").then(|| data_dir.join("credentials"));
		Self::new(Arc::new(platform::System::new(service)), files)
	}

	/// Store one secret, replacing what the account had. Says where it went.
	pub fn save(
		&self,
		account: &str,
		label: &str,
		secret: &str,
	) -> Result<SecretHome, SecretError> {
		match (self.keychain.set(account, label, secret), &self.files) {
			(Ok(()), files) => {
				// The plaintext copy an earlier save left, now that it has moved.
				if let Some(Err(e)) = files.as_deref().map(|dir| remove_file(dir, account)) {
					warn!(error = %e, account, "an old private key file is still there");
				}
				Ok(SecretHome::Keychain)
			}
			(Err(SecretError::NoKeychain(why)), Some(dir)) => {
				warn!(%why, account, "no keychain, storing the key in a private file");
				write_file(dir, account, secret)?;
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
			SecretHome::File => read_file(self.dir()?, account),
		}
	}

	pub fn delete(&self, account: &str, home: SecretHome) -> Result<(), SecretError> {
		match home {
			SecretHome::Keychain => self.keychain.delete(account),
			SecretHome::File => remove_file(self.dir()?, account),
		}
	}

	fn dir(&self) -> Result<&Path, SecretError> {
		self.files
			.as_deref()
			.ok_or_else(|| SecretError::File("there is none on this system".into()))
	}
}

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
fn write_file(dir: &Path, account: &str, secret: &str) -> Result<(), SecretError> {
	let path = file_path(dir, account)?;
	std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir).map_err(file_error)?;
	let mut temp = tempfile::Builder::new()
		.permissions(std::fs::Permissions::from_mode(0o600))
		.tempfile_in(dir)
		.map_err(file_error)?;
	temp.write_all(secret.as_bytes()).map_err(file_error)?;
	temp.as_file().sync_all().map_err(file_error)?;
	temp.persist(&path).map_err(|e| file_error(e.error))?;
	Ok(())
}

fn read_file(dir: &Path, account: &str) -> Result<Option<String>, SecretError> {
	match std::fs::read_to_string(file_path(dir, account)?) {
		Ok(secret) => Ok(Some(secret)),
		Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
		Err(e) => Err(file_error(e)),
	}
}

fn remove_file(dir: &Path, account: &str) -> Result<(), SecretError> {
	match std::fs::remove_file(file_path(dir, account)?) {
		Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(file_error(e)),
		_ => Ok(()),
	}
}

#[cfg(target_os = "linux")]
mod platform {
	//! The Secret Service over D-Bus.

	use std::collections::HashMap;

	use secret_service::blocking::SecretService;
	use secret_service::{EncryptionType, Error};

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

	/// A session with the keychain, opened per call: one that was started, or
	/// unlocked, since the last call is found without restarting factorai.
	/// Failing here means nothing answered, which is what "no keychain" is.
	fn open() -> Result<SecretService<'static>, SecretError> {
		SecretService::connect(EncryptionType::Dh)
			.map_err(|e| SecretError::NoKeychain(e.to_string()))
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

#[cfg(test)]
mod tests {
	use super::*;
	use parking_lot::Mutex;
	use std::collections::HashMap;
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

	#[test]
	fn a_keychain_that_arrives_later_takes_the_secret_out_of_the_file() {
		let (tmp, keychain, store) = store();
		*keychain.fails.lock() = missing();
		store.save("linear-w1", "Linear", "old").expect("save");
		*keychain.fails.lock() = None;
		assert_eq!(store.save("linear-w1", "Linear", "new"), Ok(SecretHome::Keychain));
		assert!(!tmp.path().join("credentials").join("linear-w1").exists());
	}

	#[test]
	fn deleting_forgets_and_deleting_twice_is_fine() {
		let (_tmp, keychain, store) = store();
		*keychain.fails.lock() = missing();
		store.save("linear-w1", "Linear", "s3cret").expect("save");
		store.delete("linear-w1", SecretHome::File).expect("delete");
		store.delete("linear-w1", SecretHome::File).expect("delete again");
		assert_eq!(store.read("linear-w1", SecretHome::File), Ok(None));
	}

	#[test]
	fn an_account_cannot_name_a_path() {
		let (_tmp, keychain, store) = store();
		*keychain.fails.lock() = missing();
		for account in ["../escape", "a/b", "", "."] {
			assert!(store.save(account, "Linear", "s3cret").is_err(), "{account:?}");
		}
	}

	/// Against the keychain of the desktop session running it, so not part of
	/// the gate: `cargo test --lib system_keychain -- --ignored`.
	#[test]
	#[ignore = "writes to the real keychain of this desktop session"]
	fn system_keychain_round_trip() {
		let keychain = platform::System::new("dev.factorai-test");
		let account = "round-trip";
		keychain.set(account, "factorai test", "one").expect("set");
		keychain.set(account, "factorai test", "two").expect("replace");
		assert_eq!(keychain.get(account), Ok(Some("two".into())));
		keychain.delete(account).expect("delete");
		assert_eq!(keychain.get(account), Ok(None));
	}
}
