//! Optional diagnostics for P9's synthetic million lines (#166).
//! Keep only counters for the foreground PTY, never the bytes themselves.

use std::sync::OnceLock;

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stage {
	bytes: usize,
	hash: u32,
	repeated_cr: usize,
	first_repeated_cr_at: Option<usize>,
	#[serde(skip)]
	after_cr: bool,
}

impl Stage {
	fn new() -> Self {
		Self {
			bytes: 0,
			hash: 2_166_136_261,
			repeated_cr: 0,
			first_repeated_cr_at: None,
			after_cr: false,
		}
	}

	fn observe(&mut self, data: &[u8]) {
		for &byte in data {
			if self.after_cr && byte == b'\r' {
				self.repeated_cr += 1;
				self.first_repeated_cr_at.get_or_insert(self.bytes);
			}
			self.after_cr = byte == b'\r';
			self.hash = (self.hash ^ u32::from(byte)).wrapping_mul(16_777_619);
			self.bytes += 1;
		}
	}
}

// A normal timing run never takes this lock. The only replay starts after
// the nine background streams drain and ends before pressure testing.
struct Replay {
	id: String,
	reader: Stage,
	flusher: Stage,
}

static TRACE: OnceLock<Mutex<Option<Replay>>> = OnceLock::new();

pub fn sample(payload: &mut Value, diagnose: bool) {
	let id = payload.as_object_mut().and_then(|row| row.remove("replayId"));
	if !diagnose {
		return;
	}
	match payload["phase"].as_str() {
		Some("loaded") => {
			if let Some(Value::String(id)) = id {
				let replay = Replay { id, reader: Stage::new(), flusher: Stage::new() };
				let _ = TRACE.set(Mutex::new(Some(replay)));
			}
		}
		Some("busy" | "error") => {
			if let Some(r) = TRACE.get().and_then(|t| t.lock().take()) {
				payload["replay"] = serde_json::json!({ "reader": r.reader, "flusher": r.flusher });
			}
		}
		_ => {}
	}
}

fn observe(id: &str, data: &[u8], stage: fn(&mut Replay) -> &mut Stage) {
	let Some(trace) = TRACE.get() else { return };
	if let Some(r) = trace.lock().as_mut().filter(|r| r.id == id) {
		stage(r).observe(data);
	}
}

pub fn read(id: &str, data: &[u8]) {
	observe(id, data, |r| &mut r.reader);
}

pub fn sending(id: &str, data: &[u8]) {
	observe(id, data, |r| &mut r.flusher);
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn only_the_armed_replay_counts_even_when_cr_pairs_cross_reads() {
		let mut start = serde_json::json!({"phase": "loaded", "replayId": "active"});
		let mut end = serde_json::json!({"phase": "busy"});
		sample(&mut start.clone(), false);
		sample(&mut end, false);
		assert!(end.get("replay").is_none());

		sample(&mut start, true);
		read("background", b"unrelated");
		read("active", b"1\r");
		read("active", b"\r\n2\r\r\n");
		sending("active", b"1\r\r\n2\r\r\n");
		sample(&mut end, true);
		let reader = &end["replay"]["reader"];
		assert_eq!(reader, &end["replay"]["flusher"]);
		assert_eq!(reader["bytes"], 8);
		assert_eq!(reader["firstRepeatedCrAt"], 2);
		assert_eq!(reader["repeatedCr"], 2);

		let mut later = serde_json::json!({"phase": "error"});
		sample(&mut later, true);
		assert!(later.get("replay").is_none());
	}
}
