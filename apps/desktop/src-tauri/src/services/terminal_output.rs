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
