CREATE TABLE IF NOT EXISTS nursery_practice_marks (
  lesson_slug TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  marked_at_utc TEXT NOT NULL,
  mark_token TEXT NOT NULL,
  PRIMARY KEY (lesson_slug, unit_id)
) WITHOUT ROWID;
