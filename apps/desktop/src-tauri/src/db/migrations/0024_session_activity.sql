-- F10, ADR-0083. A one-time cutoff also covers history imported much later.
INSERT INTO _meta(key, value)
VALUES ('unread_since', CAST(unixepoch('subsec') * 1000 AS INTEGER));

CREATE TABLE session_activity (
	session_id    TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
	activity_at   INTEGER NOT NULL,
	activity_turn INTEGER NOT NULL,
	-- A full parse replaces the search rows. Keep the read position through
	-- that delete and reconnect the reply in the same transaction.
	message_id    INTEGER REFERENCES messages(id) ON DELETE SET NULL,
	viewed_at     INTEGER,
	viewed_turn   INTEGER
);
CREATE INDEX idx_activity_message ON session_activity(message_id);
CREATE INDEX idx_unread ON session_activity(session_id)
	WHERE message_id IS NOT NULL AND
	(viewed_at IS NULL OR (viewed_at, viewed_turn) < (activity_at, activity_turn));
