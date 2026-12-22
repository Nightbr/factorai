//! Claude Code's transcript store: `~/.claude/projects/<encoded-path>/*.jsonl`.
//!
//! The path encoding used to *be* a project's identity in factorai. It isn't
//! any more — a project is a folder you added, keyed by a uuid — and the
//! encoding is what it always actually was: how one agent names its own
//! directories. Everything that needs to turn a folder into a transcript
//! directory comes through here.

use std::path::{Path, PathBuf};

use crate::agents::{Discovered, CLAUDE};
use crate::services::jsonl::EventIter;

/// Encode an absolute filesystem path into the directory name Claude Code uses
/// under `~/.claude/projects/`.
///
/// Rule: drop trailing slashes, then replace each `/` **and each `.`** with `-`.
/// Example: `/Users/alice/code/foo` becomes `-Users-alice-code-foo`, and
/// `/Users/alice/repo/.claude/worktrees/wt` becomes
/// `-Users-alice-repo--claude-worktrees-wt` — the `/.` before `claude` folds to
/// `--`. Claude Code encodes the dot as well as the slash; encoding only the
/// slash produces a name that exists for no path with a dot in it, so the
/// transcript probe misses every session run under a `.claude/worktrees`
/// checkout (F21) and `--resume` silently becomes `--session-id`, losing the
/// conversation.
pub fn encode_path(p: &Path) -> String {
	let raw = p.to_string_lossy();
	let path = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
	// Windows drive paths are recognizable even off Windows, so Linux CI can
	// pin the exact key independently of Windows path parsing (ADR-0096).
	if matches!(path.as_bytes(), [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic()) {
		return path
			.trim_end_matches(['/', '\\'])
			.encode_utf16()
			.map(|unit| {
				if unit <= 127 && (unit as u8).is_ascii_alphanumeric() {
					unit as u8 as char
				} else {
					'-'
				}
			})
			.collect();
	}
	raw.trim_end_matches('/').replace(['/', '.'], "-")
}

/// Best-effort decode. Ambiguous when the original path contained a literal `-`
/// (`/foo-bar` and `/foo/bar` encode alike), which is why it is a last resort:
/// the authoritative answer is the `cwd` field Claude itself records in the
/// transcript, read by [`real_path_of`].
pub fn decode_candidates(encoded: &str) -> Vec<String> {
	if let [drive, b'-', b'-', ..] = encoded.as_bytes() {
		if drive.is_ascii_alphabetic() {
			return vec![format!("{}:\\{}", char::from(*drive), encoded[3..].replace('-', "\\"))];
		}
	}
	let trimmed = encoded.trim_start_matches('-');
	let parts: Vec<&str> = trimmed.split('-').collect();
	// For most real paths (no embedded '-') the all-slashes form is correct. We
	// don't enumerate the full 2^n space — it's never that ambiguous in
	// practice, and `real_path_of` is the real fix.
	vec![format!("/{}", parts.join("/"))]
}

/// Where Claude writes transcripts for work done in `real_path`.
///
/// This is the function ADR-0008's `--resume` / `--session-id` probe needs for
/// a folder Claude has never run in: there is no directory to look up, so the
/// path has to be derived from the folder itself.
pub fn transcript_dir(claude_dir: &Path, real_path: &Path) -> PathBuf {
	claude_dir.join("projects").join(encode_path(real_path))
}

/// The transcript file for one session in one folder.
pub fn transcript_path(claude_dir: &Path, real_path: &Path, session_id: &str) -> PathBuf {
	transcript_dir(claude_dir, real_path).join(format!("{session_id}.jsonl"))
}

/// The transcript file for one session, addressed by the store's own directory
/// name rather than by a folder. Used when reading a session we already have
/// indexed, where the key is recorded and exact.
pub fn transcript_path_by_key(claude_dir: &Path, key: &str, session_id: &str) -> PathBuf {
	claude_dir.join("projects").join(key).join(format!("{session_id}.jsonl"))
}

/// Whether any directory of the store holds a transcript for this session.
///
/// The probe that cannot go stale: it asks the store, not the index or a folder
/// we remember. Claude Code moves a live session's transcript into another
/// directory when the agent enters one of its own worktrees, and every recorded
/// location then names the directory it left. Session ids are uuids, so a file
/// with this name anywhere in the store is this session's.
pub fn transcript_exists_anywhere(claude_dir: &Path, session_id: &str) -> bool {
	let file = format!("{session_id}.jsonl");
	let Ok(dirs) = std::fs::read_dir(claude_dir.join("projects")) else {
		return false;
	};
	dirs.filter_map(Result::ok).any(|d| d.path().join(&file).is_file())
}

/// The transcript file for a **sub-agent** run, which Claude Code nests inside
/// the directory of the session that spawned it:
/// `<store dir>/<parent session>/subagents/agent-*.jsonl`.
///
/// Same addressing as [`transcript_path_by_key`] otherwise — the key is
/// recorded, not re-encoded.
pub fn subagent_transcript_path(
	claude_dir: &Path,
	key: &str,
	parent_session_id: &str,
	session_id: &str,
) -> PathBuf {
	claude_dir
		.join("projects")
		.join(key)
		.join(parent_session_id)
		.join("subagents")
		.join(format!("{session_id}.jsonl"))
}

/// Every directory in Claude's store, with the folder each one describes.
///
/// Cheap by design: one `read_dir`, plus one partial file read per directory to
/// recover `cwd`. Nothing is parsed in full here — that only happens for
/// folders in the workspace.
pub fn discover(claude_dir: &Path) -> Vec<Discovered> {
	let projects_dir = claude_dir.join("projects");
	let Ok(rd) = std::fs::read_dir(&projects_dir) else {
		return Vec::new();
	};
	rd.filter_map(Result::ok)
		.filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
		.filter_map(|e| {
			let key = e.file_name().to_str()?.to_string();
			let real_path = real_path_of(&e.path());
			Some(Discovered { agent: CLAUDE, key, real_path })
		})
		.collect()
}

/// Resolve which folder a store directory describes, authoritatively.
///
/// Reads the `cwd` Claude recorded in the transcripts (Q4). Falls back to
/// decoding the directory name only when that fails and the decoded candidate
/// actually exists — a guess we can't confirm is worse than admitting we don't
/// know, because it would file sessions under a folder nobody worked in.
pub fn real_path_of(dir: &Path) -> Option<String> {
	let mut session_files: Vec<PathBuf> = std::fs::read_dir(dir)
		.ok()?
		.filter_map(Result::ok)
		.map(|e| e.path())
		.filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
		.collect();
	// Newest first: the most recent transcript is the one most likely to open
	// cleanly and to name a folder that still exists.
	session_files.sort_by_cached_key(|p| {
		std::cmp::Reverse(
			std::fs::metadata(p)
				.and_then(|m| m.modified())
				.ok()
				.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
				.map(|d| d.as_millis())
				.unwrap_or(0),
		)
	});
	if let Some(cwd) =
		session_files.iter().find_map(|p| EventIter::open(p).ok()?.find_map(|ev| ev.cwd))
	{
		return Some(super::workspace_path(cwd));
	}
	let name = dir.file_name()?.to_str()?;
	decode_candidates(name).into_iter().find(|c| Path::new(c).is_dir())
}

/// Transcript count and last-modified time for a store directory, without
/// parsing anything. What the import list shows to answer "is this the one I
/// mean" — stat only, so the dialog opens instantly however large the store is.
pub fn dir_stats(dir: &Path) -> (i64, Option<i64>) {
	let Ok(rd) = std::fs::read_dir(dir) else {
		return (0, None);
	};
	let mut count = 0i64;
	let mut newest: Option<i64> = None;
	for entry in rd.filter_map(Result::ok) {
		let path = entry.path();
		if path.extension().is_none_or(|e| e != "jsonl") {
			continue;
		}
		count += 1;
		let mtime = entry
			.metadata()
			.and_then(|m| m.modified())
			.ok()
			.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
			.map(|d| d.as_millis() as i64);
		if let Some(ms) = mtime {
			newest = Some(newest.map_or(ms, |n: i64| n.max(ms)));
		}
	}
	(count, newest)
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::path::PathBuf;

	#[test]
	fn windows_folds_drives_dots_and_spaces_for_worktree_transcripts() {
		for path in [
			r"C:\Users\Alice Smith\repo\.claude\worktrees\eng-1\",
			r"\\?\C:\Users\Alice Smith\repo\.claude\worktrees\eng-1",
			"C:/Users/Alice Smith/repo/.claude/worktrees/eng-1",
		] {
			assert_eq!(
				encode_path(Path::new(path)),
				"C--Users-Alice-Smith-repo--claude-worktrees-eng-1"
			);
		}
		assert_eq!(decode_candidates("D--code-repo"), [r"D:\code\repo"]);
	}

	#[test]
	fn encode_simple_path() {
		assert_eq!(encode_path(&PathBuf::from("/Users/alice/code/foo")), "-Users-alice-code-foo");
	}

	#[test]
	fn encode_drops_trailing_slash() {
		assert_eq!(encode_path(&PathBuf::from("/Users/alice/")), "-Users-alice");
	}

	#[test]
	fn encode_folds_the_dot_as_claude_does() {
		// Every worktree path runs through `.claude/worktrees/` (F21). Claude Code
		// encodes the dot as well as the slash, so `/.claude` becomes `--claude`.
		// Encoding only the slash produces a directory that exists for no such
		// path, and the transcript probe misses every worktree session.
		assert_eq!(
			encode_path(&PathBuf::from("/Users/alice/repo/.claude/worktrees/eng-1-a-b")),
			"-Users-alice-repo--claude-worktrees-eng-1-a-b"
		);
	}

	#[test]
	fn decode_simple_roundtrip() {
		assert_eq!(decode_candidates("-Users-alice-code-foo")[0], "/Users/alice/code/foo");
	}

	#[test]
	fn transcript_path_is_derived_from_the_folder() {
		let dir = PathBuf::from("/home/me/.claude");
		assert_eq!(
			transcript_path(&dir, &PathBuf::from("/home/me/code/foo"), "s1"),
			PathBuf::from("/home/me/.claude/projects/-home-me-code-foo/s1.jsonl")
		);
	}

	#[test]
	fn discover_reads_cwd_rather_than_the_directory_name() {
		let tmp = tempfile::tempdir().unwrap();
		let claude_dir = tmp.path();
		// A directory name that decodes wrong on purpose: the real folder has a
		// literal dash in it, so only the recorded `cwd` gets this right.
		let dir = claude_dir.join("projects").join("-home-me-my-repo");
		std::fs::create_dir_all(&dir).unwrap();
		std::fs::write(dir.join("s1.jsonl"), "{\"type\":\"user\",\"cwd\":\"/home/me/my-repo\"}\n")
			.unwrap();

		let found = discover(claude_dir);
		assert_eq!(found.len(), 1);
		assert_eq!(found[0].agent, CLAUDE);
		assert_eq!(found[0].key, "-home-me-my-repo");
		assert_eq!(found[0].real_path.as_deref(), Some("/home/me/my-repo"));
	}

	#[test]
	fn discover_admits_it_does_not_know() {
		let tmp = tempfile::tempdir().unwrap();
		let dir = tmp.path().join("projects").join("-nowhere-at-all");
		std::fs::create_dir_all(&dir).unwrap();

		let found = discover(tmp.path());
		assert_eq!(found.len(), 1);
		assert_eq!(found[0].real_path, None, "an unconfirmable guess is worse than no answer");
	}

	#[test]
	fn dir_stats_counts_transcripts_without_parsing() {
		let tmp = tempfile::tempdir().unwrap();
		let dir = tmp.path();
		std::fs::write(dir.join("a.jsonl"), "not even json\n").unwrap();
		std::fs::write(dir.join("b.jsonl"), "").unwrap();
		std::fs::write(dir.join("notes.txt"), "ignored").unwrap();

		let (count, newest) = dir_stats(dir);
		assert_eq!(count, 2);
		assert!(newest.is_some());
	}
}
