-- Per-agent quota cooldown timestamps so one agent hitting its limit does not block the other agent
ALTER TABLE projects ADD COLUMN claude_cooldown_until TEXT;
ALTER TABLE projects ADD COLUMN codex_cooldown_until TEXT;
