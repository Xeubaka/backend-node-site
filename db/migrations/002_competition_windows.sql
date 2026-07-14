-- Competition submission windows + awarded winner.

ALTER TABLE competitions ADD COLUMN submission_opens_at  TEXT;
ALTER TABLE competitions ADD COLUMN submission_closes_at TEXT;
ALTER TABLE competitions ADD COLUMN winner_submission_id INTEGER
  REFERENCES submissions(id) ON DELETE SET NULL;
