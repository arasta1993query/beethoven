-- Track tasks that finished Codex implementation + verification and are parked in REVIEWING while Claude cools down
ALTER TABLE tasks ADD COLUMN awaiting_claude_cooldown INTEGER NOT NULL DEFAULT 0;
