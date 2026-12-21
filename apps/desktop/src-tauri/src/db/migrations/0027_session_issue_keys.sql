-- The issue keys a session's transcript names: in its branch, and in the Linear
-- URLs of its human's prompts (F34).
--
-- The indexer writes them and never asks anyone; the Issues tab has Linear say
-- which are issues, and links those. **A row outlives its answer**, so that a
-- transcript read again does not ask the same question again.
CREATE TABLE session_issue_keys (
	-- No foreign key, as for `session_issues` (0026).
	session_id    TEXT NOT NULL,
	key           TEXT NOT NULL,
	source        TEXT NOT NULL CHECK (source IN ('branch', 'prompt')),
	-- The workspace a URL names, by its part of the URL. '' for a branch, which
	-- does not say; '' and not NULL because it is in the primary key.
	workspace_key TEXT NOT NULL DEFAULT '',
	seen_at       INTEGER NOT NULL,
	-- The workspace that has answered for this key, by id. NULL is not asked yet.
	asked_in      TEXT,
	PRIMARY KEY (session_id, key, source, workspace_key)
);
