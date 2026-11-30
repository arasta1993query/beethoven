# Beethoven Architecture

## 1. System Overview

Beethoven is a deterministic, self-hosted AI software development orchestrator that automates the architect/implementer loop between **Claude Code CLI** (Architect, Planner, Reviewer, Documentation Lead) and **OpenAI Codex CLI** (Implementation & Bug-Fix Agent).

No third LLM, Antigravity runtime, Gemini, or Grok dependency is used at runtime.

```text
+-------------------------------------------------------------------------+
| Linux Server (Host)                                                     |
|                                                                         |
|  +-----------------------------+     +-------------------------------+  |
|  | Docker Compose Stack        |     | Host Unprivileged Runtime     |  |
|  |                             |     |                               |  |
|  |  +-----------------------+  |     |  +-------------------------+  |  |
|  |  | Dashboard (Nginx/SPA) |---------->| Orchestrator API &      |  |  |
|  |  | 127.0.0.1:4101        |  |     |  | Agent Execution Daemon  |  |  |
|  |  +-----------------------+  |     |  | :4100 (Bearer Auth)     |  |  |
|  |                             |     |  +-----------+-------------+  |  |
|  |  +-----------------------+  |     |              |                |  |
|  |  | n8n (Workflow Engine) |<--------------------->|                |  |
|  |  | 127.0.0.1:5678        |  |     |   +----------+----------+     |  |
|  |  +-----------+-----------+  |     |   |                     |     |  |
|  |              |              |     |   v                     v     |  |
|  |  +-----------v-----------+  |     | Claude Code CLI   Codex CLI   |  |
|  |  | PostgreSQL 17         |<-------+ (Architect /      (Parallel   |  |
|  |  | 127.0.0.1:5433        |  |     |  Review / Docs)    Worktrees) |  |
|  |  +-----------------------+  |     +-------------------------------+  |
|  +-----------------------------+                                        |
+-------------------------------------------------------------------------+
```

## 2. Dependency Evaluation

### Claw Orchestrator (`Enderfga/claw-orchestrator` v8.0.3, MIT)
Evaluated before implementation. **Decision: Do not use.**
Reasons:
1. Bundles multi-engine adapters for Antigravity (`agy-*`), Grok Build, Cursor, OpenCode, ACP, and A2A — violating the strict requirement to avoid Antigravity/Grok/unnecessary AI runtime dependencies.
2. Uses its own file/SQLite-based session store, dashboard, and autonomous loop (`autoloop`, `council`), which would create a redundant orchestration layer alongside PostgreSQL + n8n.
3. Does not natively enforce our PostgreSQL-persisted 14-state machine, strict role separation (read-only Claude reviewer vs worktree-isolated Codex implementer), or deterministic Git/documentation pipeline.

Instead, Beethoven implements a lightweight, focused Node.js + TypeScript orchestrator and CLI adapter layer directly over the official `claude` and `codex` binaries.

### n8n (Self-Hosted)
Used for external workflow orchestration, webhook triggers, scheduled health/recovery checks, and notification routing. Exported workflow JSON files live in `n8n/workflows/` and communicate with the Orchestrator API over authenticated HTTP requests (`host.docker.internal:4100`).

### Official Agent CLIs Verified on Server
- **Claude Code CLI** (`v2.1.330`):
  - Headless execution: `claude -p --output-format json --json-schema <schema>`
  - Session persistence: `--session-id <uuid>` and `--resume <session-id>`
  - Role enforcement: `--tools Read,Glob,Grep` for read-only planning/review; `--allowedTools Read,Glob,Grep,Edit,Write` for documentation updates.
- **OpenAI Codex CLI** (`0.171.0-alpha.13.2`):
  - Headless execution: `codex exec --json -C <worktree> -s workspace-write --approve-for-me -o <out>`
  - Session persistence: parses `thread_id` from JSONL `thread.started` event and resumes with `codex exec resume <thread_id> --json -o <out> <fixPrompt>`.

## 3. Host vs Container Execution Boundary

PostgreSQL, n8n, and the Dashboard run in Docker Compose on an isolated bridge network (`beethoven-net`), bound strictly to `127.0.0.1` on the host.

The Orchestrator & Agent Runner runs on the host as an unprivileged user (`systemd --user` service) rather than inside Docker because:
1. Official `claude` and `codex` CLIs and their official credential stores (`~/.claude`, `~/.codex`) reside on the host.
2. Project repositories, Git worktrees, and language toolchains (Node, .NET, Python, Flutter, etc.) execute natively without mounting `/var/run/docker.sock` or running as root.
3. All host paths are validated against `ALLOWED_REPO_ROOTS` before any Git or agent operation.

## 4. State Machine & Durability

Every project and task transition is written atomically to PostgreSQL (`tasks`, `task_state_transitions`, `agent_sessions`, `agent_executions`, `task_reviews`, `human_approvals`).

Task states:
`PLANNING -> TASK_READY -> IMPLEMENTING -> VERIFYING -> REVIEWING -> (FIXING -> VERIFYING -> REVIEWING)* -> UPDATING_DOCUMENTATION -> COMMITTING -> PUSHING -> COMPLETED`

Failure/pause states: `AWAITING_HUMAN`, `SKIPPED`, `CANCELLED`, `FAILED`.

### Recovery & Concurrency Protection
- **Durable Leases**: Each active worker holds a `lease_owner` and `lease_expires_at` renewed by a periodic heartbeat.
- **Startup Recovery**: On restart, expired leases are detected, orphaned child PIDs are cleaned up, and interrupted tasks are safely transitioned back to `TASK_READY` (or `VERIFYING` / `REVIEWING` / `AWAITING_HUMAN` depending on persisted artifacts) without losing Codex session IDs or Git worktrees.
- **Parallel Execution**: Up to `max_concurrent_workers` (default 2) independent tasks run concurrently in isolated Git branches and worktrees (`data/worktrees/<project>/<taskKey>`). Overlapping `allowedFiles` scopes are automatically serialized by the scheduler.
- **Controlled Integration**: Approved task branches are merged sequentially into the project's configured `dev_branch` under a per-project Git mutex; post-merge verification runs before pushing. If a merge alters reviewed files or causes conflicts, Beethoven either triggers a re-review or escalates to `AWAITING_HUMAN`.

## 5. Subscription & Compliance Note

- **Codex CLI**: ChatGPT Plus/Pro subscription authentication (`codex login`) is officially supported for `codex exec`.
- **Claude Code CLI**: Official `claude -p` with a personal Claude Pro/Max subscription is permitted for personal single-user workflows via the unmodified official CLI; third-party multi-user/commercial wrappers require an Anthropic API key. Beethoven invokes only the unmodified official `claude` binary and never extracts OAuth tokens from Claude Desktop or switches silently to paid API billing.
