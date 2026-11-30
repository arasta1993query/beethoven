# Beethoven Local Operations & Recovery Runbook

## 1. Local Lifecycle Commands

All commands run from `/home/alireza/MyProject/Beethoven` without `sudo`:

```bash
./scripts/install.sh           # One-time setup: .env, deps, build, SQLite migration
./scripts/start.sh             # One-command start (n8n + Orchestrator + Dashboard on :4710)
./scripts/enable-autostart.sh  # Enable automatic start on Ubuntu login (systemd --user)
./scripts/stop.sh              # Graceful shutdown (never kills unrelated Claude/Codex sessions)
./scripts/restart.sh           # Clean stop + start
./scripts/status.sh            # Status, Docker health, /api/health, Claude & Codex auth
./scripts/logs.sh              # Tail logs: ./scripts/logs.sh [orchestrator|n8n|all]
./scripts/update.sh            # Rebuild orchestrator & dashboard and restart if running
./scripts/uninstall.sh         # Complete clean removal (systemd, Docker, SQLite, logs, node_modules)
```

## 2. Optional Auto-Start on Login (Disabled by Default)

Beethoven does **not** auto-start at login by default. If you want it to start automatically with your desktop session:

```bash
mkdir -p ~/.config/systemd/user
cp scripts/beethoven-orchestrator.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now beethoven-orchestrator.service
```

To disable again:
```bash
systemctl --user disable --now beethoven-orchestrator.service
```

## 3. Workstation Sleep, Suspend & Reboot Behavior

- **During sleep/suspend**: Active Claude or Codex CLI subprocesses pause or time out when the workstation sleeps.
- **After wake/reboot**:
  1. Run `./scripts/start.sh` (if stopped).
  2. Beethoven automatically runs `recoverInterruptedWork()`:
     - Reconciles orphaned Beethoven-owned PIDs without affecting your interactive Claude/Codex terminals.
     - Detects if a task interrupted during commit/push was already merged into `dev_branch` (preventing duplicate commits/pushes).
     - Returns incomplete tasks to `TASK_READY` while preserving their `codex_session_id` and Git worktree so verification and review resume cleanly.

## 4. Backup & Restore

```bash
# Backup both beethoven and n8n PostgreSQL databases (retains latest 14)
./scripts/backup.sh

# Restore from a backup
./scripts/stop.sh
docker compose up -d postgres
./scripts/restore.sh data/backups/beethoven-<timestamp>.sql.gz
./scripts/start.sh
```

## 5. Troubleshooting

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| Port 3000 already in use | Another local dev server is running | `./scripts/start.sh` automatically selects the next free port (3001, 3002, 4100...) |
| `Claude: Auth Needed` | Claude Code CLI not logged in | Run `/home/alireza/.config/Claude/claude-code/2.1.330/d53a3f9aab93/claude auth login` |
| `Codex: Auth Needed` | ChatGPT session expired | Run `/usr/lib/chatgpt/resources/codex login` |
| `Repository path is outside ALLOWED_REPO_ROOTS` | Repo outside authorized directories | Add parent folder to `ALLOWED_REPO_ROOTS` in `.env` and run `./scripts/restart.sh` |
| Dirty working tree error | Uncommitted local edits in target repo | Commit or stash your edits before running autonomous tasks |
