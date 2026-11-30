-- Beethoven Migration 002: Roadmap Milestones & Autonomous Do-It-All Mode

ALTER TABLE projects ADD COLUMN auto_continue_milestones INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  milestone_key TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_progress', 'completed', 'skipped', 'failed')),
  dependencies TEXT NOT NULL DEFAULT '[]',
  parallelizable INTEGER NOT NULL DEFAULT 1,
  estimated_scope TEXT NOT NULL DEFAULT '[]',
  source_doc TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 100,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, milestone_key)
);

CREATE INDEX IF NOT EXISTS idx_milestones_project ON milestones(project_id, sort_order ASC);
