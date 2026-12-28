//! What tests share. The unit tests reach it as a module of this crate, and
//! the integration tests that need it include this file by its path.

use std::path::Path;
use std::process::Command;

/// Write `script` to `path` as an executable file a test is about to run.
///
/// A child process writes it, and this process never has it open. Tests run
/// in parallel threads: a thread that starts a program while another holds a
/// script open for writing hands that descriptor to its child until the child
/// execs, and running the script inside that window fails with ETXTBSY, "Text
/// file busy". A descriptor this process never had cannot be handed on.
pub(crate) fn write_script(path: &Path, script: &str) {
	let written = Command::new("/bin/sh")
		.args(["-c", r#"printf '%s' "$2" > "$1" && chmod 755 "$1""#, "sh"])
		.arg(path)
		.arg(script)
		.status()
		.expect("start the script's writer");
	assert!(written.success(), "could not write {}", path.display());
}
