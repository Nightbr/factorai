//! How much of its plan a profile has used, asked of the agent's own CLI (F36,
//! ADR-0112).
//!
//! factorai holds no credential (ADR-0036), so it cannot ask the vendor. Each
//! CLI knows its own account and answers without a prompt: Claude Code to
//! `get_usage`, Codex to `account/rateLimits/read`.
//!
//! **A limit that cannot be read is an error, never 0%.** Neither protocol is
//! ours, and a changed answer must not look like a fresh plan. The account's id,
//! name and email come with both answers and stop here.
use std::path::Path;
use std::process::Command;

use serde::Serialize;
use serde_json::{json, Value};
use tracing::warn;

use crate::agents::{AgentDescriptor, Usage};
use crate::error::{AppError, AppResult};
use crate::services::cli_question::{self, Silence, TIMEOUT};

/// Mirrors `AgentUsage` in `packages/types`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum AgentUsage {
	/// Never empty.
	Limits { limits: Vec<UsageLimit> },
	/// Nobody is signed in under this profile.
	SignedOut,
	/// Signed in with something that has no plan limits, such as an API key.
	NoLimits,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageLimit {
	/// How long the limit counts for: 300 is five hours, 10080 a week. `None`
	/// when the CLI does not say.
	pub window_minutes: Option<u32>,
	/// The one model or feature the limit is for. `None` when it is for all.
	pub scope: Option<String>,
	pub percent: u32,
	/// Epoch milliseconds.
	pub resets_at: Option<i64>,
}

/// Ask `cmd`, the agent's own binary under the profile's environment, for the
/// profile's usage. `cwd` is an empty folder: neither CLI must load a project's
/// settings to answer this.
pub fn read(agent: &AgentDescriptor, mut cmd: Command, cwd: &Path) -> AppResult<AgentUsage> {
	let failed = |why: &str| {
		warn!(agent = agent.id, why, "could not read usage");
		AppError::Process(format!("{} {why}.", agent.display_name))
	};
	let answer = match agent.usage.ok_or_else(|| failed("does not report usage"))? {
		Usage::Claude => {
			cmd.args(cli_question::CLAUDE_ARGS).current_dir(cwd);
			let requests = [
				cli_question::claude_request(ACCOUNT, json!({ "subtype": "initialize" })),
				cli_question::claude_request(
					LIMITS,
					// `behaviors` reads every transcript of the profile.
					json!({ "subtype": "get_usage", "skip_behaviors": true }),
				),
			];
			let mut reader = Claude::default();
			cli_question::ask(cmd, &requests, |m| reader.read(m), TIMEOUT, &|| false)
		}
		Usage::Codex => {
			cmd.args(cli_question::CODEX_ARGS).current_dir(cwd);
			let [initialize, initialized] = cli_question::codex_greeting("initialize");
			let requests = [
				initialize,
				initialized,
				json!({ "id": ACCOUNT, "method": "account/read", "params": {} }),
				json!({ "id": LIMITS, "method": "account/rateLimits/read" }),
			];
			let mut reader = Codex::default();
			cli_question::ask(cmd, &requests, |m| reader.read(m), TIMEOUT, &|| false)
		}
	};
	answer.unwrap_or_else(|silence| Err(unanswered(silence))).map_err(failed)
}

/// The two requests that get an answer, by id.
const ACCOUNT: &str = "account";
const LIMITS: &str = "limits";

const REFUSED: &str = "could not say how much is used";
const UNREADABLE: &str = "answered in a form this version of factorai cannot read";

type Answer = Result<AgentUsage, &'static str>;

fn unanswered(silence: Silence) -> &'static str {
	match silence {
		Silence::DidNotStart => "did not start",
		Silence::Left | Silence::Gone => "stopped before it answered",
		Silence::TimedOut => "did not answer in time",
	}
}

/// What reading a CLI's list of limits gave: `rows` said there were some.
fn limits_of(rows: usize, limits: Vec<UsageLimit>) -> Answer {
	match (rows, limits.is_empty()) {
		(_, false) => Ok(AgentUsage::Limits { limits }),
		(0, true) => Ok(AgentUsage::NoLimits),
		(_, true) => Err(UNREADABLE),
	}
}

fn percent(value: &Value) -> Option<u32> {
	value.as_f64().filter(|p| *p >= 0.0).map(|p| p.round() as u32)
}

#[derive(Default)]
struct Claude {
	account: Value,
}

impl Claude {
	fn read(&mut self, message: &Value) -> Option<Answer> {
		let response = message.get("response")?;
		let ok = response["subtype"] == "success";
		match response["request_id"].as_str()? {
			ACCOUNT if ok => {
				self.account = response["response"]["account"].clone();
				None
			}
			LIMITS if ok => Some(self.limits(&response["response"])),
			ACCOUNT | LIMITS => Some(Err(REFUSED)),
			_ => None,
		}
	}

	fn limits(&self, usage: &Value) -> Answer {
		if usage["rate_limits_available"] == true {
			// Signed in, and the limits did not reach the CLI: offline, say.
			let limits = &usage["rate_limits"];
			if limits.is_null() {
				return Err(REFUSED);
			}
			let rows = limits["limits"].as_array().ok_or(UNREADABLE)?;
			return limits_of(rows.len(), rows.iter().filter_map(claude_limit).collect());
		}
		if usage["rate_limits_available"] != false {
			return Err(UNREADABLE);
		}
		let has = |key: &str| self.account[key].as_str().is_some_and(|v| v != "none");
		if has("apiKeySource") || self.account["apiProvider"] != "firstParty" {
			return Ok(AgentUsage::NoLimits);
		}
		if has("tokenSource") || has("subscriptionType") {
			return Err(REFUSED);
		}
		Ok(AgentUsage::SignedOut)
	}
}

fn claude_limit(row: &Value) -> Option<UsageLimit> {
	let window_minutes = match row["group"].as_str() {
		Some("session") => Some(5 * 60),
		Some("weekly") => Some(7 * 24 * 60),
		_ => None,
	};
	let resets_at = row["resets_at"].as_str().and_then(|at| {
		chrono::DateTime::parse_from_rfc3339(at).ok().map(|at| at.timestamp_millis())
	});
	Some(UsageLimit {
		window_minutes,
		scope: row["scope"]["model"]["display_name"].as_str().map(str::to_owned),
		percent: percent(&row["percent"])?,
		resets_at,
	})
}

#[derive(Default)]
struct Codex {
	on_a_plan: bool,
	/// The limits, when they came before the account.
	limits: Option<Answer>,
}

impl Codex {
	fn read(&mut self, message: &Value) -> Option<Answer> {
		let result = message.get("result");
		match message["id"].as_str()? {
			ACCOUNT => {
				let Some(result) = result else { return Some(Err(REFUSED)) };
				match result["account"]["type"].as_str() {
					Some("chatgpt") => self.on_a_plan = true,
					Some(_) => return Some(Ok(AgentUsage::NoLimits)),
					None if result["requiresOpenaiAuth"] == true => {
						return Some(Ok(AgentUsage::SignedOut))
					}
					None if result["requiresOpenaiAuth"] == false => {
						return Some(Ok(AgentUsage::NoLimits))
					}
					None => return Some(Err(UNREADABLE)),
				}
			}
			LIMITS => self.limits = Some(result.map_or(Err(REFUSED), codex_limits)),
			_ => return None,
		}
		if self.on_a_plan {
			self.limits.take()
		} else {
			None
		}
	}
}

fn codex_limits(result: &Value) -> Answer {
	let main = &result["rateLimits"];
	if !main.is_object() {
		return Err(UNREADABLE);
	}
	// Every bucket the account has, the main one first. An older CLI lists only
	// that one.
	let mut buckets: Vec<&Value> = vec![main];
	if let Some(by_id) = result["rateLimitsByLimitId"].as_object() {
		buckets.extend(by_id.values().filter(|b| b["limitId"] != main["limitId"]));
	}
	let windows: Vec<(&Value, &Value)> = buckets
		.into_iter()
		.flat_map(|b| [(b, &b["primary"]), (b, &b["secondary"])])
		.filter(|(_, window)| !window.is_null())
		.collect();
	let limits = windows.iter().filter_map(|(bucket, window)| {
		Some(UsageLimit {
			window_minutes: window["windowDurationMins"].as_u64().and_then(|m| m.try_into().ok()),
			scope: bucket["limitName"].as_str().map(str::to_owned),
			percent: percent(&window["usedPercent"])?,
			resets_at: window["resetsAt"].as_i64().map(|s| s.saturating_mul(1000)),
		})
	});
	limits_of(windows.len(), limits.collect())
}

#[cfg(test)]
mod tests {
	use super::*;

	fn limit(minutes: u32, scope: Option<&str>, percent: u32, resets_at: i64) -> UsageLimit {
		UsageLimit {
			window_minutes: Some(minutes),
			scope: scope.map(str::to_owned),
			percent,
			resets_at: Some(resets_at),
		}
	}

	/// As Claude Code 2.1.358 answers, less what is not read.
	fn claude(account: Value, usage: Value) -> Answer {
		let mut reader = Claude::default();
		let said = |id: &str, response: Value| {
			json!({ "type": "control_response",
				"response": { "subtype": "success", "request_id": id, "response": response } })
		};
		assert_eq!(reader.read(&json!({ "type": "system", "subtype": "init" })), None);
		assert_eq!(reader.read(&said(ACCOUNT, json!({ "account": account }))), None);
		reader.read(&said(LIMITS, usage)).expect("an answer")
	}

	fn claude_plan(limits: Value) -> Answer {
		claude(
			json!({ "email": "a@example.com", "organization": "Acme",
				"subscriptionType": "Claude Team", "apiProvider": "firstParty" }),
			json!({ "subscription_type": "team", "rate_limits_available": true,
				"rate_limits": { "limits": limits } }),
		)
	}

	fn claude_without_limits(account: Value) -> Answer {
		claude(account, json!({ "rate_limits_available": false, "rate_limits": null }))
	}

	#[test]
	fn claude_lists_the_session_the_week_and_the_models_own_week() {
		let answer = claude_plan(json!([
			{ "kind": "session", "group": "session", "percent": 12, "scope": null,
				"resets_at": "2026-12-27T18:40:00+00:00" },
			{ "kind": "weekly_all", "group": "weekly", "percent": 41, "scope": null,
				"resets_at": "2027-01-01T19:00:00+00:00" },
			{ "kind": "weekly_scoped", "group": "weekly", "percent": 63.4, "resets_at": null,
				"scope": { "model": { "id": null, "display_name": "Fable" }, "surface": null } },
		]));
		let mut fable = limit(10080, Some("Fable"), 63, 0);
		fable.resets_at = None;
		assert_eq!(
			answer,
			Ok(AgentUsage::Limits {
				limits: vec![
					limit(300, None, 12, 1_798_396_800_000),
					limit(10080, None, 41, 1_798_830_000_000),
					fable,
				]
			})
		);
	}

	#[test]
	fn claude_tells_signed_out_from_an_api_key_and_from_a_failure() {
		let signed_out = json!({ "tokenSource": "none", "apiProvider": "firstParty" });
		assert_eq!(claude_without_limits(signed_out), Ok(AgentUsage::SignedOut));
		let key = json!({ "tokenSource": "none", "apiKeySource": "ANTHROPIC_API_KEY",
			"apiProvider": "firstParty" });
		assert_eq!(claude_without_limits(key), Ok(AgentUsage::NoLimits));
		let bedrock = json!({ "tokenSource": "none", "apiProvider": "bedrock" });
		assert_eq!(claude_without_limits(bedrock), Ok(AgentUsage::NoLimits));
		let subscribed = json!({ "subscriptionType": "Claude Team", "apiProvider": "firstParty" });
		assert_eq!(claude_without_limits(subscribed.clone()), Err(REFUSED));
		let offline = json!({ "rate_limits_available": true, "rate_limits": null });
		assert_eq!(claude(subscribed, offline), Err(REFUSED));
	}

	#[test]
	fn a_changed_answer_is_never_zero_percent() {
		assert_eq!(claude_plan(Value::Null), Err(UNREADABLE));
		assert_eq!(claude_plan(json!([{ "kind": "session", "used": 3 }])), Err(UNREADABLE));
		assert_eq!(claude(json!({}), json!({ "usage": [] })), Err(UNREADABLE));
		assert_eq!(codex(on_a_plan(), json!({ "limits": [] })), Err(UNREADABLE));
		let renamed = json!({ "rateLimits": { "primary": { "used": 3 } } });
		assert_eq!(codex(on_a_plan(), renamed), Err(UNREADABLE));
		assert_eq!(codex(json!({}), json!({})), Err(UNREADABLE));
	}

	#[test]
	fn a_cli_that_does_not_know_the_request_refuses() {
		let mut reader = Claude::default();
		let refused = json!({ "type": "control_response", "response": {
			"subtype": "error", "request_id": LIMITS, "error": "Unsupported control request" } });
		assert_eq!(reader.read(&refused), Some(Err(REFUSED)));
	}

	fn on_a_plan() -> Value {
		json!({ "account": { "type": "chatgpt", "email": "a@example.com", "planType": "pro" },
			"requiresOpenaiAuth": true })
	}

	/// As Codex 0.180.0 answers, less what is not read.
	fn codex(account: Value, limits: Value) -> Answer {
		let mut reader = Codex::default();
		assert_eq!(reader.read(&json!({ "id": "initialize", "result": {} })), None);
		assert_eq!(reader.read(&json!({ "method": "account/updated", "params": {} })), None);
		if let Some(answer) = reader.read(&json!({ "id": ACCOUNT, "result": account })) {
			return answer;
		}
		reader.read(&json!({ "id": LIMITS, "result": limits })).expect("an answer")
	}

	#[test]
	fn codex_lists_each_window_of_each_bucket_once() {
		let main = json!({ "limitId": "codex", "limitName": null,
			"primary": { "usedPercent": 7, "windowDurationMins": 300, "resetsAt": 1_798_396_800 },
			"secondary": { "usedPercent": 22, "windowDurationMins": 10080, "resetsAt": 1_798_830_000 } });
		let spark = json!({ "limitId": "a_model", "limitName": "Spark",
			"primary": { "usedPercent": 91, "windowDurationMins": 300, "resetsAt": 1_798_396_800 },
			"secondary": null });
		let both = json!({ "a_model": spark, "codex": main });
		let expected = vec![
			limit(300, None, 7, 1_798_396_800_000),
			limit(10080, None, 22, 1_798_830_000_000),
			limit(300, Some("Spark"), 91, 1_798_396_800_000),
		];
		let answer = json!({ "accountId": "x", "rateLimits": main, "rateLimitsByLimitId": both });
		assert_eq!(codex(on_a_plan(), answer), Ok(AgentUsage::Limits { limits: expected }));
		// Billed by use: a plan, and no window to fill.
		let none = json!({ "rateLimits": { "primary": null, "secondary": null } });
		assert_eq!(codex(on_a_plan(), none), Ok(AgentUsage::NoLimits));
	}

	#[test]
	fn codex_tells_signed_out_from_an_api_key() {
		let nobody = json!({ "account": null, "requiresOpenaiAuth": true });
		assert_eq!(codex(nobody, Value::Null), Ok(AgentUsage::SignedOut));
		let local = json!({ "account": null, "requiresOpenaiAuth": false });
		assert_eq!(codex(local, Value::Null), Ok(AgentUsage::NoLimits));
		let key = json!({ "account": { "type": "apiKey" }, "requiresOpenaiAuth": true });
		assert_eq!(codex(key, Value::Null), Ok(AgentUsage::NoLimits));
	}

	#[test]
	fn codex_answers_in_any_order() {
		let mut reader = Codex::default();
		let refused = json!({ "id": LIMITS, "error": { "code": -32600, "message": "no" } });
		assert_eq!(reader.read(&refused), None);
		let account = json!({ "id": ACCOUNT, "result": on_a_plan() });
		assert_eq!(reader.read(&account), Some(Err(REFUSED)));
	}

	#[test]
	fn the_wire_form_says_which_state_it_is() {
		let limits = AgentUsage::Limits { limits: vec![limit(300, None, 7, 1000)] };
		assert_eq!(
			serde_json::to_value([limits, AgentUsage::SignedOut, AgentUsage::NoLimits]).unwrap(),
			json!([
				{ "state": "limits", "limits": [
					{ "windowMinutes": 300, "scope": null, "percent": 7, "resetsAt": 1000 }
				] },
				{ "state": "signedOut" },
				{ "state": "noLimits" },
			])
		);
	}
}
