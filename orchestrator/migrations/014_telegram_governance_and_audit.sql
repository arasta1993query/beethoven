ALTER TABLE telegram_users ADD COLUMN notifications_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE telegram_users ADD COLUMN mute_all INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS telegram_requests (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  request_type TEXT NOT NULL CHECK (request_type IN ('refine_start', 'pause_project', 'resume_project')),
  requester_chat_id TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  resolved_by_chat_id TEXT,
  resolved_by_name TEXT,
  resolved_by_role TEXT,
  decision_reason TEXT,
  council_id TEXT,
  telegram_messages TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_tg_requests_project_status ON telegram_requests (project_id, status);

CREATE TABLE IF NOT EXISTS council_notes (
  id TEXT PRIMARY KEY,
  council_id TEXT NOT NULL REFERENCES council_sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_chat_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL,
  note_text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_council_notes_council ON council_notes (council_id, created_at);

CREATE TABLE IF NOT EXISTS telegram_audit_log (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  actor_chat_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action_type TEXT NOT NULL,
  target_id TEXT,
  decision TEXT,
  content TEXT NOT NULL DEFAULT '',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tg_audit_created ON telegram_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tg_audit_project ON telegram_audit_log (project_id, created_at DESC);
