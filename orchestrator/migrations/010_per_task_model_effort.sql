-- Per-task model and thinking/effort overrides recommended by Claude during planning
ALTER TABLE tasks ADD COLUMN codex_model TEXT;
ALTER TABLE tasks ADD COLUMN codex_effort TEXT;
ALTER TABLE tasks ADD COLUMN review_model TEXT;
ALTER TABLE tasks ADD COLUMN review_effort TEXT;
