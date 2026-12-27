-- Messages waiting for the agent's next ready prompt (F3, ADR-0116).
CREATE TABLE chat_queue_cards (
	id         TEXT PRIMARY KEY,
	-- No foreign key to `sessions`, as for `session_issues` (0026): a message
	-- can wait before the indexer has seen a transcript.
	session_id TEXT NOT NULL,
	position   INTEGER NOT NULL,
	text       TEXT NOT NULL,
	-- The references and images, as the JSON of `QueuedMention`.
	mentions   TEXT NOT NULL,
	state      TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'failed')),
	error      TEXT
);
CREATE INDEX idx_chat_queue_cards_session ON chat_queue_cards(session_id, position);

-- One row for each session that has cards.
CREATE TABLE chat_queues (
	session_id  TEXT PRIMARY KEY,
	-- The PTY the cards go to. Ids are never used twice, so after a restart no
	-- live terminal matches and the queue is held.
	terminal_id TEXT NOT NULL,
	paused      TEXT CHECK (paused IN ('interrupted', 'failed'))
);
