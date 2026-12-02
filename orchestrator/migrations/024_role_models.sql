-- Migration 024: Per-Role Model Selection (Architect, Implementer, Reviewer, Docs)

ALTER TABLE projects ADD COLUMN architect_model TEXT;
ALTER TABLE projects ADD COLUMN implementer_model TEXT;
ALTER TABLE projects ADD COLUMN reviewer_model TEXT;
ALTER TABLE projects ADD COLUMN docs_model TEXT;

-- Backfill from existing Claude/Codex model columns for seamless compatibility
UPDATE projects SET architect_model = claude_model WHERE architect_model IS NULL AND claude_model IS NOT NULL;
UPDATE projects SET implementer_model = codex_model WHERE implementer_model IS NULL AND codex_model IS NOT NULL;
UPDATE projects SET reviewer_model = claude_model WHERE reviewer_model IS NULL AND claude_model IS NOT NULL;
UPDATE projects SET docs_model = claude_docs_model WHERE docs_model IS NULL AND claude_docs_model IS NOT NULL;
