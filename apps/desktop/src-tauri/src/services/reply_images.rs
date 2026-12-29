//! Images an agent's reply names by path (F3, ADR-0125). The transcript holds
//! the path alone, so these come from the disk, and only from the folders a
//! session works in.
use std::path::{Component, Path, PathBuf};

use super::{git, ide::scope};

/// Images one reply can show.
const LIMIT: usize = 16;

/// Where a session's images can be.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Places {
	/// The folder the session started in.
	pub cwd: Option<String>,
	/// The checkout it works in now (F21).
	pub checkout: Option<String>,
	/// The agent's own folder, its profile's.
	pub store: String,
}

pub struct Scope {
	bases: Vec<PathBuf>,
	roots: Vec<PathBuf>,
}

impl Places {
	/// Asks git for the checkouts, so call it only for a reply that names an image.
	pub fn scope(&self) -> Scope {
		let mut temporary = vec![std::env::temp_dir()];
		// Agents keep their scratch files here on macOS too, where the
		// system's own temporary folder is another one.
		if cfg!(unix) {
			temporary.push("/tmp".into());
		}
		self.scope_with(temporary)
	}

	fn scope_with(&self, temporary: Vec<PathBuf>) -> Scope {
		let bases: Vec<PathBuf> =
			[&self.checkout, &self.cwd].into_iter().flatten().map(PathBuf::from).collect();
		let mut roots = temporary;
		roots.extend(bases.iter().cloned());
		roots.extend(self.cwd.iter().flat_map(|cwd| git::worktree_paths(cwd)));
		roots.push(PathBuf::from(&self.store));
		// An empty path is the start of every path.
		roots.retain(|root| root.is_absolute());
		// A path is compared as it is written, and macOS writes `/tmp` both ways.
		let real: Vec<_> = roots.iter().filter_map(|root| dunce::canonicalize(root).ok()).collect();
		roots.extend(real);
		Scope { bases, roots }
	}
}

impl Scope {
	/// The file a reply means by `written`, when it may be shown.
	///
	/// A path outside is refused on its text, before anything looks at it. A
	/// look can ask the human for access to a folder on macOS, or sign in to
	/// the server a Windows path names. Links are followed after that, and
	/// must lead to one of the same folders.
	pub fn find(&self, written: &str) -> Option<PathBuf> {
		let path = Path::new(written);
		let meant = if path.is_absolute() {
			vec![path.to_path_buf()]
		} else {
			self.bases.iter().map(|base| base.join(path)).collect()
		};
		meant
			.into_iter()
			.filter(|path| {
				!path.components().any(|c| c == Component::ParentDir)
					&& self.roots.iter().any(|root| path.starts_with(root))
			})
			.filter_map(|path| scope::resolve_within_any(&self.roots, path.to_str()?).ok())
			.find(|path| path.is_file())
	}
}

/// The image paths in a reply, as the agent wrote them, each once: a code span
/// that is a path, the target of a link or an image, and an absolute path in
/// plain words. A code block is a sample or a log, so what it names is not
/// something the agent shows.
///
/// The place of a path in this list is its `index`, and a reply never changes,
/// so it stays the same when a file goes.
pub fn named(text: &str) -> Vec<String> {
	let mut found = Vec::new();
	let mut fence: Option<&str> = None;
	for line in text.lines() {
		let start = line.trim_start();
		let mark = &start[..start.len() - start.trim_start_matches(['`', '~']).len()];
		match fence {
			Some(open) => {
				if mark.starts_with(open) && start.trim_end() == mark {
					fence = None;
				}
			}
			// Backticks after the opening ones make it a code span.
			None if mark.len() >= 3 && !start[mark.len()..].contains('`') => fence = Some(mark),
			None => scan(line, &mut found),
		}
	}
	found.truncate(LIMIT);
	found
}

fn scan(line: &str, found: &mut Vec<String>) {
	let mut add = |path: &str| {
		let image = Path::new(path).extension().and_then(|e| e.to_str()).is_some_and(|e| {
			["png", "jpg", "jpeg", "webp", "gif"].iter().any(|known| e.eq_ignore_ascii_case(known))
		});
		if image && !found.iter().any(|known| known == path) {
			found.push(path.to_owned());
		}
	};
	let mut rest = line;
	// Whether a path in plain words can start here: `and/or.png` has none.
	let mut boundary = true;
	while let Some(c) = rest.chars().next() {
		if c == '`' {
			let (ticks, after) = rest.split_at(rest.len() - rest.trim_start_matches('`').len());
			rest = after;
			if let Some((code, after)) = after.split_once(ticks) {
				add(code.trim());
				rest = after;
			}
			boundary = true;
		} else if let Some(after) = rest.strip_prefix("](") {
			let (target, after) = match after.strip_prefix('<') {
				Some(after) => after.split_once('>'),
				None => after.split_once([')', ' ']),
			}
			.unwrap_or((after, ""));
			add(&decoded(target));
			rest = after;
			boundary = true;
		} else if boundary && is_rooted(rest) {
			let end = rest
				.find(|c: char| c.is_whitespace() || "`\"'<>()*|".contains(c))
				.unwrap_or(rest.len());
			add(rest[..end].trim_end_matches(['.', ',', ';', ':', '!', '?', ']']));
			rest = &rest[end..];
			boundary = false;
		} else {
			boundary = c.is_whitespace() || "\"'(*|".contains(c);
			rest = &rest[c.len_utf8()..];
		}
	}
}

fn is_rooted(text: &str) -> bool {
	matches!(text.as_bytes(), [b'/', ..])
		|| matches!(text.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
}

/// A link's target is a URL and a file's name is not, so `my%20plot.png` is a
/// name with a space. A `%` that escapes nothing is itself.
fn decoded(target: &str) -> String {
	let digit = |byte: u8| char::from(byte).to_digit(16);
	let mut bytes = Vec::with_capacity(target.len());
	let mut rest = target.as_bytes();
	while let [first, tail @ ..] = rest {
		let escaped = match rest {
			[b'%', a, b, ..] => digit(*a).zip(digit(*b)).map(|(a, b)| (a * 16 + b) as u8),
			_ => None,
		};
		bytes.push(escaped.unwrap_or(*first));
		rest = if escaped.is_some() { &tail[2..] } else { tail };
	}
	String::from_utf8(bytes).unwrap_or_else(|_| target.to_owned())
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::error::AppResult;

	#[test]
	fn a_reply_names_images_in_code_links_and_plain_words() {
		let reply = "I marked them:\n`/private/tmp/claude-501/s/1/scratchpad/mic joints.png`\n\n\
			![Before](out/before.PNG) and [after](<out/my after.webp> \"After\"), [x](a%20b.jpg).\n\
			Saved to /tmp/one.png, **/tmp/two.jpeg** and (C:\\Temp\\three.gif).\n\
			Again: ``/tmp/one.png``";
		assert_eq!(
			named(reply),
			[
				"/private/tmp/claude-501/s/1/scratchpad/mic joints.png",
				"out/before.PNG",
				"out/my after.webp",
				"a b.jpg",
				"/tmp/one.png",
				"/tmp/two.jpeg",
				"C:\\Temp\\three.gif",
			]
		);
	}

	#[test]
	fn what_a_reply_only_mentions_is_not_an_image_it_shows() {
		for reply in [
			"```sh\nopen `/tmp/a.png`\n```",
			"~~~\n/tmp/a.png\n```\n/tmp/b.png\n~~~",
			"````md\n```\n/tmp/a.png\n```\n/tmp/b.png\n````",
			"the light/dark.png pair, or logo.png in plain words",
			"`/tmp/a.svg` `/tmp/notes.md` `cp a.png b` /tmp/png",
			"100%.png, an open `tick and [a link](",
			"",
		] {
			assert_eq!(named(reply), Vec::<String>::new(), "{reply}");
		}
		assert_eq!(named("[a](/tmp/100%.png)"), ["/tmp/100%.png"]);
		assert_eq!(named("```\n/tmp/a.png\n```\n`/tmp/b.png`"), ["/tmp/b.png"]);
		let many: String = (0..40).map(|n| format!("`/tmp/{n}.png` ")).collect();
		assert_eq!(named(&many).len(), LIMIT);
	}

	#[test]
	fn an_image_is_found_only_in_the_folders_a_session_works_in() -> AppResult<()> {
		let home = tempfile::tempdir()?;
		let home = dunce::canonicalize(home.path())?;
		let folder = |name: &str| -> AppResult<PathBuf> {
			let dir = home.join(name);
			std::fs::create_dir_all(dir.join("out"))?;
			std::fs::write(dir.join("out/a.png"), name)?;
			Ok(dir)
		};
		let (repo, checkout, store) = (folder("repo")?, folder("checkout")?, folder("store")?);
		let (scratch, outside) = (folder("scratch")?, folder("outside")?);
		std::fs::write(repo.join("only-here.png"), "")?;
		let text = |path: &Path| path.display().to_string();
		let places =
			Places { cwd: Some(text(&repo)), checkout: Some(text(&checkout)), store: text(&store) };
		let scope = places.scope_with(vec![scratch.clone()]);

		// The checkout the agent works in comes before the one it started in.
		assert_eq!(scope.find("out/a.png"), Some(checkout.join("out/a.png")));
		assert_eq!(scope.find("./only-here.png"), Some(repo.join("only-here.png")));
		for dir in [&repo, &checkout, &store, &scratch] {
			let image = dir.join("out/a.png");
			assert_eq!(scope.find(&text(&image)), Some(image));
		}

		for refused in [
			text(&outside.join("out/a.png")),
			text(&repo.join("../outside/out/a.png")),
			"../outside/out/a.png".into(),
			text(&repo.join("out")),
			"out/gone.png".into(),
			"https://invalid.test/a.png".into(),
			"//server/share/a.png".into(),
			"\\\\server\\share\\a.png".into(),
		] {
			assert_eq!(scope.find(&refused), None, "{refused}");
		}
		#[cfg(unix)]
		{
			std::os::unix::fs::symlink(outside.join("out/a.png"), repo.join("link.png"))?;
			assert_eq!(scope.find("link.png"), None);
		}
		// A session with no folder and no profile's folder has no more than the
		// temporary ones, spelled as the system does or as it resolves them.
		let nowhere = Places::default();
		assert_eq!(nowhere.scope_with(vec![]).find(&text(&repo.join("out/a.png"))), None);
		let image = tempfile::Builder::new().suffix(".png").tempfile()?;
		let real = dunce::canonicalize(image.path())?;
		assert_eq!(nowhere.scope().find(&text(image.path())), Some(real.clone()));
		assert_eq!(nowhere.scope().find(&text(&real)), Some(real));
		Ok(())
	}
}
