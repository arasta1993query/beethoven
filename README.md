# Beethoven — Local-First AI Software Development Orchestrator

Beethoven runs **entirely on your local Ubuntu workstation** and automates the architect/implementer software development loop using **only** two official AI coding CLIs:

- **Claude Code CLI** — Architect, Requirements Refinement, Task Planner, Independent Code Reviewer, and Documentation Lead (max 1 concurrent execution by default).
- **OpenAI Codex CLI** — Parallel Implementation & Bug-Fix Agent in isolated Git worktrees (max 2 concurrent workers by default).

No remote server, VPS, public domain, SSH tunnel, Antigravity runtime, Gemini, Grok, or third LLM is required at runtime.

## Quick Start (Ubuntu Workstation)

```bash
cd /home/alireza/MyProject/Beethoven

# 1. Install dependencies, generate local .env (chmod 600), build & migrate SQLite
./scripts/install.sh

# 2. Start manually OR enable automatic start on Ubuntu login
./scripts/start.sh
./scripts/enable-autostart.sh

# 3. Check status, logs, stop, or completely uninstall
./scripts/status.sh
./scripts/logs.sh
./scripts/stop.sh
./scripts/uninstall.sh
```

## Local URLs (Loopback Only)

- **Beethoven Dashboard**: `http://localhost:4710` (leaves port `3000` free for your projects; credentials in `.env`)
- **n8n Workflow Engine**: `http://localhost:5678` (SQLite-backed; import workflows from `n8n/workflows/`)
- **Database**: Local SQLite WAL (`data/beethoven.db` — zero PostgreSQL container required)

## Official Agent Authentication

Reuse your existing official subscriptions (no paid API keys required unless explicitly opted in):

- **Codex CLI (ChatGPT Plus/Pro)**:
  ```bash
  /usr/lib/chatgpt/resources/codex login
  /usr/lib/chatgpt/resources/codex login status
  ```
- **Claude Code CLI (Claude Pro/Max)**:
  ```bash
  /home/alireza/.config/Claude/claude-code/2.1.330/d53a3f9aab93/claude auth login
  /home/alireza/.config/Claude/claude-code/2.1.330/d53a3f9aab93/claude auth status
  ```

## Documentation

- [Local-First Architecture & Evaluation](docs/architecture/ARCHITECTURE.md)
- [Local Operations, Lifecycle, Sleep & Recovery Runbook](docs/operations/RUNBOOK.md)
- [Workstation Security & Approval Gates](docs/security/SECURITY.md)
- [Prompt Templates](orchestrator/prompts/README.md)
