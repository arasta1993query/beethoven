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
  - **Token & Context Efficiency**: Atomic task sizing (~5–10 files), compact/quiet test flags, and smart fresh-session fix resets when a task's prior Codex thread exceeds 3M tokens.
- **Refinement Studio & Multi-Agent Council (No-Code Safe Mode)**:
  - **Solo Refinement**: Safe 1-on-1 Q&A and documentation updates with Claude (never writes feature code).
  - **Multi-Agent Council**: Spin up a structured 3-phase council (**Mastermind**, **Product & UX**, **CTO / Architect**, **QA / Security Critic**, plus optional **UI / Design** and **Domain / Business Researcher**). Agents research your repo and optional reference URLs in parallel (read-only), debate conflicts in 1 focused round, produce executive **Meeting Minutes**, and—only after your approval—generate `docs/` and sync Milestones.
- **Modern Feature-Based Dashboard & Analytics**: Clean dark UI with per-project & per-tab URL routing (`/projects/:id/:tab`, `/telegram`, `/projects/new`), browser Back/Forward support, live streaming activity drawer, and deduplicated **Analytics & Cost** charts separating new input, cached input, and output tokens.
- **Native Telegram Bot with Multi-User RBAC & Governance**: Control Beethoven remotely over **Long Polling** (no static IP, domain, or open ports required) with pairing invite links, per-project roles (`Read-Only`, `Write`, `Project Admin`, `System Admin`), 2-step approval workflows, and a permanent Audit Log.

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

## Remote Control & Team Governance via Telegram (No Static IP Required)

Beethoven includes a built-in **Telegram Long-Polling Bot** — no static IP, webhook, domain, SSL certificate, or port forwarding needed. Everything stays local on `127.0.0.1:4710` while Beethoven connects outbound to Telegram.

### 1. Connect Your Bot from the Dashboard

1. Create a bot with `@BotFather` in Telegram and copy the bot token.
2. Open the Beethoven Dashboard and click **Telegram Bot** in the top bar (`/telegram`).
3. Paste your token and click **Save Token** — Beethoven validates it and generates a unique **Pairing Invite Link** (`https://t.me/<your_bot>?start=pair_...`).
4. Open the invite link in Telegram and press **Start**.
5. Back in the Dashboard (`/telegram`), approve your account and click **★ Mark as System Admin (Me)**.
   - Every new account joins as **Pending / Read-Only** by default (even the very first user) until explicitly approved in the Dashboard.

### 2. Per-Project Access Control (RBAC)

For teammates (non-admin accounts), open any project's **Settings → Telegram Access** to assign per-project permissions:

| Role | Scope | Capabilities in Telegram |
| --- | --- | --- |
| **Primary System Admin** | All projects | Full access across all projects, Human Approvals, global settings, and optional **Mute All** quiet mode. |
| **Project Admin** | Specific project | Direct Pause/Resume, start Auto-Refine Council, execute Docs/Roadmap/Re-Refine, approve/reject **Human Approvals** & Write-user requests (cannot mute Human Approvals). |
| **Write** | Specific project | View `/status` & quotas, submit **Pause/Resume** and **Auto-Refine** requests (requires Project Admin approval), and attach **Notes** to Council Meeting Minutes. |
| **Read-Only** | Specific project | View `/status` (milestone progress, tasks, remaining Claude & Codex 5h/7d quotas) and inspect pending approvals (no action buttons). |
| **No Access** | Specific project | Project is completely hidden from this user in Telegram. |

### 3. Governance, Anti-Spam & Audit Trail

- **Zero-Spam Personal Notifications**: General notifications start **OFF** for every user; each member can toggle their own alerts ON/OFF via `/notify` or `/menu`. Primary System Admin also has a **Mute All** toggle; Project Admins always receive Human Approvals and team requests.
- **2-Step Approval for Write Users**: Pause/Resume and Auto-Refine requests from `Write` users go to Project Admin(s) with **Approve / Reject (with optional reason)** buttons. Once the first admin decides, **First-Decision Lock** updates all other admins' messages automatically.
- **Collaborative Meeting Minutes**: When a Council round finishes, `Write` users can attach notes to the minutes; Project Admins see all notes with author names and decide whether to **Generate Docs**, **Sync to Roadmap**, or **Re-Refine** with the team's notes.
- **Free-Text Agent Q&A & Delegated Specialist Threads**: Admins can reply to any Human Approval with free-text guidance (injected directly into the agent's next prompt) or **assign the question to any project member — even `Read-Only` teammates**. The teammate writes a draft answer in Telegram, which goes to the Project Admin to **Approve & Send**, **Edit & Send**, **Ask to Clarify**, or **Reclaim**. If the agent asks a follow-up question on the same topic (`[NEED_HUMAN_FOLLOWUP: ...]`), Beethoven auto-routes it directly to that teammate (zero admin spam) and notifies the admin once the draft is ready; unrelated topics (`[NEED_HUMAN_NEW: ...]`) go fresh to the Project Admin.
- **Permanent Governance & Audit Log**: Every request, approval, rejection (with reason), note, and executive action is stored in SQLite (`telegram_audit_log`) with the actor's name and **role snapshot at decision time**, viewable and filterable in `/telegram`.

### 4. Telegram Bot Commands

```text
/menu        Interactive control panel (scoped to your role)
/status      Current milestone progress, remaining tasks/milestones, and Claude & Codex quota
/approvals   List pending Human Approvals for the selected project
/pause       Pause active project (or send Pause request for Write users)
/resume      Resume active project (or send Resume request for Write users)
/refine      Start Auto-Refine Council (or send Refine request for Write users)
/notify      Toggle your personal general notifications ON/OFF
```

---

## License

[MIT](LICENSE)
