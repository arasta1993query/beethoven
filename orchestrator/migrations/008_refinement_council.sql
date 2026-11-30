-- Multi-Agent Refinement Council sessions and structured role contributions
CREATE TABLE IF NOT EXISTS council_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  topic TEXT NOT NULL,
  reference_urls TEXT NOT NULL DEFAULT '[]',
  reference_context TEXT NOT NULL DEFAULT '',
  selected_roles TEXT NOT NULL DEFAULT '["mastermind","product_manager","cto_architect","qa_security"]',
  status TEXT NOT NULL DEFAULT 'draft',
  current_round INTEGER NOT NULL DEFAULT 0,
  minutes_markdown TEXT NOT NULL DEFAULT '',
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_council_sessions_project ON council_sessions(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS council_contributions (
  id TEXT PRIMARY KEY,
  council_id TEXT NOT NULL REFERENCES council_sessions(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL DEFAULT 1,
  phase TEXT NOT NULL,
  role_key TEXT NOT NULL,
  role_title TEXT NOT NULL,
  agent_type TEXT NOT NULL,
  model_used TEXT,
  content TEXT NOT NULL,
  execution_id TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_council_contributions_session ON council_contributions(council_id, created_at ASC);
