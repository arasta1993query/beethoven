ALTER TABLE telegram_users ADD COLUMN active_project_id TEXT;

CREATE TABLE IF NOT EXISTS telegram_project_permissions (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL REFERENCES telegram_users(chat_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('readonly', 'write', 'project_admin')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, chat_id)
);

CREATE INDEX IF NOT EXISTS idx_tg_proj_perm_chat ON telegram_project_permissions (chat_id);
