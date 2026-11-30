# Beethoven — Self-Hosted AI Software Development Orchestrator

Beethoven automates the architect/implementer software development loop using **only** two official AI coding CLIs:

- **Claude Code CLI** — Architect, Requirements Refinement, Task Planner, Independent Code Reviewer, and Documentation Lead.
- **OpenAI Codex CLI** — Parallel Implementation & Bug-Fix Agent in isolated Git worktrees.

The orchestrator itself is 100% deterministic (Node.js + TypeScript + PostgreSQL + n8n) and requires no additional LLM, Antigravity runtime, Gemini, or Grok dependency at runtime.

## Quick Start

1. **Configure Environment**
   ```bash
   cp .env.example .env
   chmod 600 .env
   # Edit .env with strong passwords and verify CLAUDE_CLI_PATH & CODEX_CLI_PATH
   ```

2. **Start Infrastructure (PostgreSQL, n8n, Dashboard)**
   ```bash
   docker compose up -d --build
   ```

3. **Build & Run Orchestrator Service**
   ```bash
   cd orchestrator
   npm install
   npm run migrate
   npm run build
   ```
   Install as a `systemd --user` service:
   ```bash
   cp scripts/beethoven-orchestrator.service ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now beethoven-orchestrator.service
   ```

4. **Authenticate Official Agent CLIs**
   - **Codex CLI (ChatGPT Plus/Pro subscription)**:
     ```bash
     /usr/lib/chatgpt/resources/codex login
     /usr/lib/chatgpt/resources/codex login status
     ```
   - **Claude Code CLI (Claude Pro/Max subscription)**:
     ```bash
     /home/alireza/.config/Claude/claude-code/2.1.330/d53a3f9aab93/claude auth login
     /home/alireza/.config/Claude/claude-code/2.1.330/d53a3f9aab93/claude auth status
     ```
   - Optional opt-in API keys are disabled by default (`USE_ANTHROPIC_API_KEY=false`, `USE_OPENAI_API_KEY=false`). Beethoven never silently switches to paid API billing.

5. **Access Dashboard & n8n (Private / Localhost Only)**
   - Dashboard: `http://127.0.0.1:4101` (login with `DASHBOARD_ADMIN_USER` / `DASHBOARD_ADMIN_PASSWORD` from `.env`)
   - Orchestrator API: `http://127.0.0.1:4100/api/health`
   - n8n: `http://127.0.0.1:5678` (import workflows from `n8n/workflows/`)
   - Remote access via SSH tunnel:
     ```bash
     ssh -L 4101:127.0.0.1:4101 -L 5678:127.0.0.1:5678 user@your-server
     ```

## Documentation

- [Architecture & Claw Orchestrator Evaluation](docs/architecture/ARCHITECTURE.md)
- [Operational Runbook, Troubleshooting, Backup & Recovery](docs/operations/RUNBOOK.md)
- [Security Model & Approval Gates](docs/security/SECURITY.md)
- [Prompt Templates](orchestrator/prompts/README.md)
