-- Allow projects to skip pre-task approval gates in Full Autonomous mode (default enabled)
ALTER TABLE projects ADD COLUMN auto_approve_task_gates INTEGER NOT NULL DEFAULT 1;
