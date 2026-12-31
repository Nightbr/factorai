-- Transcripts linked sessions to `https://github.com/owner/repo/pull/123`, the
-- example in the help of `gh stack link` (F33). They no longer do, and reading
-- one again does not take a link away.
DELETE FROM session_pull_requests
WHERE source = 'transcript' AND url LIKE '%://%/owner/repo/pull/%';
