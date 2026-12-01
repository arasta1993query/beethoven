# Beethoven Security Model

- **Loopback-Only Binding**: The Orchestrator API and Web Dashboard bind exclusively to `127.0.0.1:4710` by default. Never expose port `4710` directly to the public internet; use Tailscale, WireGuard, or an authenticated HTTPS reverse proxy for remote access.
- **Scoped Repository Allowlist**: Beethoven only operates on Git repositories inside `ALLOWED_REPO_ROOTS` (default: your `$HOME` directory).
- **Secrets Isolation**: `.env` is created with `chmod 600` and gitignored. Agent stdout/stderr logs pass through secret redaction before storage or WebSocket streaming.
- **Role-Based Tool Sandboxing**:
  - **Claude Planning & Review**: Runs strictly read-only (`--tools Read,Glob,Grep`) — cannot modify feature code or execute arbitrary shell commands.
  - **Refinement Studio & Multi-Agent Council**: Runs strictly in No-Code Safe Mode (read-only research/debate; optional docs-only writes restricted to `docs/`, `README.md`, `CLAUDE.md`).
  - **Codex Implementation**: Runs inside Codex's `workspace-write` sandbox scoped to the task's isolated Git worktree plus auto-discovered SDK caches.
- **Subscription & Credit Protection**: API keys (`USE_ANTHROPIC_API_KEY`, `USE_OPENAI_API_KEY`) are disabled by default. Live quota watchdogs stop Claude and Codex immediately when included 5-hour quotas hit 100% so paid overage credits are not consumed unexpectedly.
