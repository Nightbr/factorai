-- The issue tracker workspaces factorai is connected to (F34, ADR-0092).
--
-- **The credential is not here.** `secret_home` says where it went, so this row
-- answers "who am I connected as" without opening the keychain.
--
-- One workspace per tracker today, which the code enforces. The key carries the
-- workspace so that a second one is not a table rebuild.
CREATE TABLE tracker_connections (
	tracker        TEXT NOT NULL,
	workspace_id   TEXT NOT NULL,
	workspace_name TEXT NOT NULL,
	-- The workspace's part of its URLs: `linear.app/<workspace_key>/issue/...`.
	workspace_key  TEXT NOT NULL,
	user_name      TEXT NOT NULL,
	secret_home    TEXT NOT NULL CHECK (secret_home IN ('keychain', 'file')),
	connected_at   INTEGER NOT NULL,
	PRIMARY KEY (tracker, workspace_id)
);
