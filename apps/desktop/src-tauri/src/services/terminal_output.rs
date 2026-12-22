//! Admission and cumulative delivery credit (ADR-0086). The same bytes stay
//! charged from the reader through xterm. Never hold the window lock during
//! a PTY operation, base64 encoding, a Tauri emit or a child wait.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};

use super::terminal::{TerminalId, TerminalOutputAck};

pub const PIECE: usize = 32 * 1024;
const PTY: usize = 16 * PIECE;
const WINDOW: usize = 4 * PTY;
const SHARED: usize = WINDOW - PTY;
const DRAIN: Duration = Duration::from_millis(500);
const MAX_EVENTS: usize = 32;

#[derive(Default)]
struct Stream {
	epoch: String,
	// Unconfirmed prefix, then unsent suffix. Only receipts pop the front.
	bytes: VecDeque<u8>,
	sent: usize,
	consumed: u64,
	boundaries: VecDeque<u64>,
	eof: bool,
	deadline: Option<Instant>,
	waiting: bool,
	cancelled: bool,
}

impl Stream {
	fn closed(&self) -> bool {
		self.eof || (!self.waiting && self.deadline.is_some_and(|end| Instant::now() >= end))
	}

	fn acknowledge(&mut self, ack: &TerminalOutputAck) -> usize {
		if ack.epoch != self.epoch || !self.boundaries.contains(&ack.through) {
			return 0;
		}
		let count = (ack.through - self.consumed) as usize;
		self.bytes.drain(..count);
		if self.bytes.capacity() > PIECE && self.bytes.len() < self.bytes.capacity() / 4 {
			self.bytes.shrink_to(self.bytes.len().max(PIECE));
		}
		self.consumed = ack.through;
		self.sent -= count;
		self.boundaries.retain(|&end| end > ack.through);
		count
	}
}

#[derive(Default)]
struct State {
	streams: HashMap<TerminalId, Stream>,
	focused: Option<TerminalId>,
	used: usize,
	paused: bool,
	// Only readers with local room join the queue, so one stalled xterm
	// cannot block every reader behind it.
	line: VecDeque<TerminalId>,
}

impl State {
	fn release(&mut self, count: usize) {
		self.used -= count;
		#[cfg(feature = "terminal-bench")]
		crate::terminal_bench::charged(self.used);
		if self.used <= SHARED - PTY {
			self.paused = false;
		}
	}
}

#[derive(Default)]
pub struct OutputWindow {
	state: Mutex<State>,
	changed: Condvar,
}

pub struct Piece {
	pub bytes: Vec<u8>,
	pub epoch: String,
	pub through: u64,
}

impl OutputWindow {
	pub fn open(&self, id: &str) {
		self.state
			.lock()
			.streams
			.insert(id.into(), Stream { epoch: id.into(), ..Stream::default() });
	}

	pub fn focus(&self, id: TerminalId) {
		let mut state = self.state.lock();
		if state.streams.contains_key(&id) {
			state.focused = Some(id);
			self.changed.notify_all();
		}
	}

	pub fn resume(&self, ids: &[TerminalId], epoch: &str) {
		let mut state = self.state.lock();
		for id in ids {
			let Some(stream) = state.streams.get_mut(id) else { continue };
			if stream.epoch != epoch {
				stream.epoch = epoch.into();
				stream.sent = 0;
				stream.boundaries.clear();
			}
		}
	}

	pub fn acknowledge(&self, acks: &[TerminalOutputAck]) {
		let mut state = self.state.lock();
		#[cfg(feature = "terminal-bench")]
		crate::terminal_bench::ack_batch();
		let mut freed = 0;
		for ack in acks {
			if let Some(stream) = state.streams.get_mut(&ack.id) {
				freed += stream.acknowledge(ack);
			}
		}
		if freed > 0 {
			state.release(freed);
			self.changed.notify_all();
		}
	}

	/// Called by one reader per PTY, after scanning this read for status.
	pub fn push(&self, id: &str, data: &[u8]) -> bool {
		let mut state = self.state.lock();
		let mut local_pause = false;
		let mut queued = false;
		loop {
			let Some(stream) = state.streams.get(id) else { return false };
			if stream.closed() || stream.cancelled {
				if queued {
					state.line.retain(|key| key != id);
					self.changed.notify_all();
				}
				return false;
			}
			let len = stream.bytes.len();
			local_pause = len + data.len() > PTY || (local_pause && len > PTY / 2);
			let focused = state.focused.as_deref() == Some(id);
			let total = state.used + data.len();
			if !focused && total > SHARED {
				state.paused = true;
			}
			let turn = state.line.front().is_none_or(|key| key == id);
			let room = if focused { total <= WINDOW } else { !state.paused && turn };
			if !local_pause && room {
				let stream = state.streams.get_mut(id).expect("reader owns stream");
				if stream.waiting && stream.deadline.is_some() {
					stream.deadline = Some(Instant::now() + DRAIN);
				}
				stream.waiting = false;
				stream.bytes.extend(data);
				#[cfg(feature = "terminal-bench")]
				{
					crate::terminal_bench::buffered(
						stream.bytes.len() - stream.sent,
						stream.bytes.len(),
					);
					crate::terminal_bench::charged(total);
				}
				state.used = total;
				if queued {
					state.line.retain(|key| key != id);
					self.changed.notify_all();
				}
				return true;
			}
			if !local_pause && !queued {
				state.line.push_back(id.into());
				queued = true;
			}
			state.streams.get_mut(id).expect("reader owns stream").waiting = true;
			self.changed.wait(&mut state);
		}
	}

	/// Snapshot a tick's work. New arrivals belong to the next tick.
	pub fn unsent(&self, id: &str) -> usize {
		let state = self.state.lock();
		state.streams.get(id).map_or(0, |s| s.bytes.len() - s.sent)
	}

	/// The parsed screen is current only if nothing else is in flight,
	/// buffered, or waiting on admission (ADR-0086, ADR-0102). A receipt
	/// can still be in the renderer's batch, so count unconfirmed bytes.
	pub fn is_current(&self, observed: &TerminalOutputAck) -> bool {
		self.state.lock().streams.get(&observed.id).is_some_and(|s| {
			observed.through != 0
				&& observed.epoch == s.epoch
				&& !s.closed()
				&& !s.cancelled
				&& !s.waiting
				&& s.sent == s.bytes.len()
				&& observed.through == s.consumed + s.sent as u64
		})
	}

	pub fn next(&self, id: &str, remaining: usize) -> Option<Piece> {
		let mut state = self.state.lock();
		let stream = state.streams.get_mut(id)?;
		if !stream.cancelled && stream.boundaries.len() >= MAX_EVENTS {
			return None;
		}
		let size = remaining.min(PIECE).min(stream.bytes.len() - stream.sent);
		if size == 0 {
			return None;
		}
		let bytes = stream.bytes.range(stream.sent..stream.sent + size).copied().collect();
		stream.sent += size;
		let through = stream.consumed + stream.sent as u64;
		stream.boundaries.push_back(through);
		let epoch = stream.epoch.clone();
		#[cfg(feature = "terminal-bench")]
		crate::terminal_bench::in_flight(state.streams.values().map(|s| s.sent).sum());
		Some(Piece { bytes, epoch, through })
	}

	/// Only the flusher emits. A failed emit can rewind its last reservation
	/// unless a reload already rewound the stream.
	pub fn retry(&self, id: &str, epoch: &str, through: u64) {
		let mut state = self.state.lock();
		let Some(s) = state.streams.get_mut(id) else { return };
		if s.epoch == epoch && s.boundaries.back() == Some(&through) && !s.cancelled {
			s.boundaries.pop_back();
			let last = s.boundaries.back().copied().unwrap_or(s.consumed);
			s.sent = (last - s.consumed) as usize;
		}
	}

	pub fn eof(&self, id: &str) {
		if let Some(stream) = self.state.lock().streams.get_mut(id) {
			stream.eof = true;
		}
	}

	pub fn exited(&self, id: &str) {
		if let Some(stream) = self.state.lock().streams.get_mut(id) {
			stream.deadline = Some(Instant::now() + DRAIN);
		}
	}

	/// The user explicitly stopped this process. Its xterm may already be
	/// disposed. Finish emitting admitted bytes without requiring a receipt.
	pub fn cancel(&self, id: &str) {
		if let Some(stream) = self.state.lock().streams.get_mut(id) {
			stream.cancelled = true;
			self.changed.notify_all();
		}
	}

	pub fn finished(&self, id: &str) -> bool {
		let state = self.state.lock();
		state.streams.get(id).is_none_or(|s| {
			(s.closed() || s.cancelled)
				&& (s.bytes.is_empty() || (s.cancelled && s.sent == s.bytes.len()))
		})
	}

	pub fn remove(&self, id: &str) {
		let mut state = self.state.lock();
		if let Some(s) = state.streams.remove(id) {
			state.release(s.bytes.len());
			state.line.retain(|key| key != id);
			if state.focused.as_deref() == Some(id) {
				state.focused = None;
			}
			self.changed.notify_all();
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::sync::Arc;
	use std::thread;

	fn receipt(id: &str, epoch: &str, through: usize) -> TerminalOutputAck {
		TerminalOutputAck { id: id.into(), epoch: epoch.into(), through: through as u64 }
	}

	#[test]
	fn chat_question_rejects_a_changed_screen_even_before_the_next_emit() {
		let out = OutputWindow::default();
		out.open("a");
		let observed = receipt("a", "a", 3);
		assert!(out.push("a", b"ask"));
		assert!(!out.is_current(&observed));
		out.next("a", 3).expect("a question");
		assert!(out.is_current(&observed));
		out.acknowledge(std::slice::from_ref(&observed));
		assert!(out.is_current(&observed));
		assert!(out.push("a", b"!"));
		assert!(!out.is_current(&observed));
		out.next("a", 1).expect("the next write");
		assert!(out.is_current(&receipt("a", "a", 4)));
		out.resume(&["a".into()], "new");
		out.next("a", 1).expect("replay");
		assert!(!out.is_current(&receipt("a", "a", 4)));
		assert!(out.is_current(&receipt("a", "new", 4)));
		out.cancel("a");
		assert!(!out.is_current(&receipt("a", "new", 4)));
	}

	fn fill(out: &OutputWindow, id: &str) {
		out.open(id);
		for _ in 0..PTY / PIECE {
			assert!(out.push(id, &[42; PIECE]));
			assert_eq!(out.next(id, PIECE).expect("piece").bytes.len(), PIECE);
		}
	}

	fn blocked(out: &Arc<OutputWindow>, id: &'static str) -> thread::JoinHandle<bool> {
		let writer = out.clone();
		let handle = thread::spawn(move || writer.push(id, b"waiting"));
		let end = Instant::now() + Duration::from_secs(3);
		while !out.state.lock().streams[id].waiting {
			assert!(Instant::now() < end, "{id} did not pause");
			thread::sleep(Duration::from_millis(1));
		}
		handle
	}

	#[test]
	fn only_an_emitted_boundary_releases_bytes_and_reload_replays_only_the_suffix() {
		let out = OutputWindow::default();
		out.open("a");
		assert!(out.push("a", b"firstsecondthird"));
		let first = out.next("a", 5).expect("first");
		out.retry("a", &first.epoch, first.through);
		assert_eq!(out.next("a", 5).expect("retry").bytes, first.bytes);
		assert_eq!(out.next("a", 6).expect("second").bytes, b"second");
		out.acknowledge(&[
			receipt("a", "a", 1),
			receipt("a", "a", 16),
			receipt("a", "old", 11),
			receipt("gone", "a", 11),
			receipt("a", "a", 5),
			receipt("a", "a", 5),
		]);
		assert_eq!(out.state.lock().used, 11);
		out.eof("a");
		out.resume(&["a".into()], "new");
		let replay = out.next("a", PIECE).expect("replay");
		assert_eq!(replay.bytes, b"secondthird");
		assert_eq!(replay.through, 16);
		out.resume(&["a".into()], "new");
		out.acknowledge(&[receipt("a", "a", 16)]);
		assert!(out.next("a", PIECE).is_none());
		assert!(!out.finished("a"));
		out.acknowledge(&[receipt("a", "new", 16)]);
		assert!(out.finished("a"));
		assert_eq!(out.state.lock().used, 0);
	}

	#[test]
	fn one_slow_terminal_resumes_at_half_even_after_the_child_exits() {
		let out = Arc::new(OutputWindow::default());
		fill(&out, "slow");
		let reader = blocked(&out, "slow");
		out.exited("slow");
		// The grace for an inherited slave must not discard a blocked read.
		out.state.lock().streams.get_mut("slow").expect("stream").deadline = Some(Instant::now());
		out.acknowledge(&[receipt("slow", "slow", PTY / 2 - PIECE)]);
		assert_eq!(out.unsent("slow"), 0);
		out.acknowledge(&[receipt("slow", "slow", PTY / 2)]);
		assert!(reader.join().expect("reader"));
		assert_eq!(out.next("slow", PIECE).expect("last").bytes, b"waiting");
		assert!(!out.finished("slow"));
		out.eof("slow");
		out.acknowledge(&[receipt("slow", "slow", PTY + 7)]);
		assert!(out.finished("slow"));
	}

	#[test]
	fn a_focused_shell_can_bypass_a_saturated_fifo_and_focus_can_move() {
		let out = Arc::new(OutputWindow::default());
		for id in ["one", "two", "three"] {
			fill(&out, id);
		}
		for id in ["routine", "shell", "agent"] {
			out.open(id);
		}
		let routine = blocked(&out, "routine");
		let shell = blocked(&out, "shell");
		let agent = blocked(&out, "agent");
		assert_eq!(out.state.lock().line, ["routine", "shell", "agent"]);
		out.focus("shell".into());
		assert!(shell.join().expect("shell"));
		out.focus("agent".into());
		assert!(agent.join().expect("agent"));
		assert_eq!(out.state.lock().used, SHARED + 14);
		out.acknowledge(&[receipt("one", "one", PTY)]);
		assert_eq!(out.unsent("routine"), 0);
		out.acknowledge(&[receipt("two", "two", PIECE)]);
		assert!(routine.join().expect("routine"));
		assert_eq!(out.unsent("routine"), 7);
		assert!(out.state.lock().line.is_empty());
	}

	#[test]
	fn a_full_window_can_be_cancelled_without_any_receipts() {
		let out = Arc::new(OutputWindow::default());
		for id in ["a", "b", "c"] {
			fill(&out, id);
		}
		out.open("focused");
		out.focus("focused".into());
		for _ in 0..PTY / PIECE {
			assert!(out.push("focused", &[0; PIECE]));
		}
		assert_eq!(out.state.lock().used, WINDOW);
		let reader = blocked(&out, "focused");
		out.cancel("focused");
		assert!(!reader.join().expect("cancelled"));
		assert!(!out.finished("focused"));
		while out.next("focused", PIECE).is_some() {}
		assert!(out.finished("focused"));
		for id in ["focused", "a", "b", "c"] {
			out.remove(id);
		}
		assert_eq!(out.state.lock().used, 0);
	}

	#[test]
	fn tiny_writes_cannot_queue_unlimited_events() {
		let out = OutputWindow::default();
		out.open("a");
		for _ in 0..MAX_EVENTS {
			assert!(out.push("a", b"x"));
			assert!(out.next("a", PIECE).is_some());
		}
		assert!(out.push("a", b"y"));
		assert!(out.next("a", PIECE).is_none());
		out.acknowledge(&[receipt("a", "a", MAX_EVENTS)]);
		assert_eq!(out.next("a", PIECE).expect("next").bytes, b"y");
	}
}
