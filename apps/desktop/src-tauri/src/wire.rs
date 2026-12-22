//! One LF-delimited JSON frame per command, reply or event (ADR-0098).
//! Both binaries ship together. Fail a version mismatch before running commands.
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL: u32 = 1;
// A 32 MiB PDF needs ~43 MiB of base64, plus the envelope.
pub const MAX_FRAME: u64 = 96 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
pub struct Request {
	pub id: u64,
	pub command: String,
	#[serde(default)]
	pub args: Value,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Frame {
	Hello { protocol: u32, version: String },
	Reply { id: u64, result: Result<Value, Value> },
	Event { name: String, payload: Value },
}
