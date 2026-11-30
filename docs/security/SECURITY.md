# Beethoven Security Documentation

## 1. Threat Model & Trust Boundaries

- **Untrusted Inputs**: Agent outputs, repository files, diffs, test stdout/stderr, and external documentation are treated as untrusted data. Neither model responses nor repository files can override orchestrator policies.
- **No Docker Socket Mounting**: Neither n8n nor the Dashboard mounts `/var/run/docker.sock`.
- **Unprivileged Execution**: The orchestrator and coding agents run under an unprivileged user account, never `root`.
- **Network Isolation**:
  - PostgreSQL (`127.0.0.1:5433`), n8n (`127.0.0.1:5678`), and Dashboard (`127.0.0.1:4101`) bind strictly to loopback.
  - All Orchestrator API endpoints (except `/api/health` and `/api/auth/login`) require Bearer token or Basic authentication.
  - WebSocket `/ws` requires a valid session or API token.

## 2. Execution & Command Policies

- **Path Containment**: Every registered repository is validated against `ALLOWED_REPO_ROOTS`.
- **Verification Command Allowlist**: Verification commands are validated against each project's `allowed_command_prefixes` and stripped of dangerous shell metacharacters (`;`, `&`, `|`, `` ` ``, `$`, `<`, `>`), `rm -rf`, `sudo`, `git push --force`, and `git reset --hard`. Commands execute via `spawn()` without a shell.
- **Role Isolation**:
  - Claude Code planning and code review run with `--tools Read,Glob,Grep` (read-only).
  - Codex CLI runs with `-s workspace-write --approve-for-me` inside a task-specific Git worktree.
- **Git Safety Policies**:
  - Pushing to `main` or `master` is blocked by default (`allowMainPush: false`).
  - Force-pushing is never performed.
  - Dirty working trees abort integration rather than discarding user work.

## 3. Human Approval Gates

Human approval is enforced for:
- Implementation plan approval (`plan_approval`).
- Tasks explicitly marked `requiresHumanApproval: true` (`task_approval`).
- Sensitive diffs touching `.env*`, auth/security/RBAC modules, deploy workflows, or destructive SQL `DROP` statements (`security_gate`).
- Unresolved Git merge conflicts (`merge_conflict`).
- Exhausted review retry limits or Claude `blocked`/`human_review_required` decisions (`human_intervention`).
- Subscription usage limits (`rate_limit`) and expired credentials (`auth_expired`).

## 4. Credential Protection

- `.env` is excluded from Git and created with `chmod 600`.
- Official CLI credentials stay in `~/.claude` and `~/.codex`; Beethoven never reads or extracts Desktop app OAuth tokens.
- `redactSecrets()` scrubs API tokens, `sk-*` keys, and Bearer headers before persisting logs or emitting WebSocket events.
- Paid API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) are stripped from agent subprocesses unless `USE_ANTHROPIC_API_KEY=true` / `USE_OPENAI_API_KEY=true` is explicitly enabled.
