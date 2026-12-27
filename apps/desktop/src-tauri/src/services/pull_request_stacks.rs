//! The stacks that pull requests are in, as GitHub gives them (F33, ADR-0115).
//!
//! `gh pr list --json` has no field for it, so it is read through GraphQL: with the
//! pull requests linked to a session, which are asked about there already, and in one
//! question more for the ones on a branch.

use std::cmp::Reverse;
use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::path::Path;

use parking_lot::RwLock;
use serde_json::{json, Value};
use tracing::debug;

use super::forge_issues::{ask_github, Trouble, Withheld};
use super::pull_request_links::Reference;
use crate::models::{PullRequest, PullRequestStack};
use crate::services::forge;

/// What is asked of a pull request for its stack. Read with [`from_api`].
const STACK: &str = "stack { baseRefName entries(first: 20) { nodes { position \
	pullRequest { ...Fields } } } }";

/// How many of a branch's pull requests are asked about, the first ones.
const MOST: usize = 20;

/// The hosts that refused [`STACK`], which an older GitHub Enterprise Server does not
/// know. One unknown name fails the whole query, so they are not asked for it again.
static WITHOUT: RwLock<BTreeSet<String>> = parking_lot::const_rwlock(BTreeSet::new());

/// Ask one host about pull requests, each with its stack. In the data the first is
/// `p0`, the second `p1`, and so on.
pub(super) fn describe(
	bin: &Path,
	host: &str,
	of: &[&Reference],
) -> Result<(Value, Vec<Withheld>), Trouble> {
	if has_stacks(host) {
		match ask_github(bin, host, &query(of, &format!("...Fields {STACK}"))) {
			Err(trouble) if is_refusal(&trouble) => forget_stacks(host),
			answer => return answer,
		}
	}
	ask_github(bin, host, &query(of, "...Fields"))
}

/// The stacks that a branch's pull requests are in. None when they could not be asked
/// about: the pull requests are shown without.
pub(super) fn of_listed(bin: &Path, listed: &[PullRequest]) -> Vec<PullRequestStack> {
	let named: Vec<Reference> =
		listed.iter().take(MOST).filter_map(|pr| Reference::parse(&pr.url)).collect();
	let Some(host) = named.first().map(|reference| reference.host.as_str()) else {
		return vec![];
	};
	if !has_stacks(host) {
		return vec![];
	}
	let of: Vec<&Reference> = named.iter().filter(|reference| reference.host == host).collect();
	match ask_github(bin, host, &query(&of, STACK)) {
		Ok((mut data, _)) => (0..of.len())
			.filter_map(|at| from_api(data.get_mut(format!("p{at}"))?.get_mut("pullRequest")?))
			.collect(),
		Err(trouble) => {
			if is_refusal(&trouble) {
				forget_stacks(host);
			}
			debug!(message = %trouble.message, "no stacks for the branch's pull requests");
			vec![]
		}
	}
}

/// The stack in what the API gives of a pull request, taken out of it. `None` for one
/// that is in no stack, or in one with nothing else to show.
pub(super) fn from_api(pull_request: &mut Value) -> Option<PullRequestStack> {
	let mut stack = pull_request.get_mut("stack")?.take();
	let base_ref = stack.get("baseRefName")?.as_str()?.to_owned();
	let entries = stack.pointer_mut("/entries/nodes")?.as_array_mut()?;
	let mut placed: Vec<(u64, PullRequest)> = entries
		.iter_mut()
		.filter_map(|entry| {
			let position = entry.get("position")?.as_u64()?;
			Some((position, forge::from_api(entry.get_mut("pullRequest")?.take())?))
		})
		.collect();
	// The first one is at the bottom.
	placed.sort_by_key(|(position, _)| Reverse(*position));
	let pull_requests: Vec<PullRequest> = placed.into_iter().map(|(_, pr)| pr).collect();
	(pull_requests.len() > 1).then_some(PullRequestStack { base_ref, pull_requests })
}

fn query(of: &[&Reference], asked: &str) -> String {
	let mut query = "query {".to_owned();
	for (at, reference) in of.iter().enumerate() {
		let (owner, name) = reference.path.split_once('/').unwrap_or((&reference.path, ""));
		let _ = write!(
			query,
			" p{at}: repository(owner: {}, name: {}) {{ pullRequest(number: {}) {{ {asked} }} }}",
			json!(owner),
			json!(name),
			reference.number
		);
	}
	let _ = write!(query, " }} fragment Fields on PullRequest {{ {} }}", forge::API_FIELDS);
	query
}

fn has_stacks(host: &str) -> bool {
	!WITHOUT.read().contains(host)
}

fn forget_stacks(host: &str) {
	WITHOUT.write().insert(host.to_owned());
}

/// GraphQL's words for a name that its schema does not have, whichever part of
/// [`STACK`] it is.
fn is_refusal(trouble: &Trouble) -> bool {
	trouble.message.contains("doesn't exist on type")
}

#[cfg(test)]
mod tests {
	use super::*;

	fn entry(position: u64, number: u64) -> Value {
		json!({ "position": position, "pullRequest": {
			"number": number, "title": "One", "url": format!("https://github.com/o/r/pull/{number}"),
			"state": "OPEN", "headRefName": format!("feat/{number}"),
		} })
	}

	fn stack_of(entries: &Value) -> Value {
		json!({ "stack": { "baseRefName": "main", "entries": { "nodes": entries } } })
	}

	#[test]
	fn a_stack_is_read_from_its_top_down() {
		let mut pr = stack_of(&json!([entry(1, 38), entry(3, 56), entry(2, 48)]));
		let stack = from_api(&mut pr).expect("a stack");
		assert_eq!(stack.base_ref, "main");
		let numbers: Vec<u64> = stack.pull_requests.iter().map(|pr| pr.number).collect();
		assert_eq!(numbers, [56, 48, 38]);
	}

	#[test]
	fn one_pull_request_is_no_stack() {
		assert!(from_api(&mut Value::Null).is_none());
		assert!(from_api(&mut json!({ "stack": null })).is_none());
		assert!(from_api(&mut stack_of(&json!([entry(1, 38)]))).is_none());
		// The others are hidden from this login.
		let hidden = json!([entry(1, 38), { "position": 2, "pullRequest": null }, null]);
		assert!(from_api(&mut stack_of(&hidden)).is_none());
	}
}
