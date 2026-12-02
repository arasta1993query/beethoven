-- Migration 019: Role-Based Multi-Provider Routing & Per-Project Cost/Budget Guardrails

ALTER TABLE projects ADD COLUMN architect_provider TEXT NOT NULL DEFAULT 'claude';
ALTER TABLE projects ADD COLUMN implementer_provider TEXT NOT NULL DEFAULT 'codex';
ALTER TABLE projects ADD COLUMN reviewer_provider TEXT NOT NULL DEFAULT 'claude';
ALTER TABLE projects ADD COLUMN docs_provider TEXT NOT NULL DEFAULT 'claude';
ALTER TABLE projects ADD COLUMN budget_limit_usd REAL;
ALTER TABLE projects ADD COLUMN budget_checkpoint_usd REAL;
ALTER TABLE projects ADD COLUMN budget_last_checkpoint_usd REAL NOT NULL DEFAULT 0;

ALTER TABLE agent_sessions ADD COLUMN provider TEXT;
ALTER TABLE agent_executions ADD COLUMN provider TEXT;

UPDATE agent_sessions SET provider = agent_type WHERE provider IS NULL;
UPDATE agent_executions SET provider = agent_type WHERE provider IS NULL;
