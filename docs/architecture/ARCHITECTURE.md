# Beethoven Local-First Architecture

## 1. Overview

Beethoven runs 100% locally on an Ubuntu workstation with a lightweight hybrid layout:

```text
+------------------------------------------------------------------------+
| Local Ubuntu Workstation (All Interfaces Bound Strictly to 127.0.0.1)  |
|                                                                        |
|  +----------------------------------+   +---------------------------+  |
|  | Native Host Process (Unprivileged)|  | Lightweight Docker Compose |  |
|  |                                  |   | (CPU & RAM Capped)        |  |
|  |  Beethoven Orchestrator &        |<->|  n8n (127.0.0.1:5678)     |  |
|  |  Web Dashboard (localhost:3000)  |   |  PostgreSQL 17 (:5433)    |  |
|  |    |                             |   +---------------------------+  |
|  |    +---> Claude Code CLI (max 1) |                                  |
|  |    +---> Codex CLI (max 2)       |   Local Git Repos (In-Place)     |
|  |          in isolated worktrees   |   e.g. /home/alireza/MyProject/* |
|  +----------------------------------+                                  |
+------------------------------------------------------------------------+
```

No remote server, VPS, reverse proxy, TLS certificate, or Antigravity/Gemini/Grok runtime is required.

## 2. Key Architectural Decisions

### Claw Orchestrator Evaluation (`Enderfga/claw-orchestrator` v8.0.3, MIT)
Evaluated before implementation. **Decision: Do not use.**
1. Bundles adapters for Antigravity (`agy-*`), Grok Build, Cursor, OpenCode, ACP, and A2A — violating the strict Claude + Codex-only runtime constraint.
2. Duplicates orchestration, dashboard, and file-based session state, adding an unnecessary layer alongside n8n and PostgreSQL.

### PostgreSQL vs SQLite Evaluation
- Because **n8n** is deployed alongside Beethoven and PostgreSQL 17 is already running in a lightweight 512 MB capped container for n8n, sharing that single local PostgreSQL instance (separate `beethoven` and `n8n` databases) provides atomic `FOR UPDATE` row-level leases for concurrent Codex workers without introducing a second database engine or Redis/Kafka.

### Single Local Web Process (No Extra Nginx Container)
- The Orchestrator Express server serves both the REST/WebSocket API (`/api`, `/ws`) and the built React Dashboard SPA (`dashboard/dist`) on `http://127.0.0.1:3000`.
- This eliminates a separate Nginx container, reduces workstation memory usage, and enables automatic fallback port selection in `./scripts/start.sh`.

### Host-Native Agent Execution
- Official `claude` (`v2.1.330`) and `codex` (`0.171.0-alpha.13.2`) binaries run natively on the workstation under your unprivileged user account:
  - Preserves official CLI authentication (`~/.claude`, `~/.codex`) without extracting or copying tokens.
  - Preserves official sandboxing (`--tools Read,Glob,Grep` for Claude review/planning; `--approve-for-me` / `sandbox_mode="workspace-write"` for Codex).
  - Operates directly on local Git repositories without copying them into containers or mounting `$HOME` or `/var/run/docker.sock`.

## 3. Resource Management Defaults
- **Max concurrent Codex workers**: `2` (configurable per project)
- **Max concurrent Claude executions**: `1` (enforced by an internal semaphore)
- **Max review correction attempts**: `5` (configurable per project)
- **Docker container limits**: PostgreSQL `512m / 1.0 CPU`, n8n `768m / 1.0 CPU`

## 4. Sleep, Shutdown, and Recovery
Workstation sleep, suspend, or reboot pauses or interrupts active CLI runs. Beethoven protects workflow durability by:
1. Persisting every state transition, session ID, and execution record to PostgreSQL before spawning external processes.
2. Enforcing single-instance execution via `data/orchestrator.pid`.
3. Running Git-aware `recoverInterruptedWork()` on startup:
   - Marks orphaned Beethoven execution PIDs as failed (never touching unrelated Claude/Codex terminals).
   - Checks if tasks interrupted in `COMMITTING`/`PUSHING` were already merged into `dev_branch` to prevent duplicate commits/merges.
   - Never assumes interrupted `IMPLEMENTING`/`FIXING` tasks succeeded — returns them to `TASK_READY` while preserving `codex_session_id` and `worktree_path`.
