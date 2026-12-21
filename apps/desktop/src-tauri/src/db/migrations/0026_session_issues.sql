-- The issues linked to a session, and which tracker a project uses (F34).
--
-- **Two tables, because they are two facts.** `issues` is a copy of what the
-- tracker last said, one row per issue however many sessions it is linked to;
-- it is what the panel draws offline. `session_issues` is factorai's own: that
-- this session is about that issue, and who said so.
CREATE TABLE issues (
	tracker        TEXT NOT NULL,
	workspace_id   TEXT NOT NULL,
	-- The tracker's own id. The key a human reads (`BIL-142`) changes when an
	-- issue moves to another team.
	issue_id       TEXT NOT NULL,
	key            TEXT NOT NULL,
	title          TEXT NOT NULL,
	url            TEXT NOT NULL,
	state_name     TEXT NOT NULL,
	state_kind     TEXT NOT NULL,
	priority       TEXT,
	assignee       TEXT,
	assigned_to_me INTEGER NOT NULL DEFAULT 0,
	excerpt        TEXT NOT NULL DEFAULT '',
	-- When the tracker last described this issue.
	fetched_at     INTEGER NOT NULL,
	-- The tracker answered and no longer has it: deleted, or out of reach of
	-- this key. The fields above are then the last it said.
	missing        INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (tracker, workspace_id, issue_id)
);

CREATE TABLE session_issues (
	-- No foreign key to `sessions`, for `session_worktrees`' reason (0007): a
	-- link can be made before the indexer has seen a transcript.
	session_id   TEXT NOT NULL,
	tracker      TEXT NOT NULL,
	workspace_id TEXT NOT NULL,
	issue_id     TEXT NOT NULL,
	source       TEXT NOT NULL CHECK (source IN ('hand', 'branch', 'prompt', 'agent')),
	linked_at    INTEGER NOT NULL,
	-- Unlinked by hand. The row stays so that nothing but a hand links it again.
	dismissed_at INTEGER,
	PRIMARY KEY (session_id, tracker, workspace_id, issue_id),
	FOREIGN KEY (tracker, workspace_id, issue_id)
		REFERENCES issues(tracker, workspace_id, issue_id) ON DELETE CASCADE
);

-- A project's own choice. **No row means the app's default** (the
-- `issues.default_tracker` setting), as no `project_profiles` row does; `none`
-- is a choice like any other and removes the tab.
CREATE TABLE project_trackers (
	project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
	tracker    TEXT NOT NULL
);
