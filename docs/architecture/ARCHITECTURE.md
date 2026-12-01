# Beethoven Architecture

Beethoven is a **local-first, zero-Docker, deterministic AI software development orchestrator** built on Node.js 24 (TypeScript + built-in SQLite WAL) and React. It coordinates the official **Claude Code CLI** (Architect, Planner, Reviewer, Docs, Council Mastermind) and **OpenAI Codex CLI** (Implementation & Fixes) over real local Git repositories using isolated Git worktrees.

## High-Level Topology

```
+-----------------------------------------------------------------------+
|  Local Workstation / Spare Laptop (Linux or macOS)                    |
|                                                                       |
|  +-----------------------------------------------------------------+  |
|  |  Beethoven Orchestrator & Dashboard (127.0.0.1:4710)            |  |
|  |  - REST API + WebSocket live streaming                          |  |
|  |  - SQLite WAL database (data/beethoven.db)                      |  |
|  |  - External JSON execution logs (data/executions/)              |  |
|  |  - Per-project FIFO Git integration queue                       |  |
|  |  - Independent per-agent quota cooldowns (Claude & Codex)       |  |
|  |  - Multi-Agent Refinement Council (No-Code Safe Mode)           |  |
|  +---------------+------------------------------+------------------+  |
|                  |                              |                     |
|                  v                              v                     |
|     Official Claude Code CLI        Official OpenAI Codex CLI         |
|     (--output-format stream-json    (exec --json, workspace-write     |
|      --include-partial-messages,     sandbox with dynamic SDK cache   |
|      --effort, read-only review)     writable_roots & network_access) |
|                  |                              |                     |
|                  +--------------+---------------+                     |
|                                 v                                     |
|             Isolated Git Worktrees (data/worktrees/<project>/<task>)  |
|             Per-task NVMe TMPDIR (data/tmp/<task>) + orphan sweeper   |
+-----------------------------------------------------------------------+
```

## Key Design Decisions

1. **Zero Docker / Zero External DB**: Uses Node 24's built-in `node:sqlite` in WAL mode for zero-setup persistence and instant crash recovery.
2. **Host-Native CLIs**: Reuses your authenticated official `claude` and `codex` subscriptions directly on the host — no API key required by default, and automatic credit-overage guards prevent unexpected paid usage when 5-hour quotas hit 100%.
3. **Parallel Worktrees + Serialized Merge Queue**: Multiple Codex workers implement independent tasks in parallel worktrees, while a per-project FIFO integration queue merges, auto-fixes post-merge integration tests, updates docs, and pushes cleanly one at a time.
4. **Independent Per-Agent Cooldowns**: If Claude hits its 5-hour quota, Codex continues implementing tasks and parks completed work in `WAITING REVIEW`; if Codex hits its quota, Claude continues reviewing and planning. Both auto-resume automatically at the exact reset timestamp.
