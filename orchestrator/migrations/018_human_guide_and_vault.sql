-- Migration 018: Human Action Step-by-Step AI Guide, Dynamic Project Settings Schema,
-- Encrypted Project Vault, and Zero-Secret Broker Audit Log.

CREATE TABLE IF NOT EXISTS human_guide_sessions (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))),
  approval_id TEXT NOT NULL UNIQUE REFERENCES human_approvals(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  claude_session_id TEXT,
  messages TEXT NOT NULL DEFAULT '[]',
  final_summary TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS project_settings_schemas (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  schema_json TEXT NOT NULL DEFAULT '[]',
  discovered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS project_settings_values (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  field_key TEXT NOT NULL,
  is_secret INTEGER NOT NULL DEFAULT 0,
  plain_value TEXT,
  encrypted_value TEXT,
  public_key TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, field_key)
);

CREATE TABLE IF NOT EXISTS broker_audit_log (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  target_name TEXT NOT NULL,
  command TEXT NOT NULL,
  policy_decision TEXT NOT NULL,
  exit_code INTEGER,
  duration_ms INTEGER,
  redacted_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_broker_audit_project ON broker_audit_log(project_id, created_at DESC);
