-- Beethoven Initial Schema Migration (001)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  repo_path TEXT NOT NULL,
  worktree_root TEXT NOT NULL,
  dev_branch TEXT NOT NULL DEFAULT 'develop',
  default_branch TEXT NOT NULL DEFAULT 'main',
  status TEXT NOT NULL DEFAULT 'REFINEMENT'
    CHECK (status IN (
      'REFINEMENT',
      'AWAITING_PLAN_APPROVAL',
      'PLANNING',
      'ACTIVE',
      'PAUSED',
      'AWAITING_HUMAN',
      'COMPLETED',
      'FAILED'
    )),
  current_milestone TEXT NOT NULL DEFAULT 'Milestone 1',
  claude_model TEXT,
  codex_model TEXT,
  max_concurrent_workers INTEGER NOT NULL DEFAULT 2 CHECK (max_concurrent_workers >= 1 AND max_concurrent_workers <= 16),
  max_review_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_review_attempts >= 1 AND max_review_attempts <= 20),
  verification_commands JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_command_prefixes JSONB NOT NULL DEFAULT '["npm ", "pnpm ", "yarn ", "node ", "npx ", "dotnet ", "pytest", "python3 ", "go test", "cargo ", "make "]'::jsonb,
  git_policy JSONB NOT NULL DEFAULT '{
    "autoCommit": true,
    "autoPush": true,
    "featureBranchPrefix": "task/",
    "commitConvention": "conventional",
    "mergeStrategy": "no-ff",
    "allowMainPush": false,
    "requireHumanApprovalForMerge": false
  }'::jsonb,
  docs_paths JSONB NOT NULL DEFAULT '["docs/", "CLAUDE.md", "AGENTS.md", "README.md"]'::jsonb,
  refinement_completed_at TIMESTAMPTZ,
  plan_approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id UUID,
  agent_type TEXT NOT NULL CHECK (agent_type IN ('claude', 'codex')),
  role TEXT NOT NULL CHECK (role IN ('refinement', 'planning', 'review', 'documentation', 'implementation')),
  external_session_id TEXT,
  working_dir TEXT NOT NULL,
  worktree_path TEXT,
  branch_name TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'idle', 'completed', 'unavailable', 'rate_limited', 'auth_expired', 'failed')),
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_project ON agent_sessions(project_id);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_task ON agent_sessions(task_id);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_external ON agent_sessions(external_session_id);

CREATE TABLE IF NOT EXISTS tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  milestone TEXT NOT NULL DEFAULT 'Milestone 1',
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  implementation_prompt TEXT NOT NULL,
  dependencies JSONB NOT NULL DEFAULT '[]'::jsonb,
  parallelizable BOOLEAN NOT NULL DEFAULT TRUE,
  priority INTEGER NOT NULL DEFAULT 100,
  estimated_complexity TEXT NOT NULL DEFAULT 'medium'
    CHECK (estimated_complexity IN ('low', 'medium', 'high')),
  allowed_files JSONB NOT NULL DEFAULT '[]'::jsonb,
  acceptance_criteria JSONB NOT NULL DEFAULT '[]'::jsonb,
  verification_commands JSONB NOT NULL DEFAULT '[]'::jsonb,
  requires_human_approval BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'TASK_READY'
    CHECK (status IN (
      'PLANNING',
      'TASK_READY',
      'IMPLEMENTING',
      'VERIFYING',
      'REVIEWING',
      'FIXING',
      'AWAITING_HUMAN',
      'UPDATING_DOCUMENTATION',
      'COMMITTING',
      'PUSHING',
      'COMPLETED',
      'SKIPPED',
      'CANCELLED',
      'FAILED'
    )),
  review_attempts INTEGER NOT NULL DEFAULT 0,
  max_review_attempts INTEGER,
  codex_session_id UUID REFERENCES agent_sessions(id) ON DELETE SET NULL,
  claude_review_session_id UUID REFERENCES agent_sessions(id) ON DELETE SET NULL,
  worktree_path TEXT,
  branch_name TEXT,
  commit_hash TEXT,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_error TEXT,
  last_verification_results JSONB,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, task_key)
);

CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks(project_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_lease ON tasks(lease_expires_at) WHERE lease_owner IS NOT NULL;

ALTER TABLE agent_sessions
  DROP CONSTRAINT IF EXISTS fk_agent_sessions_task;
ALTER TABLE agent_sessions
  ADD CONSTRAINT fk_agent_sessions_task
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS agent_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id UUID REFERENCES tasks(id) ON DELETE CASCADE,
  session_id UUID REFERENCES agent_sessions(id) ON DELETE SET NULL,
  agent_type TEXT NOT NULL CHECK (agent_type IN ('claude', 'codex')),
  phase TEXT NOT NULL CHECK (phase IN ('refinement', 'planning', 'implementing', 'fixing', 'reviewing', 'documentation', 'manual')),
  prompt TEXT NOT NULL,
  raw_stdout TEXT NOT NULL DEFAULT '',
  raw_stderr TEXT NOT NULL DEFAULT '',
  parsed_output JSONB,
  exit_code INTEGER,
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled', 'timed_out', 'rate_limited', 'auth_expired')),
  pid INTEGER,
  duration_ms INTEGER,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_executions_task ON agent_executions(task_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_executions_project ON agent_executions(project_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_executions_running ON agent_executions(status) WHERE status = 'running';

CREATE TABLE IF NOT EXISTS task_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL,
  execution_id UUID REFERENCES agent_executions(id) ON DELETE SET NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected', 'blocked', 'human_review_required')),
  summary TEXT NOT NULL,
  issues JSONB NOT NULL DEFAULT '[]'::jsonb,
  fix_prompt TEXT,
  requires_human_intervention BOOLEAN NOT NULL DEFAULT FALSE,
  git_diff TEXT NOT NULL DEFAULT '',
  changed_files JSONB NOT NULL DEFAULT '[]'::jsonb,
  verification_results JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_task_reviews_task ON task_reviews(task_id, attempt_number DESC);

CREATE TABLE IF NOT EXISTS task_state_transitions (
  id BIGSERIAL PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id UUID REFERENCES tasks(id) ON DELETE CASCADE,
  from_state TEXT,
  to_state TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT 'orchestrator',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transitions_task ON task_state_transitions(task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transitions_project ON task_state_transitions(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS human_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id UUID REFERENCES tasks(id) ON DELETE CASCADE,
  gate_type TEXT NOT NULL CHECK (gate_type IN (
    'plan_approval',
    'task_approval',
    'security_gate',
    'human_intervention',
    'merge_conflict',
    'rate_limit',
    'auth_expired'
  )),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  resolution_note TEXT,
  resolved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_approvals_project_status ON human_approvals(project_id, status);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  task_id UUID REFERENCES tasks(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'error', 'critical')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at TIMESTAMPTZ,
  telegram_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);

CREATE TABLE IF NOT EXISTS refinement_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id UUID REFERENCES agent_sessions(id) ON DELETE SET NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refinement_project ON refinement_messages(project_id, created_at ASC);
