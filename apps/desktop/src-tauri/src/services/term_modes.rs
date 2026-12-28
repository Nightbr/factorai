//! The input modes a program has turned on in its terminal (ADR-0120).
//!
//! A program asks for these once, usually as it starts: mouse reports, focus
//! reports, bracketed paste, the alternate screen. The xterm that heard it dies
//! with the renderer on a reload, and the program has no reason to ask again. So
//! Rust remembers what was asked, and `terminal_list` hands it to the xterm that
//! takes over. Without it Claude Code ran on and answered keys while every click
//! in it was lost.
//!
//! The rules for what a sequence does to the others are xterm's own
//! (`InputHandler.setModePrivate`), because an xterm is what replays the answer.

/// The modes worth giving to a new xterm: application cursor keys, mouse
/// tracking, focus reports, mouse encodings, alternate screen, bracketed paste.
const KEPT: &[u16] = &[1, 9, 1000, 1002, 1003, 1004, 1006, 1016, 1049, 2004];
/// One of these is active at a time, and resetting any of them turns tracking off.
const TRACKING: &[u16] = &[9, 1000, 1002, 1003];
/// The same, for how a report is written.
const ENCODING: &[u16] = &[1006, 1016];

/// Longer than any real list of modes. Past it the sequence is ignored.
const MAX_PARAMS: usize = 64;

const ESC: u8 = 0x1b;

#[derive(Default)]
enum State {
	#[default]
	Ground,
	Escape,
	/// `ESC [`, before a byte says which kind of sequence it is.
	Csi,
	/// `ESC [ ?`, with its parameters so far.
	Private(Vec<u8>),
}

/// Incremental, because a read boundary can fall inside a sequence.
#[derive(Default)]
pub struct ModeTracker {
	state: State,
	/// In the order they were set, which is the order to replay them in.
	on: Vec<u16>,
}

impl ModeTracker {
	/// Feed the next chunk. Answers the modes now on when the chunk changed them.
	pub fn push(&mut self, bytes: &[u8]) -> Option<&[u16]> {
		let before = self.on.clone();
		let mut rest = bytes;
		while !rest.is_empty() {
			if matches!(self.state, State::Ground) {
				// Nearly every byte is text, so skip straight to the next escape.
				let Some(at) = rest.iter().position(|b| *b == ESC) else { break };
				self.state = State::Escape;
				rest = &rest[at + 1..];
				continue;
			}
			self.step(rest[0]);
			rest = &rest[1..];
		}
		(before != self.on).then_some(&self.on)
	}

	fn step(&mut self, byte: u8) {
		if byte == ESC {
			self.state = State::Escape;
			return;
		}
		self.state = match std::mem::take(&mut self.state) {
			State::Escape if byte == b'[' => State::Csi,
			// RIS, a full reset.
			State::Escape if byte == b'c' => {
				self.on.clear();
				State::Ground
			}
			State::Csi if byte == b'?' => State::Private(Vec::new()),
			State::Private(mut params)
				if matches!(byte, b'0'..=b'9' | b';') && params.len() < MAX_PARAMS =>
			{
				params.push(byte);
				State::Private(params)
			}
			State::Private(params) if matches!(byte, b'h' | b'l') => {
				for mode in params.split(|b| *b == b';') {
					let mode = std::str::from_utf8(mode).ok().and_then(|m| m.parse().ok());
					if let Some(mode) = mode {
						self.set(mode, byte == b'h');
					}
				}
				State::Ground
			}
			_ => State::Ground,
		};
	}

	fn set(&mut self, mode: u16, on: bool) {
		if !KEPT.contains(&mode) {
			return;
		}
		let group = [TRACKING, ENCODING].into_iter().find(|g| g.contains(&mode));
		self.on.retain(|m| *m != mode && !group.is_some_and(|g| g.contains(m)));
		if on {
			self.on.push(mode);
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	/// What Claude Code 2.1.358 writes as it starts, in its order.
	const CLAUDE: &[u8] = b"\x1b[?25h\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[?1049h\
		\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?25l";

	fn after(chunks: &[&[u8]]) -> Vec<u16> {
		let mut modes = ModeTracker::default();
		for chunk in chunks {
			modes.push(chunk);
		}
		modes.on
	}

	#[test]
	fn claude_codes_startup_leaves_the_modes_a_new_xterm_needs() {
		assert_eq!(after(&[CLAUDE]), [2004, 1004, 1049, 1003, 1006]);
	}

	#[test]
	fn a_sequence_split_at_any_byte_reads_the_same() {
		for at in 0..=CLAUDE.len() {
			let (head, tail) = CLAUDE.split_at(at);
			assert_eq!(after(&[head, tail]), after(&[CLAUDE]), "split at {at}");
		}
	}

	#[test]
	fn a_program_that_gives_the_mouse_back_is_remembered_without_it() {
		let exit = b"\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1049l\x1b[?1004l";
		assert_eq!(after(&[CLAUDE, exit]), [2004]);
		// xterm has one tracking mode, so resetting any of them ends it.
		assert_eq!(after(&[b"\x1b[?1003h", b"\x1b[?1000l"]), [0u16; 0]);
	}

	#[test]
	fn several_modes_in_one_sequence_are_all_read() {
		assert_eq!(after(&[b"\x1b[?1000;1006;2004h"]), [1000, 1006, 2004]);
	}

	#[test]
	fn a_full_reset_forgets_everything() {
		assert_eq!(after(&[CLAUDE, b"\x1bc"]), [0u16; 0]);
	}

	#[test]
	fn what_only_looks_like_a_mode_changes_nothing() {
		let mut modes = ModeTracker::default();
		for text in [
			&b"plain text 1003h [?1003h"[..],
			b"\x1b[1003h",
			b"\x1b[?1003$p",
			b"\x1b[?1003 h",
			b"\x1b[?99999999h",
			b"\x1b[?h",
		] {
			assert_eq!(modes.push(text), None, "{text:?}");
		}
		let long = [b"\x1b[?".as_slice(), &[b'1'; 500], b"h"].concat();
		assert_eq!(modes.push(&long), None);
		assert_eq!(modes.push(b"\x1b[?1003h"), Some(&[1003][..]));
	}

	#[test]
	fn a_repeat_reports_no_change() {
		let mut modes = ModeTracker::default();
		assert!(modes.push(b"\x1b[?1003h").is_some());
		assert_eq!(modes.push(b"\x1b[?1003h"), None);
	}
}
