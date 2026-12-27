-- How much of a plan was used, as factorai saw it (F36, ADR-0115).
--
-- One row for a percentage and the time it stood for, not one for each answer:
-- a limit nobody is using gives the same number every five minutes.
CREATE TABLE usage_samples (
	id             INTEGER PRIMARY KEY,
	profile_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
	window_minutes INTEGER NOT NULL,
	-- The one model or feature the limit is for. NULL when it is for all.
	scope          TEXT,
	percent        INTEGER NOT NULL,
	-- When the limit starts over, in epoch ms, as the last answer had it. It
	-- moves by seconds between answers, so it does not name a period.
	resets_at      INTEGER NOT NULL,
	first_at       INTEGER NOT NULL,
	last_at        INTEGER NOT NULL
);
CREATE INDEX idx_usage_samples_limit
	ON usage_samples(profile_id, window_minutes, scope, last_at);
