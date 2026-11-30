# Beethoven Workstation Security

## 1. Local Isolation & Least Privilege

- **Loopback-Only Binding**: Dashboard/API (`127.0.0.1:3000`), n8n (`127.0.0.1:5678`), and PostgreSQL (`127.0.0.1:5433`) bind exclusively to localhost. Nothing is exposed to your LAN or the internet.
- **Unprivileged Execution**: Beethoven and all coding agents run under your normal Ubuntu user account — never `root`, and `sudo` is never required.
- **No Home Mounts / No Docker Socket**: Containers mount only named volumes and `./n8n/workflows:ro` — never `$HOME`, `~/.ssh`, browser profiles, or `/var/run/docker.sock`.
- **Unrelated Process Safety**: `./scripts/stop.sh` and graceful shutdown only signal Beethoven's own recorded PID and child processes tracked in `ProcessRegistry`; your interactive Claude Code and Codex terminals are never touched.

## 2. Repository & Command Guardrails

- **Path Containment**: Registered repositories must reside under `ALLOWED_REPO_ROOTS`.
- **Verification Allowlist**: Verification commands must match project `allowed_command_prefixes`, reject shell metacharacters (`;`, `&`, `|`, `` ` ``, `$`, `<`, `>`), and run via `spawn()` without a shell.
- **Official Sandboxing Preserved**:
  - Claude Code planning & review run read-only (`--tools Read,Glob,Grep`).
  - Codex CLI runs with workspace-write sandboxing inside a dedicated Git worktree.
- **Git Safety**: Pushing to `main`/`master` is blocked by default, force-pushing is never executed, and dirty working trees abort merges rather than discarding your changes.

## 3. Credential & Secret Protection

- `.env` is gitignored and created with `chmod 600`.
- Official CLI credentials remain in `~/.claude` and `~/.codex`; tokens are never extracted, copied, or returned in API/dashboard responses.
- `redactSecrets()` scrubs tokens and keys before persisting logs or streaming WebSocket output.
- Paid API billing keys are stripped from subprocess environments unless explicitly opted in (`USE_ANTHROPIC_API_KEY=true` / `USE_OPENAI_API_KEY=true`).

## 4. Human Approval Gates

Explicit human approval is required for implementation plans, tasks flagged `requiresHumanApproval`, sensitive diffs (`.env*`, auth/security/RBAC files, destructive SQL `DROP`), unresolved merge conflicts, exhausted retry limits, rate limits, and expired credentials.
