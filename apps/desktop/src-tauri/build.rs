use std::error::Error;

fn main() -> Result<(), Box<dyn Error>> {
	#[cfg(feature = "desktop")]
	{
		link_clang_runtime()?;
		tauri_build::build();
	}
	Ok(())
}

/// Links the part of clang's runtime that the speech engine calls (ADR-0105).
///
/// The engine checks the macOS version before it uses newer Metal functions.
/// Built for macOS 11, as `minimumSystemVersion` asks of a release, that check
/// is a call to `__isPlatformVersionAtLeast`. Clang adds the library holding it
/// to its own links, but rustc passes `-nodefaultlibs`, so it is named here.
#[cfg(feature = "desktop")]
fn link_clang_runtime() -> Result<(), Box<dyn Error>> {
	if std::env::var("CARGO_CFG_TARGET_OS")? != "macos" {
		return Ok(());
	}
	// `cc` is what rustc links with, so this is the runtime that matches.
	let output = std::process::Command::new("cc").arg("--print-resource-dir").output()?;
	if !output.status.success() {
		return Err(
			"`cc --print-resource-dir` failed: is Xcode or its command line tools installed?"
				.into(),
		);
	}
	let directory = format!("{}/lib/darwin", String::from_utf8(output.stdout)?.trim());
	// The path holds clang's version, so an Xcode update moves it.
	println!("cargo:rerun-if-changed={directory}/libclang_rt.osx.a");
	println!("cargo:rustc-link-search=native={directory}");
	println!("cargo:rustc-link-lib=clang_rt.osx");
	Ok(())
}
