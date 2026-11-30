-- Beethoven Migration 003: Separate Docs Model & External JSON Execution Logs

ALTER TABLE projects ADD COLUMN claude_docs_model TEXT DEFAULT 'sonnet';
ALTER TABLE agent_executions ADD COLUMN log_file_path TEXT;
