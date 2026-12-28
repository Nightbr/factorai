//! The exact JSON the sidebar's types cross the IPC boundary as.
//!
//! **This file exists because nothing else could catch what it catches.** The TS
//! types are hand-mirrored against these structs, and drift is meant to be caught
//! in review rather than at runtime — but the two mechanisms that look like they
//! would catch it do not:
//!
//! - `tsc` cannot see across the boundary. It checks the renderer against
//!   `@factorai/types`, and `@factorai/types` against nothing.
//! - The Playwright suite goes through `mockInvoke`, which *fabricates* camelCase
//!   objects in TypeScript. It never asks serde what it would actually emit, so a
//!   renaming bug passes 196 green browser tests.
//!
//! What was found this way on 2026-08-27, after the feature shipped green through
//! both: `SidebarRow` emitted `row_id` while the TS declared `rowId`, and
//! `SidebarOrder` used serde's *externally tagged* form and so could not
//! deserialize anything the renderer sent. Every write command was addressing
//! `undefined` or being rejected before it ran, in a build whose whole test suite
//! passed.
//!
//! So: assert the literal strings. Any type crossing the boundary as a **tagged
//! enum** belongs here, because that is the shape where serde's attributes do
//! something other than what they look like — `rename_all` on an enum renames the
//! *variants* and leaves the fields alone, which needs `rename_all_fields` as
//! well. Plain structs are far less treacherous, but a couple are checked below
//! anyway so the file reads as a complete statement of the contract.

use factorai_lib::commands::sidebar::SidebarOrder;
use factorai_lib::models::{
	Forge, IssueAnswer, IssueScope, LinearState, LinkedIssue, LinkedPullRequest, Project,
	PullRequestLinkState, PullRequestSession, PullRequestSource, SessionsChanged, SidebarChild,
	SidebarRow, TrackerChoice, TrackerState,
};

fn project() -> Project {
	Project {
		id: "p1".into(),
		real_path: "/code/a".into(),
		display_name: "a".into(),
		last_session_at: Some(900),
		session_count: 2,
		missing: false,
		profile_id: Some("prof-work".into()),
		profile_name: Some("Work".into()),
		tracker: Some(TrackerChoice::Linear),
	}
}

/// `SidebarRow` as `@factorai/types` declares it: `kind`, `rowId`, and camelCase
/// throughout the nested payload.
#[test]
fn a_project_row_matches_the_typescript_type() {
	let json =
		serde_json::to_value(SidebarRow::Project { row_id: "r1".into(), project: project() })
			.expect("serialize");

	assert_eq!(json["kind"], "project");
	assert_eq!(json["rowId"], "r1", "not `row_id` — see this file's header");
	assert!(json.get("row_id").is_none(), "the snake_case name must not appear: {json}");
	assert_eq!(json["project"]["realPath"], "/code/a");
	assert_eq!(json["project"]["lastSessionAt"], 900);
	assert_eq!(json["project"]["sessionCount"], 2);
	// Dropped by migration 0011 and 0012 respectively. A field that reappears here
	// is a model that has drifted back.
	assert!(json["project"].get("pinned").is_none());
	assert!(json["project"].get("sortOrder").is_none());
	assert!(json["project"].get("sort_order").is_none());
	// The project's Claude profile (F25 slice 3). Camel on the wire like
	// everything else, and the pair travels together: a name with no id is a
	// label nothing can be changed through.
	assert_eq!(json["project"]["profileId"], "prof-work");
	assert_eq!(json["project"]["profileName"], "Work");
	assert!(json["project"].get("profile_id").is_none());
	assert_eq!(json["project"]["tracker"], "linear");
	// Each host now watches its own filesystem (ADR-0098).
	assert!(json["project"].get("windowsFilesystem").is_none());
}

#[test]
fn a_group_row_matches_the_typescript_type() {
	let json = serde_json::to_value(SidebarRow::Group {
		row_id: "r1".into(),
		name: "Pro".into(),
		children: vec![SidebarChild { row_id: "r2".into(), project: project() }],
	})
	.expect("serialize");

	assert_eq!(json["kind"], "group");
	assert_eq!(json["rowId"], "r1");
	assert_eq!(json["name"], "Pro");
	// The asymmetry that made the original bug hard to see: `SidebarChild` is a
	// struct, where `rename_all` *does* apply to fields, so the children were
	// right while the rows holding them were wrong.
	assert_eq!(json["children"][0]["rowId"], "r2");
	assert_eq!(json["children"][0]["project"]["displayName"], "a");
}

#[test]
fn an_empty_group_serialises_its_children_as_an_empty_array() {
	// Not `null` and not absent: the renderer maps over it unconditionally, and an
	// empty group is a container the user made on purpose (F1).
	let json = serde_json::to_value(SidebarRow::Group {
		row_id: "r1".into(),
		name: "Perso".into(),
		children: vec![],
	})
	.expect("serialize");

	assert_eq!(json["children"], serde_json::json!([]));
}

/// The direction that failed hardest: `SidebarOrder` could not parse what the
/// renderer sends at all, so `reorder_sidebar` never ran.
#[test]
fn a_project_order_parses_what_the_renderer_sends() {
	let parsed: SidebarOrder =
		serde_json::from_str(r#"{"kind":"project","rowId":"r1"}"#).expect("parse");

	match parsed {
		SidebarOrder::Project { row_id } => assert_eq!(row_id, "r1"),
		SidebarOrder::Group { .. } => panic!("parsed a project as a group"),
	}
}

#[test]
fn a_group_order_parses_what_the_renderer_sends() {
	let parsed: SidebarOrder =
		serde_json::from_str(r#"{"kind":"group","rowId":"r1","children":["r2","r3"]}"#)
			.expect("parse");

	match parsed {
		SidebarOrder::Group { row_id, children } => {
			assert_eq!(row_id, "r1");
			assert_eq!(children, vec!["r2".to_string(), "r3".to_string()]);
		}
		SidebarOrder::Project { .. } => panic!("parsed a group as a project"),
	}
}

/// Serde's **externally tagged** form is what this type had by default, and it is
/// what the renderer never sends. Asserting it is rejected pins the tag: drop
/// `tag = "kind"` and this test fails rather than the app silently doing nothing.
#[test]
fn the_externally_tagged_form_is_not_what_we_accept() {
	let result = serde_json::from_str::<SidebarOrder>(r#"{"Project":{"rowId":"r1"}}"#);

	assert!(result.is_err(), "the internally tagged form is the contract");
}

/// A whole tree, as `list_sidebar` returns it — one assertion that reads like the
/// TS type it mirrors.
#[test]
fn the_tree_round_trips_as_the_renderer_expects() {
	let rows = vec![
		SidebarRow::Group {
			row_id: "g1".into(),
			name: "Pro".into(),
			children: vec![SidebarChild { row_id: "r1".into(), project: project() }],
		},
		SidebarRow::Project { row_id: "r2".into(), project: project() },
	];

	let json = serde_json::to_string(&rows).expect("serialize");

	assert!(json.contains(r#""kind":"group""#), "{json}");
	assert!(json.contains(r#""kind":"project""#), "{json}");
	assert!(json.contains(r#""rowId":"g1""#), "{json}");
	assert!(!json.contains("row_id"), "{json}");
}

/// Settings › Integrations reads this one (F34). Unit variants, so the only
/// trap is their spelling.
#[test]
fn the_linear_status_matches_the_typescript_type() {
	use factorai_lib::models::{LinearStatus, SecretHome};
	let json = serde_json::to_value(LinearStatus {
		state: LinearState::KeyUnavailable,
		workspace_name: Some("Acme".into()),
		workspace_key: Some("acme".into()),
		user_name: Some("Ada".into()),
		storage: Some(SecretHome::File),
		message: None,
	})
	.expect("serialize");
	assert_eq!(
		json,
		serde_json::json!({
			"state": "keyUnavailable",
			"workspaceName": "Acme",
			"workspaceKey": "acme",
			"userName": "Ada",
			"storage": "file",
			"message": null,
		})
	);
}

/// `{ kind, id }`, the way the renderer builds it.
#[test]
fn an_issue_scope_parses_what_the_renderer_sends() {
	let parse = |json: &str| serde_json::from_str::<IssueScope>(json).expect("parse");
	assert_eq!(parse(r#"{"kind":"session","id":"s1"}"#), IssueScope::Session("s1".into()));
	assert_eq!(parse(r#"{"kind":"project","id":"p1"}"#), IssueScope::Project("p1".into()));
}

/// The Issues tab's rows (F34), field by field.
#[test]
fn a_linked_issue_matches_the_typescript_type() {
	let json = serde_json::json!({
		"issue": {
			"tracker": "github", "workspaceId": "w", "id": "i", "key": "BIL-1", "title": "T", "url": "u",
			"stateName": "Todo", "stateKind": "unstarted", "priority": null,
			"labels": ["bug"], "assignee": "ada",
			"assignedToMe": true, "excerpt": "", "fetchedAt": 1, "missing": false,
		},
		"links": [{ "sessionId": "s", "sessionTitle": "", "source": "branch", "linkedAt": 2 }],
	});
	let linked: LinkedIssue = serde_json::from_value(json.clone()).expect("parse");
	assert_eq!(serde_json::to_value(linked).expect("serialize"), json);
	let answer = IssueAnswer { state: TrackerState::KeyRejected, message: None, issues: vec![] };
	assert_eq!(
		serde_json::to_value(answer).expect("serialize"),
		serde_json::json!({ "state": "keyRejected", "message": null, "issues": [] })
	);
}

#[test]
fn a_linked_pull_request_matches_the_typescript_type() {
	let link = LinkedPullRequest {
		url: "https://gitlab.com/octo/billing/-/merge_requests/42".into(),
		forge: Forge::GitLab,
		repository: "octo/billing".into(),
		number: 42,
		source: PullRequestSource::Transcript,
		linked_at: 900,
		state: PullRequestLinkState::CliMissing,
		message: Some("glab is not installed.".into()),
		pull_request: None,
		stack: None,
	};
	assert_eq!(
		serde_json::to_value(link).expect("serialize"),
		serde_json::json!({
			"url": "https://gitlab.com/octo/billing/-/merge_requests/42",
			"forge": "gitLab",
			"repository": "octo/billing",
			"number": 42,
			"source": "transcript",
			"linkedAt": 900,
			"state": "cliMissing",
			"message": "glab is not installed.",
			"pullRequest": null,
			"stack": null,
		})
	);
	let session = PullRequestSession {
		session_id: "s1".into(),
		session_title: "Bill once".into(),
		project_id: "p1".into(),
	};
	assert_eq!(
		serde_json::to_value(session).expect("serialize"),
		serde_json::json!({ "sessionId": "s1", "sessionTitle": "Bill once", "projectId": "p1" })
	);
	let changed = SessionsChanged {
		project_id: "p1".into(),
		session_ids: vec!["s1".into()],
		issues: false,
		pull_requests: true,
	};
	assert_eq!(
		serde_json::to_value(changed).expect("serialize"),
		serde_json::json!({
			"projectId": "p1", "sessionIds": ["s1"], "issues": false, "pullRequests": true,
		})
	);
}

#[test]
fn a_skill_matches_the_typescript_type() {
	use factorai_lib::services::skills::{Skill, SkillSource};
	let skill = Skill {
		name: "deploy".into(),
		description: "Ship it.".into(),
		argument_hint: Some("[env]".into()),
		aliases: vec!["ship".into()],
		source: SkillSource::Project,
	};
	assert_eq!(
		serde_json::to_value(skill).unwrap(),
		serde_json::json!({
			"name": "deploy",
			"description": "Ship it.",
			"argumentHint": "[env]",
			"aliases": ["ship"],
			"source": "project",
		})
	);
	let sources = [
		SkillSource::User,
		SkillSource::Plugin,
		SkillSource::Synced,
		SkillSource::Bundled,
		SkillSource::Other,
	];
	assert_eq!(
		serde_json::to_value(sources).unwrap(),
		serde_json::json!(["user", "plugin", "synced", "bundled", "other"])
	);
}

/// `ChatQueue`, with its two enums, as `chat:queue` carries it (ADR-0116).
#[test]
fn a_chat_queue_matches_the_typescript_type() {
	use factorai_lib::services::chat::ChatMention;
	use factorai_lib::services::chat_queue::{CardState, ChatQueue, QueuePause, QueuedCard};
	let mention =
		ChatMention { path: "/tmp/a.png".into(), line_start: None, line_end: None, external: true };
	let queue = ChatQueue {
		session_id: "s".into(),
		terminal_id: Some("pty".into()),
		paused: Some(QueuePause::Interrupted),
		cards: vec![QueuedCard {
			id: "c".into(),
			text: "Look".into(),
			mentions: vec![mention],
			state: CardState::Sending,
			error: None,
		}],
	};
	assert_eq!(
		serde_json::to_value(queue).unwrap(),
		serde_json::json!({
			"sessionId": "s",
			"terminalId": "pty",
			"paused": "interrupted",
			"cards": [{
				"id": "c",
				"text": "Look",
				"mentions": [{ "path": "/tmp/a.png", "external": true }],
				"state": "sending",
				"error": null,
			}],
		})
	);
	assert_eq!(serde_json::to_value(QueuePause::Failed).unwrap(), "failed");
	assert_eq!(serde_json::to_value(CardState::Waiting).unwrap(), "waiting");
	assert_eq!(serde_json::to_value(CardState::Failed).unwrap(), "failed");
}
