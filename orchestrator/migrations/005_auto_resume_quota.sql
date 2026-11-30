-- Persist scheduled auto-resume timestamp when paused due to Claude/Codex quota or rate limit
ALTER TABLE projects ADD COLUMN auto_resume_at TEXT;
ALTER TABLE projects ADD COLUMN pause_reason TEXT;
