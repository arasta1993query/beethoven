-- Beethoven Migration 004: Effort Levels & Token/Cost Usage Metrics

ALTER TABLE projects ADD COLUMN claude_effort TEXT DEFAULT 'medium';
ALTER TABLE projects ADD COLUMN claude_docs_effort TEXT DEFAULT 'low';
ALTER TABLE projects ADD COLUMN codex_effort TEXT DEFAULT 'medium';

ALTER TABLE agent_executions ADD COLUMN model_used TEXT;
ALTER TABLE agent_executions ADD COLUMN effort_level TEXT;
ALTER TABLE agent_executions ADD COLUMN input_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_executions ADD COLUMN output_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_executions ADD COLUMN cached_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_executions ADD COLUMN total_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_executions ADD COLUMN cost_usd REAL NOT NULL DEFAULT 0;
