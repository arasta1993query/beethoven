ALTER TABLE human_approvals ADD COLUMN human_response TEXT;
ALTER TABLE human_approvals ADD COLUMN assigned_to_chat_id TEXT;
ALTER TABLE human_approvals ADD COLUMN assigned_to_name TEXT;
ALTER TABLE human_approvals ADD COLUMN assigned_by_name TEXT;
ALTER TABLE human_approvals ADD COLUMN draft_response TEXT;
ALTER TABLE human_approvals ADD COLUMN draft_by_chat_id TEXT;
ALTER TABLE human_approvals ADD COLUMN draft_by_name TEXT;
ALTER TABLE human_approvals ADD COLUMN draft_submitted_at TEXT;
ALTER TABLE human_approvals ADD COLUMN question_scope TEXT NOT NULL DEFAULT 'new_topic';
ALTER TABLE human_approvals ADD COLUMN routed_directly INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS task_qa_threads (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  assigned_chat_id TEXT NOT NULL,
  assigned_name TEXT NOT NULL,
  assigned_by_name TEXT NOT NULL,
  topic_summary TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
