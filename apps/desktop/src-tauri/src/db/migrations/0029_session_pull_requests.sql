-- The pull requests linked to a session (F33, ADR-0101).
--
-- **Only the link.** What the pull request says is read from its forge each
-- time, as the branch's are, so there is no copy here to go stale.
CREATE TABLE session_pull_requests (
	-- No foreign key to `sessions`, as for `session_issues` (0026): a link can
	-- be made before the indexer has seen a transcript.
	session_id   TEXT NOT NULL,
	-- As `Reference::url` spells it, which is what makes two ways to write the
	-- same one a single row. A forge's paths ignore case.
	url          TEXT NOT NULL COLLATE NOCASE,
	source       TEXT NOT NULL CHECK (source IN ('hand', 'transcript', 'agent')),
	linked_at    INTEGER NOT NULL,
	-- Unlinked by hand. The row stays so that nothing but a hand links it again.
	dismissed_at INTEGER,
	PRIMARY KEY (session_id, url)
);
-- A card asks which sessions a pull request is linked to.
CREATE INDEX idx_session_pull_requests_url ON session_pull_requests(url);
