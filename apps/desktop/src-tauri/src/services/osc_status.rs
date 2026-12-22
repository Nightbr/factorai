//! The subset of the Program Status Protocol that Claude and Codex write,
//! alongside their titles. One reader per live PTY (F10, F30, ADR-0082,
//! ADR-0099).
use std::collections::HashSet;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine;
use serde::Serialize;

use super::osc_title::{classify, TitleScanner};
use super::proc_tree::{Background, ShellTask};
use super::terminal::TerminalStatus;
use crate::agents::codex;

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

/// Additional evidence for F28. `ActionRequired` is also what F31 announces as
/// a request from a Codex that sends no report (ADR-0097). None of it changes
/// guards.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Signal {
	Idle,
	Done,
	Error,
	ActionRequired,
}

/// The kinds of the children Claude reports as working, read from their IDs.
///
/// Claude Code 2.1.353 gave a background shell `b` and 8 characters, and an
/// agent `a` and 16 hex digits (`scripts/qa/osc-status.md`). The format is
/// not documented, so anything else is `other` and the process tree alone
/// decides about it (F10, ADR-0089).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Children {
	pub shells: Vec<ShellTask>,
	pub agent: bool,
	pub other: bool,
}

impl Children {
	pub fn any(&self) -> bool {
		!self.shells.is_empty() || self.agent || self.other
	}

	fn add(&mut self, id: &str) {
		let leaf = id.rsplit('/').next().unwrap_or(id);
		if let Some(task) = ShellTask::parse(leaf) {
			self.shells.push(task);
		} else if leaf.strip_prefix('a').is_some_and(|s| {
			s.len() == 16 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
		}) {
			self.agent = true;
		} else {
			self.other = true;
		}
	}
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Source {
	Title(TerminalStatus),
	CodexActionRequired,
	/// Codex works on past a question nobody has answered yet (ADR-0099).
	CodexAsked,
	Reports {
		root: Option<State>,
		children: Children,
	},
}

impl Source {
	/// The task IDs belong to this observation alone. A title never
	/// relaxes the age limit (F10, ADR-0091).
	pub(super) fn reported_shells(&self) -> &[ShellTask] {
		match self {
			Self::Reports { root: Some(_), children } => &children.shells,
			_ => &[],
		}
	}

	pub fn signal(&self) -> Option<Signal> {
		match self {
			Self::CodexActionRequired => Some(Signal::ActionRequired),
			Self::Reports { root: Some(State::Idle), .. } => Some(Signal::Idle),
			Self::Reports { root: Some(State::Done), .. } => Some(Signal::Done),
			Self::Reports { root: Some(State::Error), .. } => Some(Signal::Error),
			_ => None,
		}
	}

	pub fn attention(&self) -> Option<Attention> {
		match self {
			Self::Reports { root: Some(State::Blocked(reason)), .. } => Some(*reason),
			Self::CodexAsked => Some(Attention::Question),
			_ => None,
		}
	}

	pub fn checks_shell(&self) -> bool {
		match self {
			Self::CodexActionRequired => true,
			Self::CodexAsked => false,
			Self::Title(title) => *title == TerminalStatus::WaitingInput,
			Self::Reports { root, children } => *root != Some(State::Working) || children.any(),
		}
	}

	/// Claude keeps its root `working` while a background child runs, both
	/// mid-turn and after the turn ended. Only then does PTY activity decide.
	pub fn turn_ambiguous(&self) -> bool {
		matches!(self, Self::Reports { root: Some(State::Working), children } if children.any())
	}

	/// The execution status, given what the process tree holds under the
	/// agent and whether its PTY is busy (F10, ADR-0077, ADR-0089).
	pub fn execution(&self, tree: Background, busy: bool) -> TerminalStatus {
		if let Self::Reports { children, .. } = self {
			if self.turn_ambiguous() {
				return match (busy, tree) {
					// The spinner is drawing: still in the turn.
					(true, _) => TerminalStatus::Working,
					// The turn is over and Claude waits on its own work.
					(false, Background::Work) => TerminalStatus::AwaitingProcess,
					(false, _) if children.agent => TerminalStatus::AwaitingProcess,
					// Only a server, a stale shell, or a shell nothing could
					// classify: every doubt answers waiting_input.
					(false, Background::Server | Background::Stale) => TerminalStatus::WaitingInput,
					(false, Background::None) if !children.shells.is_empty() => {
						TerminalStatus::WaitingInput
					}
					// Children of an unknown kind with no process of their own.
					(false, Background::None) => TerminalStatus::AwaitingProcess,
				};
			}
		}
		if self.checks_shell() && tree == Background::Work {
			return TerminalStatus::AwaitingProcess;
		}
		match self {
			Self::CodexActionRequired => TerminalStatus::WaitingInput,
			Self::CodexAsked => TerminalStatus::Working,
			Self::Title(status) => *status,
			Self::Reports { root: None, .. } => TerminalStatus::Unknown,
			Self::Reports { root: Some(State::Working), .. } => TerminalStatus::Working,
			Self::Reports { .. } => TerminalStatus::WaitingInput,
		}
	}
}

/// No output for this long: Claude's spinner has stopped, so the turn is over.
/// During a turn it redraws about every 112 ms, reduced motion included.
pub const QUIET: Duration = Duration::from_secs(3);
/// Output must continue this long to count as a turn again. Claude redraws
/// once, briefly, about 4.5 s after a turn, and that is not a turn.
const SUSTAIN: Duration = Duration::from_secs(1);
/// A longer silence starts a new run of output.
const RUN_GAP: Duration = Duration::from_millis(500);
/// Output this soon after input is its echo, such as typing at the prompt.
const ECHO: Duration = Duration::from_millis(150);

/// Whether a Claude PTY is drawing a turn, from the timing of its output
/// alone. Only consulted when the reports cannot say (F10, ADR-0089).
#[derive(Debug, Default)]
pub struct Activity {
	last_input: Option<Instant>,
	last_output: Option<Instant>,
	run_start: Option<Instant>,
	busy: bool,
}

impl Activity {
	pub fn input(&mut self, now: Instant) {
		self.last_input = Some(now);
	}

	/// A root that turns to working starts a turn, and so a busy PTY, at once.
	pub fn turn_started(&mut self, now: Instant) {
		self.busy = true;
		self.last_output = Some(now);
		self.run_start = Some(now);
	}

	/// Record a read. True when this read made a quiet PTY busy.
	///
	/// Echo is filtered only while quiet: mid-turn, a read that follows a key
	/// is as likely the spinner's, and dropping it would let a fast typist
	/// end the turn (ADR-0089).
	pub fn output(&mut self, now: Instant) -> bool {
		if !self.busy(now)
			&& self.last_input.is_some_and(|t| now.saturating_duration_since(t) <= ECHO)
		{
			return false;
		}
		let since = self.last_output.map(|t| now.saturating_duration_since(t));
		let was = self.busy && since.is_some_and(|d| d < QUIET);
		if !since.is_some_and(|d| d <= RUN_GAP) {
			self.run_start = Some(now);
		}
		self.busy = was;
		self.last_output = Some(now);
		if self.run_start.is_some_and(|t| now.saturating_duration_since(t) >= SUSTAIN) {
			self.busy = true;
		}
		self.busy && !was
	}

	pub fn busy(&self, now: Instant) -> bool {
		self.busy && self.last_output.is_some_and(|t| now.saturating_duration_since(t) < QUIET)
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
				let Some(Report { id, state }) = parse(payload, "claude-code") else { return };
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
			let mut children = Children::default();
			for id in &self.workers {
				children.add(id);
			}
			// Repeated progress can reorder workers without changing the
			// set of live tasks. Avoid a process walk for that alone.
			children.shells.sort_unstable();
			children.shells.dedup();
			next = Some(Source::Reports { root: self.root, children });
		});
		next
	}
}

/// What one read of a Codex PTY said. The title is kept as text because the
/// thread id rides in it (ADR-0062).
#[derive(Debug, Default, PartialEq)]
pub struct CodexRead {
	pub source: Option<Source>,
	pub title: Option<String>,
}

/// Codex's titles and reports as one state (F30, ADR-0099).
///
/// Codex reports without being asked, so there is no reply here. A startup
/// dialog has a record of its own, under an ID, because it opens before the
/// session's root record exists.
#[derive(Default)]
pub struct CodexStatus {
	scanner: TitleScanner,
	title: Option<Source>,
	reported: bool,
	root: Option<State>,
	dialogs: Vec<(String, Attention)>,
}

impl CodexStatus {
	pub fn push(&mut self, bytes: &[u8]) -> CodexRead {
		let Self { scanner, title, reported, root, dialogs } = self;
		let mut read = CodexRead::default();
		let mut heard = false;
		scanner.frames(bytes, |code, payload, raw| {
			if matches!(code, 0 | 2) {
				let text = String::from_utf8_lossy(payload).into_owned();
				if let Some(next) = codex::classify_title(&text) {
					*title = Some(next);
					heard = true;
				}
				read.title = Some(text);
				return;
			}
			if code != 7501 || raw.len() > 4096 || !raw.starts_with(b"\x1b]7501;") {
				return;
			}
			let Some(Report { id, state }) = parse(payload, "codex") else { return };
			*reported = true;
			heard = true;
			let Some(id) = id else {
				// Codex clears its root while an editor has the terminal, writes it
				// again after, and clears it when it exits. None of that is a new
				// state, and the title it leaves behind may be an old one.
				*root = state.or(*root);
				return;
			};
			dialogs.retain(|(open, _)| open != id);
			if let Some(State::Blocked(reason)) = state {
				if dialogs.len() == 8 {
					dialogs.remove(0);
				}
				dialogs.push((id.to_owned(), reason));
			}
		});
		if heard {
			read.source = self.source();
		}
		read
	}

	fn source(&self) -> Option<Source> {
		let root = |state| Source::Reports { root: state, children: Children::default() };
		if let Some((_, reason)) = self.dialogs.last() {
			return Some(root(Some(State::Blocked(*reason))));
		}
		match self.root {
			// Codex does not report a question it asks while it works on.
			// Only its title says so.
			Some(State::Working) if self.title == Some(Source::CodexActionRequired) => {
				Some(Source::CodexAsked)
			}
			Some(state) => Some(root(Some(state))),
			// Before the first root, or for a Codex that sends none.
			None => self.title.clone().or_else(|| self.reported.then(|| root(None))),
		}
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

fn parse<'a>(payload: &'a [u8], program: &str) -> Option<Report<'a>> {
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
	if app != Some(program) && !(state == Some("clear") && app.is_none()) {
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

	const OTHER: Children = Children { shells: Vec::new(), agent: false, other: true };
	fn shell() -> Children {
		Children {
			shells: vec![ShellTask::parse("bgow31dec").expect("task")],
			..Default::default()
		}
	}
	const AGENT: Children = Children { shells: Vec::new(), agent: true, other: false };

	fn working(children: Children) -> Source {
		Source::Reports { root: Some(State::Working), children }
	}

	#[test]
	fn child_ids_are_classified_by_the_observed_prefixes_only() {
		let kinds = |ids: &[&str]| {
			let mut children = Children::default();
			ids.iter().for_each(|id| children.add(id));
			children
		};
		assert_eq!(kinds(&["bgow31dec"]), shell());
		assert_eq!(kinds(&["a58bad3b056716919"]), AGENT);
		assert_eq!(kinds(&["parent/bgow31dec"]), shell());
		for id in [
			"child1",
			"bgow31de",
			"bgow31decx",
			"bGOW31DEC",
			"a58bad3b05671691",
			"a58bad3b05671691z",
		] {
			assert_eq!(kinds(&[id]), OTHER, "{id}");
		}
		let all = kinds(&["bgow31dec", "a58bad3b056716919", "x"]);
		assert!(!all.shells.is_empty() && all.agent && all.other);
	}

	#[test]
	fn reports_carry_the_kinds_of_working_children() {
		let mut reader = ClaudeStatus::default();
		let mut feed = |s: &str| reader.push(format!("\x1b]7501;{s}\x1b\\").as_bytes(), |_| true);
		feed("?");
		feed("state=working:app=claude-code");
		assert_eq!(feed("state=working:app=claude-code:id=bgow31dec"), Some(working(shell())));
		assert_eq!(
			feed("state=working:app=claude-code:id=a58bad3b056716919"),
			Some(working(Children { agent: true, ..shell() }))
		);
		assert_eq!(feed("state=clear:id=bgow31dec"), Some(working(AGENT)));
	}

	#[test]
	fn only_active_shell_leaves_under_a_known_root_extend_the_age_limit() {
		let mut reader = ClaudeStatus::default();
		let mut feed = |s: &str| {
			reader.push(format!("\x1b]7501;{s}\x1b\\").as_bytes(), |_| true).expect("report")
		};
		feed("?");
		let early = feed("state=working:app=claude-code:id=parent/b123abc45");
		assert!(early.reported_shells().is_empty());
		let first = feed("state=working:app=claude-code");
		assert_eq!(first.reported_shells(), &[ShellTask::parse("b123abc45").expect("task")]);
		let both = feed("state=working:app=claude-code:id=b00000000");
		assert_ne!(first, both);
		assert_eq!(both, feed("state=working:app=claude-code:id=parent/b123abc45"));
		assert_eq!(feed("state=clear:id=parent").reported_shells().len(), 1);
		assert!(feed("state=clear").reported_shells().is_empty());
	}

	/// The F10 table for a working root with a working child (ADR-0089).
	#[test]
	fn a_busy_pty_is_working_whatever_the_tree_holds() {
		for children in [shell(), AGENT, OTHER] {
			for tree in [Background::Work, Background::Server, Background::Stale, Background::None]
			{
				assert_eq!(
					working(children.clone()).execution(tree, true),
					TerminalStatus::Working,
					"{children:?} {tree:?}"
				);
			}
		}
	}

	#[test]
	fn a_quiet_pty_reads_the_tree_and_the_child_kinds() {
		use Background::*;
		use TerminalStatus::*;
		let rows = [
			(shell(), Work, AwaitingProcess),
			(OTHER, Work, AwaitingProcess),
			(AGENT, None, AwaitingProcess),
			(AGENT, Server, AwaitingProcess),
			(shell(), Server, WaitingInput),
			(shell(), Stale, WaitingInput),
			(OTHER, Server, WaitingInput),
			(OTHER, Stale, WaitingInput),
			// A reported shell the tree cannot classify, such as one replaced
			// by its command through exec: doubt answers waiting_input.
			(shell(), None, WaitingInput),
			(OTHER, None, AwaitingProcess),
		];
		for (children, tree, status) in rows {
			assert_eq!(
				working(children.clone()).execution(tree, false),
				status,
				"{children:?} {tree:?}"
			);
		}
	}

	#[test]
	fn other_roots_and_the_title_path_ignore_pty_activity() {
		let none = Children::default();
		for busy in [true, false] {
			assert_eq!(
				working(none.clone()).execution(Background::Work, busy),
				TerminalStatus::Working
			);
			let idle = Source::Reports { root: Some(State::Idle), children: shell() };
			assert_eq!(idle.execution(Background::Work, busy), TerminalStatus::AwaitingProcess);
			assert_eq!(idle.execution(Background::Server, busy), TerminalStatus::WaitingInput);
			let blocked = Source::Reports {
				root: Some(State::Blocked(Attention::Permission)),
				children: shell(),
			};
			assert_eq!(blocked.execution(Background::Work, busy), TerminalStatus::AwaitingProcess);
			assert_eq!(blocked.execution(Background::None, busy), TerminalStatus::WaitingInput);
			let title = Source::Title(TerminalStatus::WaitingInput);
			assert_eq!(title.execution(Background::Work, busy), TerminalStatus::AwaitingProcess);
			assert_eq!(title.execution(Background::Server, busy), TerminalStatus::WaitingInput);
			let title = Source::Title(TerminalStatus::Working);
			assert_eq!(title.execution(Background::None, busy), TerminalStatus::Working);
		}
	}

	fn at(start: Instant, ms: u64) -> Instant {
		start + Duration::from_millis(ms)
	}

	/// Feed reads every `step` ms over `[from, to)`.
	fn spin(activity: &mut Activity, start: Instant, from: u64, to: u64, step: u64) {
		(from..to).step_by(step as usize).for_each(|ms| {
			activity.output(at(start, ms));
		});
	}

	#[test]
	fn a_spinner_keeps_the_pty_busy_and_silence_makes_it_quiet() {
		let t = Instant::now();
		let mut activity = Activity::default();
		assert!(!activity.busy(t));
		spin(&mut activity, t, 0, 1200, 112);
		assert!(activity.busy(at(t, 1200)));
		// The longest gap seen mid-turn was 228 ms.
		spin(&mut activity, t, 1300, 6000, 228);
		assert!(activity.busy(at(t, 6000)));
		assert!(activity.busy(at(t, 5860 + 2999)));
		assert!(!activity.busy(at(t, 5860 + 3000)));
	}

	#[test]
	fn the_redraw_after_a_turn_does_not_make_it_busy() {
		let t = Instant::now();
		let mut activity = Activity::default();
		spin(&mut activity, t, 0, 2000, 112);
		// Turn over at ~2 s. Claude redraws twice, 15 ms apart, 4.5 s later.
		assert!(!activity.output(at(t, 6500)));
		assert!(!activity.output(at(t, 6515)));
		for ms in [6515, 7000, 9000, 20_000] {
			assert!(!activity.busy(at(t, ms)), "{ms}");
		}
	}

	#[test]
	fn typing_at_the_prompt_is_echo_not_a_turn() {
		let t = Instant::now();
		let mut activity = Activity::default();
		for ms in (0..3000).step_by(120) {
			activity.input(at(t, ms));
			assert!(!activity.output(at(t, ms + 20)));
		}
		assert!(!activity.busy(at(t, 3000)));
	}

	#[test]
	fn typing_during_a_turn_does_not_end_it() {
		let t = Instant::now();
		let mut activity = Activity::default();
		activity.turn_started(t);
		// Keys every 130 ms over a spinner every 112 ms, for 5 s: every read
		// lands within the echo window of some key.
		let mut key = 0;
		for ms in (0..5000).step_by(112) {
			while key <= ms {
				activity.input(at(t, key));
				key += 130;
			}
			activity.output(at(t, ms));
			assert!(activity.busy(at(t, ms)), "{ms}");
		}
	}

	#[test]
	fn sustained_output_makes_a_quiet_pty_busy_once() {
		let t = Instant::now();
		let mut activity = Activity::default();
		let flips: usize = (0..1500).step_by(112).filter(|ms| activity.output(at(t, *ms))).count();
		assert_eq!(flips, 1);
		assert!(activity.busy(at(t, 1500)));
	}

	#[test]
	fn a_new_turn_is_busy_at_once() {
		let t = Instant::now();
		let mut activity = Activity::default();
		activity.turn_started(t);
		assert!(activity.busy(at(t, 100)));
		assert!(!activity.busy(at(t, 3000)));
	}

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
		let unknown = Some(Source::Reports { root: None, children: Children::default() });
		assert_eq!(feed("?"), unknown);
		let blocked = Some(State::Blocked(Attention::Question));
		assert_eq!(
			feed("state=blocked:app=claude-code:kind=question:msg=eA==:title=eA"),
			Some(Source::Reports { root: blocked, children: Children::default() })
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
		let child = Some(Source::Reports { root: blocked, children: OTHER });
		assert_eq!(feed("state=working:app=claude-code:id=a/b"), child);
		assert_eq!(feed("state=clear:id=ab"), child);
		assert_eq!(
			feed("state=clear:id=a"),
			Some(Source::Reports { root: blocked, children: Children::default() })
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
		assert_eq!(
			next,
			Some(Source::Reports { root: Some(State::Error), children: Children::default() })
		);
	}

	fn blocked(reason: Attention) -> Option<Source> {
		Some(Source::Reports { root: Some(State::Blocked(reason)), children: Children::default() })
	}

	fn root(state: Option<State>) -> Option<Source> {
		Some(Source::Reports { root: state, children: Children::default() })
	}

	#[test]
	fn codex_titles_decide_until_a_valid_report_arrives() {
		let mut reader = CodexStatus::default();
		let mut feed = |s: &str| reader.push(format!("\x1b]{s}\x07").as_bytes()).source;
		let ready = Some(Source::Title(TerminalStatus::WaitingInput));
		assert_eq!(feed("0;Ready | 01a0c975"), ready);
		assert_eq!(feed("0;[ ! ] Action Required"), Some(Source::CodexActionRequired));
		for foreign in [
			"7501;?",
			"7501;state=working:app=claude-code",
			"7501;state=working",
			"7501;state=blocked:app=codex:kind=maybe",
			"8;;https://example.com",
		] {
			assert_eq!(feed(foreign), None, "{foreign}");
		}
		assert_eq!(feed("0;Ready | 01a0c975"), ready);
		assert_eq!(feed("7501;state=done:app=codex"), root(Some(State::Done)));
		// The title still arrives, and no longer decides.
		assert_eq!(feed("0;Working | 01a0c975"), root(Some(State::Done)));
	}

	#[test]
	fn a_codex_question_does_not_hide_the_approval_that_follows() {
		let mut reader = CodexStatus::default();
		let mut feed = |s: &str| reader.push(format!("\x1b]{s}\x1b\\").as_bytes()).source;
		feed("7501;state=working:app=codex");
		assert_eq!(feed("0;[ ! ] Action Required | 01a0c975"), Some(Source::CodexAsked));
		assert_eq!(
			feed("7501;state=blocked:app=codex:kind=permission"),
			blocked(Attention::Permission)
		);
		assert_eq!(feed("0;[ . ] Action Required | 01a0c975"), blocked(Attention::Permission));
		assert_eq!(feed("7501;state=working:app=codex"), Some(Source::CodexAsked));
		assert_eq!(feed("0;Working | 01a0c975"), root(Some(State::Working)));
	}

	#[test]
	fn an_editor_over_a_codex_session_changes_nothing() {
		let mut reader = CodexStatus::default();
		let mut feed = |s: &str| reader.push(format!("\x1b]{s}\x1b\\").as_bytes()).source;
		feed("7501;state=working:app=codex");
		// The dot is the microphone.
		assert_eq!(feed("0;● [ ! ] Action Required | 01a0c975"), Some(Source::CodexAsked));
		assert_eq!(feed("7501;state=clear"), Some(Source::CodexAsked));
		assert_eq!(feed("7501;state=working:app=codex"), Some(Source::CodexAsked));
	}

	#[test]
	fn a_codex_startup_dialog_is_a_request_until_its_own_record_clears() {
		let mut reader = CodexStatus::default();
		let mut feed = |s: &str| reader.push(format!("\x1b]7501;{s}\x1b\\").as_bytes()).source;
		let trust = "state=blocked:app=codex:kind=permission:id=startup/trust";
		assert_eq!(feed(trust), blocked(Attention::Permission));
		// Answered before the first title and the first root: unknown, not blocked.
		assert_eq!(feed("state=clear:id=startup/trust"), root(None));
		assert_eq!(feed(trust), blocked(Attention::Permission));
		// The root is another record. It neither answers nor replaces the dialog.
		assert_eq!(feed("state=idle:app=codex"), blocked(Attention::Permission));
		assert_eq!(feed("state=clear:id=startup/hooks"), blocked(Attention::Permission));
		assert_eq!(feed("state=clear:id=startup/trust"), root(Some(State::Idle)));
		assert_eq!(feed("state=clear"), root(Some(State::Idle)));
		for n in 0..20 {
			feed(&format!("state=blocked:app=codex:kind=auth:id=d{n}"));
		}
		assert_eq!(reader.dialogs.len(), 8);
	}
}
