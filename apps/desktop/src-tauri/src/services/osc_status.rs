//! Claude's subset of the Program Status Protocol, alongside the legacy
//! title classifier. One instance per live PTY (F10, F30, ADR-0082).
use std::collections::HashSet;

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine;
use serde::Serialize;

use super::osc_title::{classify, TitleScanner};
use super::terminal::TerminalStatus;

const REPLY: &[u8] =
	b"\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Attention {
	Permission,
	Question,
	Auth,
	Input,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
	Idle,
	Working,
	Done,
	Blocked(Attention),
	Error,
}

/// Additional evidence for F28. It does not change guards or F31 delivery.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Signal {
	Idle,
	Done,
	Error,
	ActionRequired,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
	Title(TerminalStatus),
	CodexActionRequired,
	Reports { root: Option<State>, child_work: bool },
}

impl Source {
	pub fn signal(self) -> Option<Signal> {
		match self {
			Self::CodexActionRequired => Some(Signal::ActionRequired),
			Self::Reports { root: Some(State::Idle), .. } => Some(Signal::Idle),
			Self::Reports { root: Some(State::Done), .. } => Some(Signal::Done),
			Self::Reports { root: Some(State::Error), .. } => Some(Signal::Error),
			_ => None,
		}
	}

	pub fn attention(self) -> Option<Attention> {
		match self {
			Self::Reports { root: Some(State::Blocked(reason)), .. } => Some(reason),
			_ => None,
		}
	}

	pub fn checks_shell(self) -> bool {
		match self {
			Self::CodexActionRequired => true,
			Self::Title(title) => title == TerminalStatus::WaitingInput,
			Self::Reports { root, child_work } => root != Some(State::Working) || child_work,
		}
	}

	pub fn execution(self, background: bool) -> TerminalStatus {
		if self.checks_shell() && background {
			return TerminalStatus::AwaitingProcess;
		}
		match self {
			Self::CodexActionRequired => TerminalStatus::WaitingInput,
			Self::Title(status) => status,
			Self::Reports { root: None, .. } => TerminalStatus::Unknown,
			Self::Reports { root: Some(State::Working), .. } => TerminalStatus::Working,
			Self::Reports { .. } => TerminalStatus::WaitingInput,
		}
	}
}

#[derive(Default)]
pub struct ClaudeStatus {
	scanner: TitleScanner,
	queried: bool,
	answered: bool,
	root: Option<State>,
	// Only running workers affect whether we check the process tree.
	workers: Vec<String>,
}

impl ClaudeStatus {
	/// The writer returns true only after a successful live reply. A failed
	/// write leaves title detection intact. The newest observation in this
	/// read wins, as with TitleScanner.
	pub fn push(&mut self, bytes: &[u8], mut reply: impl FnMut(&[u8]) -> bool) -> Option<Source> {
		let mut next = None;
		self.scanner.frames(bytes, |code, payload, raw| {
			if matches!(code, 0 | 2) && !self.answered {
				if let Some(title) = classify(payload) {
					next = Some(Source::Title(title));
				}
				return;
			}
			if code != 7501 || raw.len() > 4096 || !raw.starts_with(b"\x1b]7501;") {
				return;
			}
			if payload == b"?" && !self.queried {
				self.queried = true;
				self.answered = reply(REPLY);
				if !self.answered {
					return;
				}
			} else if self.answered {
				let Some(Report { id, state }) = parse(payload) else { return };
				if let Some(id) = id {
					self.workers.retain(|other| {
						other != id
							&& !(state.is_none()
								&& other.strip_prefix(id).is_some_and(|tail| tail.starts_with('/')))
					});
					if state == Some(State::Working) {
						if self.workers.len() == 255 {
							self.workers.remove(0);
						}
						self.workers.push(id.to_owned());
					}
				} else {
					self.root = state;
					if state.is_none() {
						self.workers.clear();
					}
				}
			} else {
				return;
			}
			next = Some(Source::Reports { root: self.root, child_work: !self.workers.is_empty() });
		});
		next
	}
}

struct Report<'a> {
	id: Option<&'a str>,
	// Only an explicit clear has no state.
	state: Option<State>,
}

fn segment(s: &str) -> bool {
	(1..=32).contains(&s.len())
		&& s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.+-".contains(&b))
}

// Validate before applying any field. Free text never leaves this function.
fn valid_text(value: &str, max: usize) -> bool {
	if value.len() > max.div_ceil(3) * 4 {
		return false;
	}
	let decoder = if value.ends_with('=') { STANDARD } else { STANDARD_NO_PAD };
	decoder.decode(value).is_ok_and(|bytes| {
		bytes.len() <= max
			&& std::str::from_utf8(&bytes).is_ok_and(|s| !s.contains(char::is_control))
	})
}

fn parse(payload: &[u8]) -> Option<Report<'_>> {
	let mut seen = HashSet::new();
	let (mut app, mut id, mut kind, mut state) = (None, None, None, None);
	for pair in std::str::from_utf8(payload).ok()?.split(':') {
		let (key, value) = pair.split_once('=')?;
		if !(1..=16).contains(&key.len())
			|| !key.bytes().all(|b| b.is_ascii_lowercase())
			|| !seen.insert(key)
			|| !value.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.,+/=-".contains(&b))
		{
			return None;
		}
		match key {
			"app" => app = Some(value),
			"id" => {
				if value.len() > 128
					|| value.split('/').count() > 8
					|| !value.split('/').all(segment)
				{
					return None;
				}
				id = Some(value);
			}
			"state" => state = Some(value),
			"kind" => kind = Some(value),
			"msg" if !valid_text(value, 2048) => return None,
			"title" if !valid_text(value, 192) => return None,
			_ => {}
		}
	}
	if app != Some("claude-code") && !(state == Some("clear") && app.is_none()) {
		return None;
	}
	let state = match (state?, kind) {
		("idle", None) => Some(State::Idle),
		("working", None) => Some(State::Working),
		("done", None) => Some(State::Done),
		("error", None) => Some(State::Error),
		("clear", None) => None,
		("blocked", reason) => Some(State::Blocked(match reason {
			Some("permission") => Attention::Permission,
			Some("question") => Attention::Question,
			Some("auth") => Attention::Auth,
			None => Attention::Input,
			_ => return None,
		})),
		_ => return None,
	};
	Some(Report { id, state })
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn only_the_first_exact_query_can_write_and_a_failed_reply_keeps_titles() {
		let mut reader = ClaudeStatus::default();
		let mut writes = 0;
		let input = b"\x1b]07501;?\x07\x1b]7501;?x\x07\x1b]7501;state=working:app=claude-code\x07";
		assert_eq!(reader.push(input, |_| panic!("unexpected write")), None);
		for _ in 0..2 {
			let observed =
				reader.push(b"\x1b]7501;?\x1b\\\x1b]0;\xe2\x9c\xb3 title\x07", |bytes| {
					assert_eq!(bytes, REPLY);
					writes += 1;
					false
				});
			assert_eq!(observed, Some(Source::Title(TerminalStatus::WaitingInput)));
		}
		assert_eq!(writes, 1);
	}

	#[test]
	fn malformed_or_child_records_never_resolve_a_root_request() {
		let mut reader = ClaudeStatus::default();
		let mut feed = |s: &str| reader.push(format!("\x1b]7501;{s}\x1b\\").as_bytes(), |_| true);
		let unknown = Some(Source::Reports { root: None, child_work: false });
		assert_eq!(feed("?"), unknown);
		let blocked = Some(State::Blocked(Attention::Question));
		assert_eq!(
			feed("state=blocked:app=claude-code:kind=question:msg=eA==:title=eA"),
			Some(Source::Reports { root: blocked, child_work: false })
		);
		for bad in [
			"?",
			"state=idle",
			"state=done:app=other",
			"state=clear:id=",
			"state=clear:id=a//b",
			"state=clear:id=a:id=b",
			"state=clear:state=idle",
			"state=clear:foo",
			"state=clear:msg=Cg==",
			"state=clear:title=bad!",
			"state=clear:msg=/w==",
			"state=unknown:app=claude-code",
			"state=blocked:kind=maybe:app=claude-code",
			&format!("state=clear:padding={}", "x".repeat(4096)),
		] {
			assert_eq!(feed(bad), None, "{bad}");
		}
		let child = Some(Source::Reports { root: blocked, child_work: true });
		assert_eq!(feed("state=working:app=claude-code:id=a/b"), child);
		assert_eq!(feed("state=clear:id=ab"), child);
		assert_eq!(
			feed("state=clear:id=a"),
			Some(Source::Reports { root: blocked, child_work: false })
		);
		assert_eq!(feed("state=clear"), unknown);
	}

	#[test]
	fn recover_after_abandoned_or_oversize_frames_and_ignore_plain_titles() {
		let mut reader = ClaudeStatus::default();
		reader.push(b"\x1b]7501;?\x07\x1b]7501;", |_| true);
		reader.push(&[b'x'; 8192], |_| false);
		let next = reader.push(
			b"\x07\x1b]7501;state=clear\x1b]7501;state=error:app=claude-code\x07\x1b]2;title\x07",
			|_| false,
		);
		assert_eq!(next, Some(Source::Reports { root: Some(State::Error), child_work: false }));
	}
}
