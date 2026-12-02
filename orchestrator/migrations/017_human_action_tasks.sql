ALTER TABLE tasks ADD COLUMN executor TEXT NOT NULL DEFAULT 'codex' CHECK (executor IN ('codex', 'human'));
ALTER TABLE tasks ADD COLUMN human_checklist TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN human_output TEXT;
