# Beethoven

**Local-first, zero-Docker AI Software Development Orchestrator** that pairs the official **Claude Code CLI** (Architect, Planner, Reviewer, Docs, Council Mastermind) with the official **OpenAI Codex CLI** (Implementation & Automated Fixes) to build, test, review, merge, and document real software repositories autonomously.

Built on **Node.js 24** (TypeScript + built-in SQLite WAL) and **React**, running natively on **Linux** and **macOS** — even on a spare laptop.

---

## Why Beethoven?

- **Two Best-in-Class Official CLIs Working Together**: Reuses your existing official **Claude Code** and **OpenAI Codex** subscriptions directly on your machine (no API keys required by default).
- **Zero Docker, Zero External Database**: Single lightweight Node.js service with SQLite WAL (`data/beethoven.db`) and external JSON execution logs (`data/executions/`).
- **Parallel Execution + Safe Serialized Merges**: Runs multiple Codex workers concurrently in isolated **Git worktrees**, verifies every task with real project tests, sends diffs to read-only Claude for strict code review, and integrates approved branches through a per-project FIFO merge queue.
- **Self-Healing Autonomy**:
  - Automatic Codex merge-conflict resolution (1 attempt + verification) before ever escalating to a human.
  - Automatic post-merge integration test auto-fix (up to 2 attempts on `dev` branch).
  - Automatic same-session retry on Codex timeouts (resuming right where it left off).
  - Isolated per-task `TMPDIR` + automatic orphan child-process cleanup (`dartvm`, `flutter_tester`, `gradle`, `dotnet`) on task completion.
- **Smart Quota & Credit Protection**:
  - Live watchdogs detect when Claude or Codex reaches **100% of its 5-hour included quota** and stop immediately so paid overage credits are never accidentally consumed.
  - **Independent Per-Agent Cooldowns**: If Claude hits its limit, Codex keeps implementing tasks and parks completed work in `WAITING REVIEW`; if Codex hits its limit, Claude keeps reviewing and planning. Both auto-resume automatically at the exact reset time.
  - **Per-Task Smart Model & Effort Routing**: During milestone planning, Claude assigns optimal per-task effort (`low`/`medium`/`high`) and review model (`sonnet` vs `opus`) so routine tasks don't burn expensive quota.
- **Refinement Studio & Multi-Agent Council (No-Code Safe Mode)**:
  - **Solo Refinement**: Safe 1-on-1 Q&A and documentation updates with Claude (never writes feature code).
  - **Multi-Agent Council**: Spin up a structured 3-phase council (**Mastermind**, **Product & UX**, **CTO / Architect**, **QA / Security Critic**, plus optional **UI / Design** and **Domain / Business Researcher**). Agents research your repo and optional reference URLs in parallel (read-only), debate conflicts in 1 focused round, produce executive **Meeting Minutes**, and—only after your approval—generate `docs/` and sync Milestones.
- **Analytics & Cost Dashboard**: Per-milestone, per-subtask, per-agent, and per-model token, duration, and equivalent USD cost tracking with interactive charts.

---

## Quick Install (Linux & macOS)

### Option 1: One-Line Install (Recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/arasta1993query/beethoven/main/install.sh | bash
```

### Option 2: Clone & Setup

```bash
git clone https://github.com/arasta1993query/beethoven.git
cd beethoven
./setup.sh
```

**What `./setup.sh` automates for you:**
1. Checks/installs **Node.js 24+**, **Claude Code CLI** (`claude`), and **OpenAI Codex CLI** (`codex`).
2. Guides interactive sign-in (`claude auth login` and `codex login`) if not already authenticated.
3. Auto-generates a private `.env` (`chmod 600`) with random tokens and your local paths.
4. Installs dependencies, builds `orchestrator` + `dashboard`, and runs SQLite migrations.
5. Installs a global `beethoven` CLI command and configures native background auto-start (**`systemd --user`** on Linux, **`LaunchAgent`** on macOS).

Open the dashboard at **`http://localhost:4710`** and sign in with the credentials printed at the end of setup (saved in `.env`).

---

## Everyday CLI Commands

After setup, manage Beethoven from any directory:

```bash
beethoven status     # Check service state & /api/health
beethoven start      # Start Beethoven
beethoven stop       # Stop Beethoven gracefully
beethoven restart    # Restart Beethoven (preserves sessions & auto-recovers tasks)
beethoven logs       # Tail live orchestrator logs
beethoven update     # Pull latest changes, rebuild, migrate & restart
```

---

## How the Workflow Works

1. **Register a Local Git Repository**: Point Beethoven at any repo inside `ALLOWED_REPO_ROOTS` (default: your `$HOME`), choose your development branch (e.g., `develop`), models, effort levels, and verification commands (`flutter test`, `dotnet test`, `npm test`, etc.).
2. **Refine (Optional)**: Use **Refinement Studio (No-Code)** — either Solo Chat or the **Multi-Agent Council** — to research ideas, debate trade-offs, review Meeting Minutes, and generate `docs/roadmap.md` & `docs/decisions.md`.
3. **Scan Roadmap & Run Milestones**: Click **Scan Roadmap with Claude** to detect completed and remaining milestones, then run a single milestone or enable autonomous execution.
4. **Watch Live**: Follow real-time streaming output in **Live Activity**, switch between **Active** and per-milestone task tabs in **Active Execution**, and inspect token/cost breakdowns in **Analytics & Cost**.

---

## Architecture & Security

- See [docs/architecture/ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md) for the system architecture diagram and design decisions.
- See [docs/security/SECURITY.md](docs/security/SECURITY.md) for sandboxing, secret redaction, and network binding details.
- See [docs/operations/RUNBOOK.md](docs/operations/RUNBOOK.md) for operations, backups, and crash recovery.

**Important Security Note:** Beethoven binds to `127.0.0.1:4710` (localhost only) by default. If you run it on a spare laptop or home server and want remote access, connect over **Tailscale / WireGuard** or place it behind an authenticated HTTPS reverse proxy.

---

## Optional Native Telegram Notifications

No Docker or n8n required — Beethoven can send Telegram notifications directly from Node.js. Set these in `.env` and restart:

```env
TELEGRAM_ENABLED=true
TELEGRAM_BOT_TOKEN=your_bot_token
TELEGRAM_CHAT_ID=your_chat_id
```

---

## License

[MIT](LICENSE)
