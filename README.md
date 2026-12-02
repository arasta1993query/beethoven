# Beethoven

**Local-first, zero-Docker, agent-agnostic AI Software Development Orchestrator** that orchestrates official AI coding CLIs (**Claude Code**, **OpenAI Codex**, **Google Gemini CLI**, **Google Antigravity `agy`**, **OpenCode**, and **Custom CLI Providers**) to plan, implement, test, review, merge, and document real software repositories autonomously — alongside structured **Human Action Tasks** and a **Zero-Secret Ops Broker**.

Built on **Node.js 24** (TypeScript + built-in SQLite WAL) and **React**, running natively on **Linux** and **macOS** — even on a spare laptop.

---

## Why Beethoven?

- **Agent-Agnostic & Role-Based Routing**: Assign any installed AI coding CLI independently to each role (**Architect**, **Implementer**, **Reviewer**, **Docs**) globally or per project — mix & match (e.g., Claude + Codex, Codex + Claude, Gemini + Claude) or run single-agent. Supports **Claude Code**, **OpenAI Codex**, **Google Gemini CLI**, **Google Antigravity (`agy`)**, **OpenCode** (75+ providers including OpenRouter, DeepSeek, Ollama), plus **Custom CLI Providers** with **AI Auto-Discover** or a copyable **Discovery Prompt / JSON Import**.
- **Native CLI Auth, One-Click Install & Self-Healing Command Profiles**:
  - Beethoven **never stores your AI API keys** — authenticate directly inside each provider's own CLI via one-click **Install CLI** and native OS **Open Login / Logout Terminal** buttons.
  - All CLI commands & flags are stored in data-driven **Provider Command Profiles** (`provider_command_profiles` in SQLite).
  - **Daily Provider CLI Update Checker** (external to AI agents, zero token cost) checks upstream registries/changelogs daily, notifies you when a newer CLI release arrives, provides a one-click **Update CLI** button, automatically runs a post-update **Dry-Run** check, and triggers **Self-Healing Profile Repair** if any CLI flags changed.
- **Zero Docker, Zero External Database**: Single lightweight Node.js service with SQLite WAL (`data/beethoven.db`) and external JSON execution logs (`data/executions/`).
- **Parallel Execution, Auto-Detected Verification & Safe Serialized Merges**:
  - Auto-detects verification commands across monorepo stacks (`.NET`, `Flutter/Dart`, `Node/Vue/Nuxt`, `Python`, `Go`, `Rust`, `Makefile`) and streams live terminal output + exact verification summaries into **Live Activity**.
  - Runs multiple implementation workers concurrently in isolated **Git worktrees**, verifies every task with real tests, sends diffs to read-only review, and integrates approved branches through a per-project FIFO merge queue.
- **Hybrid AI + Human Action Tasks & Step-by-Step AI Guide**:
  - Milestones that mix code with real-world human actions (VPS/DNS provisioning, store uploads, legal sign-offs) automatically split into parallel AI tasks (`executor: 'codex'`) and **Human Action Tasks** (`executor: 'human'`) with checklists in Dashboard & Telegram (`/my_tasks`).
  - Each pending Human Action Task includes an isolated **Step-by-Step AI Guide** that walks you through the task one step at a time, answers questions per step, and generates a completion summary that automatically unblocks downstream AI tasks.
- **Dynamic Project Settings, Encrypted Vault & Zero-Secret Ops Broker (`beethoven-ops`)**:
  - Claude discovers a tailored **Dynamic Project Settings** schema per project (servers, domains, external services, release configs).
  - Secrets & SSH private keys are encrypted with **`AES-256-GCM`** (host-only `~/.beethoven/master.key`, `0600`) and **never exposed to AI agents**.
  - Includes a built-in **`ed25519` SSH Keypair Generator** (with one-click public key & `authorized_keys` copy + **Test SSH Connection**).
  - Agents execute remote operations strictly via the local **`beethoven-ops`** CLI using short-lived, task-scoped tokens, with a hard-deny command policy engine, production Human Approval Gates, automatic secret redaction on stdout/stderr, and a full `broker_audit_log`.
- **Smart Quota, Cost & Budget Protection**:
  - Real-time **Cost & Token Breakdown** per project, milestone, provider, and task.
  - Configurable **Hard Budget Limit (`$ USD`)** (auto-pauses project at cap) and **Spend Checkpoint Pause (`$ USD`)** (pauses and asks approval on Telegram & Dashboard before spending the next interval).
  - Live quota watchdogs + independent per-agent cooldowns + a global **Auto-Resume on Quota Reset** toggle (turn OFF to require manual Resume after quota limits).
  - **Global Agent Communication Language**: Choose your preferred language (Persian, English, Arabic, Turkish, German, etc.) in Global Settings for human-facing summaries, reviews, council minutes, and AI Guide while keeping code and agent-to-agent prompts in technical English.
- **Refinement Studio & Multi-Agent Council (No-Code Safe Mode)**:
  - **Solo Refinement**: Safe 1-on-1 Q&A and documentation updates (never writes feature code).
  - **Multi-Agent Council**: Spin up a structured 3-phase council (**Mastermind**, **Product & UX**, **CTO / Architect**, **QA / Security Critic**, plus optional **UI / Design** and **Domain / Business Researcher**). Agents research your repo and optional reference URLs in parallel (read-only), debate conflicts in 1 focused round, produce executive **Meeting Minutes**, and—only after your approval—generate `docs/` and sync Milestones.
- **Modern Feature-Based Dashboard & Analytics**: Clean dark UI with per-project & per-tab URL routing (`/projects/:id/:tab`, `/telegram`, `/system-settings`, `/projects/new`), browser Back/Forward support, live streaming activity drawer, and deduplicated **Analytics & Cost** charts.
- **Native Telegram Bot with Multi-User RBAC & Governance**: Control Beethoven remotely over **Long Polling** (no static IP, domain, or open ports required) with pairing invite links, per-project roles (`Read-Only`, `Write`, `Project Admin`, `System Admin`), `/my_tasks` for Human Actions, teammate delegation (even to Read-Only specialists) with sticky follow-up routing, 2-step approval workflows, and a permanent Audit Log.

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
